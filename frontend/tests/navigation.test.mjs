import assert from 'node:assert/strict'
import test from 'node:test'
import { getPageTitle, parseRoute } from '../src/navigation.ts'

test('parses the main screen routes and direct investment links', () => {
  assert.equal(parseRoute('/').page, 'overview')
  assert.equal(parseRoute('/investments').page, 'investments')
  assert.deepEqual(parseRoute('/investments/new'), {
    page: 'investment-form',
    investmentId: null,
    formMode: 'create',
    precisionInvestmentId: null,
  })
  assert.deepEqual(parseRoute('/investments/42'), {
    page: 'investment-detail',
    investmentId: 42,
    formMode: null,
    precisionInvestmentId: null,
  })
  assert.deepEqual(parseRoute('/investments/42/edit'), {
    page: 'investment-form',
    investmentId: 42,
    formMode: 'edit',
    precisionInvestmentId: null,
  })
  assert.equal(parseRoute('/projections').page, 'projections')
  assert.equal(parseRoute('/precision').page, 'precision')
  assert.equal(parseRoute('/data').page, 'data')
})

test('accepts a selected investment on the precision route and rejects invalid routes', () => {
  assert.equal(
    parseRoute('/precision?investment_id=19').precisionInvestmentId,
    19,
  )
  assert.equal(
    parseRoute('/precision?investment_id=0').precisionInvestmentId,
    null,
  )
  assert.equal(parseRoute('/unknown').page, 'not-found')
  assert.equal(getPageTitle('precision'), 'Precisão')
})
