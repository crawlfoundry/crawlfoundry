import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { DiscoveryQuote } from '@crawlfoundry/contracts/keyword-discovery'
import { discoveryRunner, keywordDiscoveryService } from '@crawlfoundry/core'
import { installationMeter, providerHub } from '@crawlfoundry/core/provider-settings'
import type { ProviderRequest, Transport } from '@crawlfoundry/core/providers'
import { agreedCloud } from '../cloud-purchase.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { dayLimit } from './daily-limit-fixture.ts'
import { briefSystem } from './company-brief-fixture.ts'
import { setPurchaseChannel } from '../../packages/database/src/purchase-channel.ts'
import { code, fanout, overview, routerReply, listing, type Live } from './keyword-discovery-fixture.ts'
import { listedSpending } from './spending-fixture.ts'

await test('the Cloud sells keyword research from the balance', async () => {
  await using resources = new AsyncDisposableStack()
  const cloud = await agreedCloud(resources)
  const { app, worker, owner, a, org, other, foreignOrg, profile, cash, wallet, hosted, paid } = cloud
  const autocomplete = () => ({ direct: 'google-web' as const })
  const posts: string[] = []
  let answer: 'reply' | 'lost' = 'reply'
  const dataforseo: Transport = (request: ProviderRequest) => {
    if (request.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
    if (request.url.endsWith('/id_list')) return Promise.reject(new Error('No receipt yet'))
    posts.push(new URL(request.url).pathname.split('/').at(-2) ?? '')
    return answer === 'lost'
      ? Promise.reject(new Error('Lost supplier response'))
      : Promise.resolve(overview(request))
  }
  const send = {
    dataforseo,
    autocomplete: (request: ProviderRequest) => {
      const q = new URL(request.url).searchParams.get('q') ?? ''
      return Promise.resolve(JSON.stringify([q, [q + ' test', q + ' 2026']]))
    },
  }
  const shop = providerHub(app, undefined, { hosted: { scope: profile, supplier: hosted } })
  const discovery = keywordDiscoveryService(app, {
    profile: () => shop.profile(),
    autocomplete,
    meter: installationMeter(app),
    channel: () => 'cloud',
    hosted: shop.hosted,
    send,
  })
  const hub = providerHub(worker, undefined, { hosted: { scope: profile, supplier: paid } })
  const runner = discoveryRunner(worker, {
    profile: () => hub.profile(),
    supplier: hub.supplier,
    autocomplete,
    meter: installationMeter(worker),
    send,
  })
  const drain = async () => {
    for (let i = 0; i < 50; i++) if (!(await runner.step())) return
    throw new Error('Research did not settle')
  }
  await discovery.create(owner, a, {
    seeds: ['Kaffeemaschine', 'Espressomaschine', 'Filterkaffee', 'Kaffeebohnen'],
    market: 'DE',
    language: 'de',
    groups: ['base'],
  })
  await drain()
  const related = (seed: string, actor = owner) =>
    discovery.quote(actor, a, 1, { kind: 'related', modes: ['related'], seeds: [seed], limit: 10 })
  const confirm = (q: DiscoveryQuote, key = randomUUID(), maximumCents: number = q.maximumCents) =>
    discovery.confirm(owner, a, 1, key, {
      id: q.id,
      maximumCents: maximumCents as never,
      priceVersion: q.priceVersion,
      confirmed: true,
    })
  const spending = async (id: string) => (await listedSpending(app, owner, org)).get(id)
  const task = async (id: string) =>
    (
      await cash.query<{ state: string; maximum: number; charged: number | null; held: number }>(
        `SELECT state,maximum_cents AS maximum,charged_cents AS charged,held_cents AS held
         FROM data.discovery_task WHERE id=$1`,
        [id],
      )
    ).rows[0]

  // The counter of the monthly limit and the month of the spending report, which has to match it.
  const month = async () =>
    (
      await cash.query<{ reserved: number; consumed: number; shown: number | null }>(
        `SELECT c.reserved,c.consumed,(billing.spending_month($1,$2)->>'consumedCents')::int AS shown
         FROM billing.counter c JOIN billing.budget b ON b.id=c.budget WHERE b.kind='organization'
           AND b.subject=$1::text AND b.unit='cents' AND b.period='monthly'`,
        [org, Date.now() + 1000],
      )
    ).rows[0]

  // No switch, no agreement, no price.
  assert.equal(await code(() => related('Kaffeemaschine')), 'not_configured')
  await cloud.sell(true)
  assert.equal(await code(() => related('Kaffeemaschine')), 'not_configured')
  await cloud.agree()

  // The buyer sees one price and never what we pay.
  const first = await related('Kaffeemaschine')
  assert.equal(first.payer, 'wallet')
  assert.equal(first.walletCents, first.maximumCents)
  assert.deepEqual([first.externalUsd, first.eurPerUsd, first.lines], [null, null, []])
  assert.equal(first.blocked, null)
  assert.notEqual(await code(() => confirm(first, randomUUID(), first.maximumCents - 1)), 'ok')
  const key = randomUUID()
  await confirm(first, key)
  await confirm(first, key)
  assert.deepEqual(await wallet(), { balance: 1000, reserved: first.maximumCents })
  // The report names the website while the money is only reserved.
  assert.deepEqual(await spending(first.id), ['discovery', a, 'running', null, first.maximumCents, null])
  await drain()
  await drain()
  assert.equal(posts.length, 1)
  // The reply costs 0.0125 USD: 1.875 cents with the markup, rounded up once.
  const done = await task(first.id)
  assert.deepEqual([done?.state, done?.charged, done?.held], ['completed', 2, 0])
  assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })
  assert.deepEqual(await cloud.spent(first.id), [{ kind: 'paid', cents: 2 }])
  assert.deepEqual(await month(), { reserved: 0, consumed: 2, shown: 2 })
  assert.deepEqual(await spending(first.id), ['discovery', a, 'delivered', 2, null, null])
  assert.equal((await cash.query('SELECT FROM app.provider_usage')).rowCount, 0)

  // The operator reconciles the supplier invoice with the balance of the customer.
  const period = {
    organization: org,
    workspace: a,
    fromMs: Date.now() - 600000,
    untilMs: Date.now() + 1000,
  }
  assert.partialDeepStrictEqual(
    await cloud.call({ action: 'check-invoice', email: 'owner@demo.example', ...period }),
    {
      wallet: true,
      orders: [{ valid: true, pending: false, reserved: 2, charged: 2, captured: 2, operator: 2 }],
    },
  )

  // The price stays visible when the balance is too low.
  await cash.query("SELECT billing.purchase_reserve($1,'audit',$2,$3,997,2,$4)", [
    org,
    randomUUID(),
    owner.subject,
    Date.now(),
  ])
  const short = await related('Espressomaschine')
  assert.equal(short.blocked, 'balance')
  assert.equal(await code(() => confirm(short)), 'limit_reached')
  assert.equal(posts.length, 1)
  await cash.query(
    `SELECT billing.purchase_settle($1,'audit',source_id,0,$2) FROM billing.ledger_event
     WHERE kind='reserve' AND cents=997`,
    [org, Date.now()],
  )
  assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })

  // A lost answer is never bought again. The hold ends after a day.
  answer = 'lost'
  const lost = await related('Filterkaffee')
  await confirm(lost)
  await drain()
  assert.equal(posts.length, 2)
  assert.deepEqual(await wallet(), { balance: 998, reserved: lost.maximumCents })
  assert.deepEqual(await month(), { reserved: lost.maximumCents, consumed: 2, shown: 2 })
  assert.deepEqual(await spending(lost.id), ['discovery', a, 'unclear', null, lost.maximumCents, null])
  // A daily limit set now counts both: what was charged today and what is still reserved.
  const limit = dayLimit({ app, db: cash, owner, org })
  await limit.first({ reserved: lost.maximumCents, consumed: 2 })
  await cash.query('UPDATE data.discovery_task SET held_until=1 WHERE id=$1', [lost.id])
  await runner.sweep()
  await drain()
  assert.equal(posts.length, 2)
  assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })
  assert.deepEqual(await spending(lost.id), ['discovery', a, 'unclear', 0, null, null])
  await limit.ended(2)
  answer = 'reply'

  // A foreign member finds nothing and the other organization pays nothing.
  assert.equal(await code(() => related('Kaffeemaschine', other)), 'not_found')
  assert.deepEqual(await wallet(foreignOrg), { balance: 0, reserved: 0 })

  // The switch stops what was accepted but not sent.
  const waiting = await related('Kaffeebohnen')
  await confirm(waiting)
  await cloud.sell(false)
  await drain()
  assert.equal(posts.length, 2)
  assert.equal((await task(waiting.id))?.charged, 0)
  assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })
  assert.equal(await code(() => related('Kaffeebohnen')), 'not_configured')

  // A removed research was still paid.
  await discovery.remove(owner, a, 1)
  assert.deepEqual(await month(), { reserved: 0, consumed: 2, shown: 2 })
  await limit.ended(2)
})

await test('Cloud AI questions require an open channel and the agreement for this account until dispatch', async () => {
  await using resources = new AsyncDisposableStack()
  const { app, worker, owner, a, cash, wallet, agree } = await agreedCloud(resources)
  const { options } = await briefSystem({ app, worker, admin: cash, owner })
  const sell = (open: boolean) =>
    setPurchaseChannel(cash, { channel: 'cloud', supplier: 'openrouter', open, by: 'operator' })
  let sent = 0
  let response = routerReply
  const deps = {
    profile: options.hub.profile,
    autocomplete: () => undefined,
    meter: installationMeter(app),
    channel: () => 'cloud' as const,
    send: {
      ai: () => {
        sent++
        return Promise.resolve(response)
      },
    },
  }
  const shop = keywordDiscoveryService(app, deps)
  const ai = discoveryRunner(app, { ...deps, aiOnly: true, supplier: () => undefined })
  await shop.create(owner, a, { seeds: ['Kaffeemaschine'], market: 'DE', language: 'de' })
  const quote = () => shop.quote(owner, a, 1, fanout)
  const buy = (q: DiscoveryQuote) =>
    shop.confirm(owner, a, 1, randomUUID(), {
      id: q.id,
      priceVersion: q.priceVersion,
      maximumCents: q.maximumCents,
      confirmed: true,
    })
  await sell(true)
  assert.equal(await code(quote), 'not_configured')
  const { rows } = await cash.query<{ hash: string }>('SELECT billing.model_account() AS hash')
  await agree({ supplier: 'openrouter', products: ['agent'], accountHash: rows[0]!.hash })
  const offer = await quote()
  assert.equal(offer.payer, 'wallet')
  assert.deepEqual(offer.lines, [])
  assert.equal(offer.maximumCents, 17)
  const first = await buy(offer)
  assert.deepEqual(await wallet(), { balance: 1000, reserved: offer.maximumCents })
  await sell(false)
  assert.deepEqual((await shop.models(owner, a)).models, [])
  assert.equal(await ai.step(first.id), true)
  assert.equal(sent, 0)
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
  await sell(true)
  const second = await buy(await quote())
  assert.equal(await ai.step(second.id), true)
  assert.equal(await ai.step(second.id), false)
  assert.equal(sent, 1)
  assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })

  response = JSON.stringify({ ...JSON.parse(routerReply), output: 'unreadable' })
  const broken = await buy(await quote())
  const peer = discoveryRunner(app, { ...deps, aiOnly: true, supplier: () => undefined })
  assert.deepEqual((await Promise.all([peer.step(broken.id), ai.step(broken.id)])).sort(), [false, true])
  assert.equal(sent, 2)
  assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })
  const costs = await cash.query(
    `SELECT s.operator_only,s.cost_eur>0 AS paid,t.charged_cents,t.held_cents
    FROM data.discovery_send s JOIN data.discovery_task t ON t.id=s.task_id WHERE t.id=$1`,
    [broken.id],
  )
  assert.deepEqual(costs.rows, [{ operator_only: true, paid: true, charged_cents: 0, held_cents: 0 }])
  const next = await buy(await quote())
  // Another purchase uses the remaining loss allowance before the first question leaves.
  await cash.query(
    `WITH u AS (INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at)
       VALUES(gen_random_uuid(),'openrouter',100,$1) RETURNING id)
     INSERT INTO jobs.company_brief(id,workspace_id,organization_id,customer_id,actor,automatic,source,
       created_at,maximum_cents,price_version)
     SELECT u.id,w.id,w.organization_id,w.customer_id,$2,false,'document',$1,150,2
     FROM app.workspace w,u WHERE w.id=$3`,
    [Date.now(), owner.subject, a],
  )
  assert.equal(await ai.step(next.id), true)
  assert.equal(sent, 2)
  assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })
  const refused = await cash.query('SELECT issue FROM data.discovery_task WHERE id=$1', [next.id])
  assert.deepEqual(refused.rows, [{ issue: 'limit' }])
  await cash.query(`CREATE OR REPLACE FUNCTION billing.unusable_text_limit() RETURNS integer
    LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT 1 $$`)
  const blocked = await quote()
  assert.equal(await code(() => buy(blocked)), 'not_configured')
  assert.equal(sent, 2)
})

await test('Google questions keep the Cloud receipt but charge only readable deliveries', async () => {
  await using resources = new AsyncDisposableStack()
  const cloud = await agreedCloud(resources)
  const { app, worker, owner, a, profile, cash, wallet, hosted, paid } = cloud
  await cloud.sell(true)
  await cloud.agree()
  const autocomplete = () => undefined
  const shop = providerHub(app, undefined, { hosted: { scope: profile, supplier: hosted } })
  const discovery = keywordDiscoveryService(app, {
    profile: () => shop.profile(),
    autocomplete,
    meter: installationMeter(app),
    channel: () => 'cloud',
    hosted: shop.hosted,
  })
  const hub = providerHub(worker, undefined, { hosted: { scope: profile, supplier: paid } })
  let proof = ''
  let posts = 0
  const dataforseo: Transport = (request) =>
    new Promise<string>((resolve) => {
      if (request.url.endsWith('/appendix/user_data')) return resolve(priceReply())
      if (request.url.endsWith('/id_list')) return resolve(proof)
      posts++
      const reply = JSON.parse(overview(request, ['Was kostet ein Kran?'])) as Live
      const task = reply.tasks[0]
      proof = listing(task, task.id!)
      if (posts === 1) task.result = [{}]
      resolve(JSON.stringify(reply))
    })
  const runner = discoveryRunner(worker, {
    profile: () => hub.profile(),
    supplier: hub.supplier,
    autocomplete,
    meter: installationMeter(worker),
    send: { dataforseo },
    receiptDelays: [],
  })
  await discovery.create(owner, a, { seeds: ['Kran'], language: 'de', market: 'DE' })
  const buy = async () => {
    const quote = await discovery.quote(owner, a, 1, { kind: 'related', modes: ['questions'] })
    assert.equal(quote.emptyCents, 2)
    assert.equal(quote.maximumCents, 4)
    await discovery.confirm(owner, a, 1, randomUUID(), {
      id: quote.id,
      maximumCents: quote.maximumCents,
      priceVersion: quote.priceVersion,
      confirmed: true,
    })
    await runner.step(quote.id)
    return quote.id
  }
  const before = await wallet()
  assert.ok(before)
  const id = await buy()
  assert.deepEqual(await wallet(), before)
  const amounts = await cash.query(
    'SELECT operator_only, cost_eur>0 AS paid FROM data.discovery_send WHERE task_id=$1',
    [id],
  )
  assert.deepEqual(amounts.rows, [{ operator_only: true, paid: true }])
  await buy()
  assert.equal(posts, 2)
  assert.equal((await wallet())?.balance, before.balance - 2)
  const found = await discovery.candidates(owner, a, 1, { groupedQuestions: true })
  assert.equal(found.rows[0]?.metrics?.volume, 100)
  assert.equal(found.rows[0]?.provenance[0]?.group, 'questions')
})
