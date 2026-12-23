from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP

import pytest

from fastapi.testclient import TestClient

from app import database
from app import main as main_module
from app.main import app
from app.market_data import IndicatorSeries
from app.valuation import calculate_gross_value, calculate_net_value


def investment_payload(product_type="CDB", maturity_days=400):
    today = date.today()
    application_date = today - timedelta(days=10)
    return {
        "product_type": product_type,
        "issuer": "Banco de teste",
        "name": "Aplicação de teste",
        "principal": "1000.00",
        "application_date": application_date.isoformat(),
        "maturity_date": (today + timedelta(days=maturity_days)).isoformat(),
        "remuneration_mode": "fixed",
        "contract_rate": "12",
        "liquidity_mode": "daily",
        "first_redemption_date": application_date.isoformat(),
        "settlement_days": 0,
        "liquidity_notes": "",
    }


def portfolio_projection(data, component):
    return next(
        series
        for series in data["chart"]["series"]
        if series["kind"] == "projection"
        and series.get("component") == component
    )["points"]


def renewal_projection(data):
    return next(
        series
        for series in data["chart"]["series"]
        if series["kind"] == "hypothesis"
    )["points"]


def stub_dashboard_indicators(monkeypatch, as_of):
    cdi = IndicatorSeries(
        code="12",
        observations={as_of - timedelta(days=400): Decimal("0.04")},
        stale=False,
    )
    ipca = IndicatorSeries(
        code="433",
        observations={date(as_of.year, as_of.month, 1): Decimal("0.3")},
        stale=False,
    )
    monkeypatch.setattr(
        main_module,
        "_load_dashboard_indicators",
        lambda investments, reference_date: (cdi, ipca, {}),
    )
    monkeypatch.setattr(
        main_module,
        "load_series",
        lambda code, start, end: cdi if code == "12" else ipca,
    )


def test_trusted_hosts_allow_localhost_and_reject_untrusted(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")

    with TestClient(app) as client:
        rejected = client.get("/api/health", headers={"host": "evil.example"})
        localhost = client.get("/api/health", headers={"host": "localhost"})
        localhost_proxy = client.get(
            "/api/health", headers={"host": "localhost:5173"}
        )
        ip = client.get("/api/health", headers={"host": "127.0.0.1"})

    assert rejected.status_code == 400
    assert localhost.status_code == 200
    assert localhost_proxy.status_code == 200
    assert ip.status_code == 200


def test_create_investment_and_record_observation(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")

    with TestClient(app) as client:
        created = client.post(
            "/api/investments",
            json={
                "product_type": "CDB",
                "issuer": "Banco de teste",
                "name": "CDB 100% CDI",
                "principal": "1000.00",
                "application_date": "2026-01-05",
                "maturity_date": "2027-01-05",
                "remuneration_mode": "cdi_percent",
                "contract_rate": "100",
                "liquidity_mode": "daily",
                "first_redemption_date": "2026-01-05",
                "settlement_days": 0,
                "liquidity_notes": "",
            },
        )

        assert created.status_code == 201
        investment_id = created.json()["id"]

        observation = client.post(
            f"/api/investments/{investment_id}/observations",
            json={
                "observed_on": "2026-02-05",
                "gross_value": "1010.50",
                "net_value": "1008.00",
            },
        )

        assert observation.status_code == 201
        assert observation.json()["gross_value"] == "1010.50"
        assert observation.json()["net_value"] == "1008.00"

        investments = client.get("/api/investments")
        observations = client.get(
            f"/api/investments/{investment_id}/observations"
        )

    assert investments.status_code == 200
    assert len(investments.json()) == 1
    assert observations.status_code == 200
    assert len(observations.json()) == 1


def test_rejects_maturity_before_application(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")

    with TestClient(app) as client:
        response = client.post(
            "/api/investments",
            json={
                "product_type": "LCI",
                "issuer": "Banco de teste",
                "principal": "1000.00",
                "application_date": "2026-06-01",
                "maturity_date": "2026-05-01",
                "remuneration_mode": "fixed",
                "contract_rate": "12.5",
                "liquidity_mode": "maturity_only",
            },
        )

    assert response.status_code == 422


def test_update_archive_restore_and_permanently_delete(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")

    with TestClient(app) as client:
        created = client.post("/api/investments", json=investment_payload())
        investment_id = created.json()["id"]
        updated_payload = investment_payload()
        updated_payload["name"] = "Nome atualizado"
        updated = client.patch(
            f"/api/investments/{investment_id}", json=updated_payload
        )
        archived = client.patch(
            f"/api/investments/{investment_id}/archive",
            json={"archived": True},
        )
        active_list = client.get("/api/investments")
        archived_list = client.get("/api/investments?include_archived=true")
        restored = client.patch(
            f"/api/investments/{investment_id}/archive",
            json={"archived": False},
        )
        archived_again = client.patch(
            f"/api/investments/{investment_id}/archive",
            json={"archived": True},
        )
        deleted = client.delete(f"/api/investments/{investment_id}")
        final_list = client.get("/api/investments?include_archived=true")

    assert updated.status_code == 200
    assert updated.json()["name"] == "Nome atualizado"
    assert archived.status_code == 200
    assert active_list.json() == []
    assert len(archived_list.json()) == 1
    assert restored.status_code == 200
    assert archived_again.status_code == 200
    assert deleted.status_code == 204
    assert final_list.json() == []


def test_observation_keeps_actual_value_and_same_date_estimate(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()

    with TestClient(app) as client:
        created = client.post("/api/investments", json=investment_payload())
        investment_id = created.json()["id"]
        response = client.post(
            f"/api/investments/{investment_id}/observations",
            json={
                "observed_on": today.isoformat(),
                "gross_value": "1005.00",
                "net_value": "1004.00",
            },
        )
        dashboard = client.get("/api/dashboard?period=month")

    assert response.status_code == 201
    assert response.json()["gross_value"] == "1005.00"
    assert response.json()["estimate_status"] == "calculated"
    assert Decimal(response.json()["estimate_gross"]) > Decimal("1000")
    assert dashboard.status_code == 200
    assert dashboard.json()["investments"][0]["current_gross"] is not None
    assert dashboard.json()["chart"]["history"][0]["actual_gross"] == "1005.00"


def test_dashboard_reports_latest_indicator_value_and_calculation_unit(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    latest_cdi = today - timedelta(days=1)
    cdi = IndicatorSeries(
        code="12",
        observations={
            today - timedelta(days=4): Decimal("0.055000"),
            latest_cdi: Decimal("0.041234"),
        },
        stale=False,
    )
    ipca = IndicatorSeries(
        code="433",
        observations={date(today.year, today.month, 1): Decimal("0.30")},
        stale=True,
    )
    monkeypatch.setattr(
        main_module,
        "_load_dashboard_indicators",
        lambda investments, reference_date: (cdi, ipca, {}),
    )

    with TestClient(app) as client:
        created = client.post("/api/investments", json=investment_payload())
        dashboard = client.get("/api/dashboard")

    assert created.status_code == 201
    assert dashboard.status_code == 200
    status = dashboard.json()["indicator_status"]
    assert status["cdi"] == {
        "available": True,
        "latest_date": latest_cdi.isoformat(),
        "latest_value": "0.041234",
        "unit": "% ao dia",
        "stale": False,
        "error": None,
    }
    assert status["ipca"]["latest_value"] == "0.30"
    assert status["ipca"]["unit"] == "% ao mês"
    assert status["ipca"]["stale"] is True
    assert status["ipca"]["available"] is True


def test_indicator_status_omits_value_when_series_is_missing():
    missing = main_module._indicator_status(None, "12")
    empty = main_module._indicator_status(
        IndicatorSeries(code="433", observations={}, stale=True),
        "433",
    )

    assert missing == {
        "available": False,
        "latest_date": None,
        "latest_value": None,
        "unit": "% ao dia",
        "stale": False,
    }
    assert empty["latest_value"] is None
    assert empty["unit"] == "% ao mês"
    assert empty["stale"] is True
    assert empty["available"] is False


def test_custom_forecast_requires_date_and_rejects_past_date(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")

    with TestClient(app) as client:
        missing = client.get("/api/dashboard?period=custom")
        past = client.get("/api/dashboard?period=custom&target_date=2000-01-01")

    assert missing.status_code == 422
    assert past.status_code == 422


def test_portfolio_summary_sums_applications_and_excludes_not_started(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    started_payload = investment_payload()
    started_payload["principal"] = "1000.00"
    started_payload["contract_rate"] = "0"
    second_started_payload = investment_payload()
    second_started_payload["principal"] = "1500.00"
    second_started_payload["contract_rate"] = "0"
    future_payload = investment_payload()
    future_payload["principal"] = "2500.00"
    future_payload["application_date"] = (today + timedelta(days=5)).isoformat()
    future_payload["maturity_date"] = (today + timedelta(days=370)).isoformat()
    future_payload["first_redemption_date"] = (today + timedelta(days=5)).isoformat()
    future_payload["contract_rate"] = "0"

    with TestClient(app) as client:
        started = client.post("/api/investments", json=started_payload).json()
        second_started = client.post(
            "/api/investments", json=second_started_payload
        ).json()
        client.post("/api/investments", json=future_payload)
        response = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "period": "custom",
                "target_date": (today + timedelta(days=10)).isoformat(),
            },
        )
        single = client.get(
            "/api/dashboard",
            params={
                "view": "single",
                "chart_investment_id": started["id"],
                "period": "custom",
                "target_date": (today + timedelta(days=10)).isoformat(),
            },
        )
        second_single = client.get(
            "/api/dashboard",
            params={
                "view": "single",
                "chart_investment_id": second_started["id"],
                "period": "custom",
                "target_date": (today + timedelta(days=10)).isoformat(),
            },
        )

    assert response.status_code == 200
    data = response.json()
    assert data["investment_count"] == 3
    assert data["started_investment_count"] == 2
    assert data["total_invested"] == "2500.00"
    assert data["current_gross_estimate"] == "2500.00"
    assert data["forecast_gross_estimate"] == "5000.00"
    assert Decimal(data["current_gross_estimate"]) == (
        Decimal(single.json()["current_gross_estimate"])
        + Decimal(second_single.json()["current_gross_estimate"])
    )
    projection = data["chart"]["series"][2]["points"]
    assert projection[0]["gross_value"] == "2500.00"
    assert projection[-1]["gross_value"] == "5000.00"


def test_portfolio_projection_stays_constant_after_maturity(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    payload = investment_payload()
    payload["application_date"] = (today - timedelta(days=400)).isoformat()
    payload["maturity_date"] = (today - timedelta(days=5)).isoformat()

    with TestClient(app) as client:
        client.post("/api/investments", json=payload)
        response = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "period": "custom",
                "target_date": (today + timedelta(days=30)).isoformat(),
            },
        )

    assert response.status_code == 200
    projection = response.json()["chart"]["series"][2]["points"]
    assert Decimal(projection[0]["gross_value"]) > Decimal("1000.00")
    assert projection[-1]["gross_value"] == projection[0]["gross_value"]


def test_contribution_simulation_matches_one_real_valuation_and_is_not_persisted(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    stub_dashboard_indicators(monkeypatch, today)
    application_date = today + timedelta(days=5)
    target_date = today + timedelta(days=10)

    with TestClient(app) as client:
        before = client.get("/api/dashboard?view=portfolio")
        simulated = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "period": "custom",
                "target_date": target_date.isoformat(),
                "include_contribution_simulation": "true",
                "simulation_monthly_amount": "250.00",
                "simulation_day": 31,
                "simulation_start_date": application_date.isoformat(),
                "simulation_end_date": target_date.isoformat(),
            },
        )
        after = client.get("/api/dashboard?view=portfolio")
        with database.connect() as connection:
            investment_count = connection.execute(
                "SELECT COUNT(*) FROM investments"
            ).fetchone()[0]
            observation_count = connection.execute(
                "SELECT COUNT(*) FROM actual_observations"
            ).fetchone()[0]

    assert before.status_code == simulated.status_code == after.status_code == 200
    data = simulated.json()
    scenario = next(
        series
        for series in data["chart"]["series"]
        if series["key"] == "hypothesis-monthly-contributions"
    )
    final_point = scenario["points"][-1]
    equivalent_virtual_investment = {
        "application_date": application_date.isoformat(),
        "maturity_date": target_date.isoformat(),
        "principal": "250.00",
        "product_type": "CDB",
        "remuneration_mode": "cdi_percent",
        "contract_rate": "100",
    }
    cdi, ipca, _ = main_module._load_dashboard_indicators([], today)
    expected_gross, _ = calculate_gross_value(
        equivalent_virtual_investment,
        target_date,
        today,
        cdi,
        ipca,
    )
    expected_net = calculate_net_value(
        equivalent_virtual_investment,
        expected_gross,
        target_date,
    )["net_value"]

    assert data["chart"]["contribution_simulation"]["contribution_count"] == 1
    assert data["chart"]["contribution_simulation"]["total_contributed"] == "250.00"
    assert final_point["contributions_gross_value"] == str(expected_gross)
    assert final_point["contributions_net_value"] == str(expected_net)
    assert before.json()["chart"]["series"] == after.json()["chart"]["series"]
    assert before.json()["chart"] == after.json()["chart"]
    for key in (
        "total_invested",
        "current_gross_estimate",
        "forecast_gross_estimate",
        "investments",
    ):
        assert before.json()[key] == after.json()[key]
    assert investment_count == observation_count == 0


def test_contribution_simulation_filters_only_the_realistic_portion(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    stub_dashboard_indicators(monkeypatch, today)
    target_date = today + timedelta(days=90)

    with TestClient(app) as client:
        client.post("/api/investments", json=investment_payload())
        common_params = {
            "view": "portfolio",
            "period": "custom",
            "target_date": target_date.isoformat(),
            "include_contribution_simulation": "true",
            "simulation_monthly_amount": "100.00",
            "simulation_day": 31,
            "simulation_start_date": today.isoformat(),
            "simulation_end_date": target_date.isoformat(),
        }
        unfiltered = client.get("/api/dashboard", params=common_params).json()
        filtered = client.get(
            "/api/dashboard",
            params={**common_params, "product_type": "LCI"},
        ).json()

    def simulation(data):
        return next(
            series
            for series in data["chart"]["series"]
            if series["key"] == "hypothesis-monthly-contributions"
        )

    unfiltered_series = simulation(unfiltered)
    filtered_series = simulation(filtered)
    expected_contribution_count = len(
        main_module._monthly_contribution_dates(today, target_date, 31)
    )
    assert (
        unfiltered["chart"]["contribution_simulation"]["contribution_count"]
        == expected_contribution_count
    )
    assert (
        unfiltered["chart"]["contribution_simulation"]["total_contributed"]
        == f"{100 * expected_contribution_count:.2f}"
    )
    assert len(unfiltered_series["points"]) == len(filtered_series["points"])
    assert [
        (
            point["contributed_total"],
            point["contributions_gross_value"],
            point["contributions_net_value"],
        )
        for point in unfiltered_series["points"]
    ] == [
        (
            point["contributed_total"],
            point["contributions_gross_value"],
            point["contributions_net_value"],
        )
        for point in filtered_series["points"]
    ]
    assert filtered_series["points"][-1]["realistic_gross_value"] == "0.00"
    assert (
        unfiltered_series["points"][-1]["realistic_gross_value"]
        != filtered_series["points"][-1]["realistic_gross_value"]
    )


def test_contribution_simulation_can_extend_beyond_portfolio_horizon(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    stub_dashboard_indicators(monkeypatch, today)
    simulation_start = today + timedelta(days=40)
    simulation_end = today + timedelta(days=75)

    with TestClient(app) as client:
        realistic = client.get("/api/dashboard?view=portfolio")
        simulated = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "include_contribution_simulation": "true",
                "simulation_monthly_amount": "100.00",
                "simulation_day": 1,
                "simulation_start_date": simulation_start.isoformat(),
                "simulation_end_date": simulation_end.isoformat(),
            },
        )

    assert simulated.status_code == 200
    realistic_data = realistic.json()
    simulated_data = simulated.json()
    series = next(
        item
        for item in simulated_data["chart"]["series"]
        if item["key"] == "hypothesis-monthly-contributions"
    )
    assert simulated_data["forecast_date"] == realistic_data["forecast_date"]
    assert simulated_data["forecast_gross_estimate"] == realistic_data["forecast_gross_estimate"]
    assert series["points"][-1]["date"] == simulation_end.isoformat()
    assert (
        simulated_data["chart"]["contribution_simulation"]["end_date"]
        == simulation_end.isoformat()
    )


def test_contribution_simulation_loads_cdi_without_real_investments(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    simulation_start = today + timedelta(days=1)
    simulation_end = today + timedelta(days=10)
    requested_ranges = []

    def fake_load_series(code, start, end):
        requested_ranges.append((code, start, end))
        return IndicatorSeries(
            code=code,
            observations={today: Decimal("0.04")},
            stale=False,
        )

    monkeypatch.setattr(main_module, "load_series", fake_load_series)

    with TestClient(app) as client:
        response = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "include_contribution_simulation": "true",
                "simulation_monthly_amount": "100.00",
                "simulation_day": 1,
                "simulation_start_date": simulation_start.isoformat(),
                "simulation_end_date": simulation_end.isoformat(),
            },
        )

    assert response.status_code == 200
    assert requested_ranges == [("12", today, today)]
    assert response.json()["chart"]["contribution_simulation"]["status"] == "ready"


def test_monthly_contribution_calendar_and_weekend_follow_valuation_rules():
    dates = main_module._monthly_contribution_dates(
        date(2026, 1, 31),
        date(2026, 4, 30),
        31,
    )
    assert dates == [
        date(2026, 1, 31),
        date(2026, 2, 28),
        date(2026, 3, 31),
        date(2026, 4, 30),
    ]

    weekend_application = date(2026, 1, 31)
    monday = date(2026, 2, 2)
    cdi = IndicatorSeries(
        code="12",
        observations={monday: Decimal("0.1")},
        stale=False,
    )
    virtual = {
        "application_date": weekend_application.isoformat(),
        "maturity_date": monday.isoformat(),
        "principal": "1000.00",
        "product_type": "CDB",
        "remuneration_mode": "cdi_percent",
        "contract_rate": "100",
    }
    gross, _ = calculate_gross_value(
        virtual, monday, monday, cdi_series=cdi
    )
    assert gross == Decimal("1001.00")


def test_simulated_contribution_matches_hand_calculated_constant_cdi():
    application_date = date(2026, 1, 5)
    target_date = date(2026, 1, 12)
    daily_rate_percent = Decimal("0.1")
    cdi = IndicatorSeries(
        code="12",
        observations={
            date(2026, 1, day): daily_rate_percent
            for day in range(1, 13)
            if date(2026, 1, day).weekday() < 5
        },
        stale=False,
    )
    series, _ = main_module._build_monthly_contribution_simulation(
        [],
        [application_date],
        Decimal("1000.00"),
        "CDB",
        "cdi_percent",
        Decimal("100"),
        application_date,
        target_date,
        target_date,
        cdi,
        None,
        "value",
        "gross",
    )

    # Five business days: 1000 × (1 + 0.001 × 1)^5, rounded to cents.
    expected = (
        Decimal("1000.00")
        * (Decimal("1") + Decimal("0.001") * Decimal("1")) ** 5
    ).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    assert series["points"][-1]["contributions_gross_value"] == str(expected)


def test_contribution_simulation_rejects_invalid_dates_and_more_than_60_deposits(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    stub_dashboard_indicators(monkeypatch, today)
    target_date = today + timedelta(days=1)
    common_params = {
        "view": "portfolio",
        "period": "custom",
        "target_date": target_date.isoformat(),
        "include_contribution_simulation": "true",
        "simulation_monthly_amount": "100.00",
        "simulation_day": 1,
        "simulation_start_date": today.isoformat(),
        "simulation_end_date": target_date.isoformat(),
    }

    with TestClient(app) as client:
        reversed_dates = client.get(
            "/api/dashboard",
            params={
                **common_params,
                "simulation_start_date": (target_date + timedelta(days=1)).isoformat(),
            },
        )
        too_many = client.get(
            "/api/dashboard",
            params={
                **common_params,
                "simulation_start_date": date(
                    today.year - 5, today.month, today.day
                ).isoformat(),
            },
        )
        invalid_day = client.get(
            "/api/dashboard",
            params={**common_params, "simulation_day": 32},
        )

    assert reversed_dates.status_code == 422
    assert too_many.status_code == 422
    assert "60 aportes" in too_many.json()["detail"]
    assert invalid_day.status_code == 422


@pytest.mark.parametrize(
    ("days_held", "income_tax_rate", "iof_rate"),
    [
        (10, Decimal("0.225"), Decimal("0.66")),
        (180, Decimal("0.225"), Decimal("0")),
        (181, Decimal("0.20"), Decimal("0")),
        (360, Decimal("0.20"), Decimal("0")),
        (361, Decimal("0.175"), Decimal("0")),
        (720, Decimal("0.175"), Decimal("0")),
        (721, Decimal("0.15"), Decimal("0")),
    ],
)
def test_contribution_simulation_uses_iof_and_ir_holding_period_brackets(
    days_held, income_tax_rate, iof_rate
):
    target_date = date(2026, 1, 1) + timedelta(days=days_held)
    application_date = target_date - timedelta(days=days_held)
    series, summary = main_module._build_monthly_contribution_simulation(
        [],
        [application_date],
        Decimal("1000.00"),
        "CDB",
        "fixed",
        Decimal("36.5"),
        target_date,
        target_date,
        target_date,
        None,
        None,
        "value",
        "gross",
    )
    point = series["points"][-1]
    gross = Decimal(point["contributions_gross_value"])
    earnings = gross - Decimal("1000.00")
    iof = earnings * iof_rate
    income_tax = max(earnings - iof, Decimal("0")) * income_tax_rate
    expected_net = (gross - iof - income_tax).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )

    assert summary["contribution_count"] == 1
    assert Decimal(point["contributions_net_value"]) == expected_net
    assert Decimal(point["contributions_net_value"]) < gross


def test_portfolio_maturity_moves_value_to_cash_without_reducing_total(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    payload = investment_payload(maturity_days=10)
    payload["contract_rate"] = "0"

    with TestClient(app) as client:
        client.post("/api/investments", json=payload)
        response = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "period": "custom",
                "target_date": (today + timedelta(days=30)).isoformat(),
            },
        )

    assert response.status_code == 200
    data = response.json()
    maturity = payload["maturity_date"]
    total_points = portfolio_projection(data, "total")
    invested_points = portfolio_projection(data, "invested")
    cash_points = portfolio_projection(data, "cash")
    total_by_date = {point["date"]: Decimal(point["gross_value"]) for point in total_points}
    invested_by_date = {point["date"]: Decimal(point["gross_value"]) for point in invested_points}
    cash_by_date = {point["date"]: Decimal(point["gross_value"]) for point in cash_points}
    before_maturity = (date.fromisoformat(maturity) - timedelta(days=1)).isoformat()

    assert all(
        total_by_date[point_date]
        == invested_by_date[point_date] + cash_by_date[point_date]
        for point_date in total_by_date
    )
    assert total_by_date[before_maturity] == total_by_date[maturity]
    assert invested_by_date[before_maturity] == Decimal("1000.00")
    assert cash_by_date[before_maturity] == Decimal("0.00")
    assert invested_by_date[maturity] == Decimal("0.00")
    assert cash_by_date[maturity] == Decimal("1000.00")
    assert all(
        point["gross_value"] == "1000.00"
        for point in cash_points
        if point["date"] >= maturity
    )
    assert all(
        total_by_date[previous] <= total_by_date[current]
        for previous, current in zip(sorted(total_by_date), sorted(total_by_date)[1:])
    )
    assert Decimal(data["current_gross_estimate"]) == (
        Decimal(data["current_invested_gross_estimate"])
        + Decimal(data["current_cash_gross_estimate"])
    )
    assert Decimal(data["forecast_gross_estimate"]) == (
        Decimal(data["forecast_invested_gross_estimate"])
        + Decimal(data["forecast_cash_gross_estimate"])
    )
    assert data["chart"]["maturity_events"][0]["maturity_date"] == maturity


def test_maturity_on_reference_date_is_counted_as_cash(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    payload = investment_payload(maturity_days=0)
    payload["contract_rate"] = "0"

    with TestClient(app) as client:
        client.post("/api/investments", json=payload)
        data = client.get("/api/dashboard?view=portfolio").json()

    today_points = {
        component: next(
            point
            for point in portfolio_projection(data, component)
            if point["date"] == today.isoformat()
        )
        for component in ("invested", "cash", "total")
    }
    assert today_points["invested"]["gross_value"] == "0.00"
    assert today_points["cash"]["gross_value"] == "1000.00"
    assert today_points["total"]["gross_value"] == "1000.00"
    assert data["current_invested_gross_estimate"] == "0.00"
    assert data["current_cash_gross_estimate"] == "1000.00"


def test_next_maturity_uses_filtered_summary_investments(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    later_payload = investment_payload(maturity_days=40)
    later_payload["issuer"] = "Banco A"
    nearer_payload = investment_payload(maturity_days=12)
    nearer_payload["issuer"] = "Banco A"
    filtered_out_payload = investment_payload(maturity_days=3)
    filtered_out_payload["issuer"] = "Banco B"
    expired_payload = investment_payload(maturity_days=-3)

    with TestClient(app) as client:
        client.post("/api/investments", json=later_payload)
        nearer = client.post("/api/investments", json=nearer_payload).json()
        client.post("/api/investments", json=filtered_out_payload)
        expired = client.post("/api/investments", json=expired_payload).json()
        response = client.get(
            "/api/dashboard?view=portfolio&issuer=Banco+A"
        )
        no_future = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "investment_ids": expired["id"],
                "period": "custom",
                "target_date": today.isoformat(),
            },
        )

    assert response.status_code == 200
    upcoming = response.json()["next_maturity"]
    assert upcoming["investment_id"] == nearer["id"]
    assert upcoming["maturity_date"] == nearer_payload["maturity_date"]
    assert upcoming["days_remaining"] == 12
    assert no_future.json()["next_maturity"] is None


def test_portfolio_contributes_zero_before_application_date(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    payload = investment_payload(maturity_days=30)
    payload["application_date"] = (today + timedelta(days=5)).isoformat()
    payload["maturity_date"] = (today + timedelta(days=25)).isoformat()
    payload["first_redemption_date"] = payload["application_date"]
    payload["contract_rate"] = "0"

    with TestClient(app) as client:
        client.post("/api/investments", json=payload)
        response = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "period": "custom",
                "target_date": (today + timedelta(days=10)).isoformat(),
            },
        )

    data = response.json()
    for component in ("invested", "cash", "total"):
        points = portfolio_projection(data, component)
        current = next(point for point in points if point["date"] == today.isoformat())
        assert current["gross_value"] == "0.00"
        assert current["net_value"] == "0.00"
        assert current["not_started_count"] == 1


@pytest.mark.parametrize(
    ("product_type", "maturity_days", "expects_tax"),
    [("CDB", 15, True), ("LCI", 15, False), ("LCA", 15, False)],
)
def test_portfolio_cash_net_uses_final_value_at_maturity(
    tmp_path, monkeypatch, product_type, maturity_days, expects_tax
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    payload = investment_payload(product_type, maturity_days=maturity_days)
    payload["contract_rate"] = "20"

    with TestClient(app) as client:
        created = client.post("/api/investments", json=payload).json()
        response = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "period": "custom",
                "target_date": (today + timedelta(days=60)).isoformat(),
            },
        )

    data = response.json()
    investment = created
    maturity = date.fromisoformat(payload["maturity_date"])
    gross, _ = calculate_gross_value(investment, maturity, today)
    expected_net = calculate_net_value(investment, gross, maturity)["net_value"]
    event = next(
        item
        for item in data["chart"]["maturity_events"]
        if item["investment_id"] == investment["id"]
    )
    cash_after_maturity = next(
        point
        for point in portfolio_projection(data, "cash")
        if point["date"] > maturity.isoformat()
    )

    assert Decimal(event["gross_value"]) == gross
    assert Decimal(event["net_value"]) == expected_net
    assert Decimal(cash_after_maturity["net_value"]) == expected_net
    assert (Decimal(event["net_value"]) < gross) is expects_tax


def test_portfolio_components_apply_combined_filters(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    matching = investment_payload("CDB", maturity_days=5)
    matching["issuer"] = "Banco A"
    matching["contract_rate"] = "0"
    other_issuer = investment_payload("CDB", maturity_days=5)
    other_issuer["issuer"] = "Banco B"
    other_product = investment_payload("LCI", maturity_days=5)
    other_product["issuer"] = "Banco A"
    today = date.today()

    with TestClient(app) as client:
        selected = client.post("/api/investments", json=matching).json()
        client.post("/api/investments", json=other_issuer)
        client.post("/api/investments", json=other_product)
        response = client.get(
            "/api/dashboard",
            params=[
                ("view", "portfolio"),
                ("period", "custom"),
                ("target_date", (today + timedelta(days=20)).isoformat()),
                ("product_type", "CDB"),
                ("remuneration_mode", "fixed"),
                ("issuer", "Banco A"),
                ("investment_ids", str(selected["id"])),
            ],
        )

    data = response.json()
    assert len(data["chart"]["maturity_events"]) == 1
    assert data["chart"]["maturity_events"][0]["investment_id"] == selected["id"]
    for component in ("invested", "cash", "total"):
        points = portfolio_projection(data, component)
        assert all(point["gross_value"] in {"0.00", "1000.00"} for point in points)
    total_after_maturity = next(
        point
        for point in portfolio_projection(data, "total")
        if point["date"] > matching["maturity_date"]
    )
    cash_after_maturity = next(
        point
        for point in portfolio_projection(data, "cash")
        if point["date"] > matching["maturity_date"]
    )
    assert total_after_maturity["gross_value"] == cash_after_maturity["gross_value"]


def test_portfolio_total_matches_sum_of_individually_filtered_components(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    payloads = [investment_payload(maturity_days=10) for _ in range(2)]
    payloads[0]["principal"] = "500.00"
    payloads[1]["principal"] = "800.00"
    for payload in payloads:
        payload["contract_rate"] = "0"

    with TestClient(app) as client:
        created = [client.post("/api/investments", json=payload).json() for payload in payloads]
        query = {
            "view": "portfolio",
            "period": "custom",
            "target_date": (today + timedelta(days=20)).isoformat(),
        }
        combined = client.get("/api/dashboard", params=query).json()
        individual = [
            client.get(
                "/api/dashboard",
                params={**query, "investment_ids": item["id"]},
            ).json()
            for item in created
        ]

    for component in ("invested", "cash", "total"):
        combined_points = portfolio_projection(combined, component)
        individual_points = [portfolio_projection(data, component) for data in individual]
        for index, point in enumerate(combined_points):
            assert Decimal(point["gross_value"]) == sum(
                (Decimal(points[index]["gross_value"]) for points in individual_points),
                Decimal("0"),
            )


def test_maturity_aggregation_preserves_saved_historical_estimate(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    payload = investment_payload(maturity_days=-5)
    observation_date = (today - timedelta(days=1)).isoformat()

    with TestClient(app) as client:
        created = client.post("/api/investments", json=payload).json()
        saved = client.post(
            f"/api/investments/{created['id']}/observations",
            json={"observed_on": observation_date, "gross_value": "1050.00"},
        ).json()
        before = (
            saved["estimate_gross"],
            saved["estimate_net"],
        )
        response = client.get("/api/dashboard?view=portfolio")
        after = client.get(
            f"/api/investments/{created['id']}/observations"
        ).json()[0]

    assert response.status_code == 200
    assert (after["estimate_gross"], after["estimate_net"]) == before
    data = response.json()
    assert data["chart"]["history"][0]["estimated_gross"] == saved["estimate_gross"]
    event = data["chart"]["maturity_events"][0]
    assert event["gross_value"] is not None
    estimate_total = next(
        series
        for series in data["chart"]["series"]
        if series["kind"] == "estimate" and series.get("component") == "total"
    )
    estimate_cash = next(
        series
        for series in data["chart"]["series"]
        if series["kind"] == "estimate" and series.get("component") == "cash"
    )
    total_point = next(
        point
        for point in estimate_total["points"]
        if point["date"] == observation_date
    )
    cash_point = next(
        point
        for point in estimate_cash["points"]
        if point["date"] == observation_date
    )
    assert total_point["gross_value"] == event["gross_value"]
    assert cash_point["gross_value"] == event["gross_value"]
    assert (
        total_point["saved_after_maturity_estimate_gross"]
        == saved["estimate_gross"]
    )
    for kind in ("observed", "estimate"):
        component_points = {
            series["component"]: next(
                point
                for point in series["points"]
                if point["date"] == observation_date
            )
            for series in data["chart"]["series"]
            if series["kind"] == kind
            and series["component"] in {"total", "invested", "cash"}
        }
        assert Decimal(component_points["total"]["gross_value"]) == (
            Decimal(component_points["invested"]["gross_value"])
            + Decimal(component_points["cash"]["gross_value"])
        )


def test_dashboard_applies_combined_filters_to_chart_and_summary(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    matching = investment_payload()
    matching["issuer"] = "Banco A"
    matching["liquidity_mode"] = "maturity_only"
    matching["first_redemption_date"] = None
    other_product = investment_payload(product_type="LCI")
    other_product["issuer"] = "Banco A"
    other_issuer = investment_payload()
    other_issuer["issuer"] = "Banco B"
    other_issuer["liquidity_mode"] = "maturity_only"
    other_issuer["first_redemption_date"] = None

    with TestClient(app) as client:
        selected = client.post("/api/investments", json=matching).json()
        client.post("/api/investments", json=other_product)
        client.post("/api/investments", json=other_issuer)
        response = client.get(
            "/api/dashboard",
            params=[
                ("view", "portfolio"),
                ("product_type", "CDB"),
                ("remuneration_mode", "fixed"),
                ("issuer", "banco a"),
                ("investment_ids", str(selected["id"])),
                ("liquidity_status", "blocked"),
            ],
        )

    assert response.status_code == 200
    data = response.json()
    assert data["investment_count"] == 1
    assert data["total_invested"] == "1000.00"
    assert data["filters"]["investment_ids"] == [selected["id"]]
    assert (
        data["chart"]["series"][2]["points"][0]["gross_value"]
        == data["current_gross_estimate"]
    )
    assert all(
        item["investment"]["issuer"] == "Banco A"
        for item in data["investments"]
        if item["investment"]["id"] == selected["id"]
    )


def test_net_portfolio_marks_blocked_positions_without_inventing_net_value(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    blocked_payload = investment_payload()
    blocked_payload["liquidity_mode"] = "maturity_only"
    blocked_payload["first_redemption_date"] = None
    redeemable_payload = investment_payload()

    with TestClient(app) as client:
        blocked = client.post("/api/investments", json=blocked_payload).json()
        client.post("/api/investments", json=redeemable_payload)
        client.post(
            f"/api/investments/{blocked['id']}/observations",
            json={
                "observed_on": date.today().isoformat(),
                "gross_value": "1010.00",
                "net_value": "1000.00",
            },
        )
        response = client.get(
            "/api/dashboard",
            params={"view": "portfolio", "basis": "net", "period": "month"},
        )
        single = client.get(
            "/api/dashboard",
            params={
                "view": "single",
                "chart_investment_id": blocked["id"],
                "basis": "net",
                "period": "month",
            },
        )

    assert response.status_code == 200
    portfolio = response.json()
    assert portfolio["current_net_estimate"] is None
    assert portfolio["current_net_available_estimate"] is not None
    assert portfolio["current_net_blocked_count"] == 1
    aggregate_projection = portfolio["chart"]["series"][2]["points"][0]
    assert aggregate_projection["coverage_count"] == 1
    assert aggregate_projection["blocked_count"] == 1
    blocked_observation = single.json()["chart"]["series"][0]["points"][0]
    assert blocked_observation["gross_value"] == "1010.00"
    assert blocked_observation["net_value"] is None
    assert blocked_observation["value"] is None


def test_filtered_chart_does_not_modify_saved_historical_estimate(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")

    with TestClient(app) as client:
        created = client.post("/api/investments", json=investment_payload()).json()
        observation = client.post(
            f"/api/investments/{created['id']}/observations",
            json={
                "observed_on": date.today().isoformat(),
                "gross_value": "1005.00",
            },
        ).json()
        client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "product_type": "CDB",
                "history_period": "1m",
            },
        )
        saved = client.get(
            f"/api/investments/{created['id']}/observations"
        ).json()[0]

    assert saved["estimate_gross"] == observation["estimate_gross"]
    assert saved["estimate_net"] == observation["estimate_net"]


@pytest.mark.parametrize(
    ("metric", "expected"),
    [
        ("value", "1100.00"),
        ("earnings", "100.00"),
        ("return_percent", "10.00"),
        ("base100", "110.00"),
    ],
)
def test_chart_metrics_are_calculated_by_the_backend(
    tmp_path, monkeypatch, metric, expected
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")

    with TestClient(app) as client:
        created = client.post("/api/investments", json=investment_payload()).json()
        client.post(
            f"/api/investments/{created['id']}/observations",
            json={
                "observed_on": date.today().isoformat(),
                "gross_value": "1100.00",
            },
        )
        response = client.get(
            "/api/dashboard",
            params={
                "view": "single",
                "chart_investment_id": created["id"],
                "metric": metric,
                "basis": "gross",
            },
        )

    assert response.status_code == 200
    observed_point = response.json()["chart"]["series"][0]["points"][0]
    assert observed_point["value"] == expected


def test_dashboard_history_range_filters_saved_points(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    old_date = today - timedelta(days=90)
    payload = investment_payload()
    payload["application_date"] = (today - timedelta(days=365)).isoformat()

    with TestClient(app) as client:
        created = client.post("/api/investments", json=payload).json()
        for observed_on, gross in ((old_date, "1050.00"), (today, "1100.00")):
            client.post(
                f"/api/investments/{created['id']}/observations",
                json={
                    "observed_on": observed_on.isoformat(),
                    "gross_value": gross,
                },
            )
        missing_range = client.get(
            "/api/dashboard",
            params={"view": "single", "history_period": "custom"},
        )
        recent = client.get(
            "/api/dashboard",
            params={
                "view": "single",
                "chart_investment_id": created["id"],
                "history_period": "1m",
            },
        )
        custom = client.get(
            "/api/dashboard",
            params={
                "view": "single",
                "chart_investment_id": created["id"],
                "history_period": "custom",
                "history_start": old_date.isoformat(),
                "history_end": today.isoformat(),
            },
        )

    assert missing_range.status_code == 422
    recent_dates = {
        point["date"]
        for point in recent.json()["chart"]["series"][0]["points"]
    }
    custom_dates = {
        point["date"]
        for point in custom.json()["chart"]["series"][0]["points"]
    }
    assert recent_dates == {today.isoformat()}
    assert custom_dates == {old_date.isoformat(), today.isoformat()}


@pytest.mark.parametrize(
    ("remuneration_mode", "contract_rate"),
    [("fixed", "12"), ("cdi_percent", "100"), ("ipca_plus", "4")],
)
def test_renewal_scenario_uses_each_indexer_and_does_not_change_realistic_data(
    tmp_path, monkeypatch, remuneration_mode, contract_rate
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    stub_dashboard_indicators(monkeypatch, today)
    payload = investment_payload(maturity_days=15)
    payload["remuneration_mode"] = remuneration_mode
    payload["contract_rate"] = contract_rate
    target_date = today + timedelta(days=45)

    with TestClient(app) as client:
        created = client.post("/api/investments", json=payload).json()
        client.post(
            f"/api/investments/{created['id']}/observations",
            json={
                "observed_on": today.isoformat(),
                "gross_value": "1100.00",
                "net_value": "1080.00",
            },
        )
        without_scenario = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "period": "custom",
                "target_date": target_date.isoformat(),
            },
        ).json()
        with database.connect() as connection:
            before_rows = connection.execute(
                "SELECT * FROM actual_observations ORDER BY id"
            ).fetchall()
        with_scenario = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "period": "custom",
                "target_date": target_date.isoformat(),
                "include_renewal_scenario": "true",
            },
        ).json()
        with database.connect() as connection:
            after_rows = connection.execute(
                "SELECT * FROM actual_observations ORDER BY id"
            ).fetchall()

    realistic_without = [
        series
        for series in without_scenario["chart"]["series"]
        if series["kind"] != "hypothesis"
    ]
    realistic_with = [
        series
        for series in with_scenario["chart"]["series"]
        if series["kind"] != "hypothesis"
    ]
    assert realistic_with == realistic_without
    assert all(
        series["kind"] != "hypothesis"
        for series in without_scenario["chart"]["series"]
    )
    assert with_scenario["chart"]["history"] == without_scenario["chart"]["history"]
    assert {
        key: value
        for key, value in with_scenario.items()
        if key != "chart"
    } == {
        key: value
        for key, value in without_scenario.items()
        if key != "chart"
    }
    assert before_rows == after_rows

    realistic_points = {
        point["date"]: Decimal(point["gross_value"])
        for point in portfolio_projection(with_scenario, "total")
    }
    scenario_points = renewal_projection(with_scenario)
    maturity_date = payload["maturity_date"]
    scenario_values = {
        point["date"]: Decimal(point["gross_value"]) for point in scenario_points
    }
    assert all(point["date"] <= target_date.isoformat() for point in scenario_points)
    for point_date, scenario_value in scenario_values.items():
        if point_date <= maturity_date:
            assert scenario_value == realistic_points[point_date]
        else:
            assert scenario_value >= realistic_points[point_date]
    assert scenario_values[target_date.isoformat()] > scenario_values[maturity_date]


def test_renewal_scenario_respects_filters_and_individual_sum(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    target_date = today + timedelta(days=40)
    first_payload = investment_payload(maturity_days=15)
    second_payload = investment_payload(maturity_days=20)
    second_payload["issuer"] = "Outro banco"

    with TestClient(app) as client:
        first = client.post("/api/investments", json=first_payload).json()
        second = client.post("/api/investments", json=second_payload).json()
        portfolio = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "period": "custom",
                "target_date": target_date.isoformat(),
                "include_renewal_scenario": "true",
            },
        ).json()
        by_investment = client.get(
            "/api/dashboard",
            params={
                "view": "per_investment",
                "period": "custom",
                "target_date": target_date.isoformat(),
                "include_renewal_scenario": "true",
            },
        ).json()
        filtered = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "period": "custom",
                "target_date": target_date.isoformat(),
                "include_renewal_scenario": "true",
                "issuer": first_payload["issuer"],
            },
        ).json()

    portfolio_scenario = renewal_projection(portfolio)
    individual_scenarios = {
        series["investment_id"]: {
            point["date"]: Decimal(point["gross_value"])
            for point in series["points"]
        }
        for series in by_investment["chart"]["series"]
        if series["kind"] == "hypothesis"
    }
    assert set(individual_scenarios) == {first["id"], second["id"]}
    for point in portfolio_scenario:
        assert Decimal(point["gross_value"]) == sum(
            individual_scenarios[investment_id][point["date"]]
            for investment_id in (first["id"], second["id"])
        )
    filtered_scenario = renewal_projection(filtered)
    first_scenario = individual_scenarios[first["id"]]
    assert all(
        Decimal(point["gross_value"]) == first_scenario[point["date"]]
        for point in filtered_scenario
    )


def test_renewal_scenario_counts_not_started_investment_as_zero(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    payload = investment_payload(maturity_days=100)
    payload["application_date"] = (today + timedelta(days=7)).isoformat()
    payload["maturity_date"] = (today + timedelta(days=100)).isoformat()
    payload["first_redemption_date"] = payload["application_date"]

    with TestClient(app) as client:
        client.post("/api/investments", json=payload)
        response = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "period": "custom",
                "target_date": (today + timedelta(days=10)).isoformat(),
                "include_renewal_scenario": "true",
            },
        )

    assert response.status_code == 200
    today_point = next(
        point for point in renewal_projection(response.json())
        if point["date"] == today.isoformat()
    )
    assert today_point["gross_value"] == "0.00"
    assert today_point["not_started_count"] == 1


def test_renewal_scenario_matches_realistic_value_when_maturity_is_today(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    payload = investment_payload(maturity_days=0)
    target_date = today + timedelta(days=1)

    with TestClient(app) as client:
        client.post("/api/investments", json=payload)
        response = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "period": "custom",
                "target_date": target_date.isoformat(),
                "include_renewal_scenario": "true",
            },
        )

    assert response.status_code == 200
    realistic = {
        point["date"]: Decimal(point["gross_value"])
        for point in portfolio_projection(response.json(), "total")
    }
    scenario = {
        point["date"]: Decimal(point["gross_value"])
        for point in renewal_projection(response.json())
    }
    assert scenario[today.isoformat()] == realistic[today.isoformat()]
    assert scenario[target_date.isoformat()] >= realistic[target_date.isoformat()]
    assert all(point_date <= target_date.isoformat() for point_date in scenario)


def test_renewal_scenario_fixed_value_matches_independent_formula(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    application_date = today - timedelta(days=400)
    target_date = today + timedelta(days=20)
    payload = investment_payload(maturity_days=390)
    payload["application_date"] = application_date.isoformat()
    payload["maturity_date"] = (today - timedelta(days=10)).isoformat()

    with TestClient(app) as client:
        client.post("/api/investments", json=payload)
        response = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "period": "custom",
                "target_date": target_date.isoformat(),
                "include_renewal_scenario": "true",
            },
        )

    # Independent check: count weekdays directly, then apply principal * (1 + rate) ** (business_days / 252).
    business_days = sum(
        (application_date + timedelta(days=offset)).weekday() < 5
        for offset in range(1, (target_date - application_date).days + 1)
    )
    expected = (
        Decimal("1000.00")
        * (Decimal("1") + Decimal("12") / Decimal("100"))
        ** (Decimal(business_days) / Decimal("252"))
    ).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    point = next(
        point for point in renewal_projection(response.json())
        if point["date"] == target_date.isoformat()
    )
    assert Decimal(point["gross_value"]) == expected


def test_net_renewal_reinvests_cdb_net_and_is_unavailable_until_redeemable(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    today = date.today()
    payload = investment_payload(maturity_days=10)
    target_date = today + timedelta(days=40)

    with TestClient(app) as client:
        client.post("/api/investments", json=payload)
        response = client.get(
            "/api/dashboard",
            params={
                "view": "portfolio",
                "period": "custom",
                "target_date": target_date.isoformat(),
                "basis": "net",
                "include_renewal_scenario": "true",
            },
        )

    assert response.status_code == 200
    data = response.json()
    realistic = {
        point["date"]: Decimal(point["net_value"])
        for point in portfolio_projection(data, "total")
    }
    scenario = {
        point["date"]: Decimal(point["net_value"])
        for point in renewal_projection(data)
        if point["net_value"] is not None
    }
    maturity_date = payload["maturity_date"]
    assert scenario[maturity_date] == realistic[maturity_date]
    assert scenario[target_date.isoformat()] > realistic[target_date.isoformat()]
