import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { isLive } from '@crawlfoundry/contracts/visibility'
import { buyMarket, keywordOrderService, quoteMarket, visibilityService } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { compareInvoice, Invoice } from '@crawlfoundry/core/invoice'
import { supplierScope } from '@crawlfoundry/core/market-supplier'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { agents, marketOrders } from '@crawlfoundry/database'
import { operatorCents, runCents } from '@crawlfoundry/core/agent-loop'
import { agentMeter } from '@crawlfoundry/worker/agent'
import { admission, agent, org as asOwner } from './action-agent-fixture.ts'
import { maintain } from '@crawlfoundry/database/operator'
import { setup } from '../setup.ts'
import { snapshotSelection } from '../contracts/market-snapshot.ts'
import { metrics } from '../keyword-supplier.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { fanout, world } from './keyword-discovery-fixture.ts'

await test('only the installation owner compares one scoped invoice without changing a payment or exposing supplier data', async () => {
  await using t = await setup()
  const { owner, org, a, b, foreignOrg, customerA } = t.fixture
  const worker = await t.worker()
  await using resources = new AsyncDisposableStack()
  resources.defer(() => worker.close())
  const now = Date.now()
  const scope = { organization: org, workspace: a, fromMs: now - 60000, untilMs: now + 3600000 }
  const cmd = { action: 'check-invoice', email: 'owner@demo.example', ...scope } as const
  const read = () => maintain(t.urls.migrate, t.epoch, cmd)
  await assert.rejects(read())
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await t.admin.query('UPDATE billing.wallet SET balance=100 WHERE organization_id=$1', [org])
  await assert.rejects(maintain(t.urls.app, t.epoch, cmd))
  for (const other of [
    { organization: foreignOrg },
    { email: 'guest@studio.example' },
    { fromMs: now + 3600000 },
  ]) {
    await assert.rejects(maintain(t.urls.migrate, t.epoch, { ...cmd, ...other }))
  }

  const config = productionSupplier.parse({
    organizationId: org,
    workspaceId: a,
    customerId: customerA,
    grantId: randomUUID(),
    keepCopy: true,
    provider: 'dataforseo',
    login: 'test@example.org',
    password: randomUUID(),
    validUntil: now + 3600000,
    priceVersion: 1,
    dailyBudgetCents: 50,
    eurPerUsd: '0.95',
    keywords: true,
    domainSnapshot: { rows: 100 },
  })
  const day = new Date().toISOString().slice(0, 10)
  const selection = snapshotSelection(day)
  const quote = await quoteMarket(t.app, owner, a, { selection, refresh: true }, config)
  const { id, maximumCents, priceVersion } = quote
  await buyMarket(
    t.app,
    owner,
    a,
    { id, maximumCents, priceVersion, confirmed: true, externalUsd: quote.pricing?.externalUsd },
    config,
  )
  const claim = await marketOrders.claim(worker, id, supplierScope(config))
  assert.ok(claim && (await marketOrders.authorizeDispatch(worker, id, claim.generation)))
  const taskId = randomUUID()
  const market = { provider: 'dataforseo', externalId: taskId, amountUsd: '0.018', baseFeeUsd: '0.012' }
  const file = { ...scope, currency: 'USD', totalUsd: market.amountUsd, items: [market] }
  const check = async (input: unknown = file) => compareInvoice(Invoice.parse(input), await read())
  assert.ok((await check()).findings.some((f) => f.issue === 'pending'))
  // A supplier can bill an undeliverable response. There is no wallet capture.
  assert.equal(
    await marketOrders.finish(worker, id, claim.generation, 'failed', {
      taskId,
      externalUsd: market.amountUsd,
      chargedCents: 2,
    }),
    true,
  )
  const direct = await check()
  assert.deepEqual(direct.findings, [])
  assert.equal(direct.orders[0]?.operatorCents, 2)
  assert.equal(direct.orders[0]?.walletCapturedCents, 0)

  // Two keyword rows share one provider task and one base fee.
  const targets = Array.from({ length: 2 }, () => ({ id: KeywordId.parse(randomUUID()), version: 0 }))
  for (const [index, target] of targets.entries())
    await t.admin.query(
      `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
       VALUES ($1,$2,$3,$3,'DE','de','mobile','google','','manual',true,'{}',$4,$4)`,
      [a, target.id, 'private-term-' + index, now],
    )
  const source = keywordSource(config, (req) =>
    Promise.resolve(
      req.url.endsWith('/appendix/user_data') ? priceReply() : metrics(req, { cost: 0.01224 }),
    ),
  )
  assert.ok(source)
  const service = keywordOrderService(t.app, source.rates)
  const q = await service.quote(owner, a, { kind: 'metrics', depth: null, targets, fresh: true })
  await service.admit(owner, a, randomUUID(), {
    id: q.id,
    maximumCents: q.maximumCents,
    priceVersion: q.priceVersion,
    externalUsd: q.externalUsd,
    confirmed: true,
  })
  assert.equal(
    await processKeywordOrder(worker, { v: 1, id: q.id, workspaceId: a, organizationId: org }, source),
    'completed',
  )
  const ticket = await t.admin.query<{ external: string; n: number }>(
    "SELECT receipt#>>'{tickets,0,taskId}' external,jsonb_array_length(receipt->'tickets') n FROM jobs.keyword_order WHERE id=$1",
    [q.id],
  )
  assert.equal(ticket.rows[0]?.n, 2)
  const keyword = { ...market, externalId: ticket.rows[0].external, amountUsd: '0.01224' }

  // A wallet-paid answer pays once at the original rate and returns the unused amount.
  const responseId = 'gen-1730000000-testPrivateProviderReference'
  let calls = 0
  const api = visibilityService(t.app, {
    openrouter: { apiKey: 'simulated-only-api-key', model: 'openai/gpt-5.2', eurPerUsd: '1' },
    transports: {
      openrouter: () => {
        calls++
        return Promise.resolve(
          JSON.stringify({
            id: responseId,
            model: 'openai/gpt-5.2',
            provider: 'OpenAI',
            service_tier: 'default',
            choices: [
              { finish_reason: 'stop', message: { role: 'assistant', content: 'private answer' } },
            ],
            usage: {
              prompt_tokens: 96,
              completion_tokens: 2,
              total_tokens: 98,
              is_byok: false,
              cost: 0.000196,
            },
          }),
        )
      },
    },
  })
  const signal = new AbortController().signal
  // The same account also offers Claude and Perplexity.
  const offer = (await api.change(owner, a, { action: 'explorer-status' }, signal))?.offers
    .filter(isLive)
    .find((item) => item.provider === 'openrouter')
  assert.ok(offer)
  const question = { text: 'Private prompt?', brand: 'Garden', language: 'de', market: 'DE' } as const
  const approval = (
    await api.change(
      owner,
      a,
      {
        action: 'explorer-quote',
        ...question,
        providers: [offer.provider],
      },
      signal,
    )
  )?.explorationQuote?.approval
  assert.ok(approval)
  const run = await api.change(
    owner,
    a,
    {
      action: 'explorer-run',
      ...question,
      providers: [offer.provider],
      profiles: [offer.profile],
      maximumCents: offer.maximumCents,
      priceVersion: offer.priceVersion,
      request: approval.request,
      approval,
      confirmed: true,
    },
    signal,
  )
  assert.equal(run?.exploration?.state, 'completed')
  const complete = {
    ...file,
    totalUsd: '0.030436',
    items: [market, keyword, { provider: 'openrouter', externalId: responseId, amountUsd: '0.000196' }],
  }
  const result = await check(complete)
  assert.deepEqual(result.findings, [])
  assert.deepEqual(await check(complete), result)
  assert.equal(calls, 1)
  const explorer = result.orders.find((o) => o.source === 'explorer')
  assert.equal(explorer?.internalUsd, '0.000196')
  assert.equal(explorer?.walletReservedCents, offer.maximumCents)
  assert.equal(explorer?.walletCapturedCents, 1)
  assert.equal(explorer?.walletReleasedCents, offer.maximumCents - 1)

  // Compare a verified agent statement after the dedicated recovery procedure.
  const lead = agent('strategist', 500)
  await asOwner(t, owner, (tx) => agents.configureAgent(tx, org, lead))
  await t.admin.query(`INSERT INTO app.provider_setting(kind,settings,sealed,version,updated_at)
    VALUES('openrouter','{"monthlyLimitCents":10000}','simulated',1,1)`)
  const start = admission(lead, a, 30)
  const lease = { runId: start.runId, generation: 1 }
  await worker.process(async (tx) => {
    assert.equal(await agents.admitRun(tx, start), 'admitted')
    assert.equal(await agents.claimRun(tx, start.runId, start.at), 1)
  })
  const firstRef = randomUUID()
  const meter = agentMeter(worker)
  assert.equal(
    await meter.reserve({
      lease,
      ref: firstRef,
      round: 1,
      model: start.model,
      priorCents: 0,
      channel: 'cloud',
      eurPerUsd: '0.9',
      operatorMaximum: 20,
      maximumCents: 30,
    }),
    'ok',
  )
  const first = { provider: 'openrouter', externalId: 'gen-first', amountUsd: '0.10' }
  const hashed = (id: string) => createHash('sha256').update(id).digest('hex')
  const proof = { provider: 'openrouter' as const, hash: hashed(first.externalId), usd: '0.10' }
  assert.equal(await meter.record({ ...lease, generation: 2 }, firstRef, proof), false)
  const privateData = { ...proof, prompt: 'private answer' }
  await assert.rejects(meter.record(lease, firstRef, privateData))
  assert.equal(await meter.record(lease, firstRef, proof), true)
  assert.equal(await meter.record(lease, firstRef, proof), true)
  assert.equal(await meter.record(lease, firstRef, { ...proof, usd: '0' }), false)
  assert.equal(await meter.settle(firstRef, 9), true)
  const ref = randomUUID()
  assert.equal(
    await meter.reserve({
      lease,
      ref,
      round: 2,
      model: start.model,
      priorCents: 14,
      channel: 'cloud',
      eurPerUsd: '0.9',
      operatorMaximum: 20,
      maximumCents: 16,
    }),
    'ok',
  )
  const agentItem = { provider: 'openrouter', externalId: 'generation-invoice-test', amountUsd: '0.10' }
  const { externalId, amountUsd } = agentItem
  assert.equal(await meter.record(lease, ref, { ...proof, hash: hashed(externalId) }), true)
  await worker.process((tx) => agents.holdRun(tx, lease))
  const pending = await check(complete)
  assert.ok(pending.findings.some((f) => f.issue === 'pending'))
  assert.equal(pending.findings.filter((f) => f.issue === 'missing_invoice').length, 2)
  assert.equal(pending.orders.find((o) => o.source === 'agent')?.walletOpenCents, 30)
  const reconcile = {
    action: 'reconcile-agent',
    email: cmd.email,
    organization: org,
    workspace: a,
    confirmed: true,
    receipt: {
      runId: start.runId,
      ref,
      externalId,
      amountUsd,
      evidenceSha256: 'c'.repeat(64),
      outcome: 'charged',
    },
  } as const
  for (const mismatch of [{ externalId: 'wrong-ref' }, { amountUsd: '0.099' }]) {
    await assert.rejects(
      maintain(
        t.urls.migrate,
        t.epoch,
        { ...reconcile, receipt: { ...reconcile.receipt, ...mismatch } },
        { operatorCents, runCents },
      ),
    )
  }
  await maintain(t.urls.migrate, t.epoch, reconcile, { operatorCents, runCents })
  const settled = await check({
    ...complete,
    totalUsd: '0.230436',
    items: [...complete.items, first, agentItem],
  })
  assert.deepEqual(settled.findings, [])
  const agentOrder = settled.orders.find((o) => o.source === 'agent')
  assert.equal(agentOrder?.walletCapturedCents, 28)
  assert.equal(agentOrder?.operatorCents, 18)
  assert.equal(agentOrder?.internalUsd, '0.2')
  const data = JSON.stringify(await read())
  for (const secret of [
    org,
    a,
    taskId,
    responseId,
    ref,
    firstRef,
    first.externalId,
    externalId,
    keyword.externalId,
    'private-term',
    id,
    'Private prompt',
    'private answer',
    'shop.example',
    'test@example.org',
  ])
    assert.ok(!data.includes(secret))
  assert.deepEqual(await maintain(t.urls.migrate, t.epoch, { ...cmd, workspace: b }), {
    orders: [],
    wallet: true,
  })
  assert.deepEqual(await maintain(t.urls.migrate, t.epoch, { ...cmd, untilMs: now - 1 }), {
    orders: [],
    wallet: true,
  })
  assert.ok((await check()).findings.some((f) => f.issue === 'missing_invoice'))
})

await test('Discovery recovers only a unique free statement line without redelivering a live purchase', async () => {
  await using t = await setup()
  const { a, owner, org } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const start = Date.now() - 1_000
  let submitted: Record<string, unknown> = {}
  const externalId = randomUUID()
  const timestamp = new Date(start).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00'
  await using w = await world(t, {
    dataforseo: (request) => {
      if (!request.url.endsWith('/id_list')) {
        submitted = (JSON.parse(request.body!) as Record<string, unknown>[])[0]!
        throw new Error('dropped')
      }
      const metadata = {
        api: 'dataforseo_labs',
        function: 'keyword_overview',
        se_type: 'google',
        ...submitted,
      }
      const free = { status_code: 20000, cost: 0 }
      const row = {
        metadata,
        id: externalId,
        cost: 0.0125,
        status: '20000',
        datetime_posted: timestamp,
        url: 'v3/dataforseo_labs/google/keyword_overview/live',
      }
      return Promise.resolve(
        JSON.stringify({
          ...free,
          tasks_count: 1,
          tasks_error: 0,
          tasks: [
            { ...free, path: ['v3', 'dataforseo_labs', 'id_list'], result_count: 1, result: [row] },
          ],
        }),
      )
    },
  })
  await w.start()
  const order = await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, { kind: 'metrics' }))
  await w.drain()
  await w.drain()
  assert.equal(w.supplier.filter((r) => r.url.endsWith('/live')).length, 1)
  const lookup = w.supplier.filter((r) => r.url.endsWith('/id_list'))
  assert.equal(lookup.length, 1)
  assert.ok(!lookup[0]?.body?.includes('kaffeemaschine'))
  assert.match(String(submitted.tag), /^[a-f0-9-]{36}$/u)
  assert.notEqual(submitted.tag, order.id)
  const [done] = (await w.discovery.orders(owner, a, 1)).orders
  assert.deepEqual([done?.state, done?.chargedCents, done?.heldCents], ['failed', 2, 0])
  const scope = { organization: org, workspace: a, fromMs: start, untilMs: Date.now() + 1_000 }
  const evidence = await maintain(t.urls.migrate, t.epoch, {
    action: 'check-invoice',
    email: 'owner@demo.example',
    ...scope,
  })
  const file = Invoice.parse({
    ...scope,
    currency: 'USD',
    totalUsd: '0.0125',
    items: [{ provider: 'dataforseo', externalId, amountUsd: '0.0125' }],
  })
  const result = compareInvoice(file, evidence)
  assert.deepEqual(result.findings, [])
  assert.equal(result.orders[0]?.internalUsd, '0.0125')
  assert.equal(result.orders[0]?.operatorCents, 2)
  const serialized = JSON.stringify(evidence)
  for (const secret of [externalId, order.id, String(submitted.tag), 'kaffeemaschine'])
    assert.ok(!serialized.includes(secret))

  const models = [...fanout.models, { provider: 'openrouter', model: 'google/gemini-3.8-flash' }]
  await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, { ...fanout, models }))
  await w.drain()
  assert.equal(w.ai.length, 2)
  const window = { ...scope, untilMs: Date.now() + 1_000 }
  const combined = await maintain(t.urls.migrate, t.epoch, {
    action: 'check-invoice',
    email: 'owner@demo.example',
    ...window,
  })
  const paid = Invoice.parse({
    ...file,
    ...window,
    totalUsd: '0.0249',
    items: [
      ...file.items,
      { provider: 'openrouter', externalId: 'resp_2', amountUsd: '0.0121' },
      { provider: 'openrouter', externalId: 'gen-1', amountUsd: '0.0003' },
    ],
  })
  const compared = compareInvoice(paid, combined)
  assert.deepEqual(compared.findings, [])
  assert.deepEqual(compared.orders.map((o) => o.internalUsd).sort(), ['0.0124', '0.0125'])
  assert.ok(!JSON.stringify(combined).includes('gen-1'))
  paid.items[2]!.amountUsd = '0.00030001'
  assert.ok(compareInvoice(paid, combined).findings.some((f) => f.issue === 'amount'))
})
