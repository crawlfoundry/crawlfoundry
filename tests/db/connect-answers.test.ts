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
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { visibilityRunCents } from '@crawlfoundry/contracts/visibility'
import { automationService, policy, storeDocument, visibilityService } from '@crawlfoundry/core'
import { connectCloudService } from '@crawlfoundry/core/connect-cloud'
import { connectService, linkUpkeep } from '@crawlfoundry/core/connect-installation'
import {
  installationMeter,
  installationVisibility,
  providerHub,
  providerKey,
} from '@crawlfoundry/core/provider-settings'
import { finishPurchases } from '@crawlfoundry/core/purchase-stop'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { agents, connectLinks, listScopes, openDatabase, type Database } from '@crawlfoundry/database'
import { invoiceEvidence } from '../../packages/database/src/maintenance-invoice.ts'
import { relayPost } from '../../packages/core/src/connect-relay/endpoint.ts'
import { relayConfig } from '../../packages/core/src/connect-relay/config.ts'
import { exportKey, identity } from '../../packages/core/src/connect-relay/signature.ts'
import { supplierAccount } from '../../packages/core/src/connect-relay/supplier.ts'
import type { ProviderRequest } from '../../packages/core/src/providers/provider-http.ts'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { setup } from '../setup.ts'
import { distantTime } from '../visibility-suppliers.ts'
import { finishedCheck } from './connect-check-fixture.ts'
import { connectCloud, value } from './connect-link-fixture.ts'
import { monthlyBill } from './connect-linked-fixture.ts'

const signal = new AbortController().signal
const secret = identity()
const cloudOrigin = 'https://app.crawlfoundry.com'
const config = relayConfig({
  cloud: cloudOrigin,
  key: exportKey(secret.privateKey),
  nextPublicKey: null,
  priceVersion: 2,
  eurPerUsd: '0.9',
  rateValidUntil: '2099-01-01',
  dataforseo: { login: 'test@example.com', password: 'not-real' },
  openrouter: { apiKey: 'simulated-simulated' },
})
const Chat = z.object({ model: z.string(), messages: z.array(z.object({ content: z.string() })) })
const Live = z.array(z.looseObject({ keyword: z.string(), tag: z.string() })).length(1)

await test('AI answers through Connect', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const cloud = stack.use(await connectCloud())
  const own = stack.use(await setup())
  const { org, owner } = cloud.fixture
  const cloudDb = await openDatabase({
    url: cloud.urls.app,
    role: 'app',
    epoch: cloud.epoch,
    policy,
    serviceMode: 'cloud',
  })
  stack.defer(() => cloudDb.close())
  await cloud.admin.query(
    `SELECT billing.grant_paid($1,gen_random_uuid(),gen_random_uuid(),$2,10000,billing.now_ms()-1000,11900,1900,0,2,'tax-19','eur-1')`,
    [org, owner.subject],
  )
  await cloud.admin.query('SELECT billing.set_connect_supply_limit(5000,$1)', ['test'])
  // One agreement for each supplier. Only then may the installation keep the answers.
  for (const supplier of ['dataforseo', 'openrouter'] as const)
    await cloud.admin.query(
      `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
      VALUES($1,'connect',$2,$3,ARRAY['visibility'],ARRAY['wallet','connect','app','export'],$2,$4,1,1)`,
      [cloud.epoch, supplier, config.accounts[supplier], 'e'.repeat(64)],
    )

  // Both suppliers. Every paid request is one entry.
  const paid: string[] = []
  let received: (() => void) | undefined
  const supplier = (request: ProviderRequest) => {
    if (request.url.endsWith('user_data')) return Promise.resolve(priceReply(1000))
    const body: unknown = JSON.parse(request.body ?? 'null')
    if (request.url.endsWith('chat/completions')) {
      const { model, messages } = Chat.parse(body)
      paid.push(model + ' ' + messages.at(-1)!.content)
      received?.()
      return Promise.resolve(
        JSON.stringify({
          id: 'gen-' + String(paid.length),
          object: 'chat.completion',
          created: 1795430642,
          model,
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: 'GartenHaus baut Hochbeete.', annotations: [] },
            },
          ],
          usage: {
            prompt_tokens: 900,
            completion_tokens: 80,
            total_tokens: 980,
            cost: 0.0041,
            is_byok: false,
          },
        }),
      )
    }
    const [data] = Live.parse(body)
    paid.push('google ' + data!.keyword)
    return Promise.resolve(
      JSON.stringify({
        status_code: 20000,
        cost: 0.004,
        tasks: [
          {
            id: randomUUID(),
            data,
            status_code: 20000,
            cost: 0.004,
            result: [
              {
                items: [
                  {
                    type: 'ai_overview',
                    markdown: 'Beliebt ist **GartenHaus**.',
                    references: [{ url: 'https://garten.example/ratgeber' }],
                  },
                ],
              },
            ],
          },
        ],
      }),
    )
  }

  const relay = createRelay({
    config,
    db: cloudDb,
    store: connectLinks.relayStore(cloudDb),
    supplier: supplierAccount(config, supplier),
    patience: 400,
  })
  // Drops the reply of the next purchase after the relay has carried it out.
  let lose = false
  let lost = 0
  const server = serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request: Request) => {
      const text = await request.clone().text()
      const reply = await relay.app.fetch(request)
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
  process.env.CF_CONNECT_RELAY_KEYS = secret.publicKey
  stack.defer(() => {
    if (before.relay === undefined) delete process.env.CF_CONNECT_RELAY
    else process.env.CF_CONNECT_RELAY = before.relay
    if (before.keys === undefined) delete process.env.CF_CONNECT_RELAY_KEYS
    else process.env.CF_CONNECT_RELAY_KEYS = before.keys
  })

  // The installation.
  const { a, org: team, owner: operator } = own.fixture
  await own.admin.query('UPDATE app.installation SET operator_id=$1', [operator.subject])
  const worker = await own.worker()
  stack.defer(() => worker.close())
  const connectionKey = randomBytes(32)
  const access = { keys: [secret.publicKey], cloud: cloudOrigin, post: relayPost(address) }
  const hub = providerHub(own.app, connectionKey)
  const service = connectService(
    own.app,
    connectionKey,
    'https://seo.example',
    async () => void (await hub.refresh()),
    { access, ticket: undefined },
  )
  const upkeep = linkUpkeep(worker, providerKey(connectionKey), access)
  const payer = connectCloudService(cloudDb)
  const process1 = (db: Database) => {
    const ai = visibilityService(db)
    const apply = () => ai.configure(installationVisibility(hub.profile()), installationMeter(db))
    apply()
    return { ai, apply }
  }
  const { ai, apply } = process1(own.app)
  const plans = automationService(own.app, undefined, undefined, undefined, ai.scheduleTerms)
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
    // As in the worker: a schedule only goes on after its last run is closed.
    await reconcileAutomationCompletions(worker)
    await own.admin.query(
      "UPDATE jobs.automation_schedule SET next_run_at=(extract(epoch FROM clock_timestamp())*1000)::bigint-3600000 WHERE tool_kind='visibility'",
    )
    await runAutomationPlannerTick(worker)
  }
  const orders = async () =>
    (
      await own.admin.query<{ seller: string; state: string; charged: number | null; parts: number }>(
        `SELECT v.seller,o.state,o.charged::int,(SELECT count(*)::int FROM billing.connect_answer p WHERE p.order_id=o.id) AS parts
        FROM billing.connect_order o JOIN billing.connect_visibility v ON v.order_id=o.id ORDER BY o.accepted_at DESC,v.seller`,
      )
    ).rows
  const balance = () =>
    value<number>(cloud.admin, 'balance::int FROM billing.wallet WHERE organization_id=$1', [org])
  const ask = (text: string) =>
    storeDocument(own.app, operator, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: text,
      body: { kind: 'prompt', text, brand: 'GartenHaus', market: 'DE', language: 'de', tracked: true },
    })

  let link = ''
  await suite.test('without own keys the answers come from the balance at once', async () => {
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
    assert.deepEqual([hub.linked(), hub.checkAccount(team)], [true, undefined])
    apply()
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
    const [scope] = await own.app.read(operator, (tx) => listScopes(tx, a))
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
    const start = await balance()
    // The first reply never arrives. The same part is asked for again.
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
    assert.equal(await balance(), start - charged)
    const view = await service.view(operator)
    assert.equal(view.organizations.find((o) => o.id === team)?.usedCents, charged)
    // Two suppliers, one run on the bill of the month.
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
    // The same answer from an own account is on the invoice of its supplier.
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

  await suite.test('the link never opens agent runs, they keep the own key', async () => {
    await own.admin.query(`SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)`, [
      own.epoch,
      policy,
    ])
    const { rows } = await own.admin.query(
      `SELECT billing.connect_link_live(g) AS live,billing.connect_ceiling(g,$1) AS agents
      FROM billing.connect_grant g WHERE g.id=$2`,
      [team, link],
    )
    assert.deepEqual(rows, [{ live: true, agents: null }])
    const source = await own.app.read(operator, (tx) => agents.readiness(tx, team))
    assert.equal(source.source.kind, 'own_key')
  })

  await suite.test(
    'a stopping service stores the answers on their way and asks nothing more',
    async () => {
      paid.length = 0
      const count = (state: string) =>
        value<number>(own.admin, 'count(*)::int FROM jobs.visibility_ask WHERE state=$1', [state])
      const [delivered, unresolved] = [await count('delivered'), await count('unresolved')]
      // The same database under its own name, as in a process of its own.
      const db = Object.create(own.app) as Database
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
    // The process ends after the supplier has answered. Its database is gone from then on.
    let ended = false
    const dying = new Proxy(own.app, {
      get: (target, name) => {
        const found: unknown = Reflect.get(target, name)
        return typeof found !== 'function'
          ? found
          : (...values: unknown[]) =>
              ended
                ? Promise.reject(new Error('stopped'))
                : (Reflect.apply(found, target, values) as unknown)
      },
    })
    const crashed = process1(dying)
    await due()
    received = () => (ended = true)
    await crashed.ai.runBatches(signal).catch(() => undefined)
    await crashed.ai.batchesIdle()
    received = undefined
    const sending = await value<number>(
      own.admin,
      "count(*)::int FROM jobs.visibility_ask WHERE state='sending'",
    )
    assert.ok(sending > 0)
    // Two minutes later another process takes over, a quarter of an hour later it looks for receipts.
    await own.admin.query(
      'UPDATE data.visibility_run SET started_at=started_at-300000,sent_at=sent_at-300000 WHERE finished_at IS NULL',
    )
    await ai.runDue(signal)
    await own.admin.query('UPDATE jobs.supplier_lane SET paused_until=NULL,strikes=0')
    await finish()
    const unresolved = () =>
      value<number>(own.admin, "count(*)::int FROM jobs.visibility_ask WHERE state='unresolved'")
    assert.ok((await unresolved()) > 0)
    await upkeep()
    assert.ok(
      (await orders()).some((o) => o.state === 'open'),
      'the order waits for the open answer',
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
    const latest = (await orders()).slice(0, 2)
    assert.ok(latest.every((o) => o.state === 'complete'))
    assert.equal(
      run.costCents,
      latest.reduce((sum, o) => sum + (o.charged ?? 0), 0),
    )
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
    apply()
    assert.deepEqual((await page()).offers.map((o) => o.provider).sort(), [
      'google_ai_mode',
      'google_ai_overview',
    ])
    // Disconnected while this process still holds the former offers.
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
    apply()
    assert.deepEqual((await page()).offers, [])
  })
})
