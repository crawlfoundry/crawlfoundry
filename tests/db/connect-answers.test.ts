// AI answers from the balance at Crawl Foundry: a schedule of an installation buys at two suppliers
// through one link. Two real databases, a relay on loopback, simulated suppliers, no purchases.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { serve } from '@hono/node-server'
import { z } from 'zod'
import { Cents } from '@crawlfoundry/contracts/access'
import type { TextPreview } from '@crawlfoundry/contracts/connect-installation'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { visibilityRunCents } from '@crawlfoundry/contracts/visibility'
import * as core from '@crawlfoundry/core'
import { agentReadiness } from '@crawlfoundry/core/agents'
import { companyBriefs } from '@crawlfoundry/core/company-brief'
import { connectCloudService } from '@crawlfoundry/core/connect-cloud'
import { agentLink, connectService, linkUpkeep } from '@crawlfoundry/core/connect-installation'
import { operatorBoardService } from '@crawlfoundry/core/operator-board'
import * as supply from '@crawlfoundry/core/provider-settings'
import { finishPurchases } from '@crawlfoundry/core/purchase-stop'
import { reviewAnswers } from '@crawlfoundry/core/review-answers'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import * as database from '@crawlfoundry/database'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { priceProof } from '../../packages/core/src/agent-model-catalog.ts'
import { relayConfig } from '../../packages/core/src/connect-relay/config.ts'
import { relayPost } from '../../packages/core/src/connect-relay/endpoint.ts'
import { supplierAccount } from '../../packages/core/src/connect-relay/supplier.ts'
import type { ProviderRequest } from '../../packages/core/src/providers/provider-http.ts'
import { invoiceEvidence } from '../../packages/database/src/maintenance-invoice.ts'
import { storeBusiness } from '../business-rows.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { setup } from '../setup.ts'
import { distantTime, visibilityChat, visibilityOverview } from '../visibility-suppliers.ts'
import { installAgentCatalog } from './action-agent-fixture.ts'
import { answer, auto, click, useful, written } from './company-brief-fixture.ts'
import { crashAfterAnswers } from './connect-answer-crash.ts'
import { finishedCheck } from './connect-check-fixture.ts'
import { connectCloud, value } from './connect-link-fixture.ts'
import { monthlyBill, relaySettings } from './connect-linked-fixture.ts'
import { reviewReply } from './connect-text-fixture.ts'
import { connectQuestions, questionAnswer } from './keyword-discovery-fixture.ts'
import * as groups from './knowledge-analysis-fixture.ts'

const signal = new AbortController().signal
const config = relayConfig({ ...relaySettings, openrouter: { apiKey: 'simulated-simulated' } })
const Chat = z.object({ model: z.string(), messages: z.array(z.object({ content: z.string() })) })

await test('AI answers through Connect', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const cloud = stack.use(await connectCloud())
  const own = stack.use(await setup())
  const { org, owner } = cloud.fixture
  const cloudDb = await database.openDatabase({
    url: cloud.urls.app,
    role: 'app',
    epoch: cloud.epoch,
    policy: core.policy,
    serviceMode: 'cloud',
  })
  stack.defer(() => cloudDb.close())
  await cloud.admin.query(
    `SELECT billing.grant_paid($1,gen_random_uuid(),gen_random_uuid(),$2,10000,billing.now_ms()-1000,11900,1900,0,2,'tax-19','eur-1')`,
    [org, owner.subject],
  )
  await cloud.admin.query('SELECT billing.set_connect_supply_limit(5000,$1)', ['test'])
  for (const supplier of ['dataforseo', 'openrouter'] as const)
    await cloud.admin.query(
      `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
      VALUES($1,'connect',$2,$3,ARRAY['visibility'],ARRAY['wallet','connect','app','export'],$2,$4,1,1)`,
      [cloud.epoch, supplier, config.accounts[supplier], 'e'.repeat(64)],
    )

  const paid: string[] = []
  const questions = { answer: '', calls: 0 }
  const textCalls: string[] = []
  let knowledge: ((body: string) => Promise<string>) | undefined
  let missingReceipt = false
  let reviewText = ''

  let received: (() => void) | undefined
  const supplier = (request: ProviderRequest) => {
    if (request.url.endsWith('user_data')) return Promise.resolve(priceReply(1000))
    const body: unknown = JSON.parse(request.body ?? 'null')
    if (request.url.endsWith('chat/completions')) {
      if (request.body?.includes('Suggest up to ten short search queries'))
        return questionAnswer(questions)
      if (knowledge && request.body?.includes('Collect facts about a company'))
        return knowledge(request.body)
      if (request.body?.includes('describe_company') || request.body?.includes('answer_review')) {
        const input = z
          .object({
            provider: z.object({ zdr: z.literal(true), data_collection: z.literal('deny') }),
            max_tokens: z.int(),
          })
          .parse(body)
        if (missingReceipt) return Promise.resolve('{}')
        textCalls.push(request.body)
        if (input.max_tokens === 1200) return Promise.resolve(answer(useful))
        assert.equal(input.max_tokens, 1000)
        return Promise.resolve(reviewReply('sim-review-' + textCalls.length, reviewText))
      }
      const { model, messages } = Chat.parse(body)
      paid.push(model + ' ' + messages.at(-1)!.content)
      received?.()
      return visibilityChat(model, paid.length)
    }
    return visibilityOverview(body, paid)
  }

  const relay = createRelay({
    config,
    db: cloudDb,
    store: database.connectLinks.relayStore(cloudDb),
    supplier: supplierAccount(config, supplier),
    patience: 400,
  })
  // Drops the reply of the next purchase after the relay has carried it out.
  const legacy = { active: false }
  let lose = false
  let lost = 0
  let hold: ((reply: Response) => Promise<void>) | undefined
  const server = serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request: Request) => {
      const text = await request.clone().text()
      if (legacy.active && text.includes('"knowledgeParts"')) return new Response(null, { status: 400 })
      const reply = await relay.app.fetch(request)
      if (hold) await hold(reply)
      if (!lose || !text.includes('"action":"send"')) return reply
      lose = false
      lost++
      return new Response(null, { status: 502 })
    },
  })
  await once(server, 'listening')
  stack.defer(() => new Promise<void>((done) => server.close(() => done())))
  const address = 'http://127.0.0.1:' + String((server.address() as AddressInfo).port)
  const before = { relay: process.env.CF_CONNECT_RELAY, keys: process.env.CF_CONNECT_RELAY_KEYS }
  process.env.CF_CONNECT_RELAY = address
  process.env.CF_CONNECT_RELAY_KEYS = config.identity.publicKey
  stack.defer(() => {
    if (before.relay === undefined) delete process.env.CF_CONNECT_RELAY
    else process.env.CF_CONNECT_RELAY = before.relay
    if (before.keys === undefined) delete process.env.CF_CONNECT_RELAY_KEYS
    else process.env.CF_CONNECT_RELAY_KEYS = before.keys
  })

  const { a, org: team, owner: operator } = own.fixture
  await own.admin.query('UPDATE app.installation SET operator_id=$1', [operator.subject])
  const worker = await own.worker()
  stack.defer(() => worker.close())
  const connectionKey = randomBytes(32)
  const access = { keys: [config.identity.publicKey], cloud: config.cloud, post: relayPost(address) }
  const hub = supply.providerHub(own.app, connectionKey)
  const service = connectService(
    own.app,
    connectionKey,
    'https://seo.example',
    async () => void (await hub.refresh()),
    { access, ticket: undefined },
  )
  const upkeep = linkUpkeep(worker, supply.providerKey(connectionKey), access)
  const payer = connectCloudService(cloudDb)
  const process1 = (db: database.Database) => {
    const ai = core.visibilityService(db)
    const apply = () =>
      ai.configure(supply.installationVisibility(hub.profile()), supply.installationMeter(db))
    apply()
    return { ai, apply }
  }
  const { ai, apply } = process1(own.app)
  const unsubscribe = hub.subscribe(apply)
  stack.defer(() => void unsubscribe())
  const plans = core.automationService(own.app, undefined, undefined, undefined, ai.scheduleTerms)
  const page = async () => {
    const view = await ai.schedulePage(operator, a)
    assert.ok(view)
    return view
  }
  async function finish(run = ai) {
    for (let n = 0; n < 40; n++) {
      await run.runBatches(signal)
      await run.batchesIdle()
      const open = await own.admin.query("SELECT FROM jobs.visibility_batch WHERE state='running'")
      if (!open.rowCount) return
    }
    assert.fail('the run did not end')
  }
  const due = async () => {
    await reconcileAutomationCompletions(worker)
    await own.admin.query(
      "UPDATE jobs.automation_schedule SET next_run_at=(extract(epoch FROM clock_timestamp())*1000)::bigint-3600000 WHERE tool_kind='visibility'",
    )
    await runAutomationPlannerTick(worker)
  }
  const orders = async (batch: string | null = null) =>
    (
      await own.admin.query<{ seller: string; state: string; charged: number | null; parts: number }>(
        `SELECT v.seller,o.state,o.charged::int,(SELECT count(*)::int FROM billing.connect_answer p WHERE p.order_id=o.id) AS parts
        FROM billing.connect_order o JOIN billing.connect_visibility v ON v.order_id=o.id
        WHERE $1::uuid IS NULL OR v.batch_id=$1 ORDER BY o.accepted_at DESC,v.seller`,
        [batch],
      )
    ).rows
  const balance = () =>
    value<number>(cloud.admin, 'balance::int FROM billing.wallet WHERE organization_id=$1', [org])
  const ask = (text: string) =>
    core.storeDocument(own.app, operator, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: text,
      body: { kind: 'prompt', text, brand: 'GartenHaus', market: 'DE', language: 'de', tracked: true },
    })

  const sources = () => core.guidedSetup(own.app, hub, service).sources(operator)
  const funds = () =>
    value(
      cloud.admin,
      'jsonb_build_array(balance,reserved) FROM billing.wallet WHERE organization_id=$1',
      [org],
    )
  let link = ''
  await suite.test('without own keys the answers come from the balance at once', async () => {
    assert.partialDeepStrictEqual((await sources()).offers, { texts: false, agents: false })
    const started = await service.act(operator, { action: 'start' })
    const id = started.view.attempt?.url.slice(-36)
    assert.ok(id)
    await payer.decide(owner, org, id, {
      approve: true,
      label: 'Studio',
      monthlyLimit: 5000,
      dailyLimit: null,
    })
    const { view } = await service.act(operator, { action: 'collect' })
    assert.ok(view.link)
    link = view.link.id
    assert.deepEqual(
      [view.sources.data.source, view.sources.answers.source, view.sources.answers.stored],
      ['connect', 'connect', false],
    )
    await hub.refresh()
    assert.ok(hub.linked())
    const checks = hub.checkAccount(team)
    assert.ok(checks?.ai && checks.relay)
    assert.equal(checks.links, false)
    assert.equal(checks.send, undefined)
    const { offers, payer: pays } = await page()
    assert.equal(pays, 'operator')
    assert.deepEqual(offers.map((o) => [o.provider, o.via]).sort(), [
      ['anthropic', 'connect'],
      ['google_ai_mode', 'connect'],
      ['google_ai_overview', 'connect'],
      ['openrouter', 'connect'],
      ['perplexity', 'connect'],
    ])
  })

  const providers = ['google_ai_overview', 'openrouter', 'anthropic'] as const
  await suite.test('a run is one order for each supplier and one charge', async () => {
    await ask('Wer baut Hochbeete?')
    await ask('Welche Hochbeete halten lange?')
    const share = (await service.view(operator)).organizations.find((o) => o.id === team)
    assert.ok(share)
    const shared = await service.act(operator, {
      action: 'share',
      link,
      organizationId: team,
      cents: 4000,
      revision: share.revision,
    })
    assert.equal(shared.issue, null)
    const chosen = (await page()).offers.filter((o) => providers.some((p) => p === o.provider))
    const limit = visibilityRunCents(chosen, 2).advised
    const [scope] = await own.app.read(operator, (tx) => database.listScopes(tx, a))
    assert.ok(scope)
    const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
    await plans.createSchedule({ ...operator, expectedAccess: scope.stamp }, a, {
      toolKind: 'visibility',
      name: 'KI-Sichtbarkeit',
      scope: { kind: 'visibility', prompts: 'tracked', providers: [...providers] },
      rhythm: {
        frequency: 'daily',
        timeOfDay: distantTime(),
        timezone: 'Europe/Berlin',
        startDate: day(0),
        endDate: day(300),
      },
      capPerRunCents: Cents.parse(limit),
      capPerMonthCents: Cents.parse(3000),
    })
    assert.partialDeepStrictEqual((await page()).schedule, {
      toolKind: 'visibility',
      scope: { kind: 'visibility', prompts: 'tracked', providers: [...providers] },
    })
    const start = await balance()
    lose = true
    await due()
    await finish()
    assert.equal(lost, 1)
    assert.equal(paid.length, 6)
    assert.equal(new Set(paid).size, 6, 'no question is bought twice')
    const run = (await page()).runs[0]!
    assert.equal(run.status, 'completed')
    assert.ok(run.costCents && run.costCents <= limit)
    assert.deepEqual(
      (await orders()).map((o) => [o.seller, o.state, o.parts]),
      [
        ['dataforseo', 'open', 2],
        ['openrouter', 'open', 4],
      ],
    )
    await upkeep()
    const closed = await orders()
    assert.ok(closed.every((o) => o.state === 'complete'))
    const charged = closed.reduce((sum, o) => sum + (o.charged ?? 0), 0)
    assert.equal(run.costCents, charged, 'both books show the same amount')
    const period = { from: Date.now() - 86400000, until: Date.now() + 86400000 }
    const report = await operatorBoardService(own.app).figures(operator, period)
    const rows = report.products.map((r) => [r.channel, r.product, r.supplierCents, r.marginCents])
    assert.deepEqual(rows, [['selfhost', 'connect', charged, -charged]])
    assert.equal(report.total.supplierCents, charged)
    assert.equal(await balance(), start - charged)
    const view = await service.view(operator)
    assert.equal(view.organizations.find((o) => o.id === team)?.usedCents, charged)
    const { lines, cents } = await monthlyBill(own)
    assert.partialDeepStrictEqual(lines, [{ service: 'visibility', basis: 'platform', count: 1 }])
    assert.deepEqual([lines.length, cents], [1, charged])
  })

  await suite.test('a receipt of the link counts only for its own answer and supplier', async () => {
    const { rows } = await own.admin.query<{ ref: string; provider: string; cents: number }>(
      `SELECT r.id AS ref,r.provider,u.cost_cents AS cents FROM data.visibility_run r
       JOIN billing.connect_answer a ON a.ref=r.id JOIN app.provider_usage u ON u.id=r.id ORDER BY r.provider`,
    )
    assert.equal(rows.length, 6)
    const from = (ref: string, provider: string) =>
      value<boolean>(own.admin, 'billing.connect_answer_from($1,$2)', [ref, provider])
    const settle = (ref: string, provider: string, cents: number) =>
      own.admin.query('SELECT data.settle_visibility_operator($1,$2,$3,true)', [
        ref,
        provider,
        JSON.stringify({
          settlesWithResult: true,
          payer: 'operator',
          provider,
          requestId: ref,
          costCents: cents,
        }),
      ])
    for (const { ref, provider, cents } of rows) {
      const google = provider === 'google_ai_overview'
      assert.equal(await from(ref, provider), true)
      for (const wrong of google ? ['openrouter', 'anthropic'] : ['google_ai_overview', 'gemini']) {
        assert.equal(await from(ref, wrong), false)
        await assert.rejects(settle(ref, wrong, cents), { code: '23514' })
      }
    }
    // The name of the account alone proves nothing without an answer that was bought.
    const loose = randomUUID()
    await own.admin.query(
      "INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at) VALUES($1,'connect',5,1)",
      [loose],
    )
    await assert.rejects(settle(loose, 'anthropic', 1), { code: '23514' })
    await own.admin.query('DELETE FROM app.provider_usage WHERE id=$1', [loose])
  })

  await suite.test('the check of supplier invoices leaves out what the balance paid', async () => {
    const report = async (source = 'visibility') =>
      z
        .array(z.looseObject({ source: z.string() }))
        .parse(
          (
            await invoiceEvidence(own.admin, {
              action: 'check-invoice',
              email: 'owner@demo.example',
              organization: team,
              workspace: a,
              fromMs: Date.now() - 86_400_000,
              untilMs: Date.now() + 1000,
            })
          ).orders,
        )
        .filter((o) => o.source === source).length
    assert.equal(await report(), 0)
    await own.admin.query('BEGIN')
    try {
      // A domain check of the own account in the same period stays on that invoice.
      await finishedCheck(own.admin, { org: team, actor: operator.subject, site: a })
      assert.deepEqual([await report('check'), await report()], [1, 0])
      await own.admin.query('DELETE FROM billing.connect_answer')
      assert.equal(await report(), 6)
    } finally {
      await own.admin.query('ROLLBACK')
    }
  })

  await suite.test('without an agent agreement the link leaves agents on the own key', async () => {
    await own.admin.query(`SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)`, [
      own.epoch,
      core.policy,
    ])
    const { rows } = await own.admin.query(
      `SELECT billing.connect_link_live(g) AS live,billing.connect_ceiling(g,$1) AS agents
      FROM billing.connect_grant g WHERE g.id=$2`,
      [team, link],
    )
    assert.deepEqual(rows, [{ live: true, agents: null }])
    const source = await own.app.read(operator, (tx) => database.agents.readiness(tx, team))
    assert.equal(source.source.kind, 'own_key')
  })

  await suite.test(
    'a stopping service stores the answers on their way and asks nothing more',
    async () => {
      paid.length = 0
      const count = (state: string) =>
        value<number>(own.admin, 'count(*)::int FROM jobs.visibility_ask WHERE state=$1', [state])
      const [delivered, unresolved] = [await count('delivered'), await count('unresolved')]
      const db = Object.create(own.app) as database.Database
      const first = process1(db)
      await due()
      let stopped: Promise<void> | undefined
      received = () => {
        stopped ??= finishPurchases(db)
      }
      await first.ai.runBatches(signal)
      await first.ai.batchesIdle()
      received = undefined
      assert.ok(stopped)
      await stopped
      const bought = paid.length
      assert.ok(bought > 0)
      assert.equal(await count('delivered'), delivered + bought, 'every paid answer is stored')
      assert.deepEqual([await count('sending'), await count('unresolved')], [0, unresolved])
      await first.ai.runDue(signal)
      await first.ai.runBatches(signal)
      await first.ai.batchesIdle()
      assert.equal(paid.length, bought)
      await finish()
      assert.equal(paid.length, 6, 'the next process asks the rest')
      assert.equal(new Set(paid).size, 6)
      await upkeep()
      assert.ok((await orders()).every((o) => o.state === 'complete'))
    },
  )

  await suite.test('an answer that got lost in a crash is read again and not bought again', async () => {
    paid.length = 0
    await due()
    const interrupted = await crashAfterAnswers(own, async (dying, gate) => {
      const crashed = process1(dying)
      hold = gate
      try {
        await crashed.ai.runBatches(signal).catch(() => undefined)
        await crashed.ai.batchesIdle()
      } finally {
        hold = undefined
      }
    })
    const { sending } = interrupted
    assert.equal(paid.length, sending)
    await own.admin.query(
      'UPDATE data.visibility_run SET started_at=started_at-600000,sent_at=sent_at-600000 WHERE finished_at IS NULL',
    )
    await ai.runDue(signal)
    await own.admin.query('UPDATE jobs.supplier_lane SET paused_until=NULL,strikes=0')
    await finish()
    const unresolved = () =>
      value<number>(own.admin, "count(*)::int FROM jobs.visibility_ask WHERE state='unresolved'")
    assert.equal(await unresolved(), sending)
    await upkeep()
    assert.deepEqual(
      (await orders(interrupted.batch)).map((o) => o.state),
      ['open', 'open'],
      'each order waits for its own answer',
    )
    for (let n = 0; n < sending + 1 && (await unresolved()); n++) {
      await own.admin.query("UPDATE jobs.visibility_ask SET touched_at=1 WHERE state='unresolved'")
      await ai.runBatches(signal)
      await ai.batchesIdle()
    }
    assert.equal(await unresolved(), 0)
    await ai.runBatches(signal)
    await ai.batchesIdle()
    assert.equal(new Set(paid).size, paid.length, 'no question is bought twice')
    await upkeep()
    const run = (await page()).runs[0]!
    const latest = await orders(interrupted.batch)
    assert.deepEqual(
      latest.map((o) => o.state),
      ['complete', 'complete'],
    )
    assert.equal(await interrupted.delivered(), sending)
    assert.equal(
      run.costCents,
      latest.reduce((sum, o) => sum + (o.charged ?? 0), 0),
    )
  })

  await suite.test('text purchases require a signed offer and a separate agreement', async (t) => {
    const briefs = companyBriefs(own.app, { hub, connect: service, automatic: true })
    const preview = () => briefs.read(operator, a, { selection: auto })
    assert.equal((await preview()).offer, null)
    const client = await service.textClient(link)
    assert.ok(client)
    const price = await client.price(['0.01'])
    assert.ok('maximumCents' in price)
    assert.ok(!('knowledgeParts' in price))
    const unit = price.maximumCents[0]!
    const open = (operation: string = randomUUID(), usd = '0.01', maximumCents = unit) =>
      client.open({
        operation,
        product: 'text',
        supplier: 'openrouter',
        usd,
        priceVersion: price.priceVersion,
        maximumCents,
      })
    const untouched = await funds()
    assert.deepEqual(await open(), { state: 'refused', reason: 'blocked' })
    assert.deepEqual(await funds(), untouched)
    assert.ok((await client.status()).rights.every(({ right }) => right.product !== 'text'))
    await cloud.admin.query(
      `INSERT INTO app.provider_setting(kind,settings,sealed,version,grant_id,updated_at,tested_at,test_outcome)
       VALUES('openrouter',$1,'simulation-only',1,gen_random_uuid(),1,2,'ok')`,
      [{ models: [], eurPerUsd: '0.9', monthlyLimitCents: 5000 }],
    )
    const catalog = await installAgentCatalog(cloudDb)
    await cloud.admin.query(
      `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
      VALUES($1,'connect','openrouter',$2,ARRAY['text'],ARRAY['wallet','connect','app','export'],'texts',$3,1,billing.now_ms())`,
      [cloud.epoch, config.accounts.openrouter, 'a'.repeat(64)],
    )
    const status = await client.status()
    assert.ok(status.rights.some(({ right }) => right.product === 'text'))
    await database.connectInstallation.storeStatus(own.app, link, {
      ...status,
      products: status.products.filter((p) => p.product !== 'text'),
      rights: status.rights.filter((r) => r.right.product !== 'text'),
    })
    assert.equal((await preview()).offer, null)
    await service.act(operator, { action: 'refresh' })
    assert.partialDeepStrictEqual((await sources()).offers, { texts: true, agents: false })
    await t.test(
      'status, models and price share eight seconds even if the price never arrives',
      async (ctx) => {
        const models = await client.agentModels()
        const deadline = new AbortController()
        const signals: (AbortSignal | undefined)[] = []
        const timeout = AbortSignal.timeout.bind(AbortSignal)
        let timers = 0
        ctx.mock.method(AbortSignal, 'timeout', (ms: number) => {
          if (ms !== 8000) return timeout(ms)
          timers++
          return deadline.signal
        })
        const slow = companyBriefs(own.app, {
          hub,
          connect: {
            textProof: service.textProof,
            textClient: () =>
              Promise.resolve({
                ...client,
                status: (_: boolean | undefined, signal?: AbortSignal) => {
                  signals.push(signal)
                  return Promise.resolve(status)
                },
                agentModels: (signal?: AbortSignal) => {
                  signals.push(signal)
                  return Promise.resolve(models)
                },
                price: (_: string[], signal?: AbortSignal) => {
                  signals.push(signal)
                  deadline.abort()
                  return new Promise<never>(() => {})
                },
              }),
          },
        })
        assert.equal((await slow.read(operator, a, { selection: auto })).offer, null)
        assert.equal(timers, 1)
        assert.equal(signals.length, 3)
        assert.ok(signals.every((signal) => signal === deadline.signal))
      },
    )
    const older = connectService(own.app, connectionKey, 'https://seo.example', hub.refresh, {
      access: { ...access, post: () => Promise.resolve({ status: 400, body: null }) },
    })
    const old = companyBriefs(own.app, { hub, connect: older })
    assert.equal((await old.read(operator, a, { selection: auto })).offer, null)
    const blocked = companyBriefs(own.app, {
      hub,
      connect: connectService(own.app, connectionKey, 'https://seo.example', hub.refresh, {
        access: { ...access, keys: [] },
      }),
    })
    assert.equal((await blocked.read(operator, a, { selection: auto })).offer, null)
    const large = await client.price(['15'])
    assert.ok('maximumCents' in large)
    assert.equal(large.priceVersion, price.priceVersion)
    assert.deepEqual(
      await open(randomUUID(), '15', large.maximumCents[0]),
      { state: 'refused', reason: 'blocked' },
      'one link cannot reserve over a quarter of the shared limit',
    )
    const terms = (await preview()).offer
    assert.ok(terms?.connect)
    assert.equal(terms.automatic, false)
    assert.ok(terms.connect.payer && terms.connect.availableCents >= terms.maximumCents)
    assert.equal(terms.connect.unitCents, terms.maximumCents)
    assert.equal(terms.connect.currency, 'EUR')
    assert.equal(terms.connect.quantity, 1)
    assert.ok(terms.connect.expiresAt > Date.now())
    const consent = (p: TextPreview) => ({
      request: p.request,
      maximumCents: p.unitCents,
      connect: { confirmed: true as const, proof: p.proof, expiresAt: p.expiresAt },
    })
    const input = click(terms.maximumCents, { selection: auto, ...consent(terms.connect) })
    await assert.rejects(briefs.write(own.fixture.other, a, input))
    await assert.rejects(briefs.write(operator, a, click(terms.maximumCents, { selection: auto })))
    await assert.rejects(
      briefs.write(operator, a, { ...input, automatic: true, source: { kind: 'stored' } }),
    )
    await assert.rejects(briefs.write(operator, a, { ...input, maximumCents: terms.maximumCents + 1 }))
    await assert.rejects(
      briefs.write(operator, a, { ...input, connect: { ...input.connect!, expiresAt: 1 } }),
      { code: 'conflict' },
    )
    config.priceVersion++
    try {
      await assert.rejects(briefs.write(operator, a, input), { code: 'conflict' })
    } finally {
      config.priceVersion--
    }
    assert.equal(textCalls.length, 0)
    await own.admin.query(`INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at)
      VALUES(gen_random_uuid(),'dataforseo',150,billing.now_ms())`)
    const direct = () => value<number>(own.admin, 'billing.installation_direct_spent(0)::int')
    const prior = await direct()
    assert.ok(prior >= 150)
    const initial = await balance()
    const replies = await Promise.all([
      briefs.write(operator, a, input),
      briefs.write(operator, a, input),
    ])
    for (const reply of replies) {
      assert.equal(reply.status, 'ready')
      if (reply.status === 'ready') assert.equal(reply.text, written)
    }
    assert.equal(textCalls.length, 1)
    assert.equal(await direct(), prior)
    assert.equal(await balance(), initial - 1)
    assert.equal(
      await value<number>(
        cloud.admin,
        `count(*)::int FROM billing.connect_part p
      JOIN billing.connect_sale s ON s.id=p.sale_id WHERE s.product='text'`,
      ),
      1,
    )
    const amounts = await own.admin
      .query(`SELECT o.charged,b.charged_cents,u.cost_cents,u.kind,o.price_version
      FROM billing.connect_order o JOIN jobs.company_brief b ON b.id=o.id JOIN app.provider_usage u ON u.id=o.id
      WHERE o.source='text'`)
    assert.deepEqual(amounts.rows, [
      { charged: 1, charged_cents: 1, cost_cents: 1, kind: 'connect', price_version: 2 },
    ])

    const usd = await value<string>(
      own.admin,
      "usd::text FROM billing.connect_order WHERE source='text'",
    )
    const model = Chat.parse(JSON.parse(textCalls[0]!)).model
    const priceHash = priceProof(catalog.models.find((m) => m.model === model)!.price).hash
    const body = { language: 'de', model, priceHash, data: { kind: 'document', data: 'A company' } }
    const second = randomUUID()
    await cloud.admin.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
      cloud.epoch,
      core.policy,
    ])
    await cloud.admin.query(
      `INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,
        key_hash,price_version,issued_at,redeemed_at,term,monthly_limit,label,origin,peer_epoch)
       SELECT $2,side,organization_id,approver,incarnation,epoch,gen_random_uuid(),repeat('c',64),
        price_version,issued_at,redeemed_at,term,monthly_limit,label,origin,peer_epoch
       FROM billing.connect_grant WHERE id=$1`,
      [link, second],
    )
    const room = (id: string) =>
      value<number>(cloud.admin, 'billing.connect_model_room($1,billing.now_ms())::int', [id])
    assert.equal(await room(link), 1249)
    assert.equal(await room(second), await room(link))
    const lossesOk = (id: string, at: number) =>
      value<boolean>(cloud.admin, 'billing.connect_losses_ok($1,$2)', [id, at])
    const day = Math.floor(Date.now() / 86400000) * 86400000
    missingReceipt = true
    const missing: string[] = []
    for (let n = 0; n < 3; n++) {
      const operation = randomUUID()
      missing.push(operation)
      assert.equal((await open(operation, usd, terms.maximumCents)).state, 'open')
      assert.equal(
        (await client.sendText(operation, 'text/brief', { ...body, priceHash: '0'.repeat(64) })).state,
        'refused',
      )
      assert.equal((await client.sendText(operation, 'text/brief', body)).state, 'pending')
    }
    const ready = database.connectLinks.relayStore(cloudDb).ready
    const sales = await value<string[]>(
      cloud.admin,
      'array_agg(id) FROM billing.connect_sale WHERE operation_id=ANY($1::uuid[])',
      [missing],
    )
    for (const id of sales) assert.equal(await ready(id), true)
    await cloud.admin.query(
      `UPDATE billing.connect_part p SET review_at=1,sent_at=$1 FROM billing.connect_sale s
       WHERE s.id=p.sale_id AND s.operation_id=ANY($2::uuid[])`,
      [day, missing],
    )
    assert.equal(await lossesOk(second, day + 239999), true)
    assert.equal(await lossesOk(second, day + 240001), false)
    const allowed = (product: string) =>
      value(cloud.admin, 'billing.connect_losses_ok($1,$2,$3)', [second, day + 240001, product])
    for (const product of ['visibility', 'visibility_app', 'marketLinks', 'text', 'agent'])
      assert.equal(await allowed(product), product !== 'text' && product !== 'agent', product)
    await relay.sweep(day + 240001)
    for (const id of sales) assert.equal(await ready(id), false)
    for (const operation of missing) {
      const closed = await client.close(operation)
      assert.ok(closed.state === 'unresolved' && closed.chargedCents === 0)
    }
    missingReceipt = false
    assert.deepEqual(await open(), { state: 'refused', reason: 'blocked' })
    assert.equal(await balance(), initial - 1)
    await cloud.admin.query('BEGIN')
    try {
      await cloud.admin.query(
        "UPDATE billing.connect_sale SET product='visibility' WHERE operation_id=ANY($1::uuid[])",
        [missing],
      )
      assert.equal(await lossesOk(second, day + 240001), true, 'other products do not block texts')
    } finally {
      await cloud.admin.query('ROLLBACK')
    }
    assert.equal(await lossesOk(second, day + 86400000), true)
    await cloud.admin.query(`UPDATE billing.connect_part p SET sent_at=p.sent_at-86400000
      FROM billing.connect_sale s WHERE s.id=p.sale_id AND s.product='text' AND p.state='lost'`)
    assert.equal(await lossesOk(link, day + 240001), true)

    await storeBusiness(own.admin, a, {
      name: 'Studio',
      cid: '1001',
      measured: [[1, 4.2]],
      reviews: [{ days: 2, rating: 4, text: 'Alles prima.' }],
    })
    const review = await value<string>(
      own.admin,
      'id FROM data.business_review WHERE workspace_id=$1 LIMIT 1',
      [a],
    )
    const answers = reviewAnswers(own.app, { hub, connect: service })
    const read = () => answers.read(operator, a, review)
    const write = async () => {
      const offer = (await read()).offer
      assert.ok(offer?.connect)
      return answers.write(operator, a, review, consent(offer.connect))
    }
    reviewText = 'Wir erstatten 500 €.'
    assert.deepEqual(await write(), { status: 'failed', free: true })
    assert.equal(await balance(), initial - 1)
    await t.test('only costly unusable answers count, up to 20 across links in a UTC day', async () => {
      // An answer above its maximum price counts only against its own connection.
      const over = `count(*)::int FROM billing.connect_part WHERE state='failed' AND cost_usd>maximum_usd`
      assert.equal(await value<number>(cloud.admin, over), 1)
      await cloud.admin.query('BEGIN')
      try {
        await cloud.admin.query(
          "UPDATE billing.connect_part SET cost_usd=maximum_usd WHERE state='failed'",
        )
        await cloud.admin.query(`INSERT INTO billing.connect_part(sale_id,n,request_hash,path,tags,
          maximum_usd,state,sent_at,closed_at,cost_usd)
          SELECT p.sale_id,nr,p.request_hash,p.path,p.tags,p.maximum_usd,p.state,p.sent_at,p.closed_at,
           CASE WHEN nr=20 THEN 0 ELSE p.cost_usd END FROM billing.connect_part p
          JOIN billing.connect_sale s ON s.id=p.sale_id CROSS JOIN generate_series(2,20) nr
          WHERE s.product='text' AND p.state='failed' AND p.cost_usd>0`)
        assert.equal(await lossesOk(second, Date.now()), true)
        await cloud.admin.query(
          "UPDATE billing.connect_part SET cost_usd=maximum_usd WHERE n=20 AND path='text/review'",
        )
        assert.equal(await lossesOk(second, Date.now()), false)
        assert.equal(await lossesOk(link, Date.now() + 86400000), true)
      } finally {
        await cloud.admin.query('ROLLBACK')
      }
    })
    await t.test('buying again after permanent deletion saves a new note and charges once', async () => {
      const old = await value<string>(
        own.admin,
        "id FROM data.document WHERE workspace_id=$1 AND kind='note' AND body->>'content'=$2",
        [a, [useful.offer, useful.audience].join('\n')],
      )
      assert.ok(old)
      await own.admin.query('SELECT data.trash_erase_document($1,$2)', [a, old])
      const offer = (await preview()).offer?.connect
      assert.ok(offer)
      const again = click(offer.unitCents, { selection: auto, ...consent(offer) })
      const before = await balance()
      const buy = () => briefs.write(operator, a, again)
      for (const result of await Promise.all([buy(), buy()]))
        assert.partialDeepStrictEqual(result, { status: 'ready', text: written })
      assert.equal(await balance(), before - 1)
      assert.equal(textCalls.length, 3)
      const notes = await own.admin.query(
        `SELECT d.id<>$2 AS fresh,d.body->>'content' AS content,o.charged
         FROM data.document d LEFT JOIN billing.connect_order o ON o.id=d.id AND o.source='text'
         WHERE d.workspace_id=$1 AND (d.id=$2 OR o.id IS NOT NULL)`,
        [a, old],
      )
      assert.deepEqual(notes.rows, [
        { fresh: true, content: [useful.offer, useful.audience].join('\n'), charged: 1 },
      ])
    })
    reviewText = 'Danke für deine Bewertung.'
    lose = true
    await assert.rejects(write())
    assert.equal(textCalls.length, 4)
    assert.equal((await read()).open, true)
    // A collected description whose response got lost still costs the same after expiry.
    const extra = (await preview()).offer?.connect
    assert.ok(extra)
    const another = click(extra.unitCents, { selection: auto, ...consent(extra) })
    lose = true
    assert.equal((await briefs.write(operator, a, another)).status, 'open')
    const running = await preview()
    assert.equal(running.paid?.open, true)
    assert.equal(running.offer, null)
    assert.equal((await briefs.write(operator, a, another)).status, 'open')
    assert.equal((await briefs.write(operator, a, input)).status, 'open')
    assert.equal(textCalls.length, 5)
    const pending = await value<string>(
      own.admin,
      "id FROM jobs.company_brief WHERE source='document' AND settled_at IS NULL",
    )
    assert.equal(
      (await database.connectInstallation.due(worker)).some((o) => o.id === pending),
      false,
    )
    await cloud.admin.query('UPDATE billing.connect_sale SET touched_at=1 WHERE operation_id=$1', [
      pending,
    ])
    await relay.sweep()
    await relay.sweep()
    assert.equal(await balance(), initial - 3)
    await cloud.admin.query(
      "UPDATE billing.supplier_agreement SET revoked_at=billing.now_ms() WHERE reference='texts'",
    )
    await service.act(operator, { action: 'refresh' })
    assert.equal((await read()).offer, null)
    await own.admin.query(
      "UPDATE billing.connect_order SET accepted_at=accepted_at-610000 WHERE source='text' AND state='open'",
    )
    await own.admin.query(
      'UPDATE jobs.company_brief SET created_at=created_at-610000 WHERE settled_at IS NULL',
    )
    await database.company.closeBriefs(worker)
    assert.ok(
      (await database.connectInstallation.due(worker)).some(
        (o) => o.id === pending && o.text === 'brief',
      ),
    )
    await Promise.all([upkeep(), upkeep()])
    await upkeep()
    assert.equal((await preview()).paid?.open, undefined)
    assert.deepEqual(
      await value(
        own.admin,
        `jsonb_build_array(o.state,o.charged,b.result,b.charged_cents,u.cost_cents)
       FROM billing.connect_order o JOIN jobs.company_brief b USING(id) JOIN app.provider_usage u USING(id)
       WHERE o.id=$1`,
        [pending],
      ),
      ['complete', 1, 'failed', 1, 1],
    )
    assert.equal((await read()).text, reviewText)
    assert.equal((await read()).open, false)
    assert.equal(await balance(), initial - 4)
    assert.equal(textCalls.length, 5)
    assert.equal(await direct(), prior)
    const after = await funds()
    assert.deepEqual(await open(), { state: 'refused', reason: 'blocked' })
    assert.deepEqual(await funds(), after)
  })

  await suite.test('knowledge collects each group once and rounds the whole order once', async (t) => {
    const system = { app: own.app, admin: own.admin, worker, a, owner: operator }
    const site = await groups.analysisSite(system, { hub, connect: service })
    knowledge = site.answer
    await site.pages(['/', ...Array.from({ length: 20 }, (_, i) => '/page-' + i)])
    assert.equal((await site.service.preview(operator, a, {})).offer, null)
    await cloud.admin.query(`INSERT INTO billing.supplier_agreement
      (epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
      SELECT epoch,channel,supplier,account_hash,products,uses,'knowledge',evidence_hash,1,billing.now_ms()
      FROM billing.supplier_agreement WHERE reference='texts'`)
    await service.act(operator, { action: 'refresh' })
    const start = await balance()
    await t.test('a comparison preview keeps the full balance available', async () => {
      await groups.comparisonQuote(system, { hub, connect: service })
      assert.equal(await balance(), start)
    })
    const interrupt = () => {
      lose = true
    }
    const bad = await groups.checkKnowledgeGroups(site, system, own.fixture.b, interrupt, cloud.admin)
    assert.equal(await balance(), start - 3)
    const view = await own.app.read(operator, (tx) =>
      database.readSpending(tx, team, { zone: 'Europe/Berlin' }),
    )
    assert.equal(view.tools.find(({ tool }) => tool === 'websiteAnalysis')?.cents, 3)
    await groups.checkKnowledgeLimit(cloud.admin, bad, link)
    site.model.content = '{"items":[]}'
    assert.partialDeepStrictEqual(await site.run(), { state: 'completed', proposed: 0, chargedCents: 1 })
    assert.partialDeepStrictEqual(await site.run(), { reused: 21, chargedCents: 0 })
    assert.equal(await balance(), start - 4)

    await groups.extendedKnowledge(site, system, balance, legacy)
    await t.test('a price alone does not authorize fifty groups', () =>
      groups.unconfirmedSize(site, system, hub, service),
    )
    for (const pages of [100, 500] as const)
      await t.test(`Connect settles all ${pages} pages`, async () => {
        legacy.active = pages === 100
        try {
          await groups.settlePages(site, system, own.fixture.reader, pages, balance)
        } finally {
          legacy.active = false
        }
      })
  })

  await suite.test('research questions survive each interrupted handoff and settle once', () =>
    connectQuestions(own, cloud, service, hub.profile, upkeep, balance, questions),
  )

  await suite.test('agents need the shared link and a service that can open it', async () => {
    await cloud.admin.query(
      `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
       VALUES($1,'connect','openrouter',$2,ARRAY['agent'],ARRAY['wallet','connect','app','export'],'agents',$3,1,billing.now_ms())`,
      [cloud.epoch, config.accounts.openrouter, 'b'.repeat(64)],
    )
    await service.act(operator, { action: 'refresh' })
    assert.partialDeepStrictEqual(await sources(), {
      offers: { agents: true },
      uses: { agents: 'connect' },
    })
    const info = await own.app.read(operator, (tx) => database.organizations.info(tx, team))
    const current = { ...operator, expectedAccess: info!.accessRevision }
    const ready = () => agentReadiness(own.app, current, team)
    const beat = { instance: randomUUID(), slots: 1, busy: 0, keyReady: true, stopping: false }
    assert.equal(await agentLink(worker, randomBytes(32), link, access), undefined)
    await worker.process((tx) => database.agents.beat(tx, beat))
    const blocked = await ready()
    assert.equal(blocked.source.kind, 'connect')
    assert.equal(blocked.ready, false)
    assert.deepEqual(blocked.place.blockedBy, ['service_key'])
    const peer = await agentLink(worker, supply.providerKey(connectionKey), link, access)
    assert.ok(peer && peer.grantId === link)
    await worker.process((tx) => database.agents.beat(tx, { ...beat, link }))
    assert.ok((await ready()).place.ready)
    assert.equal(await value(own.admin, '(jobs.agent_connect_grant($1)).id', [a]), link)
    assert.equal(await value(own.admin, '(jobs.agent_connect_grant($1)).id', [own.fixture.c]), null)
    await cloud.admin.query(
      "UPDATE billing.supplier_agreement SET revoked_at=billing.now_ms() WHERE reference='agents'",
    )
    await service.act(operator, { action: 'refresh' })
    assert.equal(await value(own.admin, '(jobs.agent_connect_grant($1)).id', [a]), null)
    assert.equal((await sources()).offers.agents, false)
  })

  await suite.test('the source changes, and without the link nothing is sent', async () => {
    paid.length = 0
    const { answers } = (await service.view(operator)).sources
    const changed = await service.act(operator, {
      action: 'source',
      area: 'answers',
      source: 'own_key',
      revision: answers.revision,
    })
    assert.deepEqual([changed.issue, changed.view.sources.answers.source], [null, 'own_key'])
    assert.equal(changed.view.sources.data.source, 'connect', 'SEO data stays where it was')
    await hub.refresh()
    assert.deepEqual((await page()).offers.map((o) => o.provider).sort(), [
      'google_ai_mode',
      'google_ai_overview',
    ])
    await own.admin.query(
      "UPDATE jobs.supplier_lane SET paused_until=NULL,strikes=0 WHERE supplier='connect'",
    )
    assert.equal((await service.act(operator, { action: 'end', link })).view.link?.state, 'ended')
    await due()
    for (let n = 0; n < 3; n++) {
      await ai.runBatches(signal)
      await ai.batchesIdle()
    }
    assert.deepEqual(paid, [])
    assert.equal(
      await value<unknown>(own.admin, 'billing.connect_answers()'),
      null,
      'not for other roles',
    )
    await hub.refresh()
    assert.deepEqual((await page()).offers, [])
  })
})
