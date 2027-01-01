import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Dashboard, jobsPerPage } from '@crawlfoundry/contracts/audit'
import { MarketQuote, MarketOrder } from '@crawlfoundry/contracts/market-orders'
import { WebsiteStates, OrderPage, type OrderQuery } from '@crawlfoundry/contracts/orders'
import { VisibilityState } from '@crawlfoundry/contracts/visibility'
import { startAudit, issueReader, revokeReader } from '@crawlfoundry/core'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { simulatedMarket } from '@crawlfoundry/core/market-supplier'
import { marketProcessor } from '@crawlfoundry/worker/market'
import { local, type Local } from '../../tools/local.ts'
import { expectProblem, login, readHeaders } from '../client.ts'
import { ok } from '../features.ts'
import { exampleRates, orderFixture } from '../keyword-orders.ts'
import { metrics } from '../keyword-supplier.ts'
import { standard } from '../setup.ts'
import { visibilityModel } from '../visibility-model.ts'

async function feed(site: Local, person = 'owner') {
  const cookie = await login(site, person)
  const root = site.origin + '/api/v1/dashboard'
  const data = Dashboard.parse(await ok(await fetch(root, { headers: { cookie } })))
  assert.ok(data.view)
  const post = (filter: object, patch: Record<string, string> = {}) =>
    fetch(root + '/orders', {
      method: 'POST',
      headers: {
        cookie,
        origin: site.origin,
        'Content-Type': 'application/json',
        'X-Crawl-Session': data.identity.session,
        ...patch,
      },
      body: JSON.stringify({ view: data.view, ...filter }),
    })
  const page = async (filter: Partial<OrderQuery> = {}) => {
    const body = await ok(await post(filter))
    assert.doesNotMatch(
      JSON.stringify(body),
      /private-sample|raw-secret|session_hash|accountId|bearer|grantId|unverified\.example/,
    )
    return OrderPage.parse(body)
  }
  const states = async () =>
    WebsiteStates.parse(
      await ok(
        await fetch(root + '/states?view=' + data.view, {
          headers: { cookie, 'X-Crawl-Session': data.identity.session },
        }),
      ),
    )
  return { post, page, states }
}

await test('a dispatch time alone cannot count sent requests in a batch', async () => {
  const rates = exampleRates({ validUntil: Date.now() + 95 * 86400000 })
  await using site = await local({ worker: false, providers: { keywordRates: rates } })
  await using t = await orderFixture(rates, site)
  const { a, org } = site.fixture
  const batch = await t.offer(await t.add(['first batch term', 'second batch term']))
  assert.equal((await t.order(batch)).status, 202)
  await processKeywordOrder(
    await t.worker(),
    { v: 1, id: batch.id, workspaceId: a, organizationId: org },
    { rates, simulate: (req) => Promise.resolve(metrics(req)) },
  )
  const receipt = await ok(await t.user.call('runs/' + batch.id + '/cancel', { confirmed: true }))
  assert.partialDeepStrictEqual(receipt, {
    state: 'completed',
    parts: { total: 2 },
    sent: null,
    billing: 'sent_as_agreed',
  })
})

await test('all orders show accepted purchases, actual costs and free runs only within the current grant', async () => {
  await using model = await visibilityModel()
  const rates = exampleRates({ validUntil: Date.now() + 95 * 86400000 })
  await using site = await local({
    worker: false,
    marketPurchases: { manual: true },
    providers: { ...model.providers, keywordRates: rates },
  })
  await using t = await orderFixture(rates, site)
  const { a, b, c, owner, org, apiKey } = site.fixture
  const { call } = t.user
  const targets = await t.add(['private-sample'])
  const keyword = await t.offer(targets)
  const marketOffer = async (kind: 'marketLinks' | 'domainSnapshot') =>
    MarketQuote.parse(
      await ok(
        await call('documents/quote-market', {
          refresh: false,
          selection: {
            domain: 'shop.example',
            kind,
            from: '2025-11-01',
            to: '2025-11-30',
            page: 1,
            market: {
              engine: 'google',
              market: 'DE',
              language: 'de',
              device: 'desktop',
              location: null,
            },
          },
        }),
      ),
    )
  const quote = await marketOffer('domainSnapshot')
  const { id, maximumCents, priceVersion } = quote
  const buy = async () =>
    MarketOrder.parse(
      await ok(await call('documents/buy-market', { id, maximumCents, priceVersion, confirmed: true })),
    )
  const initial = await feed(site)
  assert.equal((await initial.page()).total, 0)
  const key = randomUUID()
  assert.equal((await t.order(keyword, key)).status, 202)
  assert.equal((await t.order(keyword, key)).status, 202)
  const accepted = await buy()
  assert.deepEqual(await buy(), accepted)
  const queued = await feed(site)
  const pending = await queued.page()
  assert.equal(pending.total, 2)
  assert.equal(pending.counts.queued, 2)
  assert.ok(pending.rows.every((row) => row.cancellable && row.target))
  const { states } = await queued.states()
  assert.equal(states.length, 2)
  for (const { workspaceId, service, state, count } of states)
    assert.equal((await queued.page({ workspaceId, service, state })).total, count)
  for (const row of pending.rows) {
    assert.equal(row.status, 'queued')
    assert.equal(row.detail.chargedCents, null)
    assert.equal(row.detail.maximumCents, row.kind === 'metrics' ? keyword.maximumCents : 17)
  }
  const worker = await t.worker()
  const config = site.marketSupplier
  assert.ok(config)
  const supplier = simulatedMarket(config)
  await marketProcessor(worker, new AbortController().signal, {
    config,
    send: async (request) => (await supplier(request)).replace('"chargedCents":17', '"chargedCents":12'),
  }).tick()
  await processKeywordOrder(
    worker,
    { v: 1, id: keyword.id, workspaceId: a, organizationId: org },
    { rates, simulate: (req) => Promise.resolve(metrics(req)) },
  )
  const serp = await t.offer(await t.add(['private-sample ranking']), { kind: 'serp', depth: 10 })
  assert.equal((await t.order(serp)).status, 202)
  const prompt = randomUUID()
  await ok(
    await call('documents/save', {
      id: prompt,
      version: null,
      title: 'Comparison',
      maximumCents: 0,
      body: {
        kind: 'prompt',
        text: 'private-sample',
        brand: 'Foundry',
        market: 'DE',
        language: 'de',
        tracked: true,
      },
    }),
  )
  const visibility = async (action: object) =>
    VisibilityState.parse(await ok(await call('documents/visibility-runs', { prompt, ...action })))
  const { offer } = await visibility({ action: 'status' })
  assert.ok(offer)
  await visibility({
    action: 'run',
    version: 0,
    request: randomUUID(),
    profile: offer.profile,
    confirmed: true,
    maximumCents: 0,
  })
  const current = await feed(site)
  await expectProblem(await queued.post({}), 409)
  await expectProblem(await current.post({ workspaceId: c }), 404)
  await expectProblem(await current.post({}, readHeaders(apiKey)), 403)
  await expectProblem(await current.post({}, { 'X-Crawl-Session': 'missing' }), 403)
  await expectProblem(await current.post({ kind: 'quoted' }), 400)
  const all = await current.page({ organizationId: org, workspaceId: a, mine: true, origin: 'manual' })
  assert.equal(all.total, 4)
  assert.partialDeepStrictEqual(
    all.rows.find((r) => r.kind === 'metrics'),
    {
      operationId: keyword.id,
      status: 'completed',
      detail: {
        chargedCents: keyword.maximumCents,
        requested: 1,
        cached: 0,
        delivered: 1,
        simulated: true,
      },
    },
  )
  assert.partialDeepStrictEqual(
    all.rows.find((r) => r.kind === 'visibility'),
    { status: 'completed', detail: { chargedCents: 0 } },
  )
  assert.equal((await current.page({ term: 'private-sample ranking' })).total, 1)
  const receipt = OrderPage.parse(await ok(await current.post({ workspaceId: a, receipt: serp.id })))
  assert.equal(receipt.total, 1)
  assert.partialDeepStrictEqual(receipt.rows[0], {
    kind: 'serp',
    detail: { targets: [{ phrase: 'private-sample ranking' }] },
  })
  const market = await current.page({ term: 'shop.example' })
  assert.equal(market.total, 1)
  const { documentId } = await buy()
  assert.ok(documentId)
  assert.partialDeepStrictEqual(market.rows[0], {
    operationId: id,
    status: 'completed',
    detail: { domain: 'shop.example', maximumCents: 17, chargedCents: 12, documentId },
  })
  const active = await current.page({ status: 'queued' })
  assert.equal(active.total, 1)
  assert.equal(active.rows[0]?.operationId, serp.id)
  assert.deepEqual(active.counts, all.counts)
  assert.equal((await current.page({ origin: 'schedule' })).total, 0)
  assert.equal((await current.page({ kind: 'serp', term: serp.id })).total, 1)
  for (const person of ['reader', 'editor', 'other']) {
    const limited = await feed(site, person)
    const result = await limited.page()
    assert.deepEqual(
      result.rows.map((row) => row.kind),
      // Whoever may buy sees the purchases of the website.
      person === 'other' ? [] : person === 'editor' ? all.rows.map((row) => row.kind) : ['visibility'],
    )
    assert.equal((await limited.page({ mine: true })).total, 0)
  }
  await t.db.query("UPDATE app.organization SET disabled_modules=ARRAY['keywords'] WHERE id=$1", [org])
  assert.equal((await (await feed(site)).page()).total, 1)
  await t.db.query("UPDATE app.organization SET disabled_modules='{}' WHERE id=$1", [org])
  // Tie the audit timestamps at the page boundary with a purchase in a different workspace.
  const ids = new Set(all.rows.map((r) => String(r.operationId)))
  for (let i = 0; i < jobsPerPage + 1; i++) {
    const audit = await startAudit(
      site.db,
      owner,
      b,
      randomUUID(),
      standard,
      undefined,
      () => accepted.acceptedAt,
    )
    ids.add(audit.operationId)
  }
  const { page, post } = await feed(site)
  const first = await page()
  assert.equal(first.rows.length, jobsPerPage)
  assert.ok(first.next && !first.previous)
  await expectProblem(await post({ cursor: first.next, kind: 'audit' }), 409)
  const second = await page({ cursor: first.next })
  assert.ok(second.previous && !second.next)
  assert.deepEqual(await page({ cursor: second.previous }), first)
  assert.deepEqual(new Set([...first.rows, ...second.rows].map((r) => r.operationId)), ids)
  assert.equal(first.total, ids.size)
  assert.equal((await page({ workspaceId: b, kind: 'audit' })).total, jobsPerPage + 1)
  const links = await marketOffer('marketLinks')
  await ok(
    await call('documents/buy-market', {
      id: links.id,
      maximumCents: links.maximumCents,
      priceVersion: links.priceVersion,
      confirmed: true,
    }),
  )
  const track = await t.offer(await t.add(['Garten Köln']), { kind: 'tracking', depth: 10, fresh: true })
  const planned = await t.schedule(
    track.items.map(({ id }) => id),
    Math.max(1, track.maximumCents),
  )
  const slot = await t.runSchedule(planned.id)
  assert.equal(slot.status, 'started')
  const recent = await feed(site)
  assert.partialDeepStrictEqual((await recent.page({ kind: 'tracking' })).rows[0], {
    operationId: slot.keywordOrderId,
    detail: { depth: 10 },
  })
  assert.partialDeepStrictEqual((await recent.page({ kind: 'marketLinks' })).rows[0], {
    operationId: links.id,
    detail: { maximumCents: links.maximumCents },
  })
  const mcpAgent = await issueReader(
    site.db,
    owner,
    a,
    {
      requestId: randomUUID(),
      client: 'claude-desktop',
      kind: 'mcp',
      domain: 'garten.example',
      scope: 'audit:read',
      confirmed: true,
    },
    site.origin,
  )
  await t.db.query(
    'UPDATE jobs.keyword_order SET grant_id=$1, grant_client=$2, grant_kind=$3 WHERE id=$4',
    [mcpAgent.id, mcpAgent.client, mcpAgent.kind, serp.id],
  )
  await t.db.query(
    'UPDATE jobs.market_order SET grant_id=$1, grant_client=$2, grant_kind=$3 WHERE id=$4',
    [apiKey.id, apiKey.identity.client, apiKey.identity.kind, links.id],
  )
  await t.db.query(
    'UPDATE data.visibility_run SET grant_id=$1, grant_client=$2, grant_kind=$3 WHERE workspace_id=$4',
    [mcpAgent.id, mcpAgent.client, mcpAgent.kind, a],
  )
  await t.db.query(
    `UPDATE jobs.operation SET grant_id=$1, grant_client=$2, grant_kind=$3
     WHERE id=(SELECT id FROM jobs.operation WHERE workspace_id=$4 ORDER BY created_at DESC, id DESC LIMIT 1)`,
    [site.fixture.grantB.id, site.fixture.grantB.identity.client, site.fixture.grantB.identity.kind, b],
  )
  const stampedFeed = await feed(site)
  const stamped = await stampedFeed.page()
  assert.doesNotMatch(JSON.stringify(stamped), /cfk_|grantId/)
  assert.deepEqual(
    stamped.agents,
    [
      { id: site.fixture.grantB.id, client: 'audit-reader', kind: 'mcp' },
      { id: apiKey.id, client: 'audit-reader', kind: 'api' },
      { id: mcpAgent.id, client: 'claude-desktop', kind: 'mcp' },
    ].sort(
      (x, y) =>
        (x.client === y.client ? 0 : x.client < y.client ? -1 : 1) ||
        (x.kind === y.kind ? 0 : x.kind < y.kind ? -1 : 1) ||
        (x.id === y.id ? 0 : x.id < y.id ? -1 : 1),
    ),
  )
  assert.deepEqual(stamped.rows.find((r) => r.operationId === links.id)?.agent, {
    id: apiKey.id,
    client: 'audit-reader',
    kind: 'api',
  })
  assert.equal(stamped.rows.find((r) => r.operationId === (keyword.id as string))?.agent, undefined)
  const onlyPerson = await stampedFeed.page({ agent: 'person' })
  assert.equal(onlyPerson.total, stamped.total - 4)
  assert.ok(onlyPerson.rows.every((r) => r.agent === undefined))
  const onlyConnections = await stampedFeed.page({ agent: 'connection' })
  assert.equal(onlyConnections.total, 4)
  assert.ok(onlyConnections.rows.every((r) => r.agent !== undefined))
  const onlyMcp = await stampedFeed.page({ agent: mcpAgent.id })
  assert.equal(onlyMcp.total, 2)
  assert.deepEqual(new Set(onlyMcp.rows.map((r) => r.kind)), new Set(['serp', 'visibility']))
  const termMatch = await stampedFeed.page({ term: 'claude-desktop' })
  assert.equal(termMatch.total, 2)
  assert.ok(stamped.next)
  await expectProblem(await stampedFeed.post({ cursor: stamped.next, agent: 'person' }), 409)
  await revokeReader(site.db, owner, a, mcpAgent.id)
  const afterRevokeFeed = await feed(site)
  const afterRevoke = await afterRevokeFeed.page({ agent: mcpAgent.id })
  assert.equal(afterRevoke.total, 2)
  assert.equal(afterRevoke.rows[0]?.agent?.client, 'claude-desktop')
  const limitedReader = await feed(site, 'reader')
  const readerView = await limitedReader.page()
  assert.deepEqual(readerView.agents, [{ id: mcpAgent.id, client: 'claude-desktop', kind: 'mcp' }])
  const foreignUser = await feed(site, 'other')
  await expectProblem(await foreignUser.post({ workspaceId: a }), 404)
  await expectProblem(await foreignUser.post({ organizationId: org }), 404)
  const foreignFiltered = await foreignUser.page({ agent: mcpAgent.id })
  assert.equal(foreignFiltered.total, 0)
  assert.equal(foreignFiltered.agents, undefined)
  await t.db.query('UPDATE app.membership SET active=false WHERE user_id=$1 AND organization_id=$2', [
    owner.subject,
    org,
  ])
  await expectProblem(await post({}), 409)
})
