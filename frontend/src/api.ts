export type ProductType = 'CDB' | 'LCI' | 'LCA'
export type RemunerationMode = 'fixed' | 'cdi_percent' | 'ipca_plus'
export type LiquidityMode = 'daily' | 'after_date' | 'maturity_only'
export type ForecastPeriod = 'month' | 'year' | 'custom'
export type DashboardView = 'single' | 'portfolio' | 'per_investment'
export type DashboardMetric = 'value' | 'earnings' | 'return_percent' | 'base100'

export type IndicatorStatus = {
  available: boolean
  latest_date: string | null
  latest_value: string | null
  unit: string | null
  stale: boolean
  error: string | null
}

export type DashboardBasis = 'gross' | 'net'
export type DashboardLiquidityFilter = 'all' | 'redeemable' | 'blocked'
export type DashboardHistoryPeriod = '1m' | '3m' | '6m' | '1y' | 'all' | 'custom'
export type DashboardColorBy = 'product_type' | 'remuneration_mode'

export interface DashboardQuery {
  view: DashboardView
  product_type: ProductType[]
  remuneration_mode: RemunerationMode[]
  issuer: string[]
  investment_ids: number[]
  liquidity_status: DashboardLiquidityFilter
  history_period: DashboardHistoryPeriod
  history_start: string | null
  history_end: string | null
  metric: DashboardMetric
  basis: DashboardBasis
  color_by: DashboardColorBy
}

export interface InvestmentCreate {
  product_type: ProductType
  issuer: string
  name: string
  principal: string
  application_date: string
  maturity_date: string
  remuneration_mode: RemunerationMode
  contract_rate: string
  liquidity_mode: LiquidityMode
  first_redemption_date: string
  settlement_days: string
  liquidity_notes: string
}

export interface Investment extends Omit<
  InvestmentCreate,
  'name' | 'settlement_days' | 'first_redemption_date'
> {
  id: number
  name: string | null
  first_redemption_date: string | null
  settlement_days: number | null
  is_archived: boolean
  created_at: string
}

export interface ActualObservationCreate {
  observed_on: string
  gross_value: string
  net_value: string
  notes: string
}

export interface ActualObservation {
  id: number
  investment_id: number
  observed_on: string
  gross_value: string | null
  net_value: string | null
  estimate_gross: string | null
  estimate_net: string | null
  estimate_status: 'calculated' | 'unavailable' | 'not_calculated'
  estimate_message: string | null
  notes: string
}

export interface DashboardInvestment {
  investment: Investment
  observations: ActualObservation[]
  current_gross: string | null
  current_net: string | null
  current_earnings: string | null
  forecast_gross: string | null
  forecast_net: string | null
  forecast_earnings: string | null
  status: 'ok' | 'unavailable'
  message: string | null
  assumptions: string[]
}

export interface DashboardHistoryPoint {
  date: string
  actual_gross: string | null
  estimated_gross: string | null
}

export interface DashboardProjectionPoint {
  date: string
  estimated_gross: string
}

export interface DashboardChartPoint {
  date: string
  value: string | null
  gross_value: string | null
  net_value: string | null
  coverage_count: number
  total_count: number
  blocked_count: number
  liquidity_status: string
  status: string
  missing_count?: number
  post_maturity_count?: number
  maturity_status?: string
  not_started_count?: number
  saved_after_maturity_estimate_gross?: string | null
  saved_after_maturity_estimate_net?: string | null
  saved_after_maturity_estimate_count?: number
  realistic_gross_value?: string | null
  realistic_net_value?: string | null
  realistic_liquidity_status?: string
  contributed_total?: string
  contributions_gross_value?: string
  contributions_net_value?: string
  contributions_gross_earnings?: string
  contributions_net_earnings?: string
}

export interface ContributionSimulationInput {
  monthly_amount: string
  day: number
  start_date: string
  end_date: string
  product_type: ProductType
  remuneration_mode: RemunerationMode
  contract_rate: string
}

export interface ContributionSimulationSummary {
  status: 'ready' | 'unavailable'
  message?: string
  assumption?: string
  end_date?: string
  contribution_count?: number
  monthly_amount?: string
  total_contributed?: string
  contributions_gross_value?: string
  contributions_net_value?: string
  gross_earnings?: string
  net_earnings?: string
  simulated_portfolio_gross_value?: string | null
  simulated_portfolio_net_value?: string | null
}

export interface DashboardSeries {
  key: string
  component?: 'total' | 'invested' | 'cash'
  investment_id: number | null
  investment_label: string
  label: string
  kind: 'observed' | 'estimate' | 'projection' | 'hypothesis'
  color_group: string
  points: DashboardChartPoint[]
}

export interface DashboardMaturityEvent {
  investment_id: number
  investment_label: string
  maturity_date: string
  gross_value: string | null
  net_value: string | null
  status: 'ok' | 'unavailable'
  message: string | null
  value_source: 'derived_maturity_estimate'
}

export interface DashboardNextMaturity {
  investment_id: number
  maturity_date: string
  days_remaining: number
}

export interface Dashboard {
  investment_count: number
  started_investment_count: number
  total_invested: string
  valuation_as_of: string
  next_maturity: DashboardNextMaturity | null
  forecast_date: string
  period: ForecastPeriod
  current_gross_estimate: string | null
  current_invested_gross_estimate?: string | null
  current_cash_gross_estimate?: string | null
  current_invested_net_estimate?: string | null
  current_cash_net_estimate?: string | null
  current_net_estimate: string | null
  current_net_available_estimate: string | null
  current_net_blocked_count: number
  current_net_unavailable: boolean
  current_earnings_estimate: string | null
  forecast_gross_estimate: string | null
  forecast_invested_gross_estimate?: string | null
  forecast_cash_gross_estimate?: string | null
  forecast_invested_net_estimate?: string | null
  forecast_cash_net_estimate?: string | null
  forecast_net_estimate: string | null
  forecast_net_available_estimate: string | null
  forecast_net_blocked_count: number
  forecast_net_unavailable: boolean
  forecast_earnings_estimate: string | null
  current_metric_estimate: string | null
  forecast_metric_estimate: string | null
  metric: DashboardMetric
  basis: DashboardBasis
  status: 'ok' | 'partial'
  investments: DashboardInvestment[]
  chart: {
    view: DashboardView
    metric: DashboardMetric
    basis: DashboardBasis
    investment_id: number | null
    investment_label: string
    history: DashboardHistoryPoint[]
    projection: DashboardProjectionPoint[]
    series: DashboardSeries[]
    maturity_events?: DashboardMaturityEvent[]
    contribution_simulation?: ContributionSimulationSummary
  } | null
  filters: DashboardQuery
  indicator_status: {
    cdi: IndicatorStatus
    ipca: IndicatorStatus
  }
  projection_note: string
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...init?.headers,
    },
  })

  if (!response.ok) {
    let message = `Erro HTTP ${response.status}`
    try {
      const body: unknown = await response.json()
      if (
        typeof body === 'object' &&
        body !== null &&
        'detail' in body &&
        typeof body.detail === 'string'
      ) {
        message = body.detail
      }
    } catch {
      message = `A API respondeu com erro HTTP ${response.status}.`
    }
    throw new Error(message)
  }

  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

export function getInvestments(includeArchived = false) {
  const query = includeArchived ? '?include_archived=true' : ''
  return request<Investment[]>(`/api/investments${query}`)
}

export function getDashboard(
  period: ForecastPeriod,
  targetDate: string,
  chartInvestmentId: number | null,
  query: DashboardQuery,
  includeRenewalScenario = false,
  contributionSimulation: ContributionSimulationInput | null = null,
) {
  const params = new URLSearchParams({ period })
  if (includeRenewalScenario) params.set('include_renewal_scenario', 'true')
  if (contributionSimulation) {
    params.set('include_contribution_simulation', 'true')
    params.set('simulation_monthly_amount', contributionSimulation.monthly_amount)
    params.set('simulation_day', String(contributionSimulation.day))
    params.set('simulation_start_date', contributionSimulation.start_date)
    params.set('simulation_end_date', contributionSimulation.end_date)
    params.set('simulation_product_type', contributionSimulation.product_type)
    params.set('simulation_remuneration_mode', contributionSimulation.remuneration_mode)
    params.set('simulation_contract_rate', contributionSimulation.contract_rate)
  }
  if (period === 'custom' && targetDate) params.set('target_date', targetDate)
  if (chartInvestmentId !== null) {
    params.set('chart_investment_id', String(chartInvestmentId))
  }
  params.set('view', query.view)
  query.product_type.forEach((value) => params.append('product_type', value))
  query.remuneration_mode.forEach((value) => params.append('remuneration_mode', value))
  query.issuer.forEach((value) => params.append('issuer', value))
  query.investment_ids.forEach((value) => params.append('investment_ids', String(value)))
  params.set('liquidity_status', query.liquidity_status)
  params.set('history_period', query.history_period)
  if (query.history_period === 'custom') {
    if (query.history_start) params.set('history_start', query.history_start)
    if (query.history_end) params.set('history_end', query.history_end)
  }
  params.set('metric', query.metric)
  params.set('basis', query.basis)
  params.set('color_by', query.color_by)
  return request<Dashboard>(`/api/dashboard?${params.toString()}`)
}

function serializeInvestment(payload: Partial<InvestmentCreate>) {
  const result: Record<string, unknown> = { ...payload }
  if ('first_redemption_date' in payload) {
    result.first_redemption_date = payload.first_redemption_date || null
  }
  if ('settlement_days' in payload) {
    result.settlement_days = payload.settlement_days
      ? Number(payload.settlement_days)
      : null
  }
  if ('name' in payload) {
    result.name = payload.name || null
  }
  return result
}

export function createInvestment(payload: InvestmentCreate) {
  return request<Investment>('/api/investments', {
    method: 'POST',
    body: JSON.stringify(serializeInvestment(payload)),
  })
}

export function updateInvestment(id: number, payload: Partial<InvestmentCreate>) {
  return request<Investment>(`/api/investments/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(serializeInvestment(payload)),
  })
}

export function setInvestmentArchived(id: number, archived: boolean) {
  return request<Investment>(`/api/investments/${id}/archive`, {
    method: 'PATCH',
    body: JSON.stringify({ archived }),
  })
}

export function deleteArchivedInvestment(id: number) {
  return request<void>(`/api/investments/${id}`, { method: 'DELETE' })
}

export function createObservation(
  investmentId: number,
  payload: ActualObservationCreate,
) {
  return request<ActualObservation>(
    `/api/investments/${investmentId}/observations`,
    {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        gross_value: payload.gross_value || null,
        net_value: payload.net_value || null,
      }),
    },
  )
}

export function getObservations(investmentId: number) {
  return request<ActualObservation[]>(
    `/api/investments/${investmentId}/observations`,
  )
}

export interface BackupPayload {
  version: number
  exported_at: string
  investments: unknown[]
  actual_observations: unknown[]
  indicator_observations: unknown[]
}

export function exportBackup() {
  return request<BackupPayload>('/api/backup')
}

export function importBackup(payload: BackupPayload) {
  return request<{
    status: string
    imported_investments: number
    imported_observations: number
  }>('/api/backup', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}
