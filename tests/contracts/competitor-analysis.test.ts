// The competitor analysis reads the rankings measurement of the installation's
// keyword profile, the same rows rankings shows. Before, its reads ran without
// the profile and row security hid every provider measurement.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CompetitorAnalysis } from '@crawlfoundry/contracts/competitors'
import { ok } from '../features.ts'
import { orderFixture } from '../keyword-orders.ts'
import { savedResults } from '../keyword-results.ts'

await test('a provider measurement shows in the competitor analysis like in rankings', async () => {
  await using t = await orderFixture()
  await savedResults(t)
  const today = new Date().toISOString().slice(0, 10)
  const from = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10)
  const query = { period: { from, to: today }, filter: { device: 'mobile', tracked: true } }
  const analysis = CompetitorAnalysis.parse(await ok(await t.user.call('competitors/analysis', query)))
  assert.equal(analysis.sample, 1)
  assert.equal(analysis.day, today)
  assert.equal(analysis.hosts[0]?.own, true)
  // A period before the measurement still answers, without the own measurement.
  const earlier = { ...query, period: { from: '2020-01-01', to: '2020-01-31' } }
  const before = CompetitorAnalysis.parse(await ok(await t.user.call('competitors/analysis', earlier)))
  assert.equal(before.sample, 0)
  assert.equal(before.day, null)
})
