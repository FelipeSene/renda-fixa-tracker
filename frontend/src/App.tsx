import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, MouseEvent as ReactMouseEvent } from 'react'
import {
  createInvestment,
  createObservation,
  deleteArchivedInvestment,
  exportBackup,
  getDashboard,
  getInvestments,
  getObservations,
  importBackup,
  setInvestmentArchived,
  updateInvestment,
  type ActualObservationCreate,
  type ActualObservation,
  type DashboardBasis,
  type DashboardChartPoint,
  type DashboardColorBy,
  type DashboardHistoryPeriod,
  type DashboardMetric,
  type DashboardMaturityEvent,
  type DashboardQuery,
  type DashboardSeries,
  type Dashboard,
  type ContributionSimulationInput,
  type ProductType,
  type RemunerationMode,
  type DashboardView,
  type ForecastPeriod,
  type Investment,
  type InvestmentCreate,
} from './api'
import { getPageTitle, parseRoute } from './navigation'
import {
  calculatePointDeltas,
  calculateSeriesDelta,
  getChartAxisDomain,
  type ChartDelta,
  type ChartScaleMode,
  type DeltaState,
} from './chartMath'
import {
  getAdvancedFilterCount,
  getDaysUntilMaturity,
  getInvestmentLabels,
  getInvestmentReturnPercent,
  getInvestmentSortValue,
  getInvestmentStatus,
  getInvestmentValue,
  getPortfolioReturnPercent,
  isInvestmentRedeemable,
  type InvestmentSortKey,
  type InvestmentStatus,
} from './dashboardPresentation'
import './App.css'

const initialForm: InvestmentCreate = {
  product_type: 'CDB',
  issuer: '',
  name: '',
  principal: '',
  application_date: '',
  maturity_date: '',
  remuneration_mode: 'cdi_percent',
  contract_rate: '',
  liquidity_mode: 'daily',
  first_redemption_date: '',
  settlement_days: '',
  liquidity_notes: '',
}

const defaultDashboardQuery: DashboardQuery = {
  view: 'portfolio',
  product_type: [],
  remuneration_mode: [],
  issuer: [],
  investment_ids: [],
  liquidity_status: 'all',
  history_period: 'all',
  history_start: null,
  history_end: null,
  metric: 'earnings',
  basis: 'gross',
  color_by: 'product_type',
}

type ContributionSimulationForm = {
  monthly_amount: string
  day: string
  start_date: string
  end_date: string
  product_type: ProductType
  remuneration_mode: RemunerationMode
  contract_rate: string
}

function formatInputDate(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function getTodayInputDate() {
  const today = new Date()
  return formatInputDate(today.getFullYear(), today.getMonth() + 1, today.getDate())
}

function getDateOneMonthFromToday() {
  const today = new Date()
  const monthIndex = today.getMonth() + 1
  const year = today.getFullYear() + Math.floor(monthIndex / 12)
  const month = (monthIndex % 12) + 1
  const day = Math.min(
    today.getDate(),
    new Date(year, month, 0).getDate(),
  )
  return formatInputDate(year, month, day)
}

function getDateFiveYearsFromToday() {
  return addDaysToInputDate(getTodayInputDate(), 365 * 5)
}

function addDaysToInputDate(value: string, days: number) {
  const target = new Date(`${value}T00:00:00Z`)
  target.setUTCDate(target.getUTCDate() + days)
  return target.toISOString().slice(0, 10)
}

function createInitialContributionSimulationForm(): ContributionSimulationForm {
  return {
    monthly_amount: '1000.00',
    day: '1',
    start_date: getDateOneMonthFromToday(),
    end_date: '',
    product_type: 'CDB',
    remuneration_mode: 'cdi_percent',
    contract_rate: '100',
  }
}

function countContributionDates(startDate: string, endDate: string, day: number) {
  if (!startDate || !endDate || startDate > endDate) return 0
  let count = 1
  const [startYear, startMonth] = startDate.split('-').map(Number)
  const [endYear, endMonth, endDay] = endDate.split('-').map(Number)
  let year = startYear
  let month = startMonth + 1
  if (month > 12) {
    month = 1
    year += 1
  }
  while (year < endYear || (year === endYear && month <= endMonth)) {
    const finalDay = new Date(year, month, 0).getDate()
    const contributionDay = Math.min(day, finalDay)
    if (
      year < endYear ||
      month < endMonth ||
      (month === endMonth && contributionDay <= endDay)
    ) {
      count += 1
      if (count > 60) return count
    }
    if (month === 12) {
      year += 1
      month = 1
    } else {
      month += 1
    }
  }
  return count
}

function getContributionSimulationValidation(
  form: ContributionSimulationForm,
  endDate: string,
  today: string,
  maxDate: string,
) {
  const monthlyAmount = Number(form.monthly_amount)
  const day = Number(form.day)
  const contractRate = Number(form.contract_rate)
  if (
    !/^\d+(\.\d{1,2})?$/.test(form.monthly_amount) ||
    !Number.isFinite(monthlyAmount) ||
    monthlyAmount <= 0
  ) {
    return 'O valor mensal deve ser maior que zero e ter até duas casas decimais.'
  }
  if (!Number.isInteger(day) || day < 1 || day > 31) {
    return 'O dia do mês deve estar entre 1 e 31.'
  }
  if (!form.start_date || !endDate) return ''
  if (endDate < form.start_date) {
    return 'A data final deve ser igual ou posterior à data de início.'
  }
  if (endDate < today || endDate > maxDate) {
    return 'A data final deve estar entre hoje e cinco anos a partir de hoje.'
  }
  if (countContributionDates(form.start_date, endDate, day) > 60) {
    return 'A simulação aceita no máximo 60 aportes mensais.'
  }
  if (
    !/^\d+(\.\d{1,6})?$/.test(form.contract_rate) ||
    !Number.isFinite(contractRate) ||
    contractRate < 0
  ) {
    return 'A taxa deve ser igual ou superior a zero e ter até seis casas decimais.'
  }
  return ''
}

function formatCurrency(value: string | null | undefined) {
  if (value === null || value === undefined) return '—'
  const amount = Number(value)
  if (!Number.isFinite(amount)) return '—'
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(amount)
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC' }).format(
    new Date(`${value}T00:00:00Z`),
  )
}

function formatIndicatorReading(value: string | null | undefined, unit: string | null | undefined) {
  if (!value || !/^-?\d+(?:\.\d+)?$/.test(value)) return 'indisponível'
  const negative = value.startsWith('-')
  const [whole, fraction = ''] = value.replace('-', '').split('.')
  const digits = fraction.length < 2 ? fraction.padEnd(2, '0') : fraction
  const formatted = `${negative ? '−' : ''}${Number(whole).toLocaleString('pt-BR')},${digits}`
  return unit ? `${formatted} ${unit}` : formatted
}

function formatIndicatorAge(value: string, asOf: string) {
  const observed = new Date(`${value}T00:00:00Z`).getTime()
  const reference = new Date(`${asOf}T00:00:00Z`).getTime()
  if (!Number.isFinite(observed) || !Number.isFinite(reference)) {
    return 'idade indisponível'
  }
  const days = Math.floor((reference - observed) / 86_400_000)
  if (days < 0) return 'data posterior à referência'
  return days === 0 ? 'data de hoje' : `há ${days} dias`
}

function getRateLabel(mode: InvestmentCreate['remuneration_mode']) {
  switch (mode) {
    case 'fixed':
      return 'Taxa efetiva anual (%)'
    case 'cdi_percent':
      return 'Percentual do CDI (%)'
    case 'ipca_plus':
      return 'Taxa acima do IPCA (% a.a.)'
  }
}

function getRateDescription(mode: InvestmentCreate['remuneration_mode']) {
  switch (mode) {
    case 'fixed':
      return 'Ex.: 12,5'
    case 'cdi_percent':
      return 'Ex.: 100 para 100% do CDI'
    case 'ipca_plus':
      return 'Ex.: 6,5 para IPCA + 6,5% a.a.'
  }
}

function getLiquidityLabel(mode: Investment['liquidity_mode']) {
  switch (mode) {
    case 'daily':
      return 'Diária'
    case 'after_date':
      return 'Após carência'
    case 'maturity_only':
      return 'No vencimento'
  }
}

function toInvestmentForm(investment: Investment): InvestmentCreate {
  return {
    product_type: investment.product_type,
    issuer: investment.issuer,
    name: investment.name ?? '',
    principal: investment.principal,
    application_date: investment.application_date,
    maturity_date: investment.maturity_date,
    remuneration_mode: investment.remuneration_mode,
    contract_rate: investment.contract_rate,
    liquidity_mode: investment.liquidity_mode,
    first_redemption_date: investment.first_redemption_date ?? '',
    settlement_days: investment.settlement_days?.toString() ?? '',
    liquidity_notes: investment.liquidity_notes,
  }
}

function buildPath(
  points: DashboardChartPoint[],
  xForDate: (value: string) => number,
  yForValue: (value: number) => number,
) {
  const segments: string[] = []
  let segment: string[] = []
  for (const point of points) {
    if (point.value === null) {
      if (segment.length > 0) segments.push(segment.join(' '))
      segment = []
      continue
    }
    const command = segment.length === 0 ? 'M' : 'L'
    segment.push(`${command}${xForDate(point.date)},${yForValue(Number(point.value))}`)
  }
  if (segment.length > 0) segments.push(segment.join(' '))
  return segments.join(' ')
}

function metricLabel(metric: DashboardMetric) {
  switch (metric) {
    case 'earnings':
      return 'Rendimento (R$)'
    case 'return_percent':
      return 'Rentabilidade (%)'
    case 'base100':
      return 'Base 100'
    default:
      return 'Valor (R$)'
  }
}

function formatPercentageAmount(value: number) {
  return value.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

function formatMetric(value: string | null | undefined, metric: DashboardMetric) {
  if (value === null || value === undefined) return '—'
  if (metric === 'value' || metric === 'earnings') return formatCurrency(value)
  const amount = Number(value)
  if (!Number.isFinite(amount)) return '—'
  if (metric === 'return_percent') return `${formatPercentageAmount(amount)}%`
  return amount.toLocaleString('pt-BR', { maximumFractionDigits: 2 })
}

function formatAxisValue(value: number, metric: DashboardMetric, span: number) {
  if (metric === 'value' || metric === 'earnings') {
    return formatCurrency(value.toFixed(span < 10 ? 2 : 0))
  }
  const maximumFractionDigits = span < 1 ? 2 : 0
  const suffix = metric === 'return_percent' ? '%' : ''
  return `${value.toLocaleString('pt-BR', { maximumFractionDigits })}${suffix}`
}

function formatSignedCurrency(value: number) {
  const sign = value > 0 ? '+' : value < 0 ? '−' : ''
  return `${sign}${formatCurrency(Math.abs(value).toFixed(2))}`
}

function formatSignedPercentage(value: number | null) {
  if (value === null) return '—'
  const sign = value > 0 ? '+' : value < 0 ? '−' : ''
  const amount = formatPercentageAmount(Math.abs(value))
  return `${sign}${amount}%`
}

function formatPercentage(value: number | null) {
  if (value === null || !Number.isFinite(value)) return '—'
  return `${formatPercentageAmount(value)}%`
}

function formatMetricDelta(value: number, metric: DashboardMetric) {
  if (metric === 'return_percent') {
    const sign = value > 0 ? '+' : value < 0 ? '−' : ''
    return `${sign}${Math.abs(value).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} p.p.`
  }
  if (metric === 'base100') {
    const sign = value > 0 ? '+' : value < 0 ? '−' : ''
    return `${sign}${Math.abs(value).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} pontos`
  }
  return formatSignedCurrency(value)
}

function deltaStateLabel(state: DeltaState) {
  switch (state) {
    case 'up':
      return 'Alta'
    case 'down':
      return 'Queda'
    case 'stable':
      return 'Estável'
    case 'not_comparable':
      return 'Não comparável'
    default:
      return 'Indisponível'
  }
}

function deltaStateSymbol(state: DeltaState) {
  switch (state) {
    case 'up':
      return '▲'
    case 'down':
      return '▼'
    case 'stable':
      return '●'
    default:
      return ''
  }
}

function seriesKindLabel(series: DashboardSeries, forecastDate?: string) {
  switch (series.kind) {
    case 'hypothesis':
      return 'Hipótese de renovação'
    case 'observed':
      return 'Valor que anotei da corretora'
    case 'estimate':
      return series.component === 'cash'
        ? 'Caixa após vencimento (estimado)'
        : series.component === 'total'
          ? 'Estimativa do app (na data que anotei + caixa estimado)'
          : 'Estimativa do app (na data que anotei)'
    case 'projection':
      return forecastDate
        ? `Estimativa do app até ${formatDate(forecastDate)}`
        : 'Estimativa do app para o futuro'
  }
}

function seriesDisplayLabel(
  series: DashboardSeries,
  investmentLabels: Map<number, string>,
  forecastDate?: string,
) {
  if (series.kind === 'hypothesis') return series.label
  const componentLabel =
    series.component === 'invested'
      ? 'Investido'
      : series.component === 'cash'
        ? 'Caixa após vencimento (estimado)'
        : 'Patrimônio total'
  if (series.investment_id !== null) {
    return `${investmentLabels.get(series.investment_id) ?? series.investment_label} (${seriesKindLabel(series, forecastDate)})`
  }
  return `${componentLabel} (${seriesKindLabel(series, forecastDate)})`
}

function investmentStatusLabel(status: InvestmentStatus) {
  switch (status) {
    case 'earning':
      return 'Rendendo'
    case 'blocked':
      return 'Bloqueada'
    case 'upcoming':
      return 'Vence em breve'
    case 'expired':
      return 'Vencida'
    case 'not_started':
      return 'Ainda não iniciada'
  }
}

function maturityEventDescription(
  event: DashboardMaturityEvent,
  investmentLabels: Map<number, string>,
) {
  const amounts = event.status === 'ok'
    ? `Bruto estimado: ${formatCurrency(event.gross_value)}. Líquido estimado na data do vencimento: ${formatCurrency(event.net_value)}.`
    : `Valores finais indisponíveis: ${event.message ?? 'dados insuficientes'}.`
  const label = investmentLabels.get(event.investment_id) ?? event.investment_label
  return `Vencimento de ${label} em ${formatDate(event.maturity_date)}. ${amounts}`
}

function postMaturityDescription(series: DashboardSeries) {
  if (series.kind === 'hypothesis') {
    if (series.key === 'hypothesis-monthly-contributions') {
      return 'Hipótese: a carteira realista mantém o valor vencido em caixa, sem reinvestimento; os aportes são separados e não representam operações reais.'
    }
    return 'Hipótese: a aplicação continua rendendo nas mesmas condições após o vencimento; não é previsão.'
  }
  return series.kind === 'observed'
    ? 'Observação registrada após o vencimento; permanece separada da estimativa de caixa.'
    : 'Após vencimento: o caixa usa o valor final estimado e permanece constante, sem reinvestimento.'
}

function formatDeltaDetails(delta: ChartDelta, basis: DashboardBasis, metric: DashboardMetric) {
  if (delta.state === 'not_comparable') {
    return 'indisponível: cobertura incompleta ou composição da carteira mudou'
  }
  if (
    delta.amountChange === null ||
    delta.metricChange === null ||
    !['up', 'down', 'stable'].includes(delta.state)
  ) {
    return 'indisponível: faltam dois pontos comparáveis'
  }
  const amountLabel = basis === 'gross' ? 'bruto' : 'líquido estimado resgatável'
  const metricDetails =
    metric === 'value' || metric === 'earnings'
      ? ''
      : `; variação da métrica ${formatMetricDelta(delta.metricChange, metric)}`
  return `${deltaStateSymbol(delta.state)} ${deltaStateLabel(delta.state)}; Δ ${amountLabel} ${formatSignedCurrency(delta.amountChange)} (${formatSignedPercentage(delta.percentChange)})${metricDetails}`
}

function seriesColor(series: DashboardSeries, view: DashboardView, colorBy: DashboardColorBy) {
  if (series.kind === 'hypothesis') {
    return series.color_group === 'monthly_contribution_hypothesis'
      ? 'var(--color-positive)'
      : 'var(--color-caution)'
  }
  if (view !== 'per_investment') {
    if (series.kind === 'observed') return 'var(--color-positive)'
    if (series.kind === 'estimate') return 'var(--color-caution)'
    return 'var(--color-muted)'
  }
  const palette = colorBy === 'product_type'
    ? {
        CDB: 'var(--color-positive)',
        LCI: 'var(--color-caution)',
        LCA: 'var(--color-negative)',
      }
    : {
        fixed: 'var(--color-positive)',
        cdi_percent: 'var(--color-caution)',
        ipca_plus: 'var(--color-muted)',
      }
  return palette[series.color_group as keyof typeof palette] ?? 'var(--color-muted)'
}

function pointDescription(
  series: DashboardSeries,
  point: DashboardChartPoint,
  metric: DashboardMetric,
  basis: DashboardBasis,
  investmentLabels: Map<number, string>,
  forecastDate?: string,
) {
  const deltas = calculatePointDeltas(series.points, point, basis, metric)
  const net = point.liquidity_status === 'blocked'
    ? 'bloqueada na data'
    : point.liquidity_status === 'not_started'
      ? 'aplicação ainda não iniciada'
      : formatCurrency(point.net_value)
  const coverage = point.total_count > 1
    ? `Cobertura ${point.coverage_count} de ${point.total_count}; ${point.blocked_count} bloqueadas; ${point.not_started_count ?? 0} ainda não iniciadas.`
    : ''
  const postMaturity = point.maturity_status === 'after_maturity' || (point.post_maturity_count ?? 0) > 0
    ? postMaturityDescription(series)
    : ''
  const savedAfterMaturityEstimate = (point.saved_after_maturity_estimate_count ?? 0) > 0
    ? `Snapshot estimado salvo após vencimento, mantido separadamente: bruto ${formatCurrency(point.saved_after_maturity_estimate_gross)}; líquido ${formatCurrency(point.saved_after_maturity_estimate_net)}.`
    : ''
  const contributionSimulation = series.key === 'hypothesis-monthly-contributions'
    ? `Carteira realista, bruto ${formatCurrency(point.realistic_gross_value)}; líquido ${point.realistic_liquidity_status === 'blocked' ? 'bloqueado' : formatCurrency(point.realistic_net_value)}. Patrimônio simulado, bruto ${formatCurrency(point.gross_value)}; líquido ${formatCurrency(point.net_value)}. Total aportado ${formatCurrency(point.contributed_total)}. Rendimento estimado dos aportes, bruto ${formatCurrency(point.contributions_gross_earnings)}; líquido ${formatCurrency(point.contributions_net_earnings)}. Hipótese, não previsão.`
    : ''
  return [
    seriesDisplayLabel(series, investmentLabels, forecastDate),
    formatDate(point.date),
    `${metricLabel(metric)}: ${formatMetric(point.value, metric)}`,
    `Bruto: ${formatCurrency(point.gross_value)}`,
    `Líquido: ${net}`,
    coverage,
    postMaturity,
    savedAfterMaturityEstimate,
    contributionSimulation,
    deltas.previous
      ? `Variação vs. ponto anterior: ${formatDeltaDetails(deltas.previous, basis, metric)}`
      : '',
    deltas.sinceStart
      ? `Variação desde o início do período: ${formatDeltaDetails(deltas.sinceStart, basis, metric)}`
      : '',
  ].filter(Boolean).join('. ')
}

function InvestmentChart({
  dashboard,
  loading,
  error,
  compact = false,
  colorBy,
  investmentLabels,
  renewalScenarioEnabled,
  onRenewalScenarioChange,
  contributionSimulationVisible,
  onContributionSimulationVisibilityChange,
}: {
  dashboard: Dashboard | null
  loading: boolean
  error: string
  compact?: boolean
  colorBy: DashboardColorBy
  investmentLabels: Map<number, string>
  renewalScenarioEnabled: boolean
  onRenewalScenarioChange: (enabled: boolean) => void
  contributionSimulationVisible: boolean
  onContributionSimulationVisibilityChange: (enabled: boolean) => void
}) {
  const chart = dashboard?.chart
  const [visibleKinds, setVisibleKinds] = useState<
    Record<Exclude<DashboardSeries['kind'], 'hypothesis'>, boolean>
  >({
    observed: true,
    estimate: true,
    projection: true,
  })
  const [visibleComponents, setVisibleComponents] = useState({
    total: true,
    invested: false,
    cash: false,
  })
  const [hiddenInvestments, setHiddenInvestments] = useState<number[]>([])
  const [activeDate, setActiveDate] = useState<string | null>(null)
  const [activeSeries, setActiveSeries] = useState<string | null>(null)
  const [scaleMode, setScaleMode] = useState<ChartScaleMode>('adjusted')
  const width = 900
  const height = 340
  const left = 78
  const right = 24
  const top = 22
  const bottom = 48
  const view = chart?.view ?? 'portfolio'
  const metric = chart?.metric ?? 'value'
  const basis = chart?.basis ?? dashboard?.basis ?? 'gross'
  const visibleSeries = (chart?.series ?? []).filter(
    (series) =>
      (series.kind === 'hypothesis'
        ? series.color_group === 'monthly_contribution_hypothesis'
          ? contributionSimulationVisible
          : renewalScenarioEnabled
        : visibleKinds[series.kind]) &&
      visibleComponents[series.component ?? 'total'] &&
      (series.investment_id === null || !hiddenInvestments.includes(series.investment_id)),
  )
  const plottedPoints = visibleSeries.flatMap((series) =>
    series.points.filter((point) => point.value !== null && Number.isFinite(Number(point.value))),
  )
  const values = plottedPoints.map((point) => Number(point.value))
  const axisDomain = getChartAxisDomain(values, scaleMode)
  const axisSpan = Math.max(axisDomain.max - axisDomain.min, Number.EPSILON)
  const blockedPoints = visibleSeries.flatMap((series) =>
    series.points
      .filter(
        (point) =>
          point.value === null &&
          ['blocked', 'not_started'].includes(point.liquidity_status) &&
          (series.kind !== 'projection' || point.date === dashboard?.valuation_as_of),
      )
      .map((point) => ({ series, point })),
  )

  if (error) {
    return (
      <div className="chart-state chart-error" role="alert">
        <strong>Não foi possível atualizar o gráfico.</strong>
        <span>{error}</span>
      </div>
    )
  }
  if (loading) {
    return <div className="chart-state" role="status" aria-live="polite">Carregando gráfico e resumo…</div>
  }
  if (!dashboard || !chart || chart.series.length === 0) {
    return (
      <div className="chart-empty" role="status">
        <strong>Sem dados para os filtros selecionados.</strong>
        <span>
          O histórico mostra apenas observações e estimativas preservadas; pontos ausentes
          não são recalculados. Valores líquidos bloqueados não são exibidos.
        </span>
      </div>
    )
  }
  if (visibleSeries.length === 0) {
    return (
      <div className="chart-empty" role="status">
        <strong>Nenhuma série está visível.</strong>
        <span>Ative uma ou mais séries para exibir os valores.</span>
        <div className="chart-legend-controls" role="group" aria-label="Séries do gráfico">
          {([
            ['observed', 'Valores que anotei'],
            ['estimate', 'Estimativas do app'],
            ['projection', 'Futuro'],
          ] as const).map(([kind, label]) => (
            <label key={kind} className="chart-kind-toggle">
              <input
                type="checkbox"
                checked={visibleKinds[kind]}
                onChange={() => toggleKind(kind)}
              />
              <i className={`legend-swatch ${kind}`} aria-hidden="true" />
              {label}
            </label>
          ))}
          <label className="chart-kind-toggle">
            <input
              type="checkbox"
              checked={renewalScenarioEnabled}
              onChange={(event) => onRenewalScenarioChange(event.target.checked)}
            />
            <i className="legend-swatch hypothesis" aria-hidden="true" />
            Cenário: renovando ao vencer (hipótese)
          </label>
          {chart.series.some(
            (series) => series.key === 'hypothesis-monthly-contributions',
          ) && (
            <label className="chart-kind-toggle">
              <input
                type="checkbox"
                checked={contributionSimulationVisible}
                onChange={(event) =>
                  onContributionSimulationVisibilityChange(event.target.checked)
                }
              />
              <i className="legend-swatch contribution-hypothesis" aria-hidden="true" />
              Simulação: aportes mensais (hipótese)
            </label>
          )}
        </div>
        {view === 'portfolio' && (
          <div className="chart-legend-controls" role="group" aria-label="Componentes do patrimônio">
            {([
              ['total', 'Patrimônio total'],
              ['invested', 'Investido'],
              ['cash', 'Caixa resgatado estimado'],
            ] as const).map(([component, label]) => (
              <label key={component} className="chart-kind-toggle">
                <input
                  type="checkbox"
                  checked={visibleComponents[component]}
                  onChange={() =>
                    setVisibleComponents((current) => ({
                      ...current,
                      [component]: !current[component],
                    }))
                  }
                />
                {label}
              </label>
            ))}
          </div>
        )}
      </div>
    )
  }
  if (plottedPoints.length === 0 && blockedPoints.length === 0) {
    return (
      <div className="chart-empty" role="status">
        <strong>Sem valores calculáveis para os filtros selecionados.</strong>
        <span>
          O histórico mostra apenas observações e estimativas preservadas;
          pontos ausentes não são recalculados.
        </span>
      </div>
    )
  }

  const maturityEvents = chart?.maturity_events ?? []
  const allDates = [
    ...plottedPoints.map((point) => point.date),
    ...blockedPoints.map(({ point }) => point.date),
  ].sort()
  if (allDates.length > 0) {
    const firstVisibleDate = allDates[0]
    const lastVisibleDate = allDates[allDates.length - 1]
    allDates.push(
      ...maturityEvents
        .map((event) => event.maturity_date)
        .filter((eventDate) => eventDate >= firstVisibleDate && eventDate <= lastVisibleDate),
    )
    allDates.sort()
  }
  const firstTime = new Date(`${allDates[0]}T00:00:00Z`).getTime()
  const lastTime = new Date(`${allDates[allDates.length - 1]}T00:00:00Z`).getTime()
  const xForDate = (value: string) => {
    const time = new Date(`${value}T00:00:00Z`).getTime()
    const span = Math.max(lastTime - firstTime, 1)
    return left + ((time - firstTime) / span) * (width - left - right)
  }
  const axisStartsAtZero = Math.abs(axisDomain.min) < Number.EPSILON
  const yForValue = (value: number) =>
    top + ((axisDomain.max - value) / axisSpan) * (height - top - bottom)
  const activePoints = visibleSeries.flatMap((series) =>
    series.points
      .filter((point) => point.value !== null)
      .map((point) => ({ series, point })),
  )
  const tooltipPoints = activeDate
    ? (chart?.series ?? []).flatMap((series) =>
        series.points
          .filter((point) => point.date === activeDate)
          .map((point) => ({ series, point })),
      )
    : []
  const tooltipScenarioComparisons = tooltipPoints
    .filter(
      ({ series }) =>
        series.kind === 'hypothesis' &&
        series.color_group === 'renewal_hypothesis',
    )
    .map(({ series: hypothesisSeries, point: hypothesisPoint }) => {
      const realisticEntry = tooltipPoints.find(
        ({ series }) =>
          series.kind === 'projection' &&
          (view === 'portfolio'
            ? series.component === 'total' && series.investment_id === null
            : series.investment_id === hypothesisSeries.investment_id),
      )
      const realisticValue = realisticEntry
        ? basis === 'gross'
          ? realisticEntry.point.gross_value
          : realisticEntry.point.net_value
        : null
      const hypothesisValue =
        basis === 'gross'
          ? hypothesisPoint.gross_value
          : hypothesisPoint.net_value
      const difference =
        realisticValue !== null &&
        realisticValue !== undefined &&
        hypothesisValue !== null
          ? Number(hypothesisValue) - Number(realisticValue)
          : null
      return {
        key: hypothesisSeries.key,
        realisticValue,
        hypothesisValue,
        difference,
      }
    })
  const activeMaturityEvents = activeDate
    ? maturityEvents.filter((event) => event.maturity_date === activeDate)
    : []
  const visibleMaturityEvents = maturityEvents.filter(
    (event) => event.maturity_date >= allDates[0] && event.maturity_date <= allDates[allDates.length - 1],
  )
  const todayX = xForDate(dashboard.valuation_as_of)
  const todayInRange = todayX >= left && todayX <= width - right
  const seriesDeltas = visibleSeries
    .filter(
      (series) =>
        series.kind !== 'hypothesis' &&
        (series.component === undefined || series.component === 'total'),
    )
    .map((series) => ({
      series,
      delta: calculateSeriesDelta(series.points, basis, metric),
    }))
  const investmentLegend = view === 'per_investment'
    ? Array.from(
        new Map(
          chart.series
            .filter((series) => series.investment_id !== null)
            .map((series) => [series.investment_id as number, series]),
        ).values(),
      )
    : []

  function toggleKind(kind: Exclude<DashboardSeries['kind'], 'hypothesis'>) {
    setVisibleKinds((current) => ({ ...current, [kind]: !current[kind] }))
  }

  return (
    <div className={`chart-wrap${compact ? ' chart-wrap-compact' : ''}`}>
      <label className="chart-scale-control">
        Escala
        <select
          aria-label="Escala do eixo Y"
          value={scaleMode}
          onChange={(event) => setScaleMode(event.target.value as ChartScaleMode)}
        >
          <option value="adjusted">Ajustada aos dados</option>
          <option value="zero">Desde zero</option>
        </select>
      </label>
      <div className="chart-period-summary" role="group" aria-label="Variação por série no período visível">
        <strong className="chart-period-summary-title">Variação do período visível</strong>
        <div className="chart-period-summary-list">
          {seriesDeltas.map(({ series, delta }) => {
            const seriesTitle = seriesDisplayLabel(
              series,
              investmentLabels,
              dashboard?.forecast_date,
            )
            const comparable = ['up', 'down', 'stable'].includes(delta.state)
            return (
              <div
                key={series.key}
                className={`chart-variation chart-variation-${delta.state}`}
                role="status"
                aria-label={`${seriesTitle}: ${formatDeltaDetails(delta, basis, metric)}`}
              >
                <strong>{seriesTitle}</strong>
                {comparable && delta.amountChange !== null && delta.metricChange !== null ? (
                  <p>
                    <span className="chart-variation-trend" aria-hidden="true">
                      {deltaStateSymbol(delta.state)}
                    </span>
                    <span>{deltaStateLabel(delta.state)}</span>
                    <span>
                      Δ {basis === 'gross' ? 'bruto' : 'líquido resgatável'}:{' '}
                      {formatSignedCurrency(delta.amountChange)}
                    </span>
                    <span>Δ percentual: {formatSignedPercentage(delta.percentChange)}</span>
                    {metric !== 'value' && metric !== 'earnings' && (
                      <span>Δ métrica: {formatMetricDelta(delta.metricChange, metric)}</span>
                    )}
                  </p>
                ) : (
                  <p>
                    {delta.state === 'not_comparable'
                      ? 'Comparação omitida: cobertura incompleta ou composição mudou.'
                      : 'Variação indisponível: são necessários dois pontos comparáveis.'}
                  </p>
                )}
              </div>
            )
          })}
        </div>
      </div>
      <svg
        className="portfolio-chart"
        viewBox={`0 0 ${width} ${height}`}
        role="group"
        aria-label={`Gráfico de ${chart.investment_label}: ${metricLabel(metric)}`}
        onMouseLeave={(event) => {
          if (event.currentTarget.querySelector(':focus')) return
          setActiveDate(null)
          setActiveSeries(null)
        }}
      >
        {[0, 1, 2, 3].map((step) => {
          const value = axisDomain.max - (axisSpan * step) / 3
          const y = top + ((axisDomain.max - value) / axisSpan) * (height - top - bottom)
          return (
            <g key={step}>
              <line x1={left} x2={width - right} y1={y} y2={y} className="chart-grid" />
              <text x={left - 8} y={y + 4} textAnchor="end" className="chart-axis-label">
                {formatAxisValue(value, metric, axisSpan)}
              </text>
            </g>
          )
        })}
        {todayInRange && (
          <g aria-hidden="true">
            <line x1={todayX} x2={todayX} y1={top} y2={height - bottom} className="chart-today-line" />
            <text x={todayX + 5} y={top + 10} className="chart-today-label">Hoje</text>
          </g>
        )}
        {visibleMaturityEvents.map((event) => {
          const x = xForDate(event.maturity_date)
          const description = maturityEventDescription(event, investmentLabels)
          return (
            <g key={`maturity-${event.investment_id}`}>
              <line
                x1={x}
                x2={x}
                y1={top}
                y2={height - bottom}
                className="chart-maturity-line"
                aria-hidden="true"
              />
              <circle
                cx={x}
                cy={top + 14}
                r="4.5"
                className="chart-maturity-marker"
                tabIndex={0}
                role="button"
                aria-describedby="portfolio-chart-tooltip"
                aria-label={description}
                onFocus={() => {
                  setActiveDate(event.maturity_date)
                  setActiveSeries(null)
                }}
                onBlur={() => setActiveDate(null)}
                onMouseEnter={() => {
                  setActiveDate(event.maturity_date)
                  setActiveSeries(null)
                }}
              >
                <title>{description}</title>
              </circle>
            </g>
          )
        })}
        {visibleSeries.map((series) => {
          const path = buildPath(series.points, xForDate, yForValue)
          if (!path) return null
          const highlighted = activeSeries === series.key
          return (
            <path
              key={series.key}
              d={path}
              className={`chart-line chart-line-${series.kind} chart-line-component-${series.component ?? 'total'}${series.color_group === 'monthly_contribution_hypothesis' ? ' chart-line-hypothesis-contributions' : ''}${highlighted ? ' chart-line-highlight' : activeSeries ? ' chart-line-muted' : ''}`}
              style={{ stroke: seriesColor(series, view, colorBy) }}
              onMouseEnter={() => setActiveSeries(series.key)}
            />
          )
        })}
        {activePoints.map(({ series, point }, index) => (
          <circle
            key={`${series.key}-${point.date}-${index}`}
            cx={xForDate(point.date)}
            cy={yForValue(Number(point.value))}
            r={activeDate === point.date ? 5 : 3.5}
            className="chart-point"
            style={{ fill: seriesColor(series, view, colorBy) }}
            tabIndex={0}
            role="button"
            aria-describedby="portfolio-chart-tooltip"
            aria-label={pointDescription(
              series, point, metric, basis, investmentLabels, dashboard.forecast_date,
            )}
            onFocus={() => {
              setActiveDate(point.date)
              setActiveSeries(series.key)
            }}
            onBlur={() => setActiveDate(null)}
            onMouseEnter={() => {
              setActiveDate(point.date)
              setActiveSeries(series.key)
            }}
          >
            <title>{pointDescription(
              series, point, metric, basis, investmentLabels, dashboard.forecast_date,
            )}</title>
          </circle>
        ))}
        {blockedPoints.map(({ series, point }, index) => (
          <rect
            key={`blocked-${series.key}-${point.date}-${index}`}
            x={xForDate(point.date) - 4}
            y={height - bottom - 4}
            width="8"
            height="8"
            className={
              point.liquidity_status === 'blocked'
                ? 'chart-blocked-point'
                : 'chart-not-started-point'
            }
            tabIndex={0}
            role="button"
            aria-describedby="portfolio-chart-tooltip"
            aria-label={pointDescription(
              series, point, metric, basis, investmentLabels, dashboard.forecast_date,
            )}
            onFocus={() => {
              setActiveDate(point.date)
              setActiveSeries(series.key)
            }}
            onBlur={() => setActiveDate(null)}
            onMouseEnter={() => {
              setActiveDate(point.date)
              setActiveSeries(series.key)
            }}
          >
            <title>{pointDescription(
              series, point, metric, basis, investmentLabels, dashboard.forecast_date,
            )}</title>
          </rect>
        ))}
        {[0, 1, 2, 3].map((step) => {
          const time = firstTime + ((lastTime - firstTime) * step) / 3
          const date = new Date(time).toISOString().slice(0, 10)
          const x = left + ((width - left - right) * step) / 3
          return (
            <text
              key={`date-${step}`}
              x={x}
              y={height - 12}
              textAnchor={step === 0 ? 'start' : step === 3 ? 'end' : 'middle'}
              className="chart-axis-label"
            >
              {formatDate(date)}
            </text>
          )
        })}
      </svg>
      <p className="chart-scale-note">
        {scaleMode === 'adjusted' && !axisStartsAtZero
          ? 'Eixo não começa em zero.'
          : scaleMode === 'zero'
            ? 'Escala desde zero; valores negativos permanecem visíveis.'
            : 'Eixo parte de zero para os valores exibidos.'}
        {' '}Hoje está marcado pela linha vertical.
      </p>
      <div className="chart-legend-controls" role="group" aria-label="Séries do gráfico">
        {([
          ['observed', 'Valores que anotei'],
          ['estimate', 'Estimativas do app'],
          ['projection', 'Futuro'],
        ] as const).map(([kind, label]) => (
          <label key={kind} className="chart-kind-toggle">
            <input
              type="checkbox"
              checked={visibleKinds[kind]}
              onChange={() => toggleKind(kind)}
            />
            <i className={`legend-swatch ${kind}`} aria-hidden="true" />
            {label}
          </label>
        ))}
        <label className="chart-kind-toggle">
          <input
            type="checkbox"
            checked={renewalScenarioEnabled}
            onChange={(event) => onRenewalScenarioChange(event.target.checked)}
          />
          <i className="legend-swatch hypothesis" aria-hidden="true" />
          Cenário: renovando ao vencer (hipótese)
        </label>
        {chart.series.some(
          (series) => series.key === 'hypothesis-monthly-contributions',
        ) && (
          <label className="chart-kind-toggle">
            <input
              type="checkbox"
              checked={contributionSimulationVisible}
              onChange={(event) =>
                onContributionSimulationVisibilityChange(event.target.checked)
              }
            />
            <i className="legend-swatch contribution-hypothesis" aria-hidden="true" />
            Simulação: aportes mensais (hipótese)
          </label>
        )}
      </div>
      <p className="chart-scenario-note">
        Cenários identificados como hipótese não são previsão nem garantia.
        {chart.series.some(
          (series) => series.key === 'hypothesis-monthly-contributions',
        ) && ' CDI futuro constante na última taxa publicada. A simulação independe dos filtros da carteira; eles afetam apenas a parte realista.'}
        {basis === 'net' && renewalScenarioEnabled &&
          ' Na base líquida, cada ciclo CDB desconta IOF/IR antes de reinvestir; LCI/LCA seguem a premissa atual de isenção.'}
        {basis === 'net' && chart.series.some(
          (series) => series.key === 'hypothesis-monthly-contributions',
        ) && ' O líquido dos aportes considera IOF/IR aplicáveis; liquidez e carência não são consideradas.'}
      </p>
      {view === 'portfolio' && (
        <div className="chart-legend-controls" role="group" aria-label="Componentes do patrimônio">
          {([
            ['total', 'Patrimônio total'],
            ['invested', 'Investido'],
            ['cash', 'Caixa resgatado estimado'],
          ] as const).map(([component, label]) => (
            <label key={component} className="chart-kind-toggle">
              <input
                type="checkbox"
                checked={visibleComponents[component]}
                onChange={() =>
                  setVisibleComponents((current) => ({
                    ...current,
                    [component]: !current[component],
                  }))
                }
              />
              {label}
            </label>
          ))}
        </div>
      )}
      {investmentLegend.length > 0 && (
        <div className="chart-legend" role="group" aria-label="Legenda por aplicação">
          {investmentLegend.map((series) => {
            const investmentId = series.investment_id as number
            const hidden = hiddenInvestments.includes(investmentId)
            return (
              <button
                type="button"
                key={investmentId}
                className={`chart-legend-investment${hidden ? ' is-hidden' : ''}`}
                aria-pressed={!hidden}
                onClick={() =>
                  setHiddenInvestments((current) =>
                    hidden
                      ? current.filter((id) => id !== investmentId)
                      : [...current, investmentId],
                  )
                }
              >
                <i
                  className="legend-swatch"
                  style={{ background: seriesColor(series, view, colorBy) }}
                  aria-hidden="true"
                />
                {investmentLabels.get(investmentId) ?? series.investment_label}
              </button>
            )
          })}
        </div>
      )}
      <div
        id="portfolio-chart-tooltip"
        className="chart-tooltip"
        role="status"
        aria-live="polite"
        aria-label={activeDate ? `Valores de ${formatDate(activeDate)}` : 'Valores do ponto selecionado'}
      >
        {activeDate ? (
          <>
            <strong>Valores em {formatDate(activeDate)}</strong>
            <div className="chart-tooltip-values">
              {tooltipPoints.map(({ series, point }, index) => {
                const deltas = calculatePointDeltas(series.points, point, basis, metric)
                return (
                  <div
                    key={`${series.key}-${point.date}-${index}`}
                    className={`chart-tooltip-row${series.key === 'hypothesis-monthly-contributions' ? ' chart-tooltip-contribution' : ''}`}
                  >
                    <span>
                      {seriesDisplayLabel(series, investmentLabels, dashboard.forecast_date)}
                    </span>
                    <span>{metricLabel(metric)}: {formatMetric(point.value, metric)}</span>
                    <span>Bruto: {formatCurrency(point.gross_value)}</span>
                    <span>
                      Líquido: {point.liquidity_status === 'blocked'
                        ? 'bloqueada'
                        : point.liquidity_status === 'not_started'
                          ? 'aplicação ainda não iniciada'
                          : formatCurrency(point.net_value)}
                    </span>
                    {series.key === 'hypothesis-monthly-contributions' && (
                      <>
                        <span>
                          Carteira realista, bruto: {formatCurrency(point.realistic_gross_value)};
                          {' '}líquido: {point.realistic_liquidity_status === 'blocked'
                            ? 'bloqueado'
                            : formatCurrency(point.realistic_net_value)}
                        </span>
                        <span>
                          Patrimônio simulado (hipótese), bruto: {formatCurrency(point.gross_value)};
                          {' '}líquido: {formatCurrency(point.net_value)}
                        </span>
                        <span>Total aportado: {formatCurrency(point.contributed_total)}</span>
                        <span>
                          Rendimento estimado dos aportes, bruto:{' '}
                          {formatCurrency(point.contributions_gross_earnings)}; líquido:{' '}
                          {formatCurrency(point.contributions_net_earnings)}
                        </span>
                      </>
                    )}
                    {point.total_count > 1 && (
                      <span>
                        Cobertura: {point.coverage_count}/{point.total_count}
                        {point.blocked_count ? `; ${point.blocked_count} bloqueadas` : ''}
                        {point.not_started_count ? `; ${point.not_started_count} ainda não iniciadas` : ''}
                      </span>
                    )}
                    {(point.maturity_status === 'after_maturity' || (point.post_maturity_count ?? 0) > 0) && (
                      <span>{postMaturityDescription(series)}</span>
                    )}
                    {(point.saved_after_maturity_estimate_count ?? 0) > 0 && (
                      <span>
                        Snapshot histórico estimado após vencimento (separado do caixa):{' '}
                        bruto {formatCurrency(point.saved_after_maturity_estimate_gross)};
                        líquido {formatCurrency(point.saved_after_maturity_estimate_net)}.
                      </span>
                    )}
                    {deltas.previous && (
                      <span>
                        Variação vs. ponto anterior: {formatDeltaDetails(deltas.previous, basis, metric)}
                      </span>
                    )}
                    {deltas.sinceStart && (
                      <span>
                        Variação desde o início do período: {formatDeltaDetails(deltas.sinceStart, basis, metric)}
                      </span>
                    )}
                  </div>
                )
              })}
              {tooltipScenarioComparisons.map((comparison) => (
                <div
                  key={`comparison-${comparison.key}`}
                  className="chart-tooltip-row chart-tooltip-hypothesis"
                >
                  <span>Comparação no ponto: hipótese de renovação</span>
                  <span>
                    Valor realista: {formatCurrency(comparison.realisticValue ?? null)}
                  </span>
                  <span>
                    Cenário (hipótese): {formatCurrency(comparison.hypothesisValue)}
                  </span>
                  <span>
                    Diferença entre as séries: {formatCurrency(
                      comparison.difference === null
                        ? null
                        : String(comparison.difference),
                    )}
                  </span>
                </div>
              ))}
              {activeMaturityEvents.map((event) => (
                <div key={`event-${event.investment_id}`} className="chart-tooltip-row chart-tooltip-maturity">
                  <span>Vencimento de {event.investment_label}</span>
                  <span>Data: {formatDate(event.maturity_date)}</span>
                  <span>Valor final bruto estimado: {formatCurrency(event.gross_value)}</span>
                  <span>Valor final líquido estimado na data: {formatCurrency(event.net_value)}</span>
                  <span>Caixa estimado; não é saldo da corretora. Sem reinvestimento.</span>
                  {event.status === 'unavailable' && (
                    <span role="alert">Não foi possível calcular: {event.message}</span>
                  )}
                </div>
              ))}
            </div>
          </>
        ) : (
          <span>Passe o mouse ou navegue por teclado até um ponto para ver valores bruto e líquido.</span>
        )}
      </div>
    </div>
  )
}

function App() {
  const [location, setLocation] = useState(
    `${window.location.pathname}${window.location.search}`,
  )
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const pageHeadingRef = useRef<HTMLHeadingElement>(null)
  const route = useMemo(() => parseRoute(location), [location])
  const pageTitle = route.page === 'investment-form'
    ? route.formMode === 'edit' ? 'Editar investimento' : 'Novo investimento'
    : getPageTitle(route.page)
  const [investments, setInvestments] = useState<Investment[]>([])
  const [archivedInvestments, setArchivedInvestments] = useState<Investment[]>([])
  const [detailObservationState, setDetailObservationState] = useState<{
    investmentId: number
    observations: ActualObservation[]
    error: string
  } | null>(null)
  const [dashboard, setDashboard] = useState<Dashboard | null>(null)
  const [form, setForm] = useState<InvestmentCreate>(initialForm)
  const [observation, setObservation] = useState<ActualObservationCreate>({
    observed_on: '',
    gross_value: '',
    net_value: '',
    notes: '',
  })
  const [observationInvestmentId, setObservationInvestmentId] = useState<number | null>(null)
  const [editingInvestmentId, setEditingInvestmentId] = useState<number | null>(null)
  const [chartInvestmentId, setChartInvestmentId] = useState<number | null>(null)
  const [chartView, setChartView] = useState<DashboardView>('portfolio')
  const [productTypes, setProductTypes] = useState<ProductType[]>([])
  const [remunerationModes, setRemunerationModes] = useState<RemunerationMode[]>([])
  const [issuers, setIssuers] = useState<string[]>([])
  const [investmentIds, setInvestmentIds] = useState<number[]>([])
  const [liquidityStatus, setLiquidityStatus] = useState<'all' | 'redeemable' | 'blocked'>('all')
  const [historyPeriod, setHistoryPeriod] = useState<DashboardHistoryPeriod>('all')
  const [historyStart, setHistoryStart] = useState('')
  const [historyEnd, setHistoryEnd] = useState('')
  const [metric, setMetric] = useState<DashboardMetric>('earnings')
  const [basis, setBasis] = useState<DashboardBasis>('gross')
  const [colorBy, setColorBy] = useState<DashboardColorBy>('product_type')
  const [renewalScenarioEnabled, setRenewalScenarioEnabled] = useState(false)
  const [contributionSimulationVisible, setContributionSimulationVisible] = useState(false)
  const [contributionSimulationForm, setContributionSimulationForm] =
    useState<ContributionSimulationForm>(createInitialContributionSimulationForm)
  const [appliedContributionSimulation, setAppliedContributionSimulation] =
    useState<ContributionSimulationInput | null>(null)
  const [contributionSimulationFormError, setContributionSimulationFormError] =
    useState('')
  const [period, setPeriod] = useState<ForecastPeriod>('month')
  const [customTargetDate, setCustomTargetDate] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [investmentSortKey, setInvestmentSortKey] =
    useState<InvestmentSortKey>('maturity_date')
  const [investmentSortDirection, setInvestmentSortDirection] =
    useState<'ascending' | 'descending'>('ascending')
  const [investmentSearch, setInvestmentSearch] = useState('')
  const [investmentProductFilter, setInvestmentProductFilter] =
    useState<ProductType | 'all'>('all')
  const [investmentStatusFilter, setInvestmentStatusFilter] =
    useState<InvestmentStatus | 'all'>('all')
  const [investmentBasis, setInvestmentBasis] = useState<DashboardBasis>('gross')
  const [loading, setLoading] = useState(true)
  const [dashboardLoading, setDashboardLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const dashboardQuery = useMemo<DashboardQuery>(
    () => ({
      view: chartView,
      product_type: productTypes,
      remuneration_mode: remunerationModes,
      issuer: issuers,
      investment_ids: investmentIds,
      liquidity_status: liquidityStatus,
      history_period: historyPeriod === 'custom' && (!historyStart || !historyEnd)
        ? 'all'
        : historyPeriod,
      history_start: historyStart || null,
      history_end: historyEnd || null,
      metric,
      basis,
      color_by: colorBy,
    }),
    [
      basis,
      chartView,
      colorBy,
      historyEnd,
      historyPeriod,
      historyStart,
      investmentIds,
      issuers,
      liquidityStatus,
      metric,
      productTypes,
      remunerationModes,
    ],
  )
  const queryForRoute = route.page === 'projections'
    ? dashboardQuery
    : defaultDashboardQuery
  const investmentLabels = useMemo(
    () => getInvestmentLabels(investments),
    [investments],
  )
  const visibleInvestmentResults = useMemo(() => {
    const search = investmentSearch.trim().toLocaleLowerCase('pt-BR')
    const filtered = (dashboard?.investments ?? []).filter((result) => {
      const investment = result.investment
      const label = investmentLabels.get(investment.id) ?? investment.issuer
      const matchesSearch = !search || [
        label,
        investment.issuer,
        investment.product_type,
      ].some((value) => value.toLocaleLowerCase('pt-BR').includes(search))
      const matchesProduct =
        investmentProductFilter === 'all' ||
        investment.product_type === investmentProductFilter
      const status = getInvestmentStatus(
        investment,
        dashboard?.valuation_as_of ?? '',
      )
      const matchesStatus =
        investmentStatusFilter === 'all' || status === investmentStatusFilter
      return matchesSearch && matchesProduct && matchesStatus
    })
    return filtered.sort((left, right) => {
      const leftValue = getInvestmentSortValue(
        left,
        investmentSortKey,
        dashboard?.valuation_as_of ?? '',
        investmentBasis,
        investmentLabels.get(left.investment.id) ?? left.investment.issuer,
      )
      const rightValue = getInvestmentSortValue(
        right,
        investmentSortKey,
        dashboard?.valuation_as_of ?? '',
        investmentBasis,
        investmentLabels.get(right.investment.id) ?? right.investment.issuer,
      )
      const comparison =
        typeof leftValue === 'string' && typeof rightValue === 'string'
          ? leftValue.localeCompare(rightValue, 'pt-BR')
          : Number(leftValue) - Number(rightValue)
      return investmentSortDirection === 'ascending' ? comparison : -comparison
    })
  }, [
    dashboard?.investments,
    dashboard?.valuation_as_of,
    investmentBasis,
    investmentProductFilter,
    investmentSearch,
    investmentStatusFilter,
    investmentLabels,
    investmentSortDirection,
    investmentSortKey,
  ])
  const activeAdvancedFilterCount = getAdvancedFilterCount(dashboardQuery)
  const portfolioReturnPercent = getPortfolioReturnPercent(
    dashboard?.current_earnings_estimate ?? null,
    dashboard?.total_invested ?? '0',
  )
  const earningsValue = dashboard?.current_earnings_estimate
    ? Number(dashboard.current_earnings_estimate)
    : null
  const earningsTrend: DeltaState =
    earningsValue === null
      ? 'unavailable'
      : earningsValue > 0
        ? 'up'
        : earningsValue < 0
          ? 'down'
          : 'stable'
  const forecastSummaryValue = basis === 'gross'
    ? dashboard?.forecast_gross_estimate
    : dashboard?.forecast_net_estimate
  const simulationToday = dashboard?.valuation_as_of ?? getTodayInputDate()
  const simulationMaxDate = dashboard
    ? addDaysToInputDate(dashboard.valuation_as_of, 365 * 5)
    : getDateFiveYearsFromToday()
  const defaultSimulationEndDate = dashboard?.forecast_date
    ? dashboard.forecast_date < contributionSimulationForm.start_date
      ? contributionSimulationForm.start_date
      : dashboard.forecast_date
    : ''
  const contributionSimulationEndDate =
    contributionSimulationForm.end_date || defaultSimulationEndDate
  const contributionSimulationValidation = getContributionSimulationValidation(
    contributionSimulationForm,
    contributionSimulationEndDate,
    simulationToday,
    simulationMaxDate,
  )

  const loadData = useCallback(async () => {
    const isProjectionPage = route.page === 'projections'
    const [investmentData, allInvestments, dashboardData] = await Promise.all([
      getInvestments(),
      showArchived || route.page === 'investment-detail'
        ? getInvestments(true)
        : Promise.resolve([] as Investment[]),
      getDashboard(
        isProjectionPage ? period : 'month',
        isProjectionPage ? customTargetDate : '',
        isProjectionPage ? chartInvestmentId : null,
        queryForRoute,
        isProjectionPage && renewalScenarioEnabled,
        isProjectionPage && chartView === 'portfolio'
          ? appliedContributionSimulation
          : null,
      ),
    ])
    return {
      investmentData,
      archivedData: showArchived
        || route.page === 'investment-detail'
        ? allInvestments.filter((item) => item.is_archived)
        : [],
      dashboardData,
    }
  }, [
    chartInvestmentId,
    appliedContributionSimulation,
    chartView,
    customTargetDate,
    queryForRoute,
    period,
    renewalScenarioEnabled,
    route.page,
    showArchived,
  ])

  const applyLoadedData = useCallback(
    (data: Awaited<ReturnType<typeof loadData>>) => {
      setInvestments(data.investmentData)
      setArchivedInvestments(data.archivedData)
      setDashboard(data.dashboardData)
      if (route.page === 'projections' && dashboardQuery.view === 'single') {
        setChartInvestmentId(data.dashboardData.chart?.investment_id ?? null)
      }
    },
    [dashboardQuery.view, route.page],
  )

  const refresh = useCallback(async () => {
    setLoading(true)
    setDashboardLoading(true)
    setError('')
    try {
      const data = await loadData()
      applyLoadedData(data)
      setError('')
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível carregar os dados.',
      )
    } finally {
      setLoading(false)
      setDashboardLoading(false)
    }
  }, [applyLoadedData, loadData])

  useEffect(() => {
    let cancelled = false
    loadData()
      .then((data) => {
        if (cancelled) return
        applyLoadedData(data)
        setError('')
      })
      .catch((requestError: unknown) => {
        if (cancelled) return
        setError(
          requestError instanceof Error
            ? requestError.message
            : 'Não foi possível carregar os dados.',
        )
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
          setDashboardLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [applyLoadedData, loadData])

  useEffect(() => {
    const handlePopState = () => {
      setLoading(true)
      setDashboardLoading(true)
      setError('')
      setLocation(`${window.location.pathname}${window.location.search}`)
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  useEffect(() => {
    document.title = `${pageTitle} | Visão de carteira`
    requestAnimationFrame(() => pageHeadingRef.current?.focus())
  }, [location, pageTitle])

  useEffect(() => {
    if (route.page !== 'investment-detail' || route.investmentId === null) return
    let cancelled = false
    const investmentId = route.investmentId
    getObservations(investmentId)
      .then((observations) => {
        if (!cancelled) {
          setDetailObservationState({
            investmentId,
            observations,
            error: '',
          })
        }
      })
      .catch((requestError: unknown) => {
        if (!cancelled) {
          setDetailObservationState({
            investmentId,
            observations: [],
            error: requestError instanceof Error
              ? requestError.message
              : 'Não foi possível carregar as observações.',
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [route.investmentId, route.page])

  function navigate(path: string) {
    if (`${window.location.pathname}${window.location.search}` === path) return
    const destination = parseRoute(path)
    if (destination.page === 'investment-form' && destination.formMode === 'create') {
      setEditingInvestmentId(null)
      setForm(initialForm)
    } else if (
      destination.page === 'investment-form' &&
      destination.formMode === 'edit' &&
      destination.investmentId !== null
    ) {
      const investment = investments.find(
        (item) => item.id === destination.investmentId,
      )
      if (investment) {
        setEditingInvestmentId(investment.id)
        setForm(toInvestmentForm(investment))
      }
    }
    if (destination.page === 'precision') {
      setObservationInvestmentId(destination.precisionInvestmentId)
      setObservation({
        observed_on: dashboard?.valuation_as_of ?? getTodayInputDate(),
        gross_value: '',
        net_value: '',
        notes: '',
      })
    }
    window.history.pushState(null, '', path)
    setLoading(true)
    setDashboardLoading(true)
    setError('')
    setLocation(path)
    setMobileMenuOpen(false)
    window.scrollTo(0, 0)
  }

  function handleNavigationClick(event: ReactMouseEvent<HTMLDivElement>) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return
    }
    const target = event.target
    if (!(target instanceof Element)) return
    const anchor = target.closest('a[href]')
    if (!(anchor instanceof HTMLAnchorElement)) return
    const url = new URL(anchor.href)
    if (url.origin !== window.location.origin) return
    if (
      url.pathname === window.location.pathname &&
      url.search === window.location.search &&
      url.hash
    ) {
      return
    }
    event.preventDefault()
    navigate(`${url.pathname}${url.search}${url.hash}`)
  }

  function updateDashboardState(update: () => void) {
    setDashboardLoading(true)
    setError('')
    update()
  }

  function handleSimulateContributions(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!contributionSimulationEndDate) {
      setContributionSimulationFormError('Aguarde o carregamento do horizonte de projeção.')
      return
    }
    if (contributionSimulationValidation) {
      setContributionSimulationFormError(contributionSimulationValidation)
      return
    }
    setContributionSimulationFormError('')
    updateDashboardState(() => {
      setAppliedContributionSimulation({
        monthly_amount: contributionSimulationForm.monthly_amount,
        day: Number(contributionSimulationForm.day),
        start_date: contributionSimulationForm.start_date,
        end_date: contributionSimulationEndDate,
        product_type: contributionSimulationForm.product_type,
        remuneration_mode: contributionSimulationForm.remuneration_mode,
        contract_rate: contributionSimulationForm.contract_rate,
      })
      setContributionSimulationVisible(true)
    })
  }

  function clearContributionSimulation() {
    setContributionSimulationFormError('')
    updateDashboardState(() => {
      setAppliedContributionSimulation(null)
      setContributionSimulationVisible(false)
      setContributionSimulationForm(createInitialContributionSimulationForm())
    })
  }

  function sortInvestmentsBy(key: InvestmentSortKey) {
    if (investmentSortKey === key) {
      setInvestmentSortDirection((current) =>
        current === 'ascending' ? 'descending' : 'ascending',
      )
      return
    }
    setInvestmentSortKey(key)
    setInvestmentSortDirection('ascending')
  }

  function updateForm<K extends keyof InvestmentCreate>(
    key: K,
    value: InvestmentCreate[K],
  ) {
    const directEditId = route.formMode === 'edit' ? route.investmentId : null
    const directEdit = directEditId === null
      ? undefined
      : investments.find((investment) => investment.id === directEditId)
    if (directEditId !== null) setEditingInvestmentId(directEditId)
    setForm((current) => {
      const initial = directEdit && editingInvestmentId !== directEdit.id
        ? toInvestmentForm(directEdit)
        : current
      return { ...initial, [key]: value }
    })
  }

  function stopEditing() {
    setEditingInvestmentId(null)
    setForm(initialForm)
    if (route.page === 'investment-form') navigate('/investments')
  }

  function resetDashboardFilters() {
    updateDashboardState(() => {
      setChartView('portfolio')
      setChartInvestmentId(null)
      setProductTypes([])
      setRemunerationModes([])
      setIssuers([])
      setInvestmentIds([])
      setLiquidityStatus('all')
      setHistoryPeriod('all')
      setHistoryStart('')
      setHistoryEnd('')
      setMetric('earnings')
      setBasis('gross')
      setColorBy('product_type')
    })
  }

  async function handleSaveInvestment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setError('')
    setNotice('')
    const targetInvestmentId = route.formMode === 'edit'
      ? route.investmentId
      : editingInvestmentId
    try {
      if (targetInvestmentId === null) {
        await createInvestment(formValues)
        setNotice('Investimento cadastrado e salvo localmente.')
        navigate('/investments')
      } else {
        await updateInvestment(targetInvestmentId, formValues)
        setNotice('Investimento atualizado.')
        navigate(`/investments/${targetInvestmentId}`)
      }
      setEditingInvestmentId(null)
      setForm(initialForm)
      await refresh()
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível salvar o investimento.',
      )
    } finally {
      setSaving(false)
    }
  }

  async function handleCreateObservation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (selectedObservationInvestmentId === null) return

    setSaving(true)
    setError('')
    setNotice('')
    try {
      const saved = await createObservation(selectedObservationInvestmentId, currentObservation)
      setObservationInvestmentId(null)
      setObservation({
        observed_on: '',
        gross_value: '',
        net_value: '',
        notes: '',
      })
      navigate('/precision')
      setNotice(
        saved.estimate_status === 'calculated'
          ? `Valor observado salvo; estimativa bruta na mesma data: ${formatCurrency(saved.estimate_gross)}.`
          : `Valor observado salvo. Não foi possível calcular a estimativa correspondente: ${saved.estimate_message ?? 'dados indisponíveis'}`,
      )
      await refresh()
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível salvar o valor observado.',
      )
    } finally {
      setSaving(false)
    }
  }

  async function handleExportBackup() {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const data = await exportBackup()
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `portfolio-backup-${data.exported_at}.json`
      anchor.click()
      URL.revokeObjectURL(url)
      setNotice(`Backup exportado com ${data.investments.length} investimentos e ${data.actual_observations.length} observações.`)
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível exportar o backup.',
      )
    } finally {
      setSaving(false)
    }
  }

  async function handleImportBackup(file: File) {
    if (!window.confirm('Restaurar o backup substituirá todos os dados atuais locais. Deseja continuar?')) {
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const text = await file.text()
      const parsed = JSON.parse(text)
      const result = await importBackup(parsed)
      await refresh()
      setNotice(`Backup restaurado: ${result.imported_investments} investimentos e ${result.imported_observations} observações importados.`)
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível restaurar o backup. Verifique se o arquivo JSON é válido.',
      )
    } finally {
      setSaving(false)
    }
  }

  async function handleArchive(investment: Investment, archived: boolean) {
    const action = archived ? 'arquivar' : 'restaurar'
    if (
      archived &&
      !window.confirm(
        `Arquivar "${investment.name || investment.issuer}"? O investimento e o histórico serão preservados e poderão ser restaurados.`,
      )
    ) {
      return
    }
    setSaving(true)
    setError('')
    try {
      await setInvestmentArchived(investment.id, archived)
      if (editingInvestmentId === investment.id) stopEditing()
      setNotice(
        archived
          ? 'Investimento arquivado; histórico preservado.'
          : 'Investimento restaurado para a carteira ativa.',
      )
      if (archived && route.page === 'investment-detail') {
        navigate('/investments')
      }
      await refresh()
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : `Não foi possível ${action} o investimento.`,
      )
    } finally {
      setSaving(false)
    }
  }

  async function handlePermanentDelete(investment: Investment) {
    if (
      !window.confirm(
        `Excluir definitivamente "${investment.name || investment.issuer}" e todos os valores observados associados? Esta ação não pode ser desfeita.`,
      )
    ) {
      return
    }
    setSaving(true)
    setError('')
    try {
      await deleteArchivedInvestment(investment.id)
      setNotice('Investimento e histórico associados foram excluídos.')
      if (route.page === 'investment-detail') navigate('/investments')
      await refresh()
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível excluir o investimento.',
      )
    } finally {
      setSaving(false)
    }
  }

  function startEditing(investment: Investment) {
    setEditingInvestmentId(investment.id)
    setForm(toInvestmentForm(investment))
    setNotice('')
    setError('')
    navigate(`/investments/${investment.id}/edit`)
  }

  const formTitle = route.formMode === 'edit' || editingInvestmentId !== null
    ? 'Editar investimento'
    : 'Cadastrar investimento'

  const headingSubtitle: Record<typeof route.page, string> = {
    overview: 'Resumo da carteira e do próximo vencimento.',
    investments: 'Encontre, consulte e organize suas aplicações.',
    'investment-detail': 'Estimativas, observações e condições da aplicação.',
    'investment-form': 'Cadastre ou atualize os dados da aplicação.',
    projections: 'Explore o histórico e cenários indicativos.',
    precision: 'Registre valores da corretora e compare com estimativas.',
    data: 'Consulte a referência e as premissas disponíveis.',
    'not-found': 'O endereço solicitado não corresponde a uma tela do aplicativo.',
  }
  const isOverviewPage = route.page === 'overview'
  const isInvestmentListPage = route.page === 'investments'
  const isInvestmentFormPage = route.page === 'investment-form'
  const isProjectionsPage = route.page === 'projections'
  const isPrecisionPage = route.page === 'precision'
  const isDataPage = route.page === 'data'
  const detailInvestment = route.investmentId === null
    ? null
    : investments.find((investment) => investment.id === route.investmentId) ??
      archivedInvestments.find((investment) => investment.id === route.investmentId) ??
      null
  const activeEditTarget = route.investmentId === null
    ? null
    : investments.find((investment) => investment.id === route.investmentId) ?? null
  const formValues = route.formMode === 'edit' &&
    route.investmentId !== null &&
    editingInvestmentId !== route.investmentId &&
    activeEditTarget
    ? toInvestmentForm(activeEditTarget)
    : form
  const effectiveEditingInvestmentId = route.formMode === 'edit'
    ? route.investmentId
    : editingInvestmentId
  const selectedObservationInvestmentId =
    route.precisionInvestmentId ?? observationInvestmentId
  const currentObservation = {
    ...observation,
    observed_on: observation.observed_on ||
      dashboard?.valuation_as_of ||
      getTodayInputDate(),
  }
  const editTargetExists = route.investmentId !== null &&
    investments.some((investment) => investment.id === route.investmentId)
  const detailResult = route.investmentId === null
    ? null
    : dashboard?.investments.find(
        (result) => result.investment.id === route.investmentId,
      ) ?? null
  const detailObservations = detailObservationState?.investmentId === route.investmentId
    ? detailObservationState.observations
    : []
  const detailObservationsLoading = route.page === 'investment-detail' &&
    route.investmentId !== null &&
    detailObservationState?.investmentId !== route.investmentId
  const detailObservationsError =
    detailObservationState?.investmentId === route.investmentId
      ? detailObservationState.error
      : ''
  const precisionResult = selectedObservationInvestmentId === null
    ? null
    : dashboard?.investments.find(
        (result) => result.investment.id === selectedObservationInvestmentId,
      ) ?? null

  return (
    <div className="app-shell" onClick={handleNavigationClick}>
      <a className="skip-link" href="#main-content">Pular para o conteúdo</a>
      <header className="topbar">
        <a className="brand" href="/" aria-label="Visão geral">
          <span>Visão de carteira</span>
        </a>
        <button
          type="button"
          className="nav-toggle"
          aria-expanded={mobileMenuOpen}
          aria-controls="primary-navigation"
          onClick={() => setMobileMenuOpen((open) => !open)}
        >
          {mobileMenuOpen ? 'Fechar menu' : 'Menu'}
        </button>
        <nav
          id="primary-navigation"
          className={`primary-nav${mobileMenuOpen ? ' is-open' : ''}`}
          aria-label="Navegação principal"
        >
          {[
            ['/', 'Visão geral', 'overview'],
            ['/investments', 'Investimentos', 'investments'],
            ['/projections', 'Projeções', 'projections'],
            ['/precision', 'Precisão', 'precision'],
            ['/data', 'Dados', 'data'],
          ].map(([href, label, page]) => (
            <a
              key={page}
              href={href}
              aria-current={route.page === page ? 'page' : undefined}
            >
              {label}
            </a>
          ))}
        </nav>
        <div className="local-badge">
          <span className="status-dot" />
          Dados locais
        </div>
        <div className="global-actions" role="group" aria-label="Ações globais">
          <a className="button button-primary" href="/investments/new">
            Novo investimento
          </a>
          <a className="button button-secondary" href="/precision">
            Registrar valor da corretora
          </a>
          <button
            type="button"
            className="button button-secondary"
            onClick={() => void refresh()}
            disabled={dashboardLoading}
          >
            Recarregar dados
          </button>
        </div>
        <div className="global-indicators" role="group" aria-label="Estado dos indicadores">
          {(['cdi', 'ipca'] as const).map((key) => {
            const indicator = dashboard?.indicator_status[key]
            const label = key.toUpperCase()
            return (
              <span key={key} className={indicator?.stale ? 'is-stale' : ''}>
                {label}: {indicator?.latest_date
                  ? `${formatDate(indicator.latest_date)}${indicator.stale ? ' (desatualizado)' : ''}`
                  : 'indisponível'}
              </span>
            )
          })}
          <a href="/data">Detalhes</a>
        </div>
      </header>

      <main id="main-content" tabIndex={-1}>
      <section className="page-heading">
        <div>
          <h1 ref={pageHeadingRef} tabIndex={-1}>{pageTitle}</h1>
          <p className="subtitle">{headingSubtitle[route.page]}</p>
        </div>
      </section>

      {error && (
        <div className="message message-error" role="alert">
          <strong>Não foi possível concluir a operação.</strong>
          <span>{error}</span>
          <span>Os dados existentes foram mantidos. Verifique a API local ou os indicadores e tente novamente.</span>
        </div>
      )}
      {notice && <div className="message message-success" role="status">{notice}</div>}
      {dashboard && (dashboard.indicator_status.cdi.stale || dashboard.indicator_status.ipca.stale) && (
        <div className="message message-caution" role="status">
          <strong>Indicadores desatualizados (cache local):</strong>
          <span>
            {[
              dashboard.indicator_status.cdi.stale ? 'CDI' : null,
              dashboard.indicator_status.ipca.stale ? 'IPCA' : null,
            ].filter(Boolean).join(', ')} usam dados em cache pois a consulta recente falhou ou não foi realizada.
          </span>
        </div>
      )}

      {isOverviewPage && (
      <section className="summary-grid" aria-label="Resumo rápido da carteira">
        <article className="summary-card summary-primary">
          <span className="summary-label">Patrimônio bruto estimado hoje</span>
          <strong>
            {dashboardLoading || error
              ? '—'
              : formatCurrency(dashboard?.current_gross_estimate)}
          </strong>
          <span className="summary-footnote">
            Investido: {formatCurrency(dashboard?.current_invested_gross_estimate)};
            {' '}caixa após vencimento (estimado): {formatCurrency(dashboard?.current_cash_gross_estimate)}
          </span>
        </article>
        <article className="summary-card summary-gain">
          <span className="summary-label">Rendimento bruto desde que apliquei</span>
          <strong className={`summary-trend summary-trend-${earningsTrend}`}>
            <span aria-hidden="true">{deltaStateSymbol(earningsTrend)}</span>
            {dashboardLoading || error
              ? '—'
              : formatSignedCurrency(earningsValue ?? 0)}
          </strong>
          <span className="summary-footnote">
            {dashboardLoading || error
              ? '—'
              : `${formatPercentage(portfolioReturnPercent)} do total aplicado`}
          </span>
        </article>
        <article className="summary-card">
          <span className="summary-label">Próximo vencimento</span>
          {dashboardLoading || error ? (
            <strong className="summary-next-maturity">—</strong>
          ) : dashboard?.next_maturity ? (
            <a
              className="summary-next-maturity next-maturity-link"
              href={`/investments/${dashboard.next_maturity.investment_id}`}
            >
              {investmentLabels.get(dashboard.next_maturity.investment_id) ?? 'Aplicação'}
            </a>
          ) : (
            <strong className="summary-next-maturity">Nenhum vencimento futuro</strong>
          )}
          <span className="summary-footnote">
            {dashboard?.next_maturity && !dashboardLoading && !error
              ? `${formatDate(dashboard.next_maturity.maturity_date)}, ${
                  dashboard.next_maturity.days_remaining === 0
                    ? 'vence hoje'
                    : `em ${dashboard.next_maturity.days_remaining} dias`
                }`
              : ' '}
          </span>
        </article>
      </section>
      )}
      {isOverviewPage && !loading && investments.length === 0 && (
        <section className="panel overview-empty">
          <strong>Adicione sua primeira aplicação para acompanhar a carteira.</strong>
          <a className="button button-primary" href="/investments/new">Novo investimento</a>
        </section>
      )}

      {(isOverviewPage || isProjectionsPage) && (
      <>
      {isProjectionsPage && (
      <section className="summary-grid projection-summary" aria-label="Métricas das projeções">
        <article className="summary-card summary-primary">
          <span className="summary-label">Patrimônio bruto estimado hoje</span>
          <strong>
            {dashboardLoading || error
              ? '—'
              : formatCurrency(dashboard?.current_gross_estimate)}
          </strong>
          <span className="summary-footnote">
            {dashboardLoading || error
              ? '—'
              : `${dashboard?.started_investment_count ?? 0} aplicações iniciadas`}
          </span>
        </article>
        <article className="summary-card summary-gain">
          <span className="summary-label">Rendimento bruto desde que apliquei</span>
          <strong className={`summary-trend summary-trend-${earningsTrend}`}>
            {dashboardLoading || error ? '—' : formatSignedCurrency(earningsValue ?? 0)}
          </strong>
          <span className="summary-footnote">
            {dashboardLoading || error ? '—' : `${formatPercentage(portfolioReturnPercent)} do total aplicado`}
          </span>
        </article>
        <article className="summary-card">
          <span className="summary-label">Estimativa em {dashboard ? formatDate(dashboard.forecast_date) : '—'}</span>
          <strong>{dashboardLoading || error ? '—' : formatCurrency(forecastSummaryValue)}</strong>
          <span className="summary-footnote">{basis === 'gross' ? 'Bruto' : 'Líquido estimado'}</span>
        </article>
      </section>
      )}

      <section className={`panel chart-panel${isOverviewPage ? ' overview-chart-panel' : ''}`}>
        <div className="section-heading chart-heading">
          <div>
            <p className="eyebrow">{isOverviewPage ? 'Evolução da carteira' : 'Histórico e projeção'}</p>
            <h2>
              {isOverviewPage
                ? 'Patrimônio ao longo do tempo'
                : chartView === 'portfolio'
                ? 'Carteira total'
                : chartView === 'per_investment'
                  ? 'Por aplicação'
                  : investmentLabels.get(chartInvestmentId ?? -1) ?? 'Aplicação única'}
            </h2>
          </div>
        </div>
        {isProjectionsPage && (
        <>
        <div className="chart-primary-controls">
          <label className="chart-filter-control">
            Período
            <select
              value={historyPeriod}
              onChange={(event) =>
                updateDashboardState(() => setHistoryPeriod(event.target.value as DashboardHistoryPeriod))
              }
            >
              <option value="1m">1 mês</option>
              <option value="3m">3 meses</option>
              <option value="6m">6 meses</option>
              <option value="1y">1 ano</option>
              <option value="all">Todo o histórico</option>
              <option value="custom">Personalizado</option>
            </select>
          </label>
          <label className="chart-filter-control">
            O que mostrar
            <select
              value={metric}
              onChange={(event) =>
                updateDashboardState(() => setMetric(event.target.value as DashboardMetric))
              }
            >
              <option value="earnings">Rendimento acumulado (R$)</option>
              <option value="value">Valor total (R$)</option>
              <option value="return_percent">Rentabilidade (%)</option>
              <option value="base100">Comparar evolução (base 100)</option>
            </select>
          </label>
          {historyPeriod === 'custom' && (
            <>
              <label className="chart-filter-control">
                De
                <input
                  type="date"
                  value={historyStart}
                  onChange={(event) =>
                    updateDashboardState(() => setHistoryStart(event.target.value))
                  }
                />
              </label>
              <label className="chart-filter-control">
                Até
                <input
                  type="date"
                  value={historyEnd}
                  onChange={(event) =>
                    updateDashboardState(() => setHistoryEnd(event.target.value))
                  }
                />
              </label>
            </>
          )}
        </div>
        <details className="chart-advanced">
          <summary>
            Filtros avançados
            <span className="chart-filter-count" aria-label={`${activeAdvancedFilterCount} filtros ativos`}>
              {activeAdvancedFilterCount}
            </span>
          </summary>
          <div className="chart-filters">
          <label className="chart-filter-control">
            Visualização
            <select
              value={chartView}
              onChange={(event) =>
                updateDashboardState(() => setChartView(event.target.value as DashboardView))
              }
            >
              <option value="portfolio">Carteira total</option>
              <option value="per_investment">Por aplicação</option>
              <option value="single">Aplicação única</option>
            </select>
          </label>
          {chartView === 'single' && (
            <label className="chart-filter-control">
              Aplicação
              <select
                value={chartInvestmentId ?? ''}
                onChange={(event) =>
                  updateDashboardState(() =>
                    setChartInvestmentId(event.target.value ? Number(event.target.value) : null),
                  )
                }
              >
                <option value="">Primeira aplicação dos filtros</option>
                {investments.map((investment) => (
                  <option key={investment.id} value={investment.id}>
                    {investmentLabels.get(investment.id) ?? investment.issuer}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="chart-filter-control">
            Produto
            <select
              multiple
              size={3}
              value={productTypes}
              aria-label="Filtrar por tipo de produto"
              onChange={(event) =>
                updateDashboardState(() =>
                  setProductTypes(Array.from(event.currentTarget.selectedOptions, (option) => option.value as ProductType)),
                )
              }
            >
              <option value="CDB">CDB</option>
              <option value="LCI">LCI</option>
              <option value="LCA">LCA</option>
            </select>
          </label>
          <label className="chart-filter-control">
            Indexador
            <select
              multiple
              size={3}
              value={remunerationModes}
              aria-label="Filtrar por indexador"
              onChange={(event) =>
                updateDashboardState(() =>
                  setRemunerationModes(Array.from(event.currentTarget.selectedOptions, (option) => option.value as RemunerationMode)),
                )
              }
            >
              <option value="fixed">Prefixado</option>
              <option value="cdi_percent">% do CDI</option>
              <option value="ipca_plus">IPCA + taxa</option>
            </select>
          </label>
          <label className="chart-filter-control">
            Emissora
            <select
              multiple
              size={3}
              value={issuers}
              aria-label="Filtrar por instituição emissora"
              onChange={(event) =>
                updateDashboardState(() =>
                  setIssuers(Array.from(event.currentTarget.selectedOptions, (option) => option.value)),
                )
              }
            >
              {Array.from(new Set(investments.map((investment) => investment.issuer)))
                .sort((left, right) => left.localeCompare(right, 'pt-BR'))
                .map((issuer) => <option key={issuer} value={issuer}>{issuer}</option>)}
            </select>
          </label>
          <label className="chart-filter-control chart-filter-wide">
            Aplicações selecionadas <span className="optional">(vazio = todas)</span>
            <select
              multiple
              size={4}
              value={investmentIds.map(String)}
              aria-label="Selecionar aplicações incluídas na visualização"
              onChange={(event) =>
                updateDashboardState(() =>
                  setInvestmentIds(Array.from(
                    event.currentTarget.selectedOptions,
                    (option) => Number(option.value),
                  )),
                )
              }
            >
              {investments.map((investment) => (
                <option key={investment.id} value={investment.id}>
                  {investmentLabels.get(investment.id) ?? investment.issuer}
                </option>
              ))}
            </select>
          </label>
          <label className="chart-filter-control">
            Liquidez hoje
            <select
              value={liquidityStatus}
              onChange={(event) =>
                updateDashboardState(() => setLiquidityStatus(event.target.value as typeof liquidityStatus))
              }
            >
              <option value="all">Todas</option>
              <option value="redeemable">Resgatáveis</option>
              <option value="blocked">Bloqueadas</option>
            </select>
          </label>
          <label className="chart-filter-control">
            Base
            <select
              value={basis}
              onChange={(event) =>
                updateDashboardState(() => setBasis(event.target.value as DashboardBasis))
              }
            >
              <option value="gross">Bruto</option>
              <option value="net">Líquido resgatável</option>
            </select>
          </label>
          {chartView === 'per_investment' && (
            <label className="chart-filter-control">
              Agrupar cores por
              <select
                value={colorBy}
                onChange={(event) =>
                  updateDashboardState(() => setColorBy(event.target.value as DashboardColorBy))
                }
              >
                <option value="product_type">Tipo de produto</option>
                <option value="remuneration_mode">Indexador</option>
              </select>
            </label>
          )}
          <button type="button" className="button button-secondary chart-reset" onClick={resetDashboardFilters}>
            Limpar filtros
          </button>
          </div>
        </details>
        </>
        )}
        {isProjectionsPage && (
        <>
        <details className="projection-controls">
          <summary>
            Estimativa do app até {dashboard ? formatDate(dashboard.forecast_date) : '—'}
            :{' '}
            {forecastSummaryValue === null || forecastSummaryValue === undefined
              ? 'valor indisponível'
              : formatCurrency(forecastSummaryValue)}
            {' '}({basis === 'gross' ? 'bruto' : 'líquido estimado'})
          </summary>
          <div className="projection-controls-fields">
            <label className="chart-filter-control">
              Projetar até
              <select
                value={period}
                onChange={(event) =>
                  updateDashboardState(() => setPeriod(event.target.value as ForecastPeriod))
                }
              >
                <option value="month">Fim deste mês</option>
                <option value="year">Fim deste ano</option>
                <option value="custom">Escolher data</option>
              </select>
            </label>
            {period === 'custom' && (
              <label className="chart-filter-control">
                Data final
                <input
                  required
                  type="date"
                  value={customTargetDate}
                  onChange={(event) =>
                    updateDashboardState(() => setCustomTargetDate(event.target.value))
                  }
                />
              </label>
            )}
          </div>
        </details>
        {chartView === 'portfolio' && (
          <details className="contribution-simulator-controls">
            <summary>Simulador de aportes (hipótese)</summary>
            <form
              className="contribution-simulator-fields"
              onSubmit={handleSimulateContributions}
            >
              <label className="chart-filter-control">
                Valor mensal
                <input
                  required
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={contributionSimulationForm.monthly_amount}
                  onChange={(event) =>
                    setContributionSimulationForm((current) => ({
                      ...current,
                      monthly_amount: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="chart-filter-control">
                Dia do mês
                <input
                  required
                  type="number"
                  min="1"
                  max="31"
                  step="1"
                  value={contributionSimulationForm.day}
                  onChange={(event) =>
                    setContributionSimulationForm((current) => ({
                      ...current,
                      day: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="chart-filter-control">
                Data de início
                <input
                  required
                  type="date"
                  value={contributionSimulationForm.start_date}
                  onChange={(event) =>
                    setContributionSimulationForm((current) => ({
                      ...current,
                      start_date: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="chart-filter-control">
                Data final
                <input
                  required
                  type="date"
                  min={simulationToday}
                  max={simulationMaxDate}
                  value={contributionSimulationEndDate}
                  onChange={(event) =>
                    setContributionSimulationForm((current) => ({
                      ...current,
                      end_date: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="chart-filter-control">
                Produto
                <select
                  value={contributionSimulationForm.product_type}
                  onChange={(event) =>
                    setContributionSimulationForm((current) => ({
                      ...current,
                      product_type: event.target.value as ProductType,
                    }))
                  }
                >
                  <option value="CDB">CDB</option>
                  <option value="LCI">LCI</option>
                  <option value="LCA">LCA</option>
                </select>
              </label>
              <label className="chart-filter-control">
                Indexador
                <select
                  value={contributionSimulationForm.remuneration_mode}
                  onChange={(event) =>
                    setContributionSimulationForm((current) => ({
                      ...current,
                      remuneration_mode: event.target.value as RemunerationMode,
                    }))
                  }
                >
                  <option value="fixed">Prefixado</option>
                  <option value="cdi_percent">% do CDI</option>
                  <option value="ipca_plus">IPCA + taxa</option>
                </select>
              </label>
              <label className="chart-filter-control">
                {getRateLabel(contributionSimulationForm.remuneration_mode)}
                <input
                  required
                  type="number"
                  min="0"
                  step="0.000001"
                  value={contributionSimulationForm.contract_rate}
                  onChange={(event) =>
                    setContributionSimulationForm((current) => ({
                      ...current,
                      contract_rate: event.target.value,
                    }))
                  }
                />
              </label>
              <div className="contribution-simulator-actions">
                <button
                  type="submit"
                  className="button button-primary"
                  disabled={
                    dashboardLoading ||
                    !contributionSimulationEndDate ||
                    Boolean(contributionSimulationValidation)
                  }
                >
                  {dashboardLoading && appliedContributionSimulation
                    ? 'Calculando…'
                    : 'Simular'}
                </button>
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={clearContributionSimulation}
                >
                  Limpar
                </button>
              </div>
              {(contributionSimulationFormError || contributionSimulationValidation) && (
                <p className="contribution-simulator-error" role="alert">
                  {contributionSimulationFormError || contributionSimulationValidation}
                </p>
              )}
              <p className="contribution-simulator-note">
                Hipótese; não é previsão, recomendação ou garantia. Premissa: CDI futuro
                constante na última taxa publicada. Cada aporte é reavaliado em cada ponto
                como se resgatado na data de referência;
                liquidez e carência são ignoradas. Os filtros afetam somente a carteira
                realista, não os aportes simulados.
              </p>
              {dashboardLoading && appliedContributionSimulation && (
                <p className="contribution-simulator-status" role="status">
                  Calculando a hipótese…
                </p>
              )}
              {dashboard?.chart?.contribution_simulation?.status === 'unavailable' && (
                <p className="contribution-simulator-error" role="alert">
                  Não foi possível calcular a simulação: {dashboard.chart.contribution_simulation.message}
                </p>
              )}
              {dashboard?.chart?.contribution_simulation?.status === 'ready' && (
                <div className="contribution-simulator-summary" role="status">
                  <strong>Resumo da hipótese em {formatDate(dashboard.chart.contribution_simulation.end_date ?? '')}</strong>
                  <span>
                    Aportes: {dashboard.chart.contribution_simulation.contribution_count}
                    ; total aportado: {formatCurrency(dashboard.chart.contribution_simulation.total_contributed)}
                  </span>
                  <span>
                    Rendimento estimado dos aportes, bruto:{' '}
                    {formatCurrency(dashboard.chart.contribution_simulation.gross_earnings)}
                    ; líquido: {formatCurrency(dashboard.chart.contribution_simulation.net_earnings)}
                  </span>
                  <span>
                    Patrimônio simulado, bruto:{' '}
                    {formatCurrency(dashboard.chart.contribution_simulation.simulated_portfolio_gross_value)}
                    ; líquido:{' '}
                    {formatCurrency(dashboard.chart.contribution_simulation.simulated_portfolio_net_value)}
                  </span>
                </div>
              )}
            </form>
          </details>
        )}
        {historyPeriod === 'custom' && (!historyStart || !historyEnd) && (
          <p className="chart-filter-note" role="status">
            Informe as duas datas para aplicar o intervalo personalizado; enquanto isso, o histórico completo é exibido.
          </p>
        )}
        </>
        )}
        <InvestmentChart
          dashboard={dashboard}
          loading={dashboardLoading}
          error={error}
          compact={isOverviewPage}
          colorBy={colorBy}
          investmentLabels={investmentLabels}
          renewalScenarioEnabled={renewalScenarioEnabled}
          onRenewalScenarioChange={(enabled) =>
            updateDashboardState(() => setRenewalScenarioEnabled(enabled))
          }
          contributionSimulationVisible={contributionSimulationVisible}
          onContributionSimulationVisibilityChange={setContributionSimulationVisible}
        />
      </section>
      </>
      )}

      {isOverviewPage && (
      <section className="indicator-panel">
        <div>
          <h2>Indicadores</h2>
        </div>
        <div className="indicator-tags">
          <span className={dashboard?.indicator_status.cdi.stale ? 'indicator-stale' : dashboard?.indicator_status.cdi.available ? 'indicator-ready' : ''}>
            CDI: {dashboard?.indicator_status.cdi.latest_date
              ? `${formatDate(dashboard.indicator_status.cdi.latest_date)}${dashboard.indicator_status.cdi.stale ? ' (desatualizado)' : ''}`
              : 'indisponível'}
          </span>
          <span className={dashboard?.indicator_status.ipca.stale ? 'indicator-stale' : dashboard?.indicator_status.ipca.available ? 'indicator-ready' : ''}>
            IPCA: {dashboard?.indicator_status.ipca.latest_date
              ? `${formatDate(dashboard.indicator_status.ipca.latest_date)}${dashboard.indicator_status.ipca.stale ? ' (desatualizado)' : ''}`
              : 'indisponível'}
          </span>
        </div>
        <p className="indicator-status">
          CDI e IPCA consultados no Banco Central quando necessários e armazenados em cache local.
          {' '}<a href="/data">Ver dados e premissas</a>
        </p>
      </section>
      )}

      {(isInvestmentFormPage || isInvestmentListPage) && (
      <div className="content-grid investment-content-grid">
        {isInvestmentFormPage &&
          route.formMode === 'edit' &&
          !editTargetExists && (
          <section className="panel empty-state" role={loading ? 'status' : 'alert'}>
            {loading ? (
              <strong>Carregando investimento…</strong>
            ) : (
              <>
                <strong>Investimento não encontrado ou arquivado.</strong>
                <p>Abra um investimento ativo para editá-lo.</p>
                <a className="button button-secondary" href="/investments">Ver investimentos</a>
              </>
            )}
          </section>
        )}
        {isInvestmentFormPage &&
          (route.formMode === 'create' || editTargetExists) && (
        <section className="panel investment-panel">
          <div className="section-heading">
            <div>
              <p className="eyebrow">{effectiveEditingInvestmentId === null ? 'Nova aplicação' : 'Alteração'}</p>
              <h2>{formTitle}</h2>
            </div>
          </div>

          <form className="investment-form" onSubmit={(event) => void handleSaveInvestment(event)}>
            <label>
              Produto
              <select
                value={formValues.product_type}
                onChange={(event) => updateForm('product_type', event.target.value as InvestmentCreate['product_type'])}
              >
                <option value="CDB">CDB</option>
                <option value="LCI">LCI</option>
                <option value="LCA">LCA</option>
              </select>
            </label>
            <label>
              Instituição emissora
              <input required maxLength={120} value={formValues.issuer} onChange={(event) => updateForm('issuer', event.target.value)} placeholder="Ex.: Banco emissor" />
            </label>
            <label className="field-wide">
              Nome ou apelido <span className="optional">(opcional)</span>
              <input maxLength={120} value={formValues.name} onChange={(event) => updateForm('name', event.target.value)} placeholder="Ex.: Reserva de médio prazo" />
            </label>
            <label>
              Valor aplicado (R$)
              <input required type="number" min="0.01" step="0.01" value={formValues.principal} onChange={(event) => updateForm('principal', event.target.value)} placeholder="0,00" />
            </label>
            <label>
              Data da aplicação
              <input required type="date" value={formValues.application_date} onChange={(event) => updateForm('application_date', event.target.value)} />
            </label>
            <label>
              Vencimento
              <input required type="date" value={formValues.maturity_date} onChange={(event) => updateForm('maturity_date', event.target.value)} />
            </label>
            <label>
              Remuneração
              <select value={formValues.remuneration_mode} onChange={(event) => updateForm('remuneration_mode', event.target.value as InvestmentCreate['remuneration_mode'])}>
                <option value="cdi_percent">% do CDI</option>
                <option value="fixed">Prefixado</option>
                <option value="ipca_plus">IPCA + taxa</option>
              </select>
            </label>
            <label>
              {getRateLabel(formValues.remuneration_mode)}
              <input required type="number" min="0" step="0.000001" value={formValues.contract_rate} onChange={(event) => updateForm('contract_rate', event.target.value)} placeholder={getRateDescription(formValues.remuneration_mode)} />
            </label>
            <label>
              Liquidez
              <select value={formValues.liquidity_mode} onChange={(event) => updateForm('liquidity_mode', event.target.value as InvestmentCreate['liquidity_mode'])}>
                <option value="daily">Diária</option>
                <option value="after_date">Após carência</option>
                <option value="maturity_only">No vencimento</option>
              </select>
            </label>
            {formValues.liquidity_mode === 'after_date' && (
              <label>
                Primeira data de resgate
                <input required type="date" value={formValues.first_redemption_date} onChange={(event) => updateForm('first_redemption_date', event.target.value)} />
              </label>
            )}
            <label>
              Prazo de liquidação (dias úteis)
              <input type="number" min="0" max="30" value={formValues.settlement_days} onChange={(event) => updateForm('settlement_days', event.target.value)} placeholder="Opcional" />
            </label>
            <label className="field-wide">
              Observações de liquidez <span className="optional">(opcional)</span>
              <textarea maxLength={500} rows={2} value={formValues.liquidity_notes} onChange={(event) => updateForm('liquidity_notes', event.target.value)} placeholder="Carência, regras de resgate ou outras condições." />
            </label>
            <div className="form-footer field-wide">
              <span>Não informe credenciais ou números de conta.</span>
              <div className="form-actions">
                {effectiveEditingInvestmentId !== null && (
                  <button className="button button-secondary" type="button" onClick={stopEditing}>Cancelar</button>
                )}
                <button className="button button-primary" disabled={saving}>
                  {saving ? 'Salvando…' : effectiveEditingInvestmentId === null ? 'Salvar investimento' : 'Salvar alterações'}
                </button>
              </div>
            </div>
          </form>
        </section>
        )}

        {isInvestmentListPage && (
        <section className="panel portfolio-panel">
          <div className="section-heading">
            <div>
              <h2>Aplicações cadastradas</h2>
            </div>
            <span className="count-badge">{visibleInvestmentResults.length}</span>
          </div>

          <div className="investment-list-controls">
            <label>
              Buscar
              <input
                type="search"
                value={investmentSearch}
                onChange={(event) => setInvestmentSearch(event.target.value)}
                placeholder="Nome, emissora ou produto"
              />
            </label>
            <label>
              Produto
              <select
                value={investmentProductFilter}
                onChange={(event) =>
                  setInvestmentProductFilter(event.target.value as ProductType | 'all')
                }
              >
                <option value="all">Todos</option>
                <option value="CDB">CDB</option>
                <option value="LCI">LCI</option>
                <option value="LCA">LCA</option>
              </select>
            </label>
            <label>
              Estado
              <select
                value={investmentStatusFilter}
                onChange={(event) =>
                  setInvestmentStatusFilter(event.target.value as InvestmentStatus | 'all')
                }
              >
                <option value="all">Todos</option>
                <option value="earning">Rendendo</option>
                <option value="blocked">Bloqueada</option>
                <option value="upcoming">Vence em breve</option>
                <option value="expired">Vencida</option>
                <option value="not_started">Ainda não iniciada</option>
              </select>
            </label>
            <label>
              Exibir valores
              <select
                value={investmentBasis}
                onChange={(event) =>
                  setInvestmentBasis(event.target.value as DashboardBasis)
                }
              >
                <option value="gross">Bruto</option>
                <option value="net">Líquido estimado resgatável</option>
              </select>
            </label>
          </div>

          {loading ? (
            <p className="empty-state">Carregando dados locais…</p>
          ) : investments.length === 0 ? (
            <div className="empty-state">
              <span className="empty-icon">+</span>
              <strong>Sua carteira começa aqui</strong>
              <p>Cadastre uma aplicação para vê-la nesta lista.</p>
            </div>
          ) : visibleInvestmentResults.length === 0 ? (
            <div className="empty-state" role="status">
              <strong>Nenhuma aplicação corresponde aos filtros.</strong>
              <p>Altere ou limpe os filtros avançados para ver outras aplicações.</p>
            </div>
          ) : (
            <div
              className="investment-table-scroll"
              role="region"
              aria-label="Tabela de aplicações. Role horizontalmente em telas pequenas."
              tabIndex={0}
            >
              <table className="investment-table">
                <thead>
                  <tr>
                    {([
                      ['label', 'Aplicação'],
                      ['principal', 'Aplicado'],
                      ['current_value', `Valor estimado hoje (${investmentBasis === 'gross' ? 'bruto' : 'líquido resgatável'})`],
                      ['return_percent', 'Rendimento %'],
                      ['maturity_date', 'Vencimento'],
                      ['status', 'Estado'],
                    ] as const).map(([key, title]) => (
                      <th
                        key={key}
                        scope="col"
                        aria-sort={
                          investmentSortKey === key
                            ? investmentSortDirection
                            : 'none'
                        }
                      >
                        <button
                          type="button"
                          className="investment-sort"
                          onClick={() => sortInvestmentsBy(key)}
                        >
                          {title}
                          <span aria-hidden="true">
                            {investmentSortKey === key
                              ? investmentSortDirection === 'ascending' ? ' ▲' : ' ▼'
                              : ' ↕'}
                          </span>
                        </button>
                      </th>
                    ))}
                    <th scope="col">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleInvestmentResults.map((result) => {
                    const investment = result.investment
                    const status = getInvestmentStatus(
                      investment,
                      dashboard?.valuation_as_of ?? '',
                    )
                    const displayValue = getInvestmentValue(
                      result,
                      dashboard?.valuation_as_of ?? '',
                      investmentBasis,
                    )
                    const returnPercent = getInvestmentReturnPercent(
                      result,
                      dashboard?.valuation_as_of ?? '',
                      investmentBasis,
                    )
                    const daysUntilMaturity = getDaysUntilMaturity(
                      investment.maturity_date,
                      dashboard?.valuation_as_of ?? '',
                    )
                    const isRedeemable = isInvestmentRedeemable(
                      investment,
                      dashboard?.valuation_as_of ?? '',
                    )
                    return (
                      <tr
                        key={investment.id}
                        className={status === 'upcoming' ? 'investment-row-upcoming' : ''}
                      >
                        <td data-label="Aplicação">
                          <a
                            className="investment-table-name investment-detail-link"
                            href={`/investments/${investment.id}`}
                          >
                            {investmentLabels.get(investment.id) ?? investment.issuer}
                          </a>
                          <small className="investment-table-issuer">{investment.issuer}</small>
                          <a
                            className="text-button"
                            href={`/precision?investment_id=${investment.id}`}
                          >
                            Registrar valor
                          </a>
                        </td>
                        <td data-label="Aplicado">{formatCurrency(investment.principal)}</td>
                        <td data-label="Valor hoje">
                          {investmentBasis === 'net' &&
                          status !== 'not_started' &&
                          !isRedeemable
                            ? 'Bloqueado'
                            : displayValue === null
                              ? 'Indisponível'
                              : formatCurrency(displayValue)}
                        </td>
                        <td data-label="Rendimento %">
                          {returnPercent === null ? 'Indisponível' : formatPercentage(returnPercent)}
                        </td>
                        <td data-label="Vencimento">
                          {formatDate(investment.maturity_date)}
                          {daysUntilMaturity > 0 && daysUntilMaturity <= 30 && (
                            <small className="investment-due-days">em {daysUntilMaturity} dias</small>
                          )}
                        </td>
                        <td data-label="Estado">
                          <span className={`investment-status investment-status-${status}`}>
                            <span aria-hidden="true">
                              {status === 'expired' ? '●' : status === 'upcoming' ? '▲' : status === 'blocked' ? '■' : '●'}
                            </span>
                            {investmentStatusLabel(status)}
                          </span>
                          <div style={{ marginTop: '2px' }}>
                            <span
                              style={{
                                display: 'inline-block',
                                fontSize: '11px',
                                padding: '1px 6px',
                                borderRadius: '4px',
                                fontWeight: 600,
                                background: isRedeemable ? 'var(--color-positive-bg, #e6f4ea)' : 'var(--color-muted-bg, #f1f3f4)',
                                color: isRedeemable ? 'var(--color-positive, #137333)' : 'var(--color-muted, #5f6368)',
                              }}
                            >
                              {isRedeemable ? 'Resgatável' : 'Bloqueado'}
                            </span>
                          </div>
                        </td>
                        <td data-label="Ações">
                          <div className="investment-actions">
                            <button className="text-button" onClick={() => startEditing(investment)}>
                              Editar
                            </button>
                            <button
                              className="text-button text-button-danger"
                              onClick={() => void handleArchive(investment, true)}
                              disabled={saving}
                            >
                              Arquivar
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          <button className="text-button archived-toggle" onClick={() => setShowArchived((value) => !value)}>
            {showArchived ? 'Ocultar arquivados' : 'Ver investimentos arquivados'}
          </button>
          {showArchived && archivedInvestments.length > 0 && (
            <div className="archived-list">
              <h3>Investimentos arquivados</h3>
              {archivedInvestments.map((investment) => (
                <div className="archived-row" key={investment.id}>
                  <a href={`/investments/${investment.id}`}>
                    {investment.name || investment.issuer}, {investment.product_type}
                  </a>
                  <div className="form-actions">
                    <button className="text-button" onClick={() => void handleArchive(investment, false)} disabled={saving}>Restaurar</button>
                    <button className="text-button text-button-danger" onClick={() => void handlePermanentDelete(investment)} disabled={saving}>Excluir definitivamente</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
        )}
      </div>
      )}

      {route.page === 'investment-detail' && (
        <section className="panel investment-detail">
          {loading ? (
            <p className="empty-state" role="status">Carregando investimento…</p>
          ) : !detailInvestment ? (
            <div className="empty-state" role="status">
              <strong>Investimento não encontrado.</strong>
              <p>Confira o endereço ou volte à lista de investimentos.</p>
              <a className="button button-secondary" href="/investments">Ver investimentos</a>
            </div>
          ) : (
            <>
              <div className="section-heading">
                <div>
                  <p className="eyebrow">{detailInvestment.product_type} de {detailInvestment.issuer}</p>
                  <h2>{investmentLabels.get(detailInvestment.id) ?? detailInvestment.name ?? detailInvestment.issuer}</h2>
                </div>
                <span className={`investment-status investment-status-${getInvestmentStatus(detailInvestment, dashboard?.valuation_as_of ?? '')}`}>
                  {investmentStatusLabel(getInvestmentStatus(detailInvestment, dashboard?.valuation_as_of ?? ''))}
                </span>
              </div>

              {detailResult?.status === 'unavailable' && (
                <p className="investment-warning" role="status">{detailResult.message}</p>
              )}
              {error && !dashboard && (
                <p className="message message-error" role="alert">{error}</p>
              )}

              <dl className="investment-detail-facts">
                <div><dt>Aplicado</dt><dd>{formatCurrency(detailInvestment.principal)}</dd></div>
                <div><dt>Estimativa atual bruta</dt><dd>{dashboardLoading || error ? 'Indisponível' : detailInvestment.is_archived ? 'Arquivado' : formatCurrency(detailResult?.current_gross)}</dd></div>
                <div><dt>Estimativa atual líquida resgatável</dt><dd>{dashboardLoading || error ? 'Indisponível' : detailInvestment.is_archived ? 'Arquivado' : !isInvestmentRedeemable(detailInvestment, dashboard?.valuation_as_of ?? '') ? 'Bloqueado' : formatCurrency(detailResult?.current_net)}</dd></div>
                <div><dt>Estimativa bruta no vencimento</dt><dd>{dashboardLoading || error ? 'Indisponível' : detailInvestment.is_archived ? 'Arquivado' : formatCurrency(detailResult?.forecast_gross)}</dd></div>
                <div><dt>Estimativa líquida no vencimento</dt><dd>{dashboardLoading || error ? 'Indisponível' : detailInvestment.is_archived ? 'Arquivado' : formatCurrency(detailResult?.forecast_net)}</dd></div>
                <div><dt>Aplicação</dt><dd>{formatDate(detailInvestment.application_date)}</dd></div>
                <div><dt>Vencimento</dt><dd>{formatDate(detailInvestment.maturity_date)}</dd></div>
                <div><dt>Remuneração</dt><dd>{detailInvestment.contract_rate}% {
                  detailInvestment.remuneration_mode === 'cdi_percent'
                    ? 'do CDI'
                    : detailInvestment.remuneration_mode === 'ipca_plus'
                      ? 'acima do IPCA'
                      : 'ao ano prefixada'
                }</dd></div>
                <div><dt>Liquidez</dt><dd>{getLiquidityLabel(detailInvestment.liquidity_mode)}</dd></div>
                {detailInvestment.first_redemption_date && (
                  <div><dt>Primeiro resgate</dt><dd>{formatDate(detailInvestment.first_redemption_date)}</dd></div>
                )}
                {detailInvestment.settlement_days !== null && (
                  <div><dt>Liquidação</dt><dd>{detailInvestment.settlement_days} dias úteis</dd></div>
                )}
              </dl>

              {detailInvestment.liquidity_notes && (
                <section>
                  <h3>Observações de liquidez</h3>
                  <p>{detailInvestment.liquidity_notes}</p>
                </section>
              )}
              <section>
                <h3>Como o app estimou</h3>
                {detailResult?.assumptions.length ? (
                  <ul>{detailResult.assumptions.map((item) => <li key={item}>{item}</li>)}</ul>
                ) : (
                  <p>
                    {detailResult?.status === 'unavailable'
                      ? detailResult.message
                      : 'Não há premissas adicionais retornadas para esta aplicação.'}
                  </p>
                )}
                <p className="chart-filter-note">
                  Estimativas informativas na data de referência {dashboard?.valuation_as_of
                    ? formatDate(dashboard.valuation_as_of)
                    : '—'}; não são cotação de resgate.
                </p>
              </section>

              <section>
                <div className="section-heading">
                  <h3>Valores observados na corretora</h3>
                  <a
                    className="button button-secondary"
                    href={`/precision?investment_id=${detailInvestment.id}`}
                  >
                    Registrar valor
                  </a>
                </div>
                {detailObservationsLoading ? (
                  <p role="status">Carregando observações…</p>
                ) : detailObservationsError ? (
                  <p role="alert">{detailObservationsError}</p>
                ) : detailObservations.length ? (
                  <ul className="precision-history">
                    {detailObservations.map((item) => (
                      <li key={item.id}>
                        {formatDate(item.observed_on)}; bruto {formatCurrency(item.gross_value)}
                        ; estimativa bruta {formatCurrency(item.estimate_gross)}
                        ; líquido {formatCurrency(item.net_value)}
                        ; estimativa líquida {formatCurrency(item.estimate_net)}
                        {item.notes ? `; ${item.notes}` : ''}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>Nenhum valor da corretora foi registrado para esta aplicação.</p>
                )}
              </section>

              <div className="investment-actions investment-detail-actions">
                {!detailInvestment.is_archived && (
                  <>
                    <a className="button button-secondary" href={`/investments/${detailInvestment.id}/edit`}>Editar</a>
                    <button
                      className="button button-secondary"
                      type="button"
                      disabled={saving}
                      onClick={() => void handleArchive(detailInvestment, true)}
                    >
                      Arquivar
                    </button>
                  </>
                )}
                {detailInvestment.is_archived && (
                  <>
                    <button
                      className="button button-secondary"
                      type="button"
                      disabled={saving}
                      onClick={() => void handleArchive(detailInvestment, false)}
                    >
                      Restaurar
                    </button>
                    <button
                      className="button button-secondary text-button-danger"
                      type="button"
                      disabled={saving}
                      onClick={() => void handlePermanentDelete(detailInvestment)}
                    >
                      Excluir definitivamente
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </section>
      )}

      {isPrecisionPage && (
        <div className="precision-screen">
          <section className="panel">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Registro manual</p>
                <h2>Valor observado na corretora</h2>
              </div>
            </div>
            {loading ? (
              <p className="empty-state" role="status">Carregando investimentos…</p>
            ) : investments.length === 0 ? (
              <div className="empty-state">
                <strong>Cadastre um investimento antes de registrar um valor.</strong>
                <p>O registro da corretora fica associado a uma aplicação existente.</p>
                <a className="button button-primary" href="/investments/new">Novo investimento</a>
              </div>
            ) : (
              <form className="precision-form" onSubmit={(event) => void handleCreateObservation(event)}>
                <label className="field-wide">
                  Investimento
                  <select
                    required
                    value={selectedObservationInvestmentId ?? ''}
                    onChange={(event) => {
                      const investmentId = event.target.value ? Number(event.target.value) : null
                      navigate('/precision')
                      setObservationInvestmentId(investmentId)
                      const target = dashboard?.investments.find((item) => item.investment.id === investmentId)
                      setObservation({
                        observed_on: dashboard?.valuation_as_of ?? getTodayInputDate(),
                        gross_value: target?.current_gross ?? '',
                        net_value: target?.current_net ?? '',
                        notes: '',
                      })
                    }}
                  >
                    <option value="">Selecione um investimento</option>
                    {investments.map((investment) => (
                      <option key={investment.id} value={investment.id}>
                        {investmentLabels.get(investment.id) ?? investment.issuer}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Data observada
                  <input
                    required
                    type="date"
                    value={currentObservation.observed_on}
                    onChange={(event) => setObservation((current) => ({
                      ...current,
                      observed_on: event.target.value,
                    }))}
                  />
                </label>
                <label>
                  Valor bruto (R$)
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={observation.gross_value}
                    onChange={(event) => setObservation((current) => ({
                      ...current,
                      gross_value: event.target.value,
                    }))}
                    placeholder="Opcional"
                  />
                </label>
                <label>
                  Valor líquido (R$)
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={observation.net_value}
                    onChange={(event) => setObservation((current) => ({
                      ...current,
                      net_value: event.target.value,
                    }))}
                    placeholder="Opcional"
                  />
                </label>
                <label className="field-wide">
                  Observação ou fonte <span className="optional">(opcional)</span>
                  <textarea
                    rows={2}
                    maxLength={500}
                    value={observation.notes}
                    onChange={(event) => setObservation((current) => ({
                      ...current,
                      notes: event.target.value,
                    }))}
                  />
                </label>
                {precisionResult?.status === 'unavailable' && (
                  <p className="investment-warning field-wide" role="status">
                    A estimativa para a data observada não está disponível: {precisionResult.message}
                  </p>
                )}
                <div className="observation-actions">
                  <button
                    className="button button-primary"
                    disabled={saving || selectedObservationInvestmentId === null}
                  >
                    {saving ? 'Salvando…' : 'Salvar valor observado'}
                  </button>
                  {precisionResult && (precisionResult.current_gross || precisionResult.current_net) && (
                    <button
                      type="button"
                      className="button button-secondary"
                      onClick={() => setObservation((current) => ({
                        ...current,
                        gross_value: precisionResult.current_gross ?? current.gross_value,
                        net_value: precisionResult.current_net ?? current.net_value,
                      }))}
                    >
                      Preencher com estimativa de hoje
                    </button>
                  )}
                </div>
              </form>
            )}
          </section>

          <section className="panel">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Histórico preservado</p>
                <h2>Estimativa × valor observado</h2>
              </div>
            </div>
            {!selectedObservationInvestmentId ? (
              <p className="empty-state">Selecione um investimento para consultar as observações disponíveis.</p>
            ) : precisionResult?.observations.length ? (
              <div className="investment-table-scroll">
                <table className="investment-table precision-table">
                  <thead>
                    <tr>
                      <th scope="col">Data</th>
                      <th scope="col">Bruto observado</th>
                      <th scope="col">Bruto estimado</th>
                      <th scope="col">Líquido observado</th>
                      <th scope="col">Líquido estimado</th>
                      <th scope="col">Estado da estimativa</th>
                    </tr>
                  </thead>
                  <tbody>
                    {precisionResult.observations.map((item) => (
                      <tr key={item.id}>
                        <td data-label="Data">{formatDate(item.observed_on)}</td>
                        <td data-label="Bruto observado">{formatCurrency(item.gross_value)}</td>
                        <td data-label="Bruto estimado">{formatCurrency(item.estimate_gross)}</td>
                        <td data-label="Líquido observado">{formatCurrency(item.net_value)}</td>
                        <td data-label="Líquido estimado">{formatCurrency(item.estimate_net)}</td>
                        <td data-label="Estado da estimativa">
                          {item.estimate_status === 'calculated'
                            ? 'Calculada'
                            : item.estimate_status === 'unavailable'
                              ? item.estimate_message ?? 'Indisponível'
                              : 'Não calculada'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="empty-state">
                <strong>Nenhum valor observado para este investimento.</strong>
                <p>Registre os valores bruto e/ou líquido disponíveis na plataforma da corretora.</p>
              </div>
            )}
            <p className="chart-filter-note">
              As estimativas salvas são preservadas para a mesma data da observação. Métricas de erro ainda não são apresentadas pelo app.
            </p>
          </section>
        </div>
      )}

      {isDataPage && (
        <div className="data-screen">
          <section className="panel">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Séries econômicas consultadas</p>
                <h2>Estado dos indicadores</h2>
              </div>
            </div>
            <div className="indicator-detail-grid">
              {(['cdi', 'ipca'] as const).map((key) => {
                const indicator = dashboard?.indicator_status[key]
                return (
                  <article className="indicator-detail-card" key={key}>
                    <h3>{key.toUpperCase()}</h3>
                    {dashboardLoading ? (
                      <p role="status">Carregando estado do indicador…</p>
                    ) : error && !indicator ? (
                      <p role="alert">{error}</p>
                    ) : (
                      <>
                        <p>
                          Último valor observado: {formatIndicatorReading(indicator?.latest_value, indicator?.unit)}
                        </p>
                        <p>
                          Última data disponível: {indicator?.latest_date
                            ? formatDate(indicator.latest_date)
                            : 'indisponível'}
                        </p>
                        {indicator?.latest_date && dashboard?.valuation_as_of && (
                          <p>Idade da observação: {formatIndicatorAge(indicator.latest_date, dashboard.valuation_as_of)}</p>
                        )}
                        <p>
                          Estado: {indicator?.stale
                            ? 'desatualizado; usando cache disponível'
                            : indicator?.available
                              ? 'disponível'
                              : 'indisponível'}
                        </p>
                        {indicator?.error && <p role="alert">{indicator.error}</p>}
                        <p>Fonte consultada pelo app: Banco Central do Brasil (SGS).</p>
                      </>
                    )}
                  </article>
                )
              })}
            </div>
            <p className="chart-filter-note">
              O valor mostrado é a última observação usada nas estimativas, na unidade que o cálculo já aplica: CDI em % ao dia e IPCA em % ao mês. Não é uma taxa anualizada.
            </p>
          </section>

          <section className="panel">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Premissas disponíveis</p>
                <h2>Como interpretar estimativas e projeções</h2>
              </div>
            </div>
            {dashboardLoading ? (
              <p role="status">Carregando premissas…</p>
            ) : dashboard?.projection_note ? (
              <p>{dashboard.projection_note}</p>
            ) : (
              <p role="alert">{error || 'Não foi possível carregar as premissas atuais.'}</p>
            )}
          </section>

          <section className="panel">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Segurança e portabilidade</p>
                <h2>Backup dos dados locais</h2>
              </div>
            </div>
            <p className="chart-filter-note">
              Exporte todos os seus investimentos, observações e cache de indicadores em um arquivo JSON ou restaure a partir de um backup anterior.
            </p>
            <div className="form-actions" style={{ marginTop: '12px' }}>
              <button
                type="button"
                className="button button-primary"
                onClick={() => void handleExportBackup()}
                disabled={saving}
              >
                Exportar backup JSON
              </button>
              <label className="button button-secondary" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}>
                Restaurar backup JSON
                <input
                  type="file"
                  accept="application/json,.json"
                  style={{ display: 'none' }}
                  disabled={saving}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    if (file) void handleImportBackup(file)
                    event.target.value = ''
                  }}
                />
              </label>
            </div>
          </section>

          <section className="panel chart-glossary">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Consulta</p>
                <h2>Glossário</h2>
              </div>
            </div>
            <dl>
              <dt>Valor que anotei da corretora</dt>
              <dd>Valor observado que você registrou; não é recalculado pelo app.</dd>
              <dt>Estimativa do app</dt>
              <dd>Valor calculado para a data, indicativo e sujeito às premissas disponíveis.</dd>
              <dt>Bruto e líquido</dt>
              <dd>
                Bruto antes de impostos; líquido é uma estimativa de resgate e só aparece quando
                a aplicação está resgatável.
              </dd>
              <dt>Base 100</dt>
              <dd>Compara a evolução proporcional das aplicações a partir de um mesmo ponto inicial.</dd>
            </dl>
          </section>
        </div>
      )}

      {route.page === 'not-found' && (
        <section className="panel empty-state">
          <strong>Página não encontrada.</strong>
          <p>Use a navegação para abrir uma das telas disponíveis.</p>
          <a className="button button-primary" href="/">Ir para a visão geral</a>
        </section>
      )}

      <footer className="disclaimer">
        <span className="disclaimer-mark">i</span>
        <p>
          Os valores calculados são estimativas informativas, não são cotação nem garantia. A projeção mantém as taxas conhecidas constantes, não prevê alterações de mercado e não substitui o valor de resgate da instituição. Investimentos arquivados mantêm seu histórico; a exclusão definitiva remove também os valores observados.
        </p>
      </footer>
      </main>
    </div>
  )
}

export default App
