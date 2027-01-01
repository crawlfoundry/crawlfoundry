// HTTP contract of keyword discovery: every endpoint answers with its schema,
// only bodies are accepted, downloads never render, purchases need consent.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { test } from 'node:test'
import {
  CandidateDetail,
  CandidatePage,
  DeletedRun,
  DiscoveryBudget,
  DiscoveryOrders,
  FanoutMatrix,
  FanoutModels,
  SearchConsoleStarts,
  CompetitorSuggestions,
  LiveSuggestions,
  RunList,
  RunSummary,
  SavedCandidates,
  Topics,
} from '@crawlfoundry/contracts/keyword-discovery'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem, login } from '../client.ts'
import { Dashboard } from '@crawlfoundry/contracts/audit'

await test('keyword discovery endpoints follow their contract', async () => {
  const google: ProviderRequest[] = []
  await using t = await local({
    worker: false,
    autocomplete: { direct: 'google-web' },
    discovery: {
      send: {
        autocomplete: (request) => {
          google.push(request)
          const q = new URL(request.url).searchParams.get('q') ?? ''
          return Promise.resolve(JSON.stringify([q, [q + ' anleitung', 'wie ' + q + ' bauen']]))
        },
      },
    },
  })
  const user = await featureClient(t, 'owner')
  const reader = await featureClient(t, 'reader')
  const send = (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) =>
    fetch(t.origin + '/api/v1/workspaces/' + t.fixture.a + '/keyword-discovery/' + path, {
      method,
      headers: {
        cookie: '',
        origin: t.origin,
        'content-type': 'application/json',
        ...extra,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const call = (path: string, body?: unknown, extra?: Record<string, string>) =>
    user.call('keyword-discovery/' + path, body, t.fixture.a, extra)
  const get = (path: string) => user.call('keyword-discovery/' + path)

  const created = await call('runs', {
    seeds: ['Hochbeet'],
    market: 'DE',
    language: 'de',
    groups: ['base', 'questions'],
  })
  assert.equal(created.status, 202)
  const run = RunSummary.parse(await created.json())
  assert.equal(run.state, 'collecting')
  // The runner works through the free lookups within moments.
  let ready = run
  for (let i = 0; i < 100 && ready.state !== 'ready'; i++) {
    await wait(100)
    ready = RunSummary.parse(await ok(await get('runs/1')))
  }
  assert.equal(ready.state, 'ready')
  assert.ok(google.length > 0)
  assert.ok(google.every((r) => r.url.startsWith('https://suggestqueries.google.com/complete/search?')))
  assert.equal(RunList.parse(await ok(await get('runs'))).runs[0]?.number, 1)
  const extended = await call('runs/1/seeds', { seeds: ['Gewächshaus'] })
  assert.equal(extended.status, 202)
  assert.deepEqual(RunSummary.parse(await extended.json()).seeds, ['Hochbeet', 'Gewächshaus'])

  const page = CandidatePage.parse(
    await ok(await call('runs/1/candidates', { sort: 'phrase', pageSize: 200, include: ['hochbeet'] })),
  )
  assert.ok(page.rows.some((r) => r.key === 'hochbeet anleitung'))
  assert.ok(page.questions.some((q) => q.word === 'wie'))
  Topics.parse(await ok(await get('runs/1/topics')))
  // Question words, detail and receipts over the wire.
  const asked = CandidatePage.parse(await ok(await call('runs/1/candidates', { questions: ['wie'] })))
  assert.ok(asked.total > 0 && asked.rows.every((r) => r.question === 'wie'))
  const detail = CandidateDetail.parse(
    await ok(await call('runs/1/detail', { key: 'hochbeet anleitung' })),
  )
  assert.equal(detail.candidate.key, 'hochbeet anleitung')
  assert.ok(detail.related.length + detail.questions.length > 0)
  await expectProblem(await call('runs/1/detail', { key: 'gibt es nicht' }), 404)
  await expectProblem(await get('runs/1/orders/' + randomUUID() + '/receipt'), 404)
  // Without a supplier account there is no price.
  await expectProblem(await call('runs/1/price', { kind: 'competitor' }), 409, 'not_configured')
  FanoutMatrix.parse(await ok(await get('runs/1/fanout')))
  DiscoveryOrders.parse(await ok(await get('runs/1/orders')))
  assert.deepEqual(FanoutModels.parse(await ok(await get('fanout-models'))).models, [])
  // The run list pages in the body, never in the address.
  const paged = RunList.parse(await ok(await call('runs/list', { page: 1, pageSize: 1 })))
  assert.deepEqual([paged.page, paged.pageSize, paged.runs.length], [1, 1, 1])
  assert.ok(paged.total >= 1)
  await expectProblem(await call('runs/list', { pageSize: 101 }), 400)
  // Free starting points and competitor suggestions answer without a connection.
  assert.deepEqual(SearchConsoleStarts.parse(await ok(await get('search-console'))), {
    source: 'none',
    fetchedAt: null,
    period: null,
    queries: 0,
    top: [],
    near: [],
  })
  assert.deepEqual(CompetitorSuggestions.parse(await ok(await get('competitors'))).competitors, [])
  // A purchase filter for an unknown order is an empty page, not an error.
  assert.equal(
    CandidatePage.parse(await ok(await call('runs/1/candidates', { order: randomUUID() }))).total,
    0,
  )
  // Limits come from the registered budgets: the organization's default
  // monthly limit, which the owner may raise.
  const budget = DiscoveryBudget.parse(await ok(await get('budget')))
  assert.equal(budget.remainingCents, 5000)
  assert.deepEqual(
    budget.limits.map((l) => [l.scope, l.period, l.maximumCents, l.usedCents, l.canRaise]),
    [['organization', 'monthly', 5000, 0, true]],
  )
  // Live suggestions use the fast endpoint and the shared cache.
  const live = LiveSuggestions.parse(
    await ok(await call('suggest', { phrase: 'tomaten', market: 'DE', language: 'de' })),
  )
  assert.equal(live.cached, false)
  assert.equal(
    LiveSuggestions.parse(
      await ok(await call('suggest', { phrase: 'Tomaten', market: 'DE', language: 'de' })),
    ).cached,
    true,
  )

  const questions = () => call('questions', { phrase: 'tomaten', market: 'DE', language: 'de' })
  const ideas = LiveSuggestions.parse(await ok(await questions()))
  assert.ok(ideas.suggestions.length > 0 && ideas.suggestions.length <= 20)
  assert.deepEqual(LiveSuggestions.parse(await ok(await questions())), { ...ideas, cached: true })

  // Purchases: no supplier configured, no consent, no query strings.
  await expectProblem(await call('runs/1/quotes', { kind: 'metrics' }), 409, 'not_configured')
  await expectProblem(
    await call(
      'runs/1/orders',
      { id: randomUUID(), maximumCents: 0, priceVersion: 1, confirmed: false },
      { 'Idempotency-Key': randomUUID() },
    ),
    400,
  )
  await expectProblem(
    await call('runs/1/orders', { id: randomUUID(), maximumCents: 0, priceVersion: 1, confirmed: true }),
    400,
  )
  await expectProblem(await call('runs/1/quotes', { kind: 'competitor', domain: '127.0.0.1' }), 400)
  await expectProblem(await get('runs/1?x=1'), 400)
  await expectProblem(await send('GET', 'runs/1'), 403)
  await expectProblem(await call('runs/1/candidates', { pageSize: 5000 }), 400)

  // Saving goes through the keyword import. Readers cannot write.
  const keys = page.rows.slice(0, 2).map((r) => r.key)
  const saved = SavedCandidates.parse(
    await ok(await call('runs/1/save', { keys, list: null, tracked: false })),
  )
  assert.equal(saved.added, 2)
  await expectProblem(
    await reader.call('keyword-discovery/runs/1/save', { keys, list: null, tracked: false }),
    403,
  )
  await expectProblem(
    await reader.call('keyword-discovery/runs', { seeds: ['Leser'], market: 'DE', language: 'de' }),
    403,
  )

  // The export is a download that never renders.
  const file = await call('runs/1/export', { sort: 'phrase' })
  assert.equal(file.status, 200)
  assert.equal(file.headers.get('content-type'), 'text/csv; charset=utf-8')
  assert.equal(file.headers.get('content-disposition'), 'attachment; filename="keyword-discovery-1.csv"')
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff')
  assert.ok((await file.text()).startsWith('keyword,volume,'))

  // Deleting a run needs write access and a run without open work.
  const remove = async (profile: string, number: number) => {
    const cookie = await login(t, profile)
    const own = Dashboard.parse(
      await (await fetch(t.origin + '/api/v1/dashboard', { headers: { cookie } })).json(),
    )
    return fetch(
      t.origin + '/api/v1/workspaces/' + t.fixture.a + '/keyword-discovery/runs/' + String(number),
      {
        method: 'DELETE',
        headers: {
          cookie,
          origin: t.origin,
          'X-Crawl-Session': own.identity.session,
          'X-Crawl-Access': own.sites.find((s) => s.workspaceId === t.fixture.a)?.accessRevision ?? '',
        },
      },
    )
  }
  for (let i = 0; i < 100 && RunSummary.parse(await ok(await get('runs/1'))).state !== 'ready'; i++)
    await wait(100)
  await expectProblem(await remove('reader', 1), 403)
  await expectProblem(await remove('owner', 99), 404)
  const removed = DeletedRun.parse(await ok(await remove('owner', 1)))
  assert.equal(removed.deleted, true)
  assert.match(String(removed.trash), /^[0-9a-f-]{36}$/)
  await expectProblem(await get('runs/1'), 404)
})
