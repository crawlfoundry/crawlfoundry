import { StudyHead, StudyJob, StudyPage, StudyStart } from '@crawlfoundry/contracts/competitor-study'
import { Challenge, FetchJob } from '@crawlfoundry/contracts/fetch'
import { expectProblem } from '../client.ts'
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

await test('study admission never accepts a caller-selected URL, private fields or another tenant', async () => {
  await using t = await orderFixture()
  const scope = {
    host: 'radhaus.beispiel',
    market: { market: 'DE', language: 'de', engine: 'google', device: 'desktop', location: null },
    period: { from: '2026-01-01', to: '2026-01-31' },
    filter: {},
  }
  const id = crypto.randomUUID()
  const start = StudyStart.parse({ scope, requestId: id })
  await expectProblem(
    await t.user.call('competitors/studies', { ...start, url: 'https://other.example' }),
    400,
  )
  await expectProblem(await t.user.call('competitors/studies', start), 404)
  await expectProblem(await t.user.call('competitors/studies/' + id + '?page=1'), 400)
  await expectProblem(await t.user.call('competitors/studies/' + id + '/seen', { actor: id }), 400)
  await expectProblem(
    await t.user.call('competitors/studies/' + id + '/wording-confirm', { language: 'de' }),
    400,
  )
  const head = StudyHead.parse({
    id,
    scope,
    number: 1,
    state: 'queued',
    reason: null,
    planned: 200,
    read: 0,
    skipped: 0,
    createdAt: Date.now(),
    finishedAt: null,
  })
  assert.equal(StudyHead.safeParse({ ...head, inputHash: 'private' }).success, false)
  assert.equal(StudyHead.safeParse({ ...head, planned: 201 }).success, false)
  assert.equal(StudyPage.shape.quote.safeParse('x'.repeat(161)).success, false)
  const job = StudyJob.parse({ v: 1, runId: id, generation: id, workspaceId: id, organizationId: id })
  assert.equal(StudyJob.safeParse({ ...job, scope }).success, false)
  const fetch = {
    study: true,
    run: id,
    path: '/',
    origin: 'https://radhaus.beispiel',
    binding: { kind: 'public', organizationId: id, workspaceId: id, approvalId: id },
  }
  assert.ok(FetchJob.safeParse(fetch).success)
  for (const change of [
    { resource: 'link' },
    { resource: 'script' },
    { path: '/?page=2' },
    { binding: undefined },
  ])
    assert.equal(FetchJob.safeParse({ ...fetch, ...change }).success, false)
  assert.ok(Challenge.safeParse({ ticket: id, request: { kind: 'robots', host: scope.host } }).success)
  for (const host of ['localhost', '127.0.0.1', 'radhaus.beispiel/path', 'private.internal'])
    assert.equal(Challenge.safeParse({ ticket: id, request: { kind: 'dns', host } }).success, false)
  assert.ok(Challenge.safeParse({ ticket: id }).success)
})
