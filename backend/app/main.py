from calendar import monthrange
from contextlib import asynccontextmanager
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, AsyncIterator, Literal

from fastapi import FastAPI, HTTPException, Query, status
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware

from app.database import connect, initialize_database, row_to_dict
from app.market_data import IndicatorSeries, IndicatorUnavailableError, load_series
from app.schemas import (
    ActualObservationCreate,
    DashboardBasis,
    DashboardColorBy,
    DashboardHistoryPeriod,
    DashboardLiquidityFilter,
    DashboardMetric,
    DashboardView,
    InvestmentArchiveUpdate,
    InvestmentCreate,
    InvestmentUpdate,
    ProductType,
    RemunerationMode,
)
from app.valuation import (
    ValuationUnavailableError,
    calculate_gross_value,
    calculate_net_value,
    calculate_renewed_cycle_values,
    is_redeemable,
)


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    initialize_database()
    yield


app = FastAPI(
    title="Investment Tracker API",
    version="0.2.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["Content-Type"],
)
app.add_middleware(
    TrustedHostMiddleware,
    # TestClient defaults to Host: testserver.
    allowed_hosts=["localhost", "127.0.0.1", "testserver"],
)


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/backup")
def export_backup() -> dict[str, object]:
    with connect() as connection:
        investments = [
            row_to_dict(row)
            for row in connection.execute("SELECT * FROM investments ORDER BY id").fetchall()
        ]
        observations = [
            row_to_dict(row)
            for row in connection.execute("SELECT * FROM actual_observations ORDER BY id").fetchall()
        ]
        indicators = [
            row_to_dict(row)
            for row in connection.execute(
                "SELECT * FROM indicator_observations ORDER BY indicator_code, observation_date"
            ).fetchall()
        ]
    return {
        "version": 1,
        "exported_at": date.today().isoformat(),
        "investments": investments,
        "actual_observations": observations,
        "indicator_observations": indicators,
    }


@app.post("/api/backup")
def import_backup(payload: dict[str, Any]) -> dict[str, object]:
    if not isinstance(payload, dict) or "investments" not in payload:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Arquivo de backup inválido: formato não reconhecido.",
        )
    investments = payload.get("investments", [])
    observations = payload.get("actual_observations", [])
    indicators = payload.get("indicator_observations", [])
    if (
        not isinstance(investments, list)
        or not isinstance(observations, list)
        or not isinstance(indicators, list)
    ):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Arquivo de backup inválido: dados corrompidos.",
        )

    with connect() as connection:
        connection.execute("DELETE FROM actual_observations")
        connection.execute("DELETE FROM investments")
        connection.execute("DELETE FROM indicator_observations")

        for inv in investments:
            connection.execute(
                """
                INSERT INTO investments (
                    id, product_type, issuer, name, principal, application_date, maturity_date,
                    remuneration_mode, contract_rate, liquidity_mode, first_redemption_date,
                    settlement_days, liquidity_notes, is_archived, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    inv.get("id"),
                    inv.get("product_type"),
                    inv.get("issuer"),
                    inv.get("name"),
                    str(inv.get("principal")),
                    inv.get("application_date"),
                    inv.get("maturity_date"),
                    inv.get("remuneration_mode"),
                    str(inv.get("contract_rate")),
                    inv.get("liquidity_mode"),
                    inv.get("first_redemption_date"),
                    inv.get("settlement_days"),
                    inv.get("liquidity_notes", ""),
                    int(inv.get("is_archived", 0)),
                    inv.get("created_at") or date.today().isoformat(),
                ),
            )

        for obs in observations:
            connection.execute(
                """
                INSERT INTO actual_observations (
                    id, investment_id, observed_on, gross_value, net_value,
                    estimate_gross, estimate_net, estimate_status, estimate_message, notes, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    obs.get("id"),
                    obs.get("investment_id"),
                    obs.get("observed_on"),
                    str(obs.get("gross_value")) if obs.get("gross_value") is not None else None,
                    str(obs.get("net_value")) if obs.get("net_value") is not None else None,
                    str(obs.get("estimate_gross")) if obs.get("estimate_gross") is not None else None,
                    str(obs.get("estimate_net")) if obs.get("estimate_net") is not None else None,
                    obs.get("estimate_status", "not_calculated"),
                    obs.get("estimate_message"),
                    obs.get("notes", ""),
                    obs.get("created_at") or date.today().isoformat(),
                ),
            )

        for ind in indicators:
            connection.execute(
                """
                INSERT OR REPLACE INTO indicator_observations (
                    indicator_code, observation_date, value, retrieved_at
                ) VALUES (?, ?, ?, ?)
                """,
                (
                    ind.get("indicator_code"),
                    ind.get("observation_date"),
                    str(ind.get("value")),
                    ind.get("retrieved_at") or date.today().isoformat(),
                ),
            )

    return {
        "status": "ok",
        "imported_investments": len(investments),
        "imported_observations": len(observations),
    }


@app.get("/api/investments")
def list_investments(include_archived: bool = False) -> list[dict[str, object]]:
    query = "SELECT * FROM investments"
    if not include_archived:
        query += " WHERE is_archived = 0"
    query += " ORDER BY application_date DESC, id DESC"
    with connect() as connection:
        rows = connection.execute(query).fetchall()
    return [row_to_dict(row) for row in rows]


@app.post("/api/investments", status_code=status.HTTP_201_CREATED)
def create_investment(payload: InvestmentCreate) -> dict[str, object]:
    with connect() as connection:
        cursor = connection.execute(
            """
            INSERT INTO investments (
                product_type, issuer, name, principal, application_date, maturity_date,
                remuneration_mode, contract_rate, liquidity_mode, first_redemption_date,
                settlement_days, liquidity_notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            _investment_values(payload),
        )
        row = connection.execute(
            "SELECT * FROM investments WHERE id = ?", (cursor.lastrowid,)
        ).fetchone()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="O investimento foi salvo, mas não foi possível recuperá-lo.",
        )
    return row_to_dict(row)


@app.patch("/api/investments/{investment_id}")
def update_investment(
    investment_id: int, payload: InvestmentUpdate
) -> dict[str, object]:
    with connect() as connection:
        existing = connection.execute(
            "SELECT * FROM investments WHERE id = ?", (investment_id,)
        ).fetchone()
        if existing is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Investimento não encontrado.")
        if existing["is_archived"]:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Restaure o investimento antes de editá-lo.")
        existing_data = row_to_dict(existing)
        updates = payload.model_dump(exclude_unset=True)
        merged = {**existing_data, **updates}
        try:
            validated = InvestmentCreate(**merged)
        except Exception as exc:
            detail_msg = getattr(exc, "errors", None)
            if callable(detail_msg):
                errors = detail_msg()
                msg = errors[0]["msg"] if errors else str(exc)
            else:
                msg = str(exc)
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=msg)
        connection.execute(
            """
            UPDATE investments SET
                product_type = ?, issuer = ?, name = ?, principal = ?,
                application_date = ?, maturity_date = ?, remuneration_mode = ?,
                contract_rate = ?, liquidity_mode = ?, first_redemption_date = ?,
                settlement_days = ?, liquidity_notes = ?
            WHERE id = ?
            """,
            (*_investment_values(validated), investment_id),
        )
        row = connection.execute(
            "SELECT * FROM investments WHERE id = ?", (investment_id,)
        ).fetchone()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="O investimento foi atualizado, mas não foi possível recuperá-lo.",
        )
    return row_to_dict(row)


@app.patch("/api/investments/{investment_id}/archive")
def set_investment_archived(
    investment_id: int, payload: InvestmentArchiveUpdate
) -> dict[str, object]:
    with connect() as connection:
        cursor = connection.execute(
            "UPDATE investments SET is_archived = ? WHERE id = ?",
            (int(payload.archived), investment_id),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Investimento não encontrado.")
        row = connection.execute(
            "SELECT * FROM investments WHERE id = ?", (investment_id,)
        ).fetchone()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="O status foi atualizado, mas não foi possível recuperar o investimento.",
        )
    return row_to_dict(row)


@app.delete("/api/investments/{investment_id}", status_code=status.HTTP_204_NO_CONTENT)
def permanently_delete_investment(investment_id: int) -> None:
    with connect() as connection:
        cursor = connection.execute(
            "DELETE FROM investments WHERE id = ? AND is_archived = 1",
            (investment_id,),
        )
        if cursor.rowcount == 0:
            exists = connection.execute(
                "SELECT id FROM investments WHERE id = ?", (investment_id,)
            ).fetchone()
            if exists is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Investimento não encontrado.")
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Arquive o investimento antes de excluí-lo definitivamente.",
            )


@app.get("/api/investments/{investment_id}/observations")
def list_observations(investment_id: int) -> list[dict[str, object]]:
    with connect() as connection:
        investment = connection.execute(
            "SELECT id FROM investments WHERE id = ?", (investment_id,)
        ).fetchone()
        if investment is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Investimento não encontrado.")
        rows = connection.execute(
            """
            SELECT * FROM actual_observations
            WHERE investment_id = ?
            ORDER BY observed_on DESC, id DESC
            """,
            (investment_id,),
        ).fetchall()
    return [row_to_dict(row) for row in rows]


@app.post(
    "/api/investments/{investment_id}/observations",
    status_code=status.HTTP_201_CREATED,
)
def create_observation(
    investment_id: int, payload: ActualObservationCreate
) -> dict[str, object]:
    with connect() as connection:
        investment_row = connection.execute(
            "SELECT * FROM investments WHERE id = ? AND is_archived = 0",
            (investment_id,),
        ).fetchone()
    if investment_row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Investimento não encontrado.")

    investment = row_to_dict(investment_row)
    if payload.observed_on < date.fromisoformat(investment["application_date"]):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="A data observada não pode anteceder a data de aplicação.",
        )
    estimated_gross: Decimal | None = None
    estimated_net: Decimal | None = None
    estimate_status = "calculated"
    estimate_message: str | None = None
    try:
        cdi, ipca = _load_required_indicators([investment], payload.observed_on)
        estimated_gross, _ = calculate_gross_value(
            investment, payload.observed_on, payload.observed_on, cdi, ipca
        )
        if is_redeemable(investment, payload.observed_on):
            estimated_net = calculate_net_value(
                investment, estimated_gross, payload.observed_on
            )["net_value"]
    except (IndicatorUnavailableError, ValuationUnavailableError) as error:
        estimate_status = "unavailable"
        estimate_message = str(error)

    with connect() as connection:
        cursor = connection.execute(
            """
            INSERT INTO actual_observations (
                investment_id, observed_on, gross_value, net_value,
                estimate_gross, estimate_net, estimate_status, estimate_message, notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                investment_id,
                payload.observed_on.isoformat(),
                str(payload.gross_value) if payload.gross_value is not None else None,
                str(payload.net_value) if payload.net_value is not None else None,
                str(estimated_gross) if estimated_gross is not None else None,
                str(estimated_net) if estimated_net is not None else None,
                estimate_status,
                estimate_message,
                payload.notes,
            ),
        )
        row = connection.execute(
            "SELECT * FROM actual_observations WHERE id = ?", (cursor.lastrowid,)
        ).fetchone()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="O valor foi salvo, mas não foi possível recuperá-lo.",
        )
    return row_to_dict(row)


@app.get("/api/dashboard")
def dashboard(
    period: Literal["month", "year", "custom"] = "month",
    target_date: date | None = None,
    chart_investment_id: int | None = None,
    view: DashboardView | None = None,
    product_type: list[ProductType] | None = Query(default=None),
    remuneration_mode: list[RemunerationMode] | None = Query(default=None),
    issuer: list[str] | None = Query(default=None),
    investment_ids: list[int] | None = Query(default=None),
    liquidity_status: DashboardLiquidityFilter = "all",
    history_period: DashboardHistoryPeriod = "all",
    history_start: date | None = None,
    history_end: date | None = None,
    metric: DashboardMetric = "value",
    basis: DashboardBasis = "gross",
    color_by: DashboardColorBy = "product_type",
    include_renewal_scenario: bool = False,
    include_contribution_simulation: bool = False,
    simulation_monthly_amount: Decimal | None = Query(
        default=None, gt=0, max_digits=16, decimal_places=2
    ),
    simulation_day: int | None = Query(default=None, ge=1, le=31),
    simulation_start_date: date | None = None,
    simulation_end_date: date | None = None,
    simulation_product_type: ProductType = "CDB",
    simulation_remuneration_mode: RemunerationMode = "cdi_percent",
    simulation_contract_rate: Decimal = Query(
        default=Decimal("100"), ge=0, max_digits=10, decimal_places=6
    ),
) -> dict[str, object]:
    explicit_view = view is not None
    view = view or "single"
    as_of = date.today()
    forecast_date = _get_forecast_date(period, target_date, as_of)
    contribution_dates: list[date] | None = None
    contribution_end_date: date | None = None
    if include_contribution_simulation:
        if view != "portfolio":
            raise HTTPException(
                status_code=422,
                detail="A simulação de aportes está disponível somente na visão de carteira.",
            )
        if simulation_monthly_amount is None or simulation_day is None or simulation_start_date is None:
            raise HTTPException(
                status_code=422,
                detail="Informe valor mensal, dia do mês e data de início para simular aportes.",
            )
        contribution_end_date = simulation_end_date or forecast_date
        if simulation_start_date > contribution_end_date:
            raise HTTPException(
                status_code=422,
                detail="A data final da simulação deve ser igual ou posterior à data de início.",
            )
        if (
            contribution_end_date < as_of
            or contribution_end_date > as_of + timedelta(days=365 * 5)
        ):
            raise HTTPException(
                status_code=422,
                detail="A data final da simulação deve estar entre hoje e cinco anos a partir de hoje.",
            )
        contribution_dates = _monthly_contribution_dates(
            simulation_start_date,
            contribution_end_date,
            simulation_day,
        )
        if len(contribution_dates) > 60:
            raise HTTPException(
                status_code=422,
                detail="A simulação aceita no máximo 60 aportes mensais.",
            )
    history_start_date, history_end_date = _get_history_range(
        history_period,
        history_start,
        history_end,
        as_of,
    )
    with connect() as connection:
        rows = connection.execute(
            "SELECT * FROM investments WHERE is_archived = 0 ORDER BY id"
        ).fetchall()
        observations = connection.execute(
            """
            SELECT actual_observations.*, investments.product_type
            FROM actual_observations
            JOIN investments ON investments.id = actual_observations.investment_id
            WHERE investments.is_archived = 0
            ORDER BY actual_observations.observed_on, actual_observations.id
            """
        ).fetchall()

    investments = [row_to_dict(row) for row in rows]
    indicator_investments: list[dict[str, object]] = investments
    if contribution_dates and simulation_start_date is not None:
        indicator_investments = [
            *investments,
            {
                "application_date": min(simulation_start_date, as_of).isoformat(),
                "remuneration_mode": simulation_remuneration_mode,
            },
        ]
    cdi_series, ipca_series, indicator_errors = _load_dashboard_indicators(
        indicator_investments, as_of
    )
    actual_by_investment: dict[int, list[dict[str, object]]] = {}
    for row in observations:
        actual_by_investment.setdefault(row["investment_id"], []).append(
            row_to_dict(row)
        )

    results: list[dict[str, object]] = []
    for investment in investments:
        investment_id = investment["id"]
        row_result: dict[str, object] = {
            "investment": investment,
            "observations": actual_by_investment.get(investment_id, []),
            "current_gross": None,
            "current_net": None,
            "current_earnings": None,
            "forecast_gross": None,
            "forecast_net": None,
            "forecast_earnings": None,
            "status": "ok",
            "message": None,
            "assumptions": [],
        }
        try:
            current_gross, current_assumptions = calculate_gross_value(
                investment, as_of, as_of, cdi_series, ipca_series
            )
            future_gross, forecast_assumptions = calculate_gross_value(
                investment, forecast_date, as_of, cdi_series, ipca_series
            )
            current_net_date = min(
                as_of, date.fromisoformat(str(investment["maturity_date"]))
            )
            forecast_net_date = min(
                forecast_date, date.fromisoformat(str(investment["maturity_date"]))
            )
            current_net = (
                calculate_net_value(investment, current_gross, current_net_date)["net_value"]
                if is_redeemable(investment, as_of)
                else None
            )
            forecast_net = (
                calculate_net_value(investment, future_gross, forecast_net_date)["net_value"]
                if is_redeemable(investment, forecast_date)
                else None
            )
            row_result.update(
                {
                    "current_gross": str(current_gross),
                    "current_net": str(current_net) if current_net is not None else None,
                    "current_earnings": str(current_gross - Decimal(investment["principal"])),
                    "forecast_gross": str(future_gross),
                    "forecast_net": str(forecast_net) if forecast_net is not None else None,
                    "forecast_earnings": str(future_gross - current_gross),
                    "assumptions": list(dict.fromkeys(current_assumptions + forecast_assumptions)),
                }
            )
        except (IndicatorUnavailableError, ValuationUnavailableError) as error:
            row_result.update({"status": "unavailable", "message": str(error)})
        results.append(row_result)

    filtered_results = [
        item
        for item in results
        if _matches_dashboard_filters(
            item["investment"],
            as_of,
            product_type,
            remuneration_mode,
            issuer,
            investment_ids,
            liquidity_status,
        )
    ]
    chart_id = chart_investment_id if view == "single" else None
    if view == "single" and chart_id is not None and not any(
        item["investment"]["id"] == chart_id  # type: ignore[index]
        for item in filtered_results
    ):
        chart_id = None
    if chart_id is None and view == "single" and filtered_results:
        chart_id = filtered_results[0]["investment"]["id"]  # type: ignore[index]
    chart_results = filtered_results
    summary_results = filtered_results
    if view == "single" and chart_id is not None and (
        chart_investment_id is not None or explicit_view
    ):
        chart_results = [
            item
            for item in filtered_results
            if item["investment"]["id"] == chart_id  # type: ignore[index]
        ]
        summary_results = chart_results

    chart_data = _build_chart_data(
        chart_id,
        chart_results,
        as_of,
        forecast_date,
        cdi_series,
        ipca_series,
        view,
        metric,
        basis,
        color_by,
        history_start_date,
        history_end_date,
        include_renewal_scenario,
    )
    if include_contribution_simulation:
        if (
            chart_data is not None
            and contribution_dates is not None
            and contribution_end_date is not None
            and simulation_monthly_amount is not None
            and simulation_start_date is not None
            and simulation_day is not None
        ):
            try:
                contribution_series, contribution_summary = (
                    _build_monthly_contribution_simulation(
                        filtered_results,
                        contribution_dates,
                        simulation_monthly_amount,
                        simulation_product_type,
                        simulation_remuneration_mode,
                        simulation_contract_rate,
                        as_of,
                        forecast_date,
                        contribution_end_date,
                        cdi_series,
                        ipca_series,
                        metric,
                        basis,
                    )
                )
                chart_data["series"].append(contribution_series)  # type: ignore[union-attr]
            except (IndicatorUnavailableError, ValuationUnavailableError) as error:
                contribution_summary = {
                    "status": "unavailable",
                    "message": str(error),
                }
            chart_data["contribution_simulation"] = contribution_summary
    summary = _build_dashboard_summary(
        summary_results,
        as_of,
        forecast_date,
        include_not_started_as_zero=view != "single",
        metric=metric,
        basis=basis,
    )
    if view == "portfolio":
        summary.update(
            _build_portfolio_component_summary(
                summary_results,
                as_of,
                forecast_date,
            )
        )
    next_maturity = min(
        (
            date.fromisoformat(str(item["investment"]["maturity_date"]))  # type: ignore[index]
            for item in summary_results
            if date.fromisoformat(str(item["investment"]["maturity_date"])) > as_of  # type: ignore[index]
        ),
        default=None,
    )
    return {
        **summary,
        "valuation_as_of": as_of.isoformat(),
        "next_maturity": (
            {
                "investment_id": next(
                    item["investment"]["id"]  # type: ignore[index]
                    for item in summary_results
                    if date.fromisoformat(str(item["investment"]["maturity_date"])) == next_maturity  # type: ignore[index]
                ),
                "maturity_date": next_maturity.isoformat(),
                "days_remaining": (next_maturity - as_of).days,
            }
            if next_maturity is not None
            else None
        ),
        "forecast_date": forecast_date.isoformat(),
        "period": period,
        "investments": results,
        "chart": chart_data,
        "filters": {
            "view": view,
            "product_type": product_type or [],
            "remuneration_mode": remuneration_mode or [],
            "issuer": issuer or [],
            "investment_ids": investment_ids or [],
            "liquidity_status": liquidity_status,
            "history_period": history_period,
            "history_start": history_start_date.isoformat() if history_start_date else None,
            "history_end": history_end_date.isoformat() if history_end_date else None,
            "metric": metric,
            "basis": basis,
            "color_by": color_by,
        },
        "indicator_status": {
            "cdi": {**_indicator_status(cdi_series, "12"), "error": indicator_errors.get("12")},
            "ipca": {**_indicator_status(ipca_series, "433"), "error": indicator_errors.get("433")},
        },
        "projection_note": (
            "Estimativa indicativa, não é cotação da corretora nem garantia. "
            "CDI futuro usa a última taxa publicada; IPCA futuro usa a média dos últimos 12 índices mensais publicados. "
            "A contagem de dias úteis considera segunda a sexta-feira e não desconta feriados."
        ),
    }


def _investment_values(payload: InvestmentCreate | InvestmentUpdate) -> tuple[object, ...]:
    return (
        payload.product_type,
        payload.issuer,
        payload.name,
        str(payload.principal),
        payload.application_date.isoformat(),
        payload.maturity_date.isoformat(),
        payload.remuneration_mode,
        str(payload.contract_rate),
        payload.liquidity_mode,
        payload.first_redemption_date.isoformat()
        if payload.first_redemption_date
        else None,
        payload.settlement_days,
        payload.liquidity_notes,
    )


def _get_forecast_date(
    period: Literal["month", "year", "custom"],
    target_date: date | None,
    as_of: date,
) -> date:
    if period == "month":
        return date(as_of.year, as_of.month, monthrange(as_of.year, as_of.month)[1])
    if period == "year":
        return date(as_of.year, 12, 31)
    if target_date is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Informe target_date quando period=custom.",
        )
    if target_date < as_of:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="A data de projeção personalizada não pode ser anterior a hoje.",
        )
    if target_date > as_of + timedelta(days=365 * 5):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="A projeção personalizada está limitada a cinco anos.",
        )
    return target_date


def _get_history_range(
    period: DashboardHistoryPeriod,
    start: date | None,
    end: date | None,
    as_of: date,
) -> tuple[date | None, date | None]:
    if period == "all":
        return None, None
    if period == "custom":
        if start is None or end is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Informe history_start e history_end para o período personalizado.",
            )
        if start > end:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="O início do histórico não pode ser posterior ao fim.",
            )
        if end > as_of:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="O fim do histórico não pode ser posterior a hoje.",
            )
        return start, end

    months = {"1m": 1, "3m": 3, "6m": 6, "1y": 12}[period]
    month_index = as_of.year * 12 + as_of.month - 1 - months
    year, month = divmod(month_index, 12)
    month += 1
    start_day = min(as_of.day, monthrange(year, month)[1])
    return date(year, month, start_day), as_of


def _matches_dashboard_filters(
    investment: object,
    as_of: date,
    product_types: list[ProductType] | None,
    remuneration_modes: list[RemunerationMode] | None,
    issuers: list[str] | None,
    investment_ids: list[int] | None,
    liquidity_status: DashboardLiquidityFilter,
) -> bool:
    record = investment
    if product_types and record["product_type"] not in product_types:  # type: ignore[index]
        return False
    if remuneration_modes and record["remuneration_mode"] not in remuneration_modes:  # type: ignore[index]
        return False
    if issuers and str(record["issuer"]).casefold() not in {  # type: ignore[index]
        value.casefold() for value in issuers
    }:
        return False
    if investment_ids and record["id"] not in investment_ids:  # type: ignore[index]
        return False
    redeemable = is_redeemable(record, as_of)  # type: ignore[arg-type]
    if liquidity_status == "redeemable" and not redeemable:
        return False
    if liquidity_status == "blocked" and redeemable:
        return False
    return True


def _build_maturity_events(
    results: list[dict[str, object]],
    as_of: date,
    forecast_date: date,
    cdi_series: IndicatorSeries | None,
    ipca_series: IndicatorSeries | None,
) -> list[dict[str, object]]:
    events = []
    for result in results:
        investment = result["investment"]
        maturity_date = date.fromisoformat(str(investment["maturity_date"]))  # type: ignore[index]
        if maturity_date > forecast_date:
            continue
        event: dict[str, object] = {
            "investment_id": investment["id"],  # type: ignore[index]
            "investment_label": investment["name"] or investment["issuer"],  # type: ignore[index]
            "maturity_date": maturity_date.isoformat(),
            "gross_value": None,
            "net_value": None,
            "status": "ok",
            "message": None,
            "value_source": "derived_maturity_estimate",
        }
        try:
            gross, _ = calculate_gross_value(
                investment, maturity_date, as_of, cdi_series, ipca_series  # type: ignore[arg-type]
            )
            net = calculate_net_value(investment, gross, maturity_date)["net_value"]  # type: ignore[arg-type]
            event.update(
                {
                    "gross_value": str(gross),
                    "net_value": str(net) if net is not None else None,
                }
            )
        except (IndicatorUnavailableError, ValuationUnavailableError) as error:
            event.update({"status": "unavailable", "message": str(error)})
        events.append(event)
    return events


def _build_dashboard_summary(
    results: list[dict[str, object]],
    as_of: date,
    forecast_date: date,
    include_not_started_as_zero: bool,
    metric: DashboardMetric,
    basis: DashboardBasis,
) -> dict[str, object]:
    gross_current = Decimal("0")
    gross_forecast = Decimal("0")
    net_current_available = Decimal("0")
    net_forecast_available = Decimal("0")
    current_principal = Decimal("0")
    forecast_principal = Decimal("0")
    current_net_principal = Decimal("0")
    forecast_net_principal = Decimal("0")
    current_gross_complete = True
    forecast_gross_complete = True
    current_net_available_complete = True
    forecast_net_available_complete = True
    current_net_blocked = 0
    forecast_net_blocked = 0
    current_net_unavailable = False
    forecast_net_unavailable = False

    for result in results:
        investment = result["investment"]
        principal = Decimal(str(investment["principal"]))  # type: ignore[index]
        application_date = date.fromisoformat(str(investment["application_date"]))  # type: ignore[index]
        maturity_date = date.fromisoformat(str(investment["maturity_date"]))  # type: ignore[index]
        started_today = application_date <= as_of
        started_at_forecast = application_date <= forecast_date
        current_value = (
            Decimal(str(result["current_gross"]))
            if result["current_gross"] is not None
            else None
        )
        forecast_value = (
            Decimal(str(result["forecast_gross"]))
            if result["forecast_gross"] is not None
            else None
        )
        if include_not_started_as_zero and not started_today:
            current_value = Decimal("0")
        elif current_value is None:
            current_gross_complete = False
        if include_not_started_as_zero and not started_at_forecast:
            forecast_value = Decimal("0")
        elif forecast_value is None:
            forecast_gross_complete = False

        if current_value is not None:
            gross_current += current_value
        if forecast_value is not None:
            gross_forecast += forecast_value
        if started_today or not include_not_started_as_zero:
            current_principal += principal
        if started_at_forecast or not include_not_started_as_zero:
            forecast_principal += principal

        if started_today:
            if not is_redeemable(investment, as_of):  # type: ignore[arg-type]
                current_net_blocked += 1
            elif result["current_net"] is None:
                current_net_unavailable = True
                current_net_available_complete = False
            else:
                current_net_value = Decimal(str(result["current_net"]))
                if as_of >= maturity_date and current_value is not None:
                    final_net = calculate_net_value(
                        investment, current_value, maturity_date  # type: ignore[arg-type]
                    )["net_value"]
                    if final_net is not None:
                        current_net_value = final_net
                net_current_available += current_net_value
                current_net_principal += principal
        if started_at_forecast:
            if not is_redeemable(investment, forecast_date):  # type: ignore[arg-type]
                forecast_net_blocked += 1
            elif result["forecast_net"] is None:
                forecast_net_unavailable = True
                forecast_net_available_complete = False
            else:
                forecast_net_value = Decimal(str(result["forecast_net"]))
                if forecast_date >= maturity_date and forecast_value is not None:
                    final_net = calculate_net_value(
                        investment, forecast_value, maturity_date  # type: ignore[arg-type]
                    )["net_value"]
                    if final_net is not None:
                        forecast_net_value = final_net
                net_forecast_available += forecast_net_value
                forecast_net_principal += principal

    current_net_total = (
        net_current_available
        if current_net_blocked == 0
        and not current_net_unavailable
        and current_net_available_complete
        and (current_net_principal > 0 or current_principal == 0)
        else None
    )
    forecast_net_total = (
        net_forecast_available
        if forecast_net_blocked == 0
        and not forecast_net_unavailable
        and forecast_net_available_complete
        and (forecast_net_principal > 0 or forecast_principal == 0)
        else None
    )
    if basis == "gross":
        current_metric = (
            _transform_metric(gross_current, current_principal, metric)
            if current_gross_complete
            else None
        )
        forecast_metric = (
            _transform_metric(gross_forecast, forecast_principal, metric)
            if forecast_gross_complete
            else None
        )
    else:
        current_metric = (
            _transform_metric(
                net_current_available,
                current_net_principal,
                metric,
            )
            if current_net_available_complete
            and (current_net_principal > 0 or current_principal == 0)
            else None
        )
        forecast_metric = (
            _transform_metric(
                net_forecast_available,
                forecast_net_principal,
                metric,
            )
            if forecast_net_available_complete
            and (forecast_net_principal > 0 or forecast_principal == 0)
            else None
        )
    return {
        "investment_count": len(results),
        "started_investment_count": sum(
            date.fromisoformat(str(item["investment"]["application_date"])) <= as_of  # type: ignore[index]
            for item in results
        ),
        "total_invested": _money(current_principal),
        "current_gross_estimate": _money(gross_current) if current_gross_complete else None,
        "current_net_estimate": _money(current_net_total) if current_net_total is not None else None,
        "current_net_available_estimate": (
            _money(net_current_available)
            if current_net_available_complete
            and (
                current_net_principal > 0
                or (current_net_blocked == 0 and current_principal == 0)
            )
            else None
        ),
        "current_net_blocked_count": current_net_blocked,
        "current_net_unavailable": current_net_unavailable,
        "current_earnings_estimate": (
            _money(gross_current - current_principal)
            if current_gross_complete
            else None
        ),
        "forecast_gross_estimate": _money(gross_forecast) if forecast_gross_complete else None,
        "forecast_net_estimate": _money(forecast_net_total) if forecast_net_total is not None else None,
        "forecast_net_available_estimate": (
            _money(net_forecast_available)
            if forecast_net_available_complete
            and (
                forecast_net_principal > 0
                or (forecast_net_blocked == 0 and forecast_principal == 0)
            )
            else None
        ),
        "forecast_net_blocked_count": forecast_net_blocked,
        "forecast_net_unavailable": forecast_net_unavailable,
        "forecast_earnings_estimate": (
            _money(gross_forecast - gross_current)
            if current_gross_complete and forecast_gross_complete
            else None
        ),
        "status": "ok" if current_gross_complete and forecast_gross_complete else "partial",
        "current_metric_estimate": current_metric,
        "forecast_metric_estimate": forecast_metric,
        "metric": metric,
        "basis": basis,
    }


def _build_portfolio_component_summary(
    results: list[dict[str, object]],
    as_of: date,
    forecast_date: date,
) -> dict[str, str | None]:
    totals: dict[str, dict[str, Decimal | bool]] = {}
    for prefix, reference_date, gross_key, net_key in (
        ("current", as_of, "current_gross", "current_net"),
        ("forecast", forecast_date, "forecast_gross", "forecast_net"),
    ):
        for component in ("invested", "cash"):
            totals[f"{prefix}_{component}"] = {
                "gross": Decimal("0"),
                "net": Decimal("0"),
                "gross_complete": True,
                "net_complete": True,
            }
        for result in results:
            investment = result["investment"]
            application_date = date.fromisoformat(str(investment["application_date"]))  # type: ignore[index]
            if reference_date < application_date:
                continue
            maturity_date = date.fromisoformat(str(investment["maturity_date"]))  # type: ignore[index]
            component = "cash" if reference_date >= maturity_date else "invested"
            bucket = totals[f"{prefix}_{component}"]
            gross = (
                Decimal(str(result[gross_key]))
                if result[gross_key] is not None
                else None
            )
            if gross is None:
                bucket["gross_complete"] = False
                bucket["net_complete"] = False
                continue
            bucket["gross"] += gross  # type: ignore[operator]

            if not is_redeemable(investment, reference_date):  # type: ignore[arg-type]
                continue
            if component == "cash":
                net = calculate_net_value(investment, gross, maturity_date)["net_value"]  # type: ignore[arg-type]
            elif result[net_key] is not None:
                net = Decimal(str(result[net_key]))
            else:
                net = None
            if net is None:
                bucket["net_complete"] = False
            else:
                bucket["net"] += net  # type: ignore[operator]

    summary: dict[str, str | None] = {}
    for prefix in ("current", "forecast"):
        for component in ("invested", "cash"):
            bucket = totals[f"{prefix}_{component}"]
            for basis in ("gross", "net"):
                complete = bool(bucket[f"{basis}_complete"])
                value = bucket[basis]
                summary[f"{prefix}_{component}_{basis}_estimate"] = (
                    _money(value) if complete and isinstance(value, Decimal) else None
                )
    return summary


def _transform_metric(
    value: Decimal,
    principal: Decimal,
    metric: DashboardMetric,
) -> str | None:
    if metric == "value":
        return _money(value)
    if principal == 0:
        return None
    if metric == "earnings":
        return _money(value - principal)
    if metric == "return_percent":
        return _percentage((value - principal) / principal * Decimal("100"))
    return _percentage(value / principal * Decimal("100"))


def _percentage(value: Decimal) -> str:
    return str(value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def _load_required_indicators(
    investments: list[dict[str, object]],
    as_of: date,
) -> tuple[IndicatorSeries | None, IndicatorSeries | None]:
    cdi_needed = any(item["remuneration_mode"] == "cdi_percent" for item in investments)
    ipca_needed = any(item["remuneration_mode"] == "ipca_plus" for item in investments)
    if not investments:
        return None, None
    earliest = min(date.fromisoformat(str(item["application_date"])) for item in investments)
    cdi_series = (
        load_series("12", earliest, as_of)
        if cdi_needed
        else None
    )
    ipca_series = (
        load_series("433", date(earliest.year, earliest.month, 1), as_of)
        if ipca_needed
        else None
    )
    return cdi_series, ipca_series


def _load_dashboard_indicators(
    investments: list[dict[str, object]],
    as_of: date,
) -> tuple[IndicatorSeries | None, IndicatorSeries | None, dict[str, str]]:
    cdi_needed = any(item["remuneration_mode"] == "cdi_percent" for item in investments)
    ipca_needed = any(item["remuneration_mode"] == "ipca_plus" for item in investments)
    if not investments:
        return None, None, {}
    earliest = min(date.fromisoformat(str(item["application_date"])) for item in investments)
    cdi_series = None
    ipca_series = None
    errors: dict[str, str] = {}
    if cdi_needed:
        try:
            cdi_series = load_series("12", earliest, as_of)
        except IndicatorUnavailableError as error:
            errors["12"] = str(error)
    if ipca_needed:
        try:
            ipca_series = load_series("433", date(earliest.year, earliest.month, 1), as_of)
        except IndicatorUnavailableError as error:
            errors["433"] = str(error)
    return cdi_series, ipca_series, errors


def _build_chart_data(
    chart_id: int | None,
    results: list[dict[str, object]],
    as_of: date,
    forecast_date: date,
    cdi_series: IndicatorSeries | None,
    ipca_series: IndicatorSeries | None,
    view: DashboardView,
    metric: DashboardMetric,
    basis: DashboardBasis,
    color_by: DashboardColorBy,
    history_start: date | None,
    history_end: date | None,
    include_renewal_scenario: bool,
) -> dict[str, object] | None:
    if view == "single":
        selected = next(
            (
                item
                for item in results
                if item["investment"]["id"] == chart_id  # type: ignore[index]
            ),
            None,
        )
        if selected is None:
            return None
        history, projection, series = _build_single_investment_chart(
            selected,
            as_of,
            forecast_date,
            cdi_series,
            ipca_series,
            metric,
            basis,
            color_by,
            history_start,
            history_end,
            honor_not_started_zero=False,
        )
        if include_renewal_scenario:
            series.extend(
                _build_renewal_scenario_series(
                    [selected],
                    as_of,
                    forecast_date,
                    cdi_series,
                    ipca_series,
                    metric,
                    basis,
                    view,
                )
            )
        investment = selected["investment"]
        return {
            "view": view,
            "metric": metric,
            "basis": basis,
            "investment_id": chart_id,
            "investment_label": investment["name"] or investment["issuer"],  # type: ignore[index]
            "history": history,
            "projection": projection,
            "series": series,
            "maturity_events": [],
        }

    if not results:
        return {
            "view": view,
            "metric": metric,
            "basis": basis,
            "investment_id": None,
            "investment_label": "Carteira",
            "history": [],
            "projection": [],
            "series": [],
            "maturity_events": [],
        }
    if view == "portfolio":
        maturity_events = _build_maturity_events(
            results,
            as_of,
            forecast_date,
            cdi_series,
            ipca_series,
        )
        series, history, projection = _build_portfolio_chart(
            results,
            as_of,
            forecast_date,
            cdi_series,
            ipca_series,
            metric,
            basis,
            history_start,
            history_end,
            maturity_events,
        )
        if include_renewal_scenario:
            series.extend(
                _build_renewal_scenario_series(
                    results,
                    as_of,
                    forecast_date,
                    cdi_series,
                    ipca_series,
                    metric,
                    basis,
                    view,
                )
            )
        return {
            "view": view,
            "metric": metric,
            "basis": basis,
            "investment_id": None,
            "investment_label": "Carteira",
            "history": history,
            "projection": projection,
            "series": series,
            "maturity_events": maturity_events,
        }

    series = []
    for result in results:
        investment = result["investment"]
        history, projection, investment_series = _build_single_investment_chart(
            result,
            as_of,
            forecast_date,
            cdi_series,
            ipca_series,
            metric,
            basis,
            color_by,
            history_start,
            history_end,
            honor_not_started_zero=True,
        )
        del history, projection
        series.extend(investment_series)
    if include_renewal_scenario:
        series.extend(
            _build_renewal_scenario_series(
                results,
                as_of,
                forecast_date,
                cdi_series,
                ipca_series,
                metric,
                basis,
                view,
            )
        )
    return {
        "view": view,
        "metric": metric,
        "basis": basis,
        "investment_id": None,
        "investment_label": "Por aplicação",
        "history": [],
        "projection": [],
        "series": series,
        "maturity_events": [],
    }


def _monthly_contribution_dates(
    start_date: date,
    end_date: date,
    day_of_month: int,
) -> list[date]:
    contribution_dates = [start_date]
    year = start_date.year + (start_date.month == 12)
    month = 1 if start_date.month == 12 else start_date.month + 1
    while True:
        contribution_date = date(
            year,
            month,
            min(day_of_month, monthrange(year, month)[1]),
        )
        if contribution_date > end_date:
            break
        contribution_dates.append(contribution_date)
        if month == 12:
            year += 1
            month = 1
        else:
            month += 1
    return contribution_dates


def _build_monthly_contribution_simulation(
    results: list[dict[str, object]],
    contribution_dates: list[date],
    monthly_amount: Decimal,
    product_type: ProductType,
    remuneration_mode: RemunerationMode,
    contract_rate: Decimal,
    as_of: date,
    forecast_date: date,
    simulation_end_date: date,
    cdi_series: IndicatorSeries | None,
    ipca_series: IndicatorSeries | None,
    metric: DashboardMetric,
    basis: DashboardBasis,
) -> tuple[dict[str, object], dict[str, object]]:
    projection_end = max(forecast_date, simulation_end_date)
    maturity_events = _build_maturity_events(
        results,
        as_of,
        projection_end,
        cdi_series,
        ipca_series,
    )
    realistic_points = _aggregate_projection_points(
        results,
        as_of,
        projection_end,
        cdi_series,
        ipca_series,
        metric,
        basis,
        maturity_events,  # type: ignore[arg-type]
        {simulation_end_date},
    )
    realistic_by_date = {
        str(point["date"]): point for point in realistic_points
    }
    chart_dates = [
        target_date
        for target_date in _projection_dates(as_of, projection_end)
        if target_date <= simulation_end_date
    ]
    chart_dates = sorted(set(chart_dates) | {simulation_end_date})
    points: list[dict[str, object]] = []

    for target_date in chart_dates:
        contributed = Decimal("0")
        gross_contributed_value = Decimal("0")
        net_contributed_value = Decimal("0")
        for contribution_date in contribution_dates:
            if contribution_date > target_date:
                continue
            virtual_investment = {
                "application_date": contribution_date.isoformat(),
                "maturity_date": simulation_end_date.isoformat(),
                "principal": str(monthly_amount),
                "product_type": product_type,
                "remuneration_mode": remuneration_mode,
                "contract_rate": str(contract_rate),
            }
            gross, _ = calculate_gross_value(
                virtual_investment,
                target_date,
                as_of,
                cdi_series,
                ipca_series,
            )
            net = calculate_net_value(
                virtual_investment,
                gross,
                target_date,
            )["net_value"]
            contributed += monthly_amount
            gross_contributed_value += gross
            net_contributed_value += Decimal(str(net))

        realistic_point = realistic_by_date[target_date.isoformat()]
        realistic_gross = (
            Decimal(str(realistic_point["gross_value"]))
            if realistic_point["gross_value"] is not None
            else None
        )
        realistic_net = (
            Decimal(str(realistic_point["net_value"]))
            if realistic_point["net_value"] is not None
            else None
        )
        combined_gross = (
            realistic_gross + gross_contributed_value
            if realistic_gross is not None
            else None
        )
        combined_net = (
            realistic_net + net_contributed_value
            if realistic_net is not None
            else None
        )
        realistic_principal = sum(
            (
                Decimal(str(result["investment"]["principal"]))  # type: ignore[index]
                for result in results
                if date.fromisoformat(
                    str(result["investment"]["application_date"])  # type: ignore[index]
                ) <= target_date
            ),
            Decimal("0"),
        )
        point = _chart_point(
            target_date.isoformat(),
            combined_gross,
            combined_net,
            realistic_principal + contributed,
            metric,
            basis,
            coverage_count=int(realistic_point["coverage_count"]) + 1,
            total_count=int(realistic_point["total_count"]) + 1,
            blocked_count=int(realistic_point["blocked_count"]),
            post_maturity_count=int(realistic_point["post_maturity_count"]),
            not_started_count=int(realistic_point["not_started_count"]),
            liquidity_status="available",
            status=str(realistic_point["status"]),
        )
        point.update(
            {
                "realistic_gross_value": _money(realistic_gross)
                if realistic_gross is not None
                else None,
                "realistic_net_value": _money(realistic_net)
                if realistic_net is not None
                else None,
                "realistic_liquidity_status": realistic_point["liquidity_status"],
                "contributed_total": _money(contributed),
                "contributions_gross_value": _money(gross_contributed_value),
                "contributions_net_value": _money(net_contributed_value),
                "contributions_gross_earnings": _money(
                    gross_contributed_value - contributed
                ),
                "contributions_net_earnings": _money(
                    net_contributed_value - contributed
                ),
            }
        )
        points.append(point)

    final_point = points[-1]
    summary = {
        "status": "ready",
        "assumption": "CDI futuro constante na última taxa publicada.",
        "end_date": simulation_end_date.isoformat(),
        "contribution_count": len(contribution_dates),
        "monthly_amount": _money(monthly_amount),
        "total_contributed": final_point["contributed_total"],
        "contributions_gross_value": final_point["contributions_gross_value"],
        "contributions_net_value": final_point["contributions_net_value"],
        "gross_earnings": final_point["contributions_gross_earnings"],
        "net_earnings": final_point["contributions_net_earnings"],
        "simulated_portfolio_gross_value": final_point["gross_value"],
        "simulated_portfolio_net_value": final_point["net_value"],
    }
    series = {
        "key": "hypothesis-monthly-contributions",
        "component": "total",
        "investment_id": None,
        "investment_label": "Carteira",
        "label": "Simulação: aportes mensais (hipótese)",
        "kind": "hypothesis",
        "color_group": "monthly_contribution_hypothesis",
        "points": points,
    }
    return series, summary


def _build_renewal_scenario_series(
    results: list[dict[str, object]],
    as_of: date,
    forecast_date: date,
    cdi_series: IndicatorSeries | None,
    ipca_series: IndicatorSeries | None,
    metric: DashboardMetric,
    basis: DashboardBasis,
    view: DashboardView,
) -> list[dict[str, object]]:
    dates = set(_projection_dates(as_of, forecast_date))
    for result in results:
        investment = result["investment"]
        maturity_date = date.fromisoformat(str(investment["maturity_date"]))  # type: ignore[index]
        if as_of <= maturity_date <= forecast_date:
            dates.add(maturity_date)

    output: list[dict[str, object]] = []
    groups = [results] if view == "portfolio" else [[result] for result in results]
    for selected_results in groups:
        result = selected_results[0]
        investment = result["investment"]
        investment_id = int(investment["id"])  # type: ignore[index]
        investment_label = str(investment["name"] or investment["issuer"])  # type: ignore[index]
        points = []
        for target_date in sorted(dates):
            gross_total = Decimal("0")
            net_total = Decimal("0")
            principal_total = Decimal("0")
            coverage_count = 0
            blocked_count = 0
            not_started_count = 0
            unavailable_count = 0

            for selected in selected_results:
                selected_investment = selected["investment"]
                application_date = date.fromisoformat(
                    str(selected_investment["application_date"])  # type: ignore[index]
                )
                principal = Decimal(str(selected_investment["principal"]))  # type: ignore[index]
                if target_date < application_date:
                    not_started_count += 1
                    if basis == "gross":
                        coverage_count += 1
                    continue
                principal_total += principal
                try:
                    if basis == "gross":
                        gross, _ = calculate_gross_value(
                            selected_investment,  # type: ignore[arg-type]
                            target_date,
                            as_of,
                            cdi_series,
                            ipca_series,
                            allow_post_maturity=True,
                        )
                        net = None
                    else:
                        gross, net = calculate_renewed_cycle_values(
                            selected_investment,  # type: ignore[arg-type]
                            target_date,
                            as_of,
                            cdi_series,
                            ipca_series,
                        )
                except (IndicatorUnavailableError, ValuationUnavailableError):
                    unavailable_count += 1
                    continue

                gross_total += gross
                if basis == "gross":
                    coverage_count += 1
                elif net is not None:
                    net_total += net
                    coverage_count += 1
                else:
                    blocked_count += 1

            complete = unavailable_count == 0
            selected_net = (
                net_total
                if basis == "net"
                and (
                    coverage_count > 0
                    or not_started_count == len(selected_results)
                )
                else None
            )
            selected_gross = gross_total if complete else None
            points.append(
                _chart_point(
                    target_date.isoformat(),
                    selected_gross,
                    selected_net,
                    principal_total,
                    metric,
                    basis,
                    coverage_count=coverage_count,
                    total_count=len(selected_results),
                    blocked_count=blocked_count,
                    post_maturity_count=sum(
                        target_date
                        > date.fromisoformat(str(item["investment"]["maturity_date"]))  # type: ignore[index]
                        for item in selected_results
                    ),
                    not_started_count=not_started_count,
                    liquidity_status=(
                        "partial"
                        if blocked_count and coverage_count > 0
                        else "blocked"
                        if blocked_count
                        else "not_started"
                        if not_started_count == len(selected_results)
                        else "available"
                    ),
                    status=(
                        "unavailable"
                        if unavailable_count
                        else "partial"
                        if blocked_count
                        else "ok"
                    ),
                )
            )

        output.append(
            {
                "key": (
                    "hypothesis-renewal-portfolio"
                    if view == "portfolio"
                    else f"hypothesis-renewal-{investment_id}"
                ),
                "component": "total",
                "investment_id": None if view == "portfolio" else investment_id,
                "investment_label": "Carteira" if view == "portfolio" else investment_label,
                "label": "Cenário: renovando ao vencer (hipótese)",
                "kind": "hypothesis",
                "color_group": "renewal_hypothesis",
                "points": points,
            }
        )
    return output


def _build_single_investment_chart(
    result: dict[str, object],
    as_of: date,
    forecast_date: date,
    cdi_series: IndicatorSeries | None,
    ipca_series: IndicatorSeries | None,
    metric: DashboardMetric,
    basis: DashboardBasis,
    color_by: DashboardColorBy,
    history_start: date | None,
    history_end: date | None,
    honor_not_started_zero: bool,
) -> tuple[list[dict[str, object]], list[dict[str, object]], list[dict[str, object]]]:
    investment = result["investment"]
    investment_id = investment["id"]  # type: ignore[index]
    label = investment["name"] or investment["issuer"]  # type: ignore[index]
    color_group = investment[color_by]  # type: ignore[index]
    history: list[dict[str, object]] = []
    history_by_kind: dict[str, list[dict[str, object]]] = {
        "observed": [],
        "estimate": [],
    }
    for row in result["observations"]:  # type: ignore[union-attr]
        observed_on = date.fromisoformat(str(row["observed_on"]))
        if history_start is not None and observed_on < history_start:
            continue
        if history_end is not None and observed_on > history_end:
            continue
        redeemable = is_redeemable(investment, observed_on)  # type: ignore[arg-type]
        actual_gross = _decimal_or_none(row["gross_value"])
        estimate_gross = _decimal_or_none(row["estimate_gross"])
        actual_net = _decimal_or_none(row["net_value"]) if redeemable else None
        estimate_net = _decimal_or_none(row["estimate_net"]) if redeemable else None
        history.append(
            {
                "date": str(row["observed_on"]),
                "actual_gross": row["gross_value"],
                "estimated_gross": row["estimate_gross"],
                "actual_net": row["net_value"] if redeemable else None,
                "estimated_net": row["estimate_net"] if redeemable else None,
            }
        )
        history_by_kind["observed"].append(
            _chart_point(
                str(row["observed_on"]),
                actual_gross,
                actual_net,
                Decimal(str(investment["principal"])),  # type: ignore[index]
                metric,
                basis,
                coverage_count=int(actual_gross is not None if basis == "gross" else actual_net is not None),
                total_count=1,
                blocked_count=int(not redeemable),
                maturity_status=(
                    "after_maturity"
                    if observed_on > date.fromisoformat(str(investment["maturity_date"]))  # type: ignore[index]
                    else None
                ),
            )
        )
        history_by_kind["estimate"].append(
            _chart_point(
                str(row["observed_on"]),
                estimate_gross,
                estimate_net,
                Decimal(str(investment["principal"])),  # type: ignore[index]
                metric,
                basis,
                coverage_count=int(estimate_gross is not None if basis == "gross" else estimate_net is not None),
                total_count=1,
                blocked_count=int(not redeemable),
                maturity_status=(
                    "after_maturity"
                    if observed_on > date.fromisoformat(str(investment["maturity_date"]))  # type: ignore[index]
                    else None
                ),
            )
        )

    projection_legacy: list[dict[str, object]] = []
    projection_values = _investment_projection_points(
        result,
        as_of,
        forecast_date,
        cdi_series,
        ipca_series,
        honor_not_started_zero=honor_not_started_zero,
    )
    for point in projection_values:
        if point["date"] == as_of.isoformat():
            continue
        projection_legacy.append(
            {
                "date": point["date"],
                "estimated_gross": point["gross_value"],
                "estimated_net": point["net_value"],
            }
        )
    projection_series = [
        _chart_point(
            str(point["date"]),
            _decimal_or_none(point["gross_value"]),
            _decimal_or_none(point["net_value"]),
            Decimal(str(point.get("principal", investment["principal"]))),  # type: ignore[index]
            metric,
            basis,
            coverage_count=int(point["gross_value"] is not None if basis == "gross" else point["net_value"] is not None),
            total_count=1,
            blocked_count=int(point["liquidity_status"] == "blocked"),
            liquidity_status=str(point["liquidity_status"]),
            maturity_status=point.get("maturity_status"),
        )
        for point in projection_values
    ]

    all_series = []
    for kind, label_suffix, points in (
        ("observed", "Valor bruto observado", history_by_kind["observed"]),
        ("estimate", "Estimativa salva na data observada", history_by_kind["estimate"]),
        ("projection", "Projeção futura", projection_series),
    ):
        all_series.append(
            {
                "key": f"{kind}-{investment_id}",
                "investment_id": investment_id,
                "investment_label": label,
                "label": f"{label} · {label_suffix}",
                "kind": kind,
                "color_group": color_group,
                "points": points,
            }
        )
    return history, projection_legacy, all_series


def _build_portfolio_chart(
    results: list[dict[str, object]],
    as_of: date,
    forecast_date: date,
    cdi_series: IndicatorSeries | None,
    ipca_series: IndicatorSeries | None,
    metric: DashboardMetric,
    basis: DashboardBasis,
    history_start: date | None,
    history_end: date | None,
    maturity_events: list[dict[str, object]],
) -> tuple[list[dict[str, object]], list[dict[str, object]], list[dict[str, object]]]:
    history_by_date: dict[str, dict[int, tuple[dict[str, object], dict[str, object]]]] = {}
    for result in results:
        investment = result["investment"]
        investment_id = investment["id"]  # type: ignore[index]
        latest_by_date: dict[str, dict[str, object]] = {}
        for row in result["observations"]:  # type: ignore[union-attr]
            observed_on = str(row["observed_on"])
            observed_date = date.fromisoformat(observed_on)
            if history_start is not None and observed_date < history_start:
                continue
            if history_end is not None and observed_date > history_end:
                continue
            if observed_on not in latest_by_date or int(row["id"]) > int(latest_by_date[observed_on]["id"]):
                latest_by_date[observed_on] = row
        for observed_on, row in latest_by_date.items():
            history_by_date.setdefault(observed_on, {})[investment_id] = (
                investment,
                row,
            )

    history: list[dict[str, object]] = []
    observation_dates = sorted(history_by_date)
    maturity_by_id = {
        int(event["investment_id"]): event for event in maturity_events
    }
    maturity_dates = {
        str(event["maturity_date"])
        for event in maturity_events
        if date.fromisoformat(str(event["maturity_date"])) <= as_of
        and (history_start is None or date.fromisoformat(str(event["maturity_date"])) >= history_start)
        and (history_end is None or date.fromisoformat(str(event["maturity_date"])) <= history_end)
    }
    estimate_dates = sorted(set(observation_dates) | maturity_dates)
    observed_points = [
        _aggregate_historical_component_point(
            observed_on,
            history_by_date[observed_on],
            results,
            maturity_by_id,
            "observed",
            "total",
            metric,
            basis,
        )
        for observed_on in observation_dates
    ]
    estimate_points = [
        _aggregate_historical_component_point(
            observed_on,
            history_by_date.get(observed_on, {}),
            results,
            maturity_by_id,
            "estimate",
            "total",
            metric,
            basis,
        )
        for observed_on in estimate_dates
    ]
    observed_component_points = {
        component: [
            _aggregate_historical_component_point(
                observed_on,
                history_by_date[observed_on],
                results,
                maturity_by_id,
                "observed",
                component,
                metric,
                basis,
            )
            for observed_on in observation_dates
        ]
        for component in ("invested", "cash")
    }
    estimate_component_points = {
        component: [
            _aggregate_historical_component_point(
                observed_on,
                history_by_date.get(observed_on, {}),
                results,
                maturity_by_id,
                "estimate",
                component,
                metric,
                basis,
            )
            for observed_on in estimate_dates
        ]
        for component in ("invested", "cash")
    }
    for observed_on in observation_dates:
        observed_point = _aggregate_observation_point(
            observed_on,
            history_by_date[observed_on],
            results,
            "gross_value",
            "net_value",
            metric,
            basis,
        )
        estimate_point = _aggregate_observation_point(
            observed_on,
            history_by_date[observed_on],
            results,
            "estimate_gross",
            "estimate_net",
            metric,
            basis,
        )
        history.append(
            {
                "date": observed_on,
                "actual_gross": observed_point["gross_value"],
                "estimated_gross": estimate_point["gross_value"],
                "actual_net": observed_point["net_value"],
                "estimated_net": estimate_point["net_value"],
                "actual_coverage": observed_point["coverage_count"],
                "estimated_coverage": estimate_point["coverage_count"],
            }
        )

    projection_points = _aggregate_projection_points(
        results,
        as_of,
        forecast_date,
        cdi_series,
        ipca_series,
        metric,
        basis,
        maturity_events,
    )
    projected_legacy = [
        {
            "date": point["date"],
            "estimated_gross": point["gross_value"],
            "estimated_net": point["net_value"],
        }
        for point in projection_points
        if point["date"] != as_of.isoformat()
    ]
    series = [
        {
            "key": "observed-portfolio",
            "component": "total",
            "investment_id": None,
            "investment_label": "Carteira",
            "label": "Patrimônio total",
            "kind": "observed",
            "color_group": "portfolio",
            "points": observed_points,
        },
        {
            "key": "estimate-portfolio",
            "component": "total",
            "investment_id": None,
            "investment_label": "Carteira",
            "label": "Patrimônio total",
            "kind": "estimate",
            "color_group": "portfolio",
            "points": estimate_points,
        },
        {
            "key": "projection-total-portfolio",
            "component": "total",
            "investment_id": None,
            "investment_label": "Carteira",
            "label": "Patrimônio total",
            "kind": "projection",
            "color_group": "portfolio",
            "points": [
                _chart_point(
                    str(point["date"]),
                    _decimal_or_none(point["gross_value"]),
                    _decimal_or_none(point["net_value"]),
                    Decimal(str(point["principal"])),
                    metric,
                    basis,
                    coverage_count=int(point["coverage_count"]),
                    total_count=len(results),
                    blocked_count=int(point["blocked_count"]),
                    post_maturity_count=int(point["post_maturity_count"]),
                    not_started_count=int(point["not_started_count"]),
                    liquidity_status=str(point["liquidity_status"]),
                    status=str(point["status"]),
                )
                for point in projection_points
            ],
        },
    ]
    for kind, component, label, points in (
        ("observed", "invested", "Investido", observed_component_points["invested"]),
        ("observed", "cash", "Caixa", observed_component_points["cash"]),
        ("estimate", "invested", "Investido", estimate_component_points["invested"]),
        ("estimate", "cash", "Caixa resgatado estimado", estimate_component_points["cash"]),
    ):
        series.append(
            {
                "key": f"{kind}-{component}-portfolio",
                "component": component,
                "investment_id": None,
                "investment_label": "Carteira",
                "label": label,
                "kind": kind,
                "color_group": "portfolio",
                "points": points,
            }
        )
    for component, label in (
        ("invested", "Investido"),
        ("cash", "Caixa resgatado estimado"),
    ):
        series.append(
            {
                "key": f"projection-{component}-portfolio",
                "component": component,
                "investment_id": None,
                "investment_label": "Carteira",
                "label": label,
                "kind": "projection",
                "color_group": "portfolio",
                "points": [
                    _chart_point(
                        str(point["date"]),
                        _decimal_or_none(point["components"][component]["gross_value"]),  # type: ignore[index]
                        _decimal_or_none(point["components"][component]["net_value"]),  # type: ignore[index]
                        Decimal(str(point["components"][component]["principal"])),  # type: ignore[index]
                        metric,
                        basis,
                        coverage_count=int(point["components"][component]["coverage_count"]),  # type: ignore[index]
                        total_count=int(point["components"][component]["total_count"]),  # type: ignore[index]
                        blocked_count=int(point["components"][component]["blocked_count"]),  # type: ignore[index]
                        post_maturity_count=int(point["components"][component]["post_maturity_count"]),  # type: ignore[index]
                        not_started_count=int(point["not_started_count"]),
                        liquidity_status=str(point["components"][component]["liquidity_status"]),  # type: ignore[index]
                        status=str(point["components"][component]["status"]),  # type: ignore[index]
                    )
                    for point in projection_points
                ],
            }
        )
    return series, history, projected_legacy


def _aggregate_observation_point(
    observed_on: str,
    entries: dict[int, tuple[dict[str, object], dict[str, object]]],
    results: list[dict[str, object]],
    gross_key: str,
    net_key: str,
    metric: DashboardMetric,
    basis: DashboardBasis,
) -> dict[str, object]:
    gross_values: list[tuple[Decimal, Decimal]] = []
    net_values: list[tuple[Decimal, Decimal]] = []
    blocked_count = 0
    post_maturity_count = 0
    observed_date = date.fromisoformat(observed_on)
    for investment, observation in entries.values():
        if date.fromisoformat(str(investment["application_date"])) > observed_date:
            continue
        principal = Decimal(str(investment["principal"]))
        gross = _decimal_or_none(observation[gross_key])
        net = _decimal_or_none(observation[net_key])
        redeemable = is_redeemable(investment, observed_date)
        if observed_date > date.fromisoformat(str(investment["maturity_date"])):
            post_maturity_count += 1
        if gross is not None:
            gross_values.append((gross, principal))
        if redeemable and net is not None:
            net_values.append((net, principal))
        elif not redeemable and date.fromisoformat(str(investment["application_date"])) <= observed_date:
            blocked_count += 1

    selected_values = net_values if basis == "net" else gross_values
    selected_total = sum((value for value, _ in selected_values), Decimal("0"))
    selected_principal = sum((principal for _, principal in selected_values), Decimal("0"))
    coverage_count = len(selected_values)
    all_gross = sum((value for value, _ in gross_values), Decimal("0"))
    all_net = sum((value for value, _ in net_values), Decimal("0"))
    total_count = sum(
        date.fromisoformat(str(result["investment"]["application_date"])) <= observed_date  # type: ignore[index]
        for result in results
    )
    not_started_count = len(results) - total_count
    return {
        **_chart_point(
            observed_on,
            all_gross if gross_values else None,
            all_net if net_values else None,
            selected_principal,
            metric,
            basis,
            coverage_count=coverage_count,
            total_count=total_count,
            blocked_count=blocked_count,
            status="partial" if coverage_count < total_count else "ok",
            selected_value=selected_total if selected_values else None,
        ),
        "missing_count": max(
            total_count
            - coverage_count
            - (blocked_count if basis == "net" else 0),
            0,
        ),
        "post_maturity_count": post_maturity_count,
        "not_started_count": not_started_count,
    }


def _aggregate_historical_component_point(
    point_date: str,
    entries: dict[int, tuple[dict[str, object], dict[str, object]]],
    results: list[dict[str, object]],
    maturity_events: dict[int, dict[str, object]],
    kind: Literal["observed", "estimate"],
    component: Literal["total", "invested", "cash"],
    metric: DashboardMetric,
    basis: DashboardBasis,
) -> dict[str, object]:
    reference_date = date.fromisoformat(point_date)
    gross_total = Decimal("0")
    net_total = Decimal("0")
    selected_principal = Decimal("0")
    coverage_count = 0
    gross_coverage = 0
    net_coverage = 0
    total_count = 0
    blocked_count = 0
    missing_count = 0
    post_maturity_count = 0
    saved_after_maturity_gross = Decimal("0")
    saved_after_maturity_net = Decimal("0")
    saved_after_maturity_count = 0

    for result in results:
        investment = result["investment"]
        application_date = date.fromisoformat(str(investment["application_date"]))  # type: ignore[index]
        maturity_date = date.fromisoformat(str(investment["maturity_date"]))  # type: ignore[index]
        if reference_date < application_date:
            continue
        is_cash = reference_date >= maturity_date
        if component == "invested" and is_cash:
            continue
        if component == "cash" and not is_cash:
            continue

        investment_id = int(investment["id"])  # type: ignore[index]
        principal = Decimal(str(investment["principal"]))  # type: ignore[index]
        total_count += 1
        if is_cash:
            post_maturity_count += 1
        observation = entries.get(investment_id, (investment, {}))[1]
        redeemable = is_redeemable(investment, reference_date)  # type: ignore[arg-type]

        if kind == "observed":
            gross = _decimal_or_none(observation.get("gross_value"))
            net = _decimal_or_none(observation.get("net_value")) if redeemable else None
        elif is_cash:
            event = maturity_events.get(investment_id)
            gross = (
                _decimal_or_none(event["gross_value"])
                if event is not None and event["status"] == "ok"
                else None
            )
            net = (
                _decimal_or_none(event["net_value"])
                if redeemable and event is not None and event["status"] == "ok"
                else None
            )
            if observation:
                saved_gross = _decimal_or_none(observation.get("estimate_gross"))
                saved_net = _decimal_or_none(observation.get("estimate_net"))
                if saved_gross is not None or saved_net is not None:
                    saved_after_maturity_count += 1
                    if saved_gross is not None:
                        saved_after_maturity_gross += saved_gross
                    if saved_net is not None:
                        saved_after_maturity_net += saved_net
        else:
            gross = _decimal_or_none(observation.get("estimate_gross"))
            net = (
                _decimal_or_none(observation.get("estimate_net"))
                if redeemable
                else None
            )

        if gross is not None:
            gross_total += gross
            gross_coverage += 1
        if net is not None:
            net_total += net
            net_coverage += 1
        if basis == "gross" and gross is not None:
            selected_principal += principal
        elif basis == "net" and net is not None:
            selected_principal += principal
        if not redeemable:
            blocked_count += 1
        if basis == "gross":
            if gross is not None:
                coverage_count += 1
            else:
                missing_count += 1
        elif redeemable and net is not None:
            coverage_count += 1
        elif redeemable:
            missing_count += 1

    selected_total = gross_total if basis == "gross" else net_total
    has_value = coverage_count > 0 or total_count == 0
    point = _chart_point(
        point_date,
        gross_total if gross_coverage > 0 or total_count == 0 else None,
        net_total if net_coverage > 0 or total_count == 0 else None,
        selected_principal,
        metric,
        basis,
        coverage_count=coverage_count,
        total_count=total_count,
        blocked_count=blocked_count,
        post_maturity_count=post_maturity_count,
        not_started_count=len(results) - sum(
            date.fromisoformat(str(item["investment"]["application_date"])) <= reference_date  # type: ignore[index]
            for item in results
        ),
        liquidity_status=(
            "blocked"
            if basis == "net" and blocked_count > 0 and coverage_count == 0 and missing_count == 0
            else "partial"
            if blocked_count or missing_count
            else "available"
        ),
        status="partial" if coverage_count < total_count else "ok",
        selected_value=selected_total if has_value else None,
    )
    point["missing_count"] = missing_count
    point["saved_after_maturity_estimate_gross"] = (
        _money(saved_after_maturity_gross) if saved_after_maturity_count else None
    )
    point["saved_after_maturity_estimate_net"] = (
        _money(saved_after_maturity_net) if saved_after_maturity_count else None
    )
    point["saved_after_maturity_estimate_count"] = saved_after_maturity_count
    return point


def _aggregate_projection_points(
    results: list[dict[str, object]],
    as_of: date,
    forecast_date: date,
    cdi_series: IndicatorSeries | None,
    ipca_series: IndicatorSeries | None,
    metric: DashboardMetric,
    basis: DashboardBasis,
    maturity_events: list[dict[str, object]],
    additional_dates: set[date] | None = None,
) -> list[dict[str, object]]:
    maturity_by_id = {
        int(event["investment_id"]): event for event in maturity_events
    }
    dates = set(_projection_dates(as_of, forecast_date))
    dates.update(
        date.fromisoformat(str(event["maturity_date"]))
        for event in maturity_events
        if as_of <= date.fromisoformat(str(event["maturity_date"])) <= forecast_date
    )
    dates.update(additional_dates or set())
    points = []
    for target_date in sorted(dates):
        buckets: dict[str, dict[str, Decimal | int]] = {
            component: {
                "gross": Decimal("0"),
                "net": Decimal("0"),
                "gross_principal": Decimal("0"),
                "net_principal": Decimal("0"),
                "count": 0,
                "gross_coverage": 0,
                "net_coverage": 0,
                "blocked": 0,
                "unavailable": 0,
            }
            for component in ("invested", "cash", "total")
        }
        not_started_count = 0
        post_maturity_count = 0
        for result in results:
            investment = result["investment"]
            principal = Decimal(str(investment["principal"]))  # type: ignore[index]
            application_date = date.fromisoformat(str(investment["application_date"]))  # type: ignore[index]
            maturity_date = date.fromisoformat(str(investment["maturity_date"]))  # type: ignore[index]
            if target_date < application_date:
                not_started_count += 1
                continue
            component = "cash" if target_date >= maturity_date else "invested"
            if target_date > maturity_date:
                post_maturity_count += 1
            for bucket_name in (component, "total"):
                bucket = buckets[bucket_name]
                bucket["count"] += 1

            if component == "cash":
                event = maturity_by_id.get(int(investment["id"]))  # type: ignore[index]
                gross = (
                    Decimal(str(event["gross_value"]))
                    if event is not None and event["gross_value"] is not None
                    else None
                )
                net = (
                    Decimal(str(event["net_value"]))
                    if event is not None and event["net_value"] is not None
                    else None
                )
                unavailable = event is None or event["status"] != "ok" or gross is None
            else:
                try:
                    gross, _ = calculate_gross_value(
                        investment, target_date, as_of, cdi_series, ipca_series  # type: ignore[arg-type]
                    )
                except (IndicatorUnavailableError, ValuationUnavailableError):
                    gross = None
                unavailable = gross is None
                net = None
                if gross is not None and is_redeemable(investment, target_date):  # type: ignore[arg-type]
                    net_value = calculate_net_value(investment, gross, target_date)["net_value"]  # type: ignore[arg-type]
                    net = Decimal(str(net_value)) if net_value is not None else None

            for bucket_name in (component, "total"):
                bucket = buckets[bucket_name]
                if unavailable:
                    bucket["unavailable"] += 1
                    continue
                if gross is not None:
                    bucket["gross"] += gross
                    bucket["gross_coverage"] += 1
                    bucket["gross_principal"] += principal
                if net is not None:
                    bucket["net"] += net
                    bucket["net_coverage"] += 1
                    bucket["net_principal"] += principal
                elif not is_redeemable(investment, target_date):  # type: ignore[arg-type]
                    bucket["blocked"] += 1

        component_points: dict[str, dict[str, object]] = {}
        for component, bucket in buckets.items():
            unavailable_count = int(bucket["unavailable"])
            blocked_count = int(bucket["blocked"])
            gross_complete = unavailable_count == 0
            net_complete = unavailable_count == 0
            gross_total = bucket["gross"]
            net_total = bucket["net"]
            principal_total = (
                bucket["gross_principal"]
                if basis == "gross"
                else bucket["net_principal"]
            )
            selected_total = net_total if basis == "net" else gross_total
            selected_coverage = (
                int(bucket["net_coverage"])
                if basis == "net"
                else int(bucket["gross_coverage"])
            )
            component_points[component] = {
                "gross_value": _money(gross_total) if gross_complete else None,
                "net_value": (
                    _money(net_total)
                    if net_complete and (int(bucket["net_coverage"]) > 0 or int(bucket["count"]) == 0)
                    else None
                ),
                "principal": str(principal_total),
                "coverage_count": selected_coverage,
                "total_count": int(bucket["count"]),
                "blocked_count": blocked_count,
                "post_maturity_count": (
                    int(bucket["count"]) if component == "cash" else 0
                ),
                "liquidity_status": (
                    "partial"
                    if blocked_count and selected_coverage > 0
                    else "blocked"
                    if blocked_count
                    else "available"
                ),
                "status": (
                    "unavailable"
                    if unavailable_count
                    else "partial"
                    if basis == "net" and blocked_count
                    else "ok"
                ),
                "value": (
                    _transform_metric(selected_total, principal_total, metric)
                    if (gross_complete if basis == "gross" else net_complete)
                    and (basis == "gross" or int(bucket["net_coverage"]) > 0 or int(bucket["count"]) == 0)
                    else None
                ),
                "missing_count": unavailable_count,
            }
        total_point = component_points["total"]
        total_point.update(
            {
                "post_maturity_count": post_maturity_count,
                "not_started_count": not_started_count,
                "total_count": len(results) - not_started_count,
                "liquidity_status": (
                    "not_started"
                    if not_started_count == len(results)
                    else "blocked"
                    if int(total_point["blocked_count"]) > 0
                    and int(total_point["coverage_count"]) == 0
                    else "partial"
                    if int(total_point["blocked_count"]) > 0
                    else "available"
                ),
            }
        )
        points.append(
            {
                "date": target_date.isoformat(),
                **total_point,
                "components": component_points,
                "not_started_count": not_started_count,
            }
        )
    return points


def _investment_projection_points(
    result: dict[str, object],
    as_of: date,
    forecast_date: date,
    cdi_series: IndicatorSeries | None,
    ipca_series: IndicatorSeries | None,
    honor_not_started_zero: bool,
) -> list[dict[str, object]]:
    investment = result["investment"]
    application_date = date.fromisoformat(str(investment["application_date"]))  # type: ignore[index]
    principal = Decimal(str(investment["principal"]))  # type: ignore[index]
    points = []
    for target_date in _projection_dates(as_of, forecast_date):
        if honor_not_started_zero and target_date < application_date:
            gross = Decimal("0")
            net = Decimal("0")
            point_principal = Decimal("0")
            liquidity_status = "not_started"
        elif target_date == as_of and result["current_gross"] is not None:
            gross = Decimal(str(result["current_gross"]))
            point_principal = principal
            net = (
                Decimal(str(result["current_net"]))
                if result["current_net"] is not None
                else None
            )
            liquidity_status = (
                "not_started"
                if target_date < application_date
                else "available"
                if is_redeemable(investment, target_date)  # type: ignore[arg-type]
                else "blocked"
            )
        else:
            try:
                gross, _ = calculate_gross_value(
                    investment, target_date, as_of, cdi_series, ipca_series  # type: ignore[arg-type]
                )
            except (IndicatorUnavailableError, ValuationUnavailableError):
                points.append(
                    {
                        "date": target_date.isoformat(),
                        "gross_value": None,
                        "net_value": None,
                        "liquidity_status": "unavailable",
                        "status": "unavailable",
                    }
                )
                continue
            point_principal = principal
            if is_redeemable(investment, target_date):  # type: ignore[arg-type]
                net_value = calculate_net_value(investment, gross, target_date)["net_value"]  # type: ignore[arg-type]
                net = Decimal(str(net_value)) if net_value is not None else None
                liquidity_status = "available"
            else:
                net = None
                liquidity_status = (
                    "not_started"
                    if target_date < application_date
                    else "blocked"
                )
        points.append(
            {
                "date": target_date.isoformat(),
                "gross_value": _money(gross),
                "net_value": _money(net) if net is not None else None,
                "liquidity_status": liquidity_status,
                "status": "ok",
                "principal": str(point_principal),
                "maturity_status": (
                    "after_maturity"
                    if target_date > date.fromisoformat(str(investment["maturity_date"]))  # type: ignore[index]
                    else None
                ),
            }
        )
    return points


def _projection_dates(as_of: date, forecast_date: date) -> list[date]:
    days = max((forecast_date - as_of).days, 0)
    if days == 0:
        return [as_of]
    step = max(days // 24, 1)
    dates = [as_of]
    current = as_of
    while current < forecast_date:
        current = min(current + timedelta(days=step), forecast_date)
        dates.append(current)
    return dates


def _chart_point(
    point_date: str,
    gross: Decimal | None,
    net: Decimal | None,
    principal: Decimal,
    metric: DashboardMetric,
    basis: DashboardBasis,
    coverage_count: int,
    total_count: int,
    blocked_count: int = 0,
    post_maturity_count: int = 0,
    not_started_count: int = 0,
    liquidity_status: str | None = None,
    status: str = "ok",
    selected_value: Decimal | None = None,
    maturity_status: object = None,
) -> dict[str, object]:
    selected_amount = gross if basis == "gross" else net
    if selected_value is not None:
        selected_amount = selected_value
    if selected_amount is not None:
        chart_value = _transform_metric(selected_amount, principal, metric)
    else:
        chart_value = None
    status_value = status
    if liquidity_status == "blocked" and basis == "net":
        status_value = "blocked"
    return {
        "date": point_date,
        "value": chart_value,
        "gross_value": _money(gross) if gross is not None else None,
        "net_value": _money(net) if net is not None else None,
        "coverage_count": coverage_count,
        "total_count": total_count,
        "blocked_count": blocked_count,
        "post_maturity_count": post_maturity_count,
        "not_started_count": not_started_count,
        "maturity_status": maturity_status or (
            "after_maturity" if post_maturity_count else None
        ),
        "liquidity_status": liquidity_status or (
            "available" if net is not None else "blocked" if blocked_count else "unknown"
        ),
        "status": status_value,
    }


def _decimal_or_none(value: object) -> Decimal | None:
    return Decimal(str(value)) if value is not None else None


INDICATOR_UNITS = {
    "12": "% ao dia",
    "433": "% ao mês",
}


def _indicator_status(
    series: IndicatorSeries | None,
    code: str,
) -> dict[str, object]:
    unit = INDICATOR_UNITS.get(series.code if series is not None else code)
    if series is None or not series.observations or series.latest_date is None:
        return {
            "available": False,
            "latest_date": None,
            "latest_value": None,
            "unit": unit,
            "stale": False if series is None else series.stale,
        }
    return {
        "available": True,
        "latest_date": series.latest_date.isoformat(),
        "latest_value": format(series.observations[series.latest_date], "f"),
        "unit": unit,
        "stale": series.stale,
    }


def _money(value: Decimal) -> str:
    return str(value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))
