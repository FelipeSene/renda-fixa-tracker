from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


ProductType = Literal["CDB", "LCI", "LCA"]
RemunerationMode = Literal["fixed", "cdi_percent", "ipca_plus"]
LiquidityMode = Literal["daily", "after_date", "maturity_only"]
DashboardView = Literal["single", "portfolio", "per_investment"]
DashboardMetric = Literal["value", "earnings", "return_percent", "base100"]
DashboardBasis = Literal["gross", "net"]
DashboardLiquidityFilter = Literal["all", "redeemable", "blocked"]
DashboardHistoryPeriod = Literal["1m", "3m", "6m", "1y", "all", "custom"]
DashboardColorBy = Literal["product_type", "remuneration_mode"]


class InvestmentCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    product_type: ProductType
    issuer: str = Field(min_length=1, max_length=120)
    name: str | None = Field(default=None, max_length=120)
    principal: Decimal = Field(gt=0, max_digits=16, decimal_places=2)
    application_date: date
    maturity_date: date
    remuneration_mode: RemunerationMode
    contract_rate: Decimal = Field(ge=0, max_digits=10, decimal_places=6)
    liquidity_mode: LiquidityMode
    first_redemption_date: date | None = None
    settlement_days: int | None = Field(default=None, ge=0, le=30)
    liquidity_notes: str = Field(default="", max_length=500)

    @model_validator(mode="after")
    def validate_dates(self) -> "InvestmentCreate":
        if self.maturity_date <= self.application_date:
            raise ValueError("A data de vencimento deve ser posterior à data de aplicação.")
        if self.first_redemption_date is not None:
            if self.first_redemption_date < self.application_date:
                raise ValueError("A primeira data de resgate não pode anteceder a aplicação.")
            if self.first_redemption_date > self.maturity_date:
                raise ValueError("A primeira data de resgate não pode ultrapassar o vencimento.")
        if self.liquidity_mode == "after_date" and self.first_redemption_date is None:
            raise ValueError("Informe a primeira data de resgate para liquidez após carência.")
        return self


class InvestmentUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    product_type: ProductType | None = None
    issuer: str | None = Field(default=None, min_length=1, max_length=120)
    name: str | None = Field(default=None, max_length=120)
    principal: Decimal | None = Field(default=None, gt=0, max_digits=16, decimal_places=2)
    application_date: date | None = None
    maturity_date: date | None = None
    remuneration_mode: RemunerationMode | None = None
    contract_rate: Decimal | None = Field(default=None, ge=0, max_digits=10, decimal_places=6)
    liquidity_mode: LiquidityMode | None = None
    first_redemption_date: date | None = None
    settlement_days: int | None = Field(default=None, ge=0, le=30)
    liquidity_notes: str | None = Field(default=None, max_length=500)


class InvestmentArchiveUpdate(BaseModel):
    archived: bool


class ActualObservationCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    observed_on: date
    gross_value: Decimal | None = Field(default=None, gt=0, max_digits=16, decimal_places=2)
    net_value: Decimal | None = Field(default=None, gt=0, max_digits=16, decimal_places=2)
    notes: str = Field(default="", max_length=500)

    @model_validator(mode="after")
    def require_a_value(self) -> "ActualObservationCreate":
        if self.gross_value is None and self.net_value is None:
            raise ValueError("Informe o valor bruto, o líquido ou ambos.")
        return self
