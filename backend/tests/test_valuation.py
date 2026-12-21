from datetime import date
from decimal import Decimal

import pytest

from app.market_data import IndicatorSeries
from app.valuation import (
    calculate_gross_value,
    calculate_net_value,
    calculate_renewed_cycle_values,
    count_business_days,
)


def test_fixed_rate_estimate_uses_252_business_day_basis():
    investment = {
        "application_date": "2026-01-05",
        "maturity_date": "2027-01-05",
        "principal": "1000.00",
        "contract_rate": "12",
        "remuneration_mode": "fixed",
    }

    gross, assumptions = calculate_gross_value(
        investment, date(2026, 1, 12), date(2026, 1, 12)
    )

    assert count_business_days(date(2026, 1, 5), date(2026, 1, 12)) == 5
    assert gross == Decimal("1002.25")
    assert any("base 252" in assumption for assumption in assumptions)


def test_cdi_projection_matches_independent_constant_daily_rate_benchmark():
    application_date = date(2026, 1, 5)
    target_date = date(2026, 1, 12)
    daily_rate_percent = Decimal("0.1")
    investment = {
        "application_date": application_date.isoformat(),
        "maturity_date": target_date.isoformat(),
        "principal": "1000.00",
        "contract_rate": "100",
        "remuneration_mode": "cdi_percent",
    }
    cdi = IndicatorSeries(
        code="12",
        observations={
            date(2026, 1, day): daily_rate_percent
            for day in range(1, 13)
            if date(2026, 1, day).weekday() < 5
        },
        stale=False,
    )

    gross, _ = calculate_gross_value(
        investment, target_date, target_date, cdi_series=cdi
    )

    # Five business days: 1000 × (1 + 0.001 × 1)^5, rounded half-up to cents.
    expected = (
        Decimal("1000.00")
        * (Decimal("1") + Decimal("0.001") * Decimal("1")) ** 5
    ).quantize(Decimal("0.01"))
    assert gross == expected


def test_cdb_net_value_applies_iof_then_income_tax_to_earnings():
    investment = {
        "application_date": "2026-01-01",
        "principal": "1000.00",
        "product_type": "CDB",
    }

    result = calculate_net_value(
        investment,
        Decimal("1010.00"),
        date(2026, 1, 11),
    )

    assert result["iof"] == Decimal("6.60")
    assert result["income_tax"] == Decimal("0.77")
    assert result["net_value"] == Decimal("1002.64")


@pytest.mark.parametrize("product_type", ["LCI", "LCA"])
def test_lci_and_lca_net_estimate_has_no_cdb_tax(product_type):
    investment = {
        "application_date": "2026-01-01",
        "principal": "1000.00",
        "product_type": product_type,
    }

    result = calculate_net_value(
        investment,
        Decimal("1010.00"),
        date(2026, 1, 11),
    )

    assert result["iof"] == Decimal("0.00")
    assert result["income_tax"] == Decimal("0.00")
    assert result["net_value"] == Decimal("1010.00")


def test_gross_projection_only_extends_past_maturity_when_explicitly_enabled():
    investment = {
        "application_date": "2026-01-05",
        "maturity_date": "2026-01-12",
        "principal": "1000.00",
        "contract_rate": "12",
        "remuneration_mode": "fixed",
    }

    realistic, _ = calculate_gross_value(
        investment, date(2026, 1, 19), date(2026, 1, 5)
    )
    extended, _ = calculate_gross_value(
        investment,
        date(2026, 1, 19),
        date(2026, 1, 5),
        allow_post_maturity=True,
    )

    assert realistic == Decimal("1002.25")
    assert extended > realistic


@pytest.mark.parametrize("product_type", ["LCI", "LCA"])
def test_renewal_cycles_preserve_tax_exempt_gross_value(product_type):
    investment = {
        "application_date": "2024-01-01",
        "maturity_date": "2025-01-01",
        "principal": "10000.00",
        "product_type": product_type,
        "contract_rate": "10",
        "remuneration_mode": "fixed",
        "liquidity_mode": "daily",
        "first_redemption_date": "2024-01-01",
    }

    gross, net = calculate_renewed_cycle_values(
        investment, date(2025, 1, 2), date(2024, 1, 1)
    )

    assert net == gross


def test_cdb_renewal_cycle_reinvests_net_value_after_tax():
    investment = {
        "application_date": "2024-01-01",
        "maturity_date": "2025-01-01",
        "principal": "10000.00",
        "product_type": "CDB",
        "contract_rate": "10",
        "remuneration_mode": "fixed",
        "liquidity_mode": "daily",
        "first_redemption_date": "2024-01-01",
    }

    gross, net = calculate_renewed_cycle_values(
        investment, date(2025, 1, 2), date(2024, 1, 1)
    )

    assert net is not None
    assert net < gross
