from calendar import monthrange
from bisect import bisect_right
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP, localcontext
from typing import Any

from app.market_data import IndicatorSeries


IOF_PERCENT_BY_DAY = (
    96,
    93,
    90,
    86,
    83,
    80,
    76,
    73,
    70,
    66,
    63,
    60,
    56,
    53,
    50,
    46,
    43,
    40,
    36,
    33,
    30,
    26,
    23,
    20,
    16,
    13,
    10,
    6,
    3,
    0,
)


class ValuationUnavailableError(Exception):
    pass


def count_business_days(start: date, end: date) -> int:
    days = 0
    current = start + timedelta(days=1)
    while current <= end:
        if current.weekday() < 5:
            days += 1
        current += timedelta(days=1)
    return days


def calculate_gross_value(
    investment: dict[str, Any],
    target_date: date,
    as_of: date,
    cdi_series: IndicatorSeries | None = None,
    ipca_series: IndicatorSeries | None = None,
    allow_post_maturity: bool = False,
) -> tuple[Decimal, list[str]]:
    application_date = date.fromisoformat(investment["application_date"])
    maturity_date = date.fromisoformat(investment["maturity_date"])
    effective_date = (
        target_date
        if allow_post_maturity
        else min(target_date, maturity_date)
    )
    if effective_date < application_date:
        return Decimal(investment["principal"]), []

    principal = Decimal(investment["principal"])
    rate = Decimal(investment["contract_rate"])
    assumptions: list[str] = []
    business_days = count_business_days(application_date, effective_date)

    with localcontext() as context:
        context.prec = 28
        if investment["remuneration_mode"] == "fixed":
            annual_factor = Decimal("1") + rate / Decimal("100")
            gross = principal * (annual_factor ** (Decimal(business_days) / Decimal("252")))
            assumptions.append(
                "Taxa prefixada efetiva anual, dias úteis de segunda a sexta e base 252; feriados não são descontados."
            )
        elif investment["remuneration_mode"] == "cdi_percent":
            if cdi_series is None or not cdi_series.observations:
                raise ValuationUnavailableError("Não há dados CDI suficientes para calcular esta aplicação.")
            gross = _calculate_cdi(
                principal,
                rate,
                application_date,
                effective_date,
                as_of,
                cdi_series.observations,
            )
            assumptions.append(
                "CDI diário observado até a data de referência; para datas futuras, a última taxa disponível é mantida constante."
            )
            if cdi_series.stale:
                assumptions.append("A série CDI foi obtida do cache e pode estar desatualizada.")
        elif investment["remuneration_mode"] == "ipca_plus":
            if ipca_series is None or not ipca_series.observations:
                raise ValuationUnavailableError("Não há dados IPCA suficientes para calcular esta aplicação.")
            gross = _calculate_ipca_plus(
                principal,
                rate,
                application_date,
                effective_date,
                as_of,
                ipca_series.observations,
            )
            assumptions.append(
                "IPCA mensal acumulado por frações de mês e spread efetivo anual em base 252; IPCA futuro usa a média dos últimos 12 índices publicados."
            )
            if ipca_series.stale:
                assumptions.append("A série IPCA foi obtida do cache e pode estar desatualizada.")
        else:
            raise ValuationUnavailableError("Modalidade de remuneração desconhecida.")

    if target_date > maturity_date and not allow_post_maturity:
        assumptions.append(
            "Projeção limitada ao vencimento; não considera reinvestimento nem movimentação do valor após o vencimento."
        )
    return gross.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), assumptions


def calculate_renewed_cycle_values(
    investment: dict[str, Any],
    target_date: date,
    as_of: date,
    cdi_series: IndicatorSeries | None = None,
    ipca_series: IndicatorSeries | None = None,
) -> tuple[Decimal, Decimal | None]:
    application_date = date.fromisoformat(investment["application_date"])
    original_maturity = date.fromisoformat(investment["maturity_date"])
    if target_date < application_date:
        return Decimal("0.00"), Decimal("0.00")

    term_days = (original_maturity - application_date).days
    cycle_start = application_date
    cycle_principal = Decimal(investment["principal"])
    redemption_offset = (
        date.fromisoformat(investment["first_redemption_date"]) - application_date
        if investment.get("first_redemption_date") is not None
        else None
    )

    while True:
        cycle_end = cycle_start + timedelta(days=term_days)
        cycle_investment = {
            **investment,
            "principal": str(cycle_principal),
            "application_date": cycle_start.isoformat(),
            "maturity_date": cycle_end.isoformat(),
            "first_redemption_date": (
                (cycle_start + redemption_offset).isoformat()
                if redemption_offset is not None
                else None
            ),
        }
        valuation_date = min(target_date, cycle_end)
        gross, _ = calculate_gross_value(
            cycle_investment,
            valuation_date,
            as_of,
            cdi_series,
            ipca_series,
        )
        if target_date >= cycle_end:
            cycle_net = calculate_net_value(
                cycle_investment, gross, cycle_end
            )["net_value"]
            if target_date == cycle_end:
                return (
                    gross,
                    Decimal(str(cycle_net)) if cycle_net is not None else None,
                )
            cycle_principal = Decimal(str(cycle_net))
            cycle_start = cycle_end
            continue

        if not is_redeemable(cycle_investment, target_date):
            return gross, None
        net = calculate_net_value(
            cycle_investment, gross, target_date
        )["net_value"]
        return gross, Decimal(str(net)) if net is not None else None


def calculate_net_value(
    investment: dict[str, Any],
    gross_value: Decimal,
    target_date: date,
) -> dict[str, Decimal | None]:
    application_date = date.fromisoformat(investment["application_date"])
    days_held = max((target_date - application_date).days, 0)
    earnings = max(gross_value - Decimal(investment["principal"]), Decimal("0"))
    iof = Decimal("0")
    income_tax = Decimal("0")

    if investment["product_type"] == "CDB" and 1 <= days_held <= 30:
        iof_rate = Decimal(IOF_PERCENT_BY_DAY[days_held - 1]) / Decimal("100")
        iof = earnings * iof_rate

    if investment["product_type"] == "CDB":
        if days_held <= 180:
            income_tax_rate = Decimal("0.225")
        elif days_held <= 360:
            income_tax_rate = Decimal("0.20")
        elif days_held <= 720:
            income_tax_rate = Decimal("0.175")
        else:
            income_tax_rate = Decimal("0.15")
        income_tax = max(earnings - iof, Decimal("0")) * income_tax_rate

    net_value = gross_value - iof - income_tax
    return {
        "iof": iof.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
        "income_tax": income_tax.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
        "net_value": net_value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
    }


def is_redeemable(investment: dict[str, Any], target_date: date) -> bool:
    maturity_date = date.fromisoformat(investment["maturity_date"])
    if target_date >= maturity_date:
        return True
    liquidity_mode = investment["liquidity_mode"]
    if liquidity_mode == "daily":
        return target_date >= date.fromisoformat(investment["application_date"])
    if liquidity_mode == "after_date":
        first_date = investment.get("first_redemption_date")
        return first_date is not None and target_date >= date.fromisoformat(first_date)
    return False


def _calculate_cdi(
    principal: Decimal,
    contract_rate: Decimal,
    application_date: date,
    target_date: date,
    as_of: date,
    observations: dict[date, Decimal],
) -> Decimal:
    daily_rate_by_date = sorted(observations.items())
    if not daily_rate_by_date:
        raise ValuationUnavailableError("A série CDI não contém observações.")
    observation_dates = [observation_date for observation_date, _ in daily_rate_by_date]
    first_business_day = application_date + timedelta(days=1)
    while first_business_day.weekday() >= 5 and first_business_day <= target_date:
        first_business_day += timedelta(days=1)
    if (
        first_business_day <= min(target_date, as_of)
        and observation_dates[0] > first_business_day
    ):
        raise ValuationUnavailableError(
            "A série CDI não cobre o início do período da aplicação."
        )
    latest_rate = daily_rate_by_date[-1][1]
    factor = Decimal("1")
    current = application_date + timedelta(days=1)
    while current <= target_date:
        if current.weekday() < 5:
            rate_index = bisect_right(observation_dates, current) - 1
            if rate_index < 0 and current <= as_of:
                raise ValuationUnavailableError(
                    "A série CDI não cobre o início do período da aplicação."
                )
            daily_rate = (
                daily_rate_by_date[rate_index][1]
                if rate_index >= 0
                else latest_rate
            )
            if current > as_of:
                daily_rate = latest_rate
            daily_factor = Decimal("1") + daily_rate / Decimal("100")
            factor *= daily_factor ** (contract_rate / Decimal("100"))
        current += timedelta(days=1)
    return principal * factor


def _calculate_ipca_plus(
    principal: Decimal,
    annual_spread: Decimal,
    application_date: date,
    target_date: date,
    as_of: date,
    observations: dict[date, Decimal],
) -> Decimal:
    monthly_rates = sorted(observations.items())
    if not monthly_rates:
        raise ValuationUnavailableError("A série IPCA não contém observações.")
    published_rates = [
        (observation_date, value)
        for observation_date, value in monthly_rates
        if observation_date <= as_of
    ]
    if not published_rates:
        raise ValuationUnavailableError("Não há uma observação IPCA publicada na data solicitada.")

    recent_rates = [value for _, value in published_rates[-12:]]
    projected_monthly_rate = sum(recent_rates, Decimal("0")) / Decimal(len(recent_rates))
    rates_by_month = {(item_date.year, item_date.month): value for item_date, value in published_rates}
    inflation_factor = Decimal("1")
    current_month = date(application_date.year, application_date.month, 1)
    target_month = date(target_date.year, target_date.month, 1)
    while current_month <= target_month:
        month_start = current_month
        next_month = (
            date(current_month.year + 1, 1, 1)
            if current_month.month == 12
            else date(current_month.year, current_month.month + 1, 1)
        )
        period_start = max(application_date, month_start)
        period_end = min(target_date + timedelta(days=1), next_month)
        covered_days = max((period_end - period_start).days, 0)
        days_in_month = monthrange(current_month.year, current_month.month)[1]
        if covered_days:
            month_rate = rates_by_month.get(
                (current_month.year, current_month.month),
                projected_monthly_rate,
            )
            inflation_factor *= (
                Decimal("1") + month_rate / Decimal("100")
            ) ** (Decimal(covered_days) / Decimal(days_in_month))
        current_month = next_month

    spread_factor = (Decimal("1") + annual_spread / Decimal("100")) ** (
        Decimal(count_business_days(application_date, target_date)) / Decimal("252")
    )
    return principal * inflation_factor * spread_factor
