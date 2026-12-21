export type ChartScaleMode = 'adjusted' | 'zero'
export type ChartMetric = 'value' | 'earnings' | 'return_percent' | 'base100'
export type ChartBasis = 'gross' | 'net'
export type DeltaState = 'up' | 'down' | 'stable' | 'unavailable' | 'not_comparable'

export interface ChartAxisDomain {
  min: number
  max: number
}

export interface DeltaPoint {
  date: string
  value: string | null
  gross_value: string | null
  net_value: string | null
  coverage_count: number
  total_count: number
  blocked_count: number
  missing_count?: number
  post_maturity_count?: number
  not_started_count?: number
  liquidity_status?: string
}

export interface ChartDelta {
  state: DeltaState
  amountChange: number | null
  percentChange: number | null
  metricChange: number | null
  startDate: string | null
  endDate: string | null
}

export interface PointDeltas {
  previous: ChartDelta | null
  sinceStart: ChartDelta | null
}

const stableDeltaFloor = 0.5
const stableDeltaRatio = 0.0001

export function getChartAxisDomain(
  values: readonly number[],
  mode: ChartScaleMode,
): ChartAxisDomain {
  const finiteValues = values.filter(Number.isFinite)
  if (finiteValues.length === 0) return { min: 0, max: 1 }

  const dataMin = Math.min(...finiteValues)
  const dataMax = Math.max(...finiteValues)
  const fallbackRange = Math.max(Math.abs(dataMin), Math.abs(dataMax), 1) * 0.001
  const margin = Math.max(dataMax - dataMin, fallbackRange, 1) * 0.05

  if (mode === 'zero') {
    const min = dataMin < 0 ? dataMin - margin : 0
    const max = dataMax > 0 ? dataMax + margin : 0
    return min === max ? { min: 0, max: 1 } : { min, max }
  }

  return {
    min: dataMin >= 0 ? Math.max(0, dataMin - margin) : dataMin - margin,
    max: dataMax <= 0 ? Math.min(0, dataMax + margin) : dataMax + margin,
  }
}

export function calculateDeltaBetweenPoints(
  start: DeltaPoint,
  end: DeltaPoint,
  basis: ChartBasis,
  metric: ChartMetric,
  comparisonPoints: readonly DeltaPoint[] = [start, end],
): ChartDelta {
  const dates = { startDate: start.date, endDate: end.date }
  if (
    comparisonPoints.some((point) => point.value === null || selectedAmount(point, basis) === null)
  ) {
    return unavailableDelta(dates)
  }
  if (!hasStableCoverage(comparisonPoints, basis)) {
    return {
      state: 'not_comparable',
      amountChange: null,
      percentChange: null,
      metricChange: null,
      ...dates,
    }
  }

  const startAmount = selectedAmount(start, basis)
  const endAmount = selectedAmount(end, basis)
  const startMetric = Number(start.value)
  const endMetric = Number(end.value)
  if (
    startAmount === null ||
    endAmount === null ||
    !Number.isFinite(startMetric) ||
    !Number.isFinite(endMetric)
  ) {
    return unavailableDelta(dates)
  }

  const amountChange = endAmount - startAmount
  const metricChange = endMetric - startMetric
  const threshold = Math.max(stableDeltaFloor, Math.abs(startAmount) * stableDeltaRatio)
  const metricThreshold =
    metric === 'return_percent' || metric === 'base100'
      ? startAmount === 0
        ? 0
        : (threshold / Math.abs(startAmount)) * 100
      : threshold
  return {
    state:
      Math.abs(metricChange) <= metricThreshold
        ? 'stable'
        : metricChange > 0
          ? 'up'
          : 'down',
    amountChange,
    percentChange:
      startAmount === 0 ? null : (amountChange / Math.abs(startAmount)) * 100,
    metricChange,
    ...dates,
  }
}

export function calculateSeriesDelta(
  points: readonly DeltaPoint[],
  basis: ChartBasis,
  metric: ChartMetric,
): ChartDelta {
  const ordered = [...points].sort((left, right) => left.date.localeCompare(right.date))
  const comparablePoints = ordered.filter(
    (point) => point.value !== null && selectedAmount(point, basis) !== null,
  )
  if (comparablePoints.length < 2) {
    return unavailableDelta({
      startDate: comparablePoints[0]?.date ?? null,
      endDate: comparablePoints.at(-1)?.date ?? null,
    })
  }

  const start = comparablePoints[0]
  const end = comparablePoints[comparablePoints.length - 1]
  const periodPoints = ordered.filter(
    (point) => point.date >= start.date && point.date <= end.date,
  )
  return calculateDeltaBetweenPoints(start, end, basis, metric, periodPoints)
}

export function calculatePointDeltas(
  points: readonly DeltaPoint[],
  current: DeltaPoint,
  basis: ChartBasis,
  metric: ChartMetric,
): PointDeltas {
  const ordered = [...points].sort((left, right) => left.date.localeCompare(right.date))
  const currentIndex = ordered.findIndex(
    (point) => point.date === current.date && point.value === current.value,
  )
  if (currentIndex < 0) return { previous: null, sinceStart: null }

  const previous = [...ordered.slice(0, currentIndex)]
    .reverse()
    .find((point) => point.value !== null && selectedAmount(point, basis) !== null)
  const start = ordered.find(
    (point) => point.value !== null && selectedAmount(point, basis) !== null,
  )
  const periodPoints = start
    ? ordered.filter((point) => point.date >= start.date && point.date <= current.date)
    : []

  return {
    previous: previous
      ? calculateDeltaBetweenPoints(
          previous,
          current,
          basis,
          metric,
          ordered.filter(
            (point) => point.date >= previous.date && point.date <= current.date,
          ),
        )
      : null,
    sinceStart:
      start && start.date !== current.date
        ? calculateDeltaBetweenPoints(start, current, basis, metric, periodPoints)
        : null,
  }
}

function selectedAmount(point: DeltaPoint, basis: ChartBasis): number | null {
  const amount = basis === 'gross' ? point.gross_value : point.net_value
  if (amount === null) return null
  const numericAmount = Number(amount)
  return Number.isFinite(numericAmount) ? numericAmount : null
}

function hasStableCoverage(points: readonly DeltaPoint[], basis: ChartBasis): boolean {
  if (points.length < 2) return true
  if (points.some((point) => (point.missing_count ?? 0) > 0)) return false
  const firstSignature = coverageSignature(points[0], basis)
  return points.every((point) => coverageSignature(point, basis) === firstSignature)
}

function coverageSignature(point: DeltaPoint, basis: ChartBasis): string {
  return [
    point.coverage_count,
    point.total_count,
    point.missing_count ?? 0,
    point.not_started_count ?? 0,
    ...(basis === 'net'
      ? [point.blocked_count, point.liquidity_status ?? '']
      : []),
  ].join(':')
}

function unavailableDelta(dates: {
  startDate: string | null
  endDate: string | null
}): ChartDelta {
  return {
    state: 'unavailable',
    amountChange: null,
    percentChange: null,
    metricChange: null,
    ...dates,
  }
}
