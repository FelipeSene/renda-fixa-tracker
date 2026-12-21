import assert from 'node:assert/strict'
import test from 'node:test'
import {
  calculateDeltaBetweenPoints,
  calculatePointDeltas,
  calculateSeriesDelta,
  getChartAxisDomain,
} from '../src/chartMath.ts'

function point(date, value, grossValue = value, overrides = {}) {
  return {
    date,
    value,
    gross_value: grossValue,
    net_value: grossValue,
    coverage_count: 2,
    total_count: 2,
    blocked_count: 0,
    missing_count: 0,
    post_maturity_count: 0,
    not_started_count: 0,
    liquidity_status: 'available',
    ...overrides,
  }
}

test('adjusted axis keeps a non-negative balance domain above zero when possible', () => {
  const domain = getChartAxisDomain([12500, 12502, 12504], 'adjusted')

  assert(domain.min >= 0)
  assert(domain.min > 0)
  assert(domain.max > 12504)
  assert(domain.max - domain.min < 20)
})

test('zero-based axis starts at zero for non-negative balances', () => {
  const domain = getChartAxisDomain([12500, 12502, 12504], 'zero')

  assert.equal(domain.min, 0)
  assert(domain.max > 12504)
})

test('zero-based axis keeps a usable range for an all-zero series', () => {
  const domain = getChartAxisDomain([0, 0], 'zero')

  assert.equal(domain.min, 0)
  assert(domain.max > 0)
})

test('axis retains negative values when the actual series contains them', () => {
  const domain = getChartAxisDomain([-10, 4], 'zero')

  assert(domain.min < -10)
  assert(domain.max > 4)
})

test('delta distinguishes rising, falling, and stable changes', () => {
  const rising = calculateDeltaBetweenPoints(
    point('2026-01-01', '1000.00'),
    point('2026-01-02', '1003.00'),
    'gross',
    'value',
  )
  const falling = calculateDeltaBetweenPoints(
    point('2026-01-01', '1003.00'),
    point('2026-01-02', '1000.00'),
    'gross',
    'value',
  )
  const stable = calculateDeltaBetweenPoints(
    point('2026-01-01', '1000.00'),
    point('2026-01-02', '1000.40'),
    'gross',
    'value',
  )

  assert.equal(rising.state, 'up')
  assert.equal(rising.amountChange, 3)
  assert.equal(rising.percentChange, 0.3)
  assert.equal(falling.state, 'down')
  assert.equal(stable.state, 'stable')
})

test('delta uses the selected basis and reports the plotted-metric change', () => {
  const delta = calculateDeltaBetweenPoints(
    point('2026-01-01', '5.00', '1000.00', { net_value: '800.00' }),
    point('2026-01-02', '5.10', '1010.00', { net_value: '804.00' }),
    'net',
    'return_percent',
  )

  assert.equal(delta.amountChange, 4)
  assert.equal(delta.percentChange, 0.5)
  assert.ok(Math.abs(delta.metricChange - 0.1) < 1e-10)
  assert.equal(delta.state, 'up')
})

test('point deltas compare against both the previous point and period start', () => {
  const points = [
    point('2026-01-01', '1000.00'),
    point('2026-01-02', '1002.00'),
    point('2026-01-03', '1005.00'),
  ]
  const deltas = calculatePointDeltas(points, points[2], 'gross', 'value')

  assert.equal(deltas.previous?.amountChange, 3)
  assert.equal(deltas.sinceStart?.amountChange, 5)
})

test('series delta is unavailable when coverage changes', () => {
  const delta = calculateSeriesDelta(
    [
      point('2026-01-01', '1000.00'),
      point('2026-01-02', '900.00', '900.00', { coverage_count: 1 }),
    ],
    'gross',
    'value',
  )

  assert.equal(delta.state, 'not_comparable')
  assert.equal(delta.amountChange, null)
})

test('series delta is omitted for incomplete historical coverage', () => {
  const delta = calculateSeriesDelta(
    [
      point('2026-01-01', '1000.00', '1000.00', { missing_count: 1 }),
      point('2026-01-02', '1010.00', '1010.00', { missing_count: 1 }),
    ],
    'gross',
    'value',
  )

  assert.equal(delta.state, 'not_comparable')
})

test('a changing post-maturity marker alone does not suppress complete projection data', () => {
  const delta = calculateSeriesDelta(
    [
      point('2026-01-01', '1000.00'),
      point('2026-01-02', '1001.00', '1001.00', { post_maturity_count: 1 }),
    ],
    'gross',
    'value',
  )

  assert.equal(delta.state, 'up')
})

test('gross comparisons ignore liquidity changes while net comparisons do not', () => {
  const points = [
    point('2026-01-01', '1000.00', '1000.00', {
      blocked_count: 0,
      liquidity_status: 'available',
    }),
    point('2026-01-02', '1010.00', '1010.00', {
      blocked_count: 1,
      liquidity_status: 'partial',
    }),
  ]

  assert.equal(calculateSeriesDelta(points, 'gross', 'value').state, 'up')
  assert.equal(calculateSeriesDelta(points, 'net', 'value').state, 'not_comparable')
})
