import type {
  DashboardBasis,
  DashboardInvestment,
  DashboardQuery,
  Investment,
} from './api'

export type InvestmentStatus =
  | 'earning'
  | 'blocked'
  | 'upcoming'
  | 'expired'
  | 'not_started'

export type InvestmentSortKey =
  | 'label'
  | 'principal'
  | 'current_value'
  | 'return_percent'
  | 'maturity_date'
  | 'status'

export function getInvestmentLabels(
  investments: readonly Investment[],
): Map<number, string> {
  const baseLabels = investments.map((investment) => ({
    investment,
    base: investment.name?.trim() || buildGeneratedLabel(investment),
  }))
  const counts = new Map<string, number>()
  for (const { base } of baseLabels) {
    counts.set(base, (counts.get(base) ?? 0) + 1)
  }

  const labels = new Map<number, string>()
  const disambiguated = baseLabels.map(({ investment, base }) => ({
    investment,
    label:
      (counts.get(base) ?? 0) > 1
        ? `${base} (${investment.issuer})`
        : base,
  }))
  const labelCounts = new Map<string, number>()
  for (const { label } of disambiguated) {
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1)
  }

  for (const { investment, label } of disambiguated) {
    if ((labelCounts.get(label) ?? 0) === 1) {
      labels.set(investment.id, label)
      continue
    }
    const sameLabel = disambiguated
      .filter((entry) => entry.label === label)
      .sort((left, right) => left.investment.id - right.investment.id)
    const ordinal = sameLabel.findIndex(
      (entry) => entry.investment.id === investment.id,
    )
    labels.set(investment.id, `${label}, aplicação ${ordinal + 1}`)
  }
  return labels
}

function buildGeneratedLabel(investment: Investment): string {
  const rate = Number(investment.contract_rate).toLocaleString('pt-BR', {
    maximumFractionDigits: 3,
  })
  const remuneration =
    investment.remuneration_mode === 'cdi_percent'
      ? `${rate}% CDI`
      : investment.remuneration_mode === 'ipca_plus'
        ? `IPCA + ${rate}% a.a.`
        : `${rate}% a.a. prefixado`
  return `${investment.product_type} ${remuneration}, vence ${formatMonthYear(investment.maturity_date)}`
}

function formatMonthYear(value: string): string {
  const [year, month] = value.slice(0, 10).split('-')
  return `${month}/${year}`
}

export function getDaysUntilMaturity(
  maturityDate: string,
  referenceDate: string,
): number {
  return dateAsUtcDays(maturityDate) - dateAsUtcDays(referenceDate)
}

function dateAsUtcDays(value: string): number {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number)
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000)
}

export function isInvestmentRedeemable(
  investment: Investment,
  referenceDate: string,
): boolean {
  if (referenceDate >= investment.maturity_date) return true
  if (referenceDate < investment.application_date) return false
  if (investment.liquidity_mode === 'daily') return true
  return (
    investment.liquidity_mode === 'after_date' &&
    investment.first_redemption_date !== null &&
    referenceDate >= investment.first_redemption_date
  )
}

export function getInvestmentStatus(
  investment: Investment,
  referenceDate: string,
  warningDays = 30,
): InvestmentStatus {
  if (referenceDate < investment.application_date) return 'not_started'
  const daysUntilMaturity = getDaysUntilMaturity(
    investment.maturity_date,
    referenceDate,
  )
  if (daysUntilMaturity <= 0) return 'expired'
  if (daysUntilMaturity <= warningDays) return 'upcoming'
  if (!isInvestmentRedeemable(investment, referenceDate)) return 'blocked'
  return 'earning'
}

export function filterDashboardInvestments(
  items: readonly DashboardInvestment[],
  query: DashboardQuery,
  referenceDate: string,
  chartInvestmentId: number | null,
): DashboardInvestment[] {
  return items.filter(({ investment }) => {
    if (
      query.product_type.length > 0 &&
      !query.product_type.includes(investment.product_type)
    ) {
      return false
    }
    if (
      query.remuneration_mode.length > 0 &&
      !query.remuneration_mode.includes(investment.remuneration_mode)
    ) {
      return false
    }
    if (
      query.issuer.length > 0 &&
      !query.issuer.some(
        (issuer) => issuer.toLocaleLowerCase() === investment.issuer.toLocaleLowerCase(),
      )
    ) {
      return false
    }
    if (
      query.investment_ids.length > 0 &&
      !query.investment_ids.includes(investment.id)
    ) {
      return false
    }
    if (query.view === 'single' && chartInvestmentId !== null && chartInvestmentId !== investment.id) {
      return false
    }
    const redeemable = isInvestmentRedeemable(investment, referenceDate)
    if (query.liquidity_status === 'redeemable' && !redeemable) return false
    if (query.liquidity_status === 'blocked' && redeemable) return false
    return true
  })
}

export function getInvestmentValue(
  item: DashboardInvestment,
  referenceDate: string,
  basis: DashboardBasis,
): string | null {
  if (referenceDate < item.investment.application_date) return '0.00'
  return basis === 'gross' ? item.current_gross : item.current_net
}

export function getInvestmentReturnPercent(
  item: DashboardInvestment,
  referenceDate: string,
  basis: DashboardBasis = 'gross',
): number | null {
  if (referenceDate < item.investment.application_date) return 0
  const principal = Number(item.investment.principal)
  const rawValue = basis === 'gross' ? item.current_gross : item.current_net
  if (rawValue === null) return null
  const value = Number(rawValue)
  if (!Number.isFinite(principal) || principal <= 0 || !Number.isFinite(value)) {
    return null
  }
  return ((value - principal) / principal) * 100
}

export function getPortfolioReturnPercent(
  earnings: string | null,
  principal: string,
): number | null {
  if (earnings === null) return null
  const earningsValue = Number(earnings)
  const principalValue = Number(principal)
  if (
    !Number.isFinite(earningsValue) ||
    !Number.isFinite(principalValue) ||
    principalValue <= 0
  ) {
    return null
  }
  return (earningsValue / principalValue) * 100
}

export function getAdvancedFilterCount(query: DashboardQuery): number {
  return (
    Number(query.product_type.length > 0) +
    Number(query.remuneration_mode.length > 0) +
    Number(query.issuer.length > 0) +
    Number(query.investment_ids.length > 0) +
    Number(query.liquidity_status !== 'all') +
    Number(query.view !== 'portfolio') +
    Number(query.basis !== 'gross') +
    Number(query.color_by !== 'product_type')
  )
}

export function getInvestmentSortValue(
  item: DashboardInvestment,
  sortKey: InvestmentSortKey,
  referenceDate: string,
  basis: DashboardBasis,
  label: string,
): string | number {
  switch (sortKey) {
    case 'label':
      return label.toLocaleLowerCase()
    case 'principal':
      return Number(item.investment.principal)
    case 'current_value':
      return Number(getInvestmentValue(item, referenceDate, basis) ?? Number.NEGATIVE_INFINITY)
    case 'return_percent':
      return getInvestmentReturnPercent(item, referenceDate, basis) ?? Number.NEGATIVE_INFINITY
    case 'maturity_date':
      return item.investment.maturity_date
    case 'status':
      return getInvestmentStatus(item.investment, referenceDate)
  }
}
