import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getAdvancedFilterCount,
  filterDashboardInvestments,
  getDaysUntilMaturity,
  getInvestmentLabels,
  getInvestmentReturnPercent,
  getInvestmentStatus,
  getInvestmentValue,
  getPortfolioReturnPercent,
} from '../src/dashboardPresentation.ts'

function investment(overrides = {}) {
  return {
    id: 1,
    product_type: 'CDB',
    issuer: 'Banco A',
    name: null,
    principal: '1000.00',
    application_date: '2026-01-01',
    maturity_date: '2027-03-15',
    remuneration_mode: 'cdi_percent',
    contract_rate: '110',
    liquidity_mode: 'daily',
    first_redemption_date: '2026-01-01',
    settlement_days: 0,
    liquidity_notes: '',
    is_archived: false,
    created_at: '2026-01-01T00:00:00',
    ...overrides,
  }
}

function dashboardInvestment(value = investment(), overrides = {}) {
  return {
    investment: value,
    observations: [],
    current_gross: '1050.00',
    current_net: '1040.00',
    current_earnings: '50.00',
    forecast_gross: '1060.00',
    forecast_net: '1050.00',
    forecast_earnings: '10.00',
    status: 'ok',
    message: null,
    assumptions: [],
    ...overrides,
  }
}

test('generated labels are readable and distinguish duplicates', () => {
  const labels = getInvestmentLabels([
    investment({ id: 2 }),
    investment({ id: 1 }),
    investment({ id: 3, issuer: 'Banco B' }),
    investment({ id: 4, name: 'Reserva' }),
    investment({ id: 5, name: 'Reserva' }),
  ])

  assert.equal(labels.get(1), 'CDB 110% CDI, vence 03/2027 (Banco A), aplicação 1')
  assert.equal(labels.get(2), 'CDB 110% CDI, vence 03/2027 (Banco A), aplicação 2')
  assert.equal(labels.get(3), 'CDB 110% CDI, vence 03/2027 (Banco B)')
  assert.equal(labels.get(4), 'Reserva (Banco A), aplicação 1')
  assert.equal(labels.get(5), 'Reserva (Banco A), aplicação 2')
})

test('aliases are used when unique and generated remuneration labels cover modes', () => {
  const labels = getInvestmentLabels([
    investment({ id: 1, name: 'Reserva' }),
    investment({ id: 2, remuneration_mode: 'fixed', contract_rate: '12.5' }),
    investment({ id: 3, product_type: 'LCI', remuneration_mode: 'ipca_plus', contract_rate: '6.25' }),
  ])

  assert.equal(labels.get(1), 'Reserva')
  assert.equal(labels.get(2), 'CDB 12,5% a.a. prefixado, vence 03/2027')
  assert.equal(labels.get(3), 'LCI IPCA + 6,25% a.a., vence 03/2027')
})

test('days until maturity use calendar days without timezone drift', () => {
  assert.equal(getDaysUntilMaturity('2027-01-01', '2026-12-19'), 13)
  assert.equal(getDaysUntilMaturity('2026-12-18', '2026-12-19'), -1)
})

test('investment states prioritize not-started, expired, near maturity, then liquidity', () => {
  assert.equal(
    getInvestmentStatus(investment({ application_date: '2027-01-01' }), '2026-12-19'),
    'not_started',
  )
  assert.equal(
    getInvestmentStatus(investment({ maturity_date: '2026-12-19' }), '2026-12-19'),
    'expired',
  )
  assert.equal(
    getInvestmentStatus(investment({ maturity_date: '2027-01-10' }), '2026-12-19'),
    'upcoming',
  )
  assert.equal(
    getInvestmentStatus(
      investment({ liquidity_mode: 'maturity_only' }),
      '2026-12-19',
    ),
    'blocked',
  )
  assert.equal(getInvestmentStatus(investment(), '2026-12-19'), 'earning')
})

test('investment values and return honor application date and gross/net selection', () => {
  const item = dashboardInvestment()
  assert.equal(getInvestmentValue(item, '2026-12-19', 'gross'), '1050.00')
  assert.equal(getInvestmentValue(item, '2026-12-19', 'net'), '1040.00')
  assert.equal(getInvestmentValue(item, '2025-12-31', 'gross'), '0.00')
  assert.equal(getInvestmentReturnPercent(item, '2026-12-19'), 5)
  assert.equal(getInvestmentReturnPercent(item, '2026-12-19', 'net'), 4)
  assert.equal(getInvestmentReturnPercent(item, '2025-12-31'), 0)
})

test('portfolio return is earnings over the filtered applied principal', () => {
  assert.equal(getPortfolioReturnPercent('125.00', '2500.00'), 5)
  assert.equal(getPortfolioReturnPercent('125.00', '0.00'), null)
  assert.equal(getPortfolioReturnPercent(null, '2500.00'), null)
})

test('advanced filter count excludes the primary period and metric controls', () => {
  const query = {
    view: 'portfolio',
    product_type: ['CDB'],
    remuneration_mode: [],
    issuer: [],
    investment_ids: [],
    liquidity_status: 'all',
    history_period: '3m',
    history_start: null,
    history_end: null,
    metric: 'earnings',
    basis: 'gross',
    color_by: 'product_type',
  }
  assert.equal(getAdvancedFilterCount(query), 1)
  assert.equal(
    getAdvancedFilterCount({
      ...query,
      view: 'per_investment',
      basis: 'net',
      color_by: 'remuneration_mode',
      liquidity_status: 'blocked',
      issuer: ['Banco A'],
    }),
    6,
  )
})

test('visible investment rows use the same advanced filters as the summary', () => {
  const matching = dashboardInvestment()
  const excluded = dashboardInvestment(
    investment({ id: 2, product_type: 'LCI', issuer: 'Banco B' }),
  )
  const query = {
    view: 'portfolio',
    product_type: ['CDB'],
    remuneration_mode: [],
    issuer: ['banco a'],
    investment_ids: [],
    liquidity_status: 'all',
    history_period: 'all',
    history_start: null,
    history_end: null,
    metric: 'earnings',
    basis: 'gross',
    color_by: 'product_type',
  }

  assert.deepEqual(
    filterDashboardInvestments([matching, excluded], query, '2026-12-19', null),
    [matching],
  )
})
