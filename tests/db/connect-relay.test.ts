// Two installations buy through the relay with a real Cloud database and a
// simulated supplier. No outside network, no purchases.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { serve } from '@hono/node-server'
import { connectLinks, openDatabase, type Database } from '@crawlfoundry/database'
import { checkMail } from './connect-relay-mail.ts'
import { checkAgentOffer, checkAgentSale } from './connect-relay-agents.ts'
import { policy } from '@crawlfoundry/core'
import { finishPurchases } from '@crawlfoundry/core/purchase-stop'
import type { ProviderRequest } from '../../packages/core/src/providers/provider-http.ts'
import { products } from '../../packages/core/src/providers/dataforseo-products.ts'
import { prepareKeywordData } from '../../packages/core/src/providers/keyword-data.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { metrics, rankings } from '../keyword-supplier.ts'
import { access, connectCloud, role, value } from './connect-link-fixture.ts'
import { linkClient, pairing } from '../../packages/core/src/connect-relay/client.ts'
import { relayConfig } from '../../packages/core/src/connect-relay/config.ts'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { exportKey, identity, type Identity } from '../../packages/core/src/connect-relay/signature.ts'
import { supplierAccount } from '../../packages/core/src/connect-relay/supplier.ts'

const secret = identity()
const config = relayConfig({
  cloud: 'https://app.crawlfoundry.com',
  key: exportKey(secret.privateKey),
  nextPublicKey: null,
  priceVersion: 2,
  eurPerUsd: '0.9',
  rateValidUntil: '2099-01-01',
  dataforseo: { login: 'test@example.com', password: 'not-real' },
  openrouter: null,
})
const word = (phrase: string) =>
  ({
    id: randomUUID(),
    engine: 'google',
    phrase,
    language: 'de',
    market: 'DE',
    device: 'desktop',
    location: null,
    topic: null,
    source: 'manual',
    lists: [],
    tracked: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    version: 1,
  }) as never

await test('Connect: two installations, one relay', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const cloud = stack.use(await connectCloud())
  const { admin, epoch, fixture } = cloud
  const db = await openDatabase({
    url: cloud.urls.app,
    role: 'app',
    epoch,
    policy,
    serviceMode: 'cloud',
  })
  stack.defer(() => db.close())
  const app = await role(stack, cloud.urls.app, epoch)
  for (const [org, person] of [
    [fixture.org, fixture.owner],
    [fixture.foreignOrg, fixture.other],
  ] as const)
    await admin.query(
      `SELECT billing.grant_paid($1,gen_random_uuid(),gen_random_uuid(),$2,10000,billing.now_ms()-1000,11900,1900,0,2,'tax-19','eur-1')`,
      [org, person.subject],
    )
  await admin.query('SELECT billing.set_connect_supply_limit(5000,$1)', ['test'])
  const wallet = async (org: string) =>
    (
      await admin.query<{ balance: number; reserved: number }>(
        'SELECT balance::int,reserved::int FROM billing.wallet WHERE organization_id=$1',
        [org],
      )
    ).rows[0]!
  const one = <T>(query: string, values: unknown[] = []) => value<T>(admin, query, values)

  // The supplier. `fault` breaks a single answer.
  const search = rankings()
  let paid: ProviderRequest[] = []
  let fault: ((request: ProviderRequest) => Promise<string>) | undefined
  let hold: Promise<void> | undefined
  const listed: {
    id: string
    url: string
    status: number
    cost: number
    datetime_posted: string
    metadata: object
  }[] = []
  const answer = async (request: ProviderRequest) => {
    const raw = request.url.endsWith(products.metrics.path)
      ? metrics(request, { demo: true })
      : await search.simulate(request)
    for (const task of (
      JSON.parse(raw) as { tasks: { id: string; status_code: number; cost: number; data: object }[] }
    ).tasks)
      listed.push({
        id: task.id,
        url:
          'v3/' +
          (request.url.endsWith(products.metrics.path) ? products.metrics.path : products.serp.path),
        status: task.status_code,
        cost: task.cost,
        datetime_posted: new Date().toISOString().slice(0, 19).replace('T', ' ') + ' +00:00',
        metadata: task.data,
      })
    return raw
  }
  const supplier = async (request: ProviderRequest) => {
    if (request.url.endsWith('user_data')) return priceReply(1000)
    const list = /v3\/(\w+)\/id_list$/.exec(request.url)?.[1]
    if (list) {
      const result = listed.filter((r) => r.url.startsWith('v3/' + list))
      return JSON.stringify({
        status_code: 20000,
        cost: 0,
        tasks_count: 1,
        tasks_error: 0,
        tasks: [
          {
            status_code: 20000,
            cost: 0,
            path: ['v3', list, 'id_list'],
            result_count: result.length,
            result,
          },
        ],
      })
    }
    if (request.method !== 'POST') return search.simulate(request)
    paid.push(request)
    await hold
    const raw = await answer(request)
    const broken = fault
    fault = undefined
    return broken ? broken(request) : raw
  }
  // A restart is a new process with empty memory and the same database.
  const start = async () => {
    const own = Object.create(db) as Database
    const relay = createRelay({
      config,
      db: own,
      store: connectLinks.relayStore(db),
      supplier: supplierAccount(config, supplier),
      patience: 400,
    })
    const server = serve({ fetch: relay.app.fetch, port: 0, hostname: '127.0.0.1' })
    await once(server, 'listening')
    return {
      ...relay,
      finish: () => finishPurchases(own),
      url: 'http://127.0.0.1:' + String((server.address() as AddressInfo).port),
      stop: () =>
        new Promise<void>((done) => {
          server.close(() => done())
          ;(server as { closeAllConnections?: () => void }).closeAllConnections?.()
        }),
    }
  }
  let relay = await start()
  stack.defer(() => relay.stop())
  let lose = 0
  const post = async (path: string, body: unknown) => {
    const reply = await fetch(relay.url + path, { method: 'POST', body: JSON.stringify(body) })
    const read = { status: reply.status, body: (await reply.json()) as unknown }
    if (lose > 0) {
      lose--
      return { status: 502, body: null }
    }
    return read
  }
  const pinned = [{ publicKey: secret.publicKey }]
  const quick = { wait: (ms: number) => new Promise<void>((done) => setTimeout(done, Math.min(ms, 40))) }
  type Payer = { org: string; person: typeof fixture.owner }
  const nord = { org: fixture.org, person: fixture.owner },
    west = { org: fixture.foreignOrg, person: fixture.other }
  const approve = async ({ org, person }: Payer, id: string, limit = 5000) =>
    app(person, 'billing.connect_pair_decide($1,$2,$3,$4,true,$5,NULL,$6)', [
      ...(await access(admin, org, person.subject)),
      id,
      limit,
      'test',
    ])
  const connect = async (
    payer: Payer,
    me = { installation: randomUUID(), epoch: randomUUID(), origin: 'https://seo.example' },
    former?: { link: string; key: Identity },
  ) => {
    const key = identity(),
      pair = pairing(post, pinned, me, key, former)
    const opened = await pair.open()
    assert.ok(opened.state === 'open' && opened.approveUrl.endsWith('/connect/' + pair.id))
    assert.deepEqual(await pair.collect(), { state: 'open' })
    assert.equal(await approve(payer, pair.id), 'approved')
    const done = await pair.collect()
    assert.ok(done.state === 'approved')
    return {
      ...me,
      link: done.id,
      key,
      client: linkClient(post, pinned, { link: done.id, ...me, key }, quick),
    }
  }
  type Client = Awaited<ReturnType<typeof connect>>['client']
  const buy = async (client: Client, product: string, usd: string, operation: string = randomUUID()) => {
    const offer = await client.price([usd])
    assert.ok('maximumCents' in offer)
    const reply = await client.open({
      operation,
      product,
      supplier: 'dataforseo',
      usd,
      maximumCents: offer.maximumCents[0]!,
      priceVersion: offer.priceVersion,
    })
    return { operation, reply, cents: offer.maximumCents[0]! }
  }
  const words = (count: number) =>
    prepareKeywordData({
      kind: 'metrics',
      tag: randomUUID(),
      keywords: Array.from({ length: count }, (_, i) => word('word ' + String(i))),
    })

  let a!: Awaited<ReturnType<typeof connect>>, b!: Awaited<ReturnType<typeof connect>>
  await suite.test('connect although replies get lost', async () => {
    a = await connect(nord)
    b = await connect(west)
    const status = await a.client.status()
    assert.deepEqual(
      [status.state, status.monthlyLimit, status.availableCents, status.stopped, status.monthCents],
      ['active', 5000, 10000, null, 0],
    )
    assert.match(
      status.fundsUrl,
      new RegExp(`^https://app\\.crawlfoundry\\.com/o/[^/]+/funds\\?connect=${a.link}$`),
    )
    const key = identity(),
      pair = pairing(
        post,
        pinned,
        { installation: randomUUID(), epoch: randomUUID(), origin: 'https://two.example' },
        key,
      )
    lose = 1
    await assert.rejects(pair.open())
    assert.equal((await pair.open()).state, 'open', 'the same request again')
  })

  await suite.test('only installations requesting the extended catalogue see its offers', async () => {
    const before = await wallet(nord.org)
    const calls: unknown[] = []
    const legacy = linkClient(
      async (path, body) => {
        const { call } = (body as { envelope: { call: object } }).envelope
        calls.push(call)
        if ('catalogue' in call) return { status: 400, body: null }
        return post(path, body)
      },
      pinned,
      a,
    )
    const original = await legacy.status(true)
    assert.deepEqual(calls, [
      { action: 'status', confirmedEpoch: true, catalogue: 2 },
      { action: 'status', confirmedEpoch: true },
    ])
    const extended = await a.client.status()
    const added = ['areaMaps', 'localKeywordMetrics', 'businessProfiles', 'visibility_app']
    for (const product of added) assert.ok(extended.products.some((p) => p.product === product))
    assert.deepEqual(
      original.products,
      extended.products.filter((p) => !added.includes(p.product)),
    )
    assert.deepEqual(original.rights, extended.rights)
    assert.deepEqual(await wallet(nord.org), before)
  })

  await suite.test('free notices go only to a verified payer and survive a lost reply', async () => {
    await checkMail({
      admin,
      fixture,
      db,
      config,
      supplier: supplierAccount(config, supplier),
      pinned,
      a,
      b,
      connect: () => connect(nord),
      wallet,
    })
  })

  await suite.test('both links see only the signed public offer, without a purchase', async () => {
    await checkAgentOffer({ admin, db, a, b, pinned, post, paid })
  })

  await suite.test('a pairing that ran out never becomes a link', async () => {
    const key = identity()
    const me = { installation: randomUUID(), epoch: randomUUID(), origin: 'https://late.example' }
    const pair = pairing(post, pinned, me, key)
    assert.equal((await pair.open()).state, 'open')
    await admin.query(
      'UPDATE billing.connect_pairing SET created_at=created_at-900001,expires_at=expires_at-900001 WHERE id=$1',
      [pair.id],
    )
    assert.deepEqual(await pair.collect(), { state: 'expired' })
    assert.equal(await approve(nord, pair.id), 'expired')
    assert.deepEqual(await pair.collect(), { state: 'expired' })
  })

  await suite.test('one purchase: reserved once, paid once, settled exactly', async () => {
    const before = await wallet(nord.org),
      { operation, reply, cents } = await buy(a.client, 'keywordMetrics', '0.0123')
    assert.deepEqual(reply, { state: 'open' })
    assert.equal((await wallet(nord.org)).reserved, before.reserved + cents)
    const job = words(2)
    const result = await job.submit(a.client.transport(operation, 1))
    assert.deepEqual(
      result.items.map((i) => i.state),
      ['complete', 'complete'],
      'the adapter sees no difference',
    )
    assert.equal(paid.length, 1)
    assert.ok(!paid[0]!.body!.includes(job.tags[0]!.tag), 'the supplier sees our tag')
    // The simulated $0.02 exceed the confirmed amount. The customer pays the maximum.
    const closed = await a.client.close(operation)
    assert.ok(closed.state === 'completed')
    assert.equal(closed.chargedCents, cents)
    assert.deepEqual(await wallet(nord.org), {
      balance: before.balance - cents,
      reserved: before.reserved,
    })
    assert.deepEqual(await a.client.close(operation), closed, 'closing again changes nothing')
    assert.equal(
      await one('count(answer)::int FROM billing.connect_part'),
      0,
      'the answer is deleted afterwards',
    )
  })

  await suite.test('v1 data orders keep their confirmed rate through changes and expiry', async () => {
    const { operation, reply, cents } = await buy(a.client, 'keywordMetrics', '0.05')
    assert.deepEqual(reply, { state: 'open' })
    const { priceVersion, eurPerUsd, rateUntil } = config
    const order = {
      operation,
      product: 'keywordMetrics',
      supplier: 'dataforseo' as const,
      usd: '0.05',
      maximumCents: cents,
      priceVersion,
    }
    const send = async (part: number) => {
      const result = await words(1).submit(a.client.transport(operation, part))
      assert.equal(result.items[0]?.state, 'complete')
    }
    try {
      config.priceVersion++
      config.eurPerUsd = '1.8'
      await send(1)
      const fresh = { ...order, operation: randomUUID() }
      assert.deepEqual(await a.client.open(fresh), { state: 'refused', reason: 'price' })
      config.rateUntil = Date.now() - 1
      assert.deepEqual(await a.client.open(order), { state: 'open' })
      assert.deepEqual(await a.client.open(fresh), { state: 'refused', reason: 'blocked' })
      await send(2)
      const closed = await a.client.close(operation)
      assert.ok(closed.state === 'completed')
      assert.equal(closed.chargedCents, 6)
    } finally {
      Object.assign(config, { priceVersion, eurPerUsd, rateUntil })
    }
  })

  await suite.test('lost connections never buy twice', async () => {
    paid = []
    const operation = randomUUID()
    const offer = await a.client.price(['0.05'])
    assert.ok('maximumCents' in offer)
    const order = {
      operation,
      product: 'keywordMetrics',
      supplier: 'dataforseo' as const,
      usd: '0.05',
      maximumCents: offer.maximumCents[0]!,
      priceVersion: 2,
    }
    lose = 2
    assert.deepEqual(await a.client.open(order), { state: 'open' })
    const job = words(3)
    lose = 3
    assert.equal((await job.submit(a.client.transport(operation, 1))).items[2]!.state, 'complete')
    // The same request at the same time from a second process of the installation.
    const twins = await Promise.all(
      [1, 2].map(() =>
        a.client.part({
          action: 'send',
          operation,
          part: 2,
          path: products.metrics.path,
          body: [{ location_code: 2276, language_code: 'de', keywords: ['seo'], tag: 'a'.repeat(64) }],
        }),
      ),
    )
    assert.deepEqual(
      twins.map((t) => t.state),
      ['answered', 'answered'],
    )
    assert.equal(paid.length, 2)
    assert.deepEqual(
      await a.client.part({
        action: 'send',
        operation,
        part: 1,
        path: products.metrics.path,
        body: [
          { location_code: 2276, language_code: 'de', keywords: ['different'], tag: 'a'.repeat(64) },
        ],
      }),
      { state: 'refused', reason: 'changed' },
    )
    lose = 1
    assert.equal((await a.client.close(operation)).state, 'completed')
  })

  await suite.test('slow supplier: collect the answer later and never exceed the maximum', async () => {
    paid = []
    const { operation } = await buy(a.client, 'keywordMetrics', '0.0125')
    let release!: () => void
    hold = new Promise((done) => {
      release = done
    })
    const job = words(1),
      running = job.submit(a.client.transport(operation, 1))
    await new Promise((done) => setTimeout(done, 700))
    assert.deepEqual(await a.client.part({ action: 'fetch', operation, part: 1 }), { state: 'pending' })
    assert.deepEqual(await a.client.close(operation), { state: 'pending' })
    assert.deepEqual(
      await a.client.part({
        action: 'send',
        operation,
        part: 2,
        path: products.metrics.path,
        body: [
          { location_code: 2276, language_code: 'de', keywords: ['too much'], tag: 'b'.repeat(64) },
        ],
      }),
      { state: 'refused', reason: 'budget' },
    )
    release()
    hold = undefined
    assert.equal((await running).items[0]!.state, 'complete')
    assert.equal(paid.length, 1)
    assert.equal((await a.client.close(operation)).state, 'completed')
  })

  await suite.test('rankings: send, read the result for free and only own tasks', async () => {
    const { operation } = await buy(a.client, 'organic', '0.0012')
    const job = prepareKeywordData({
      kind: 'tracking',
      tag: randomUUID(),
      keywords: [word('buy a bicycle'), word('bicycle repair')],
      depth: 10,
    })
    const sent = await job.submit(a.client.transport(operation, 1))
    assert.deepEqual(
      sent.items.map((i) => i.state),
      ['pending', 'pending'],
    )
    const done = await job.poll(a.client.transport(operation, 1), sent.items[0]!.ticket!)
    assert.equal(done.items[0]!.state, 'complete')
    const task = sent.items[0]!.ticket!.taskId
    assert.deepEqual(await a.client.part({ action: 'read', operation, part: 1, task: randomUUID() }), {
      state: 'refused',
      reason: 'unknown',
    })
    assert.deepEqual(await b.client.part({ action: 'read', operation, part: 1, task }), {
      state: 'refused',
      reason: 'unknown',
    })
    assert.equal((await a.client.close(operation)).state, 'completed')
  })

  await suite.test('payers are separate', async () => {
    const before = await wallet(nord.org),
      other = await wallet(west.org)
    const { operation, cents } = await buy(b.client, 'keywordMetrics', '0.01212')
    assert.deepEqual(
      [await wallet(nord.org), (await wallet(west.org)).reserved],
      [before, other.reserved + cents],
    )
    assert.deepEqual(await a.client.part({ action: 'fetch', operation, part: 1 }), {
      state: 'refused',
      reason: 'unknown',
    })
    assert.deepEqual(await a.client.close(operation), { state: 'refused', reason: 'unknown' })
    // A foreign link with an own key.
    const thief = linkClient(
      post,
      pinned,
      { link: a.link, installation: a.installation, epoch: a.epoch, key: b.key },
      quick,
    )
    await assert.rejects(thief.status(), /401/)
    assert.equal((await b.client.close(operation)).state, 'failed')
    assert.deepEqual(await wallet(west.org), other, 'an order without a request costs nothing')
  })

  await suite.test('a restart stores the running answer and the same number returns it', async () => {
    paid = []
    const first = await buy(a.client, 'keywordMetrics', '0.0125')
    const second = await buy(a.client, 'keywordMetrics', '0.0125')
    let release!: () => void
    hold = new Promise((done) => {
      release = done
    })
    const job = words(1)
    // The installation gives up after one try, as if it had lost the connection.
    const running = job.submit(a.client.transport(first.operation, 1, 1))
    for (let i = 0; i < 200 && !paid.length; i++) await new Promise((done) => setTimeout(done, 10))
    assert.equal(paid.length, 1)
    let finished = false
    const finishing = relay.finish().then(() => (finished = true))
    const late = {
      action: 'send' as const,
      operation: second.operation,
      part: 1,
      path: products.metrics.path,
      body: [{ location_code: 2276, language_code: 'de', keywords: ['late'], tag: 'c'.repeat(64) }],
    }
    assert.deepEqual(
      await a.client.part(late),
      { state: 'refused', reason: 'busy' },
      'nothing new leaves',
    )
    await running
    assert.equal(finished, false, 'the relay waits for the paid answer')
    assert.notEqual(paid[0]?.signal?.aborted, true, 'the paid request stays connected')
    release()
    hold = undefined
    await finishing
    await relay.stop()
    relay = await start()
    const again = await a.client.part({ action: 'fetch', operation: first.operation, part: 1 })
    assert.ok(again.state === 'answered')
    assert.equal(job.recover(again.answer).items[0]!.state, 'complete')
    assert.equal(paid.length, 1, 'the stored answer, not a second purchase')
    // The refused request had no trace. The new process carries it out.
    assert.equal((await a.client.part(late)).state, 'answered')
    assert.equal(paid.length, 2)
    for (const { operation } of [first, second])
      assert.equal((await a.client.close(operation)).state, 'completed')
  })

  await suite.test('one agent reservation survives a lost second turn and withdrawal', async () => {
    await checkAgentSale({ admin, db, a, b, pinned, quick, config, epoch, wallet, org: west.org })
  })

  await suite.test(
    'crash after sending: the receipt settles it and nothing is bought again',
    async () => {
      paid = []
      const serp = await buy(a.client, 'organic', '0.0012'),
        live = await buy(a.client, 'keywordMetrics', '0.01212')
      const job = prepareKeywordData({
          kind: 'tracking',
          tag: randomUUID(),
          keywords: [word('crash')],
          depth: 10,
        }),
        lost = words(1)
      const gone = () => Promise.reject(new Error('process ended'))
      const short = (operation: string) => a.client.transport(operation, 1, 1)
      fault = gone
      assert.equal((await job.submit(short(serp.operation))).items[0]!.state, 'acceptance_unknown')
      fault = gone
      assert.equal((await lost.submit(short(live.operation))).items[0]!.state, 'acceptance_unknown')
      await relay.stop()
      relay = await start()
      await relay.sweep()
      assert.deepEqual(
        await a.client.part({ action: 'fetch', operation: serp.operation, part: 1 }),
        { state: 'pending' },
        'the receipt is looked up after four minutes',
      )
      await admin.query(
        "UPDATE billing.connect_part SET review_at=1,sent_at=sent_at-1000 WHERE state='sent'",
      )
      await relay.sweep()
      const found = await a.client.part({ action: 'fetch', operation: serp.operation, part: 1 })
      assert.ok(found.state === 'answered')
      assert.equal(job.recover(found.answer).items[0]!.state, 'pending', 'the paid search is back')
      assert.deepEqual(await a.client.part({ action: 'fetch', operation: live.operation, part: 1 }), {
        state: 'failed',
      })
      const before = await wallet(nord.org)
      const closed = await a.client.close(live.operation)
      assert.ok(closed.state === 'failed')
      assert.equal((await wallet(nord.org)).balance, before.balance, 'we pay for a lost answer')
      assert.ok(
        (await one<number>('supplier_cents FROM billing.connect_sale WHERE operation_id=$1', [
          live.operation,
        ])) > 0,
      )
      assert.equal(
        await one(
          `p.state='failed' AND p.receipts->0->>'id'=$2 AND (p.receipts->0->>'usd')::numeric=p.cost_usd
           FROM billing.connect_part p JOIN billing.connect_sale s ON s.id=p.sale_id WHERE s.operation_id=$1`,
          [live.operation, listed.findLast((row) => row.url.endsWith(products.metrics.path))!.id],
        ),
        true,
        'the receipt of the lost answer is kept for the check of our invoice',
      )
      assert.equal((await a.client.close(serp.operation)).state, 'completed')
      assert.equal(paid.length, 2)
    },
  )

  await suite.test('given up after a day without a receipt at our full cost', async () => {
    const { operation } = await buy(a.client, 'keywordMetrics', '0.01212')
    fault = () => {
      listed.length = 0
      return Promise.reject(new Error('gone'))
    }
    await words(1).submit(a.client.transport(operation, 1, 1))
    await admin.query(
      "UPDATE billing.connect_part SET review_at=1,sent_at=sent_at-86500000 WHERE state='sent'",
    )
    await relay.sweep()
    assert.deepEqual(await a.client.part({ action: 'fetch', operation, part: 1 }), { state: 'lost' })
    assert.equal((await a.client.close(operation)).state, 'unresolved')
    assert.equal(
      await one(
        'supplier_cents IS NULL AND exposure>0 FROM billing.connect_sale WHERE operation_id=$1',
        [operation],
      ),
      true,
    )
  })

  // Otherwise a buyer could repeat this and use up the supplier limit of every payer for nothing.
  await suite.test('an early close still pays for an uncollected answer, exactly once', async () => {
    const before = await wallet(nord.org)
    const { operation, cents } = await buy(a.client, 'keywordMetrics', '0.01212')
    await words(1).submit(a.client.transport(operation, 1))
    await admin.query(
      `UPDATE billing.connect_part p SET served_at=NULL FROM billing.connect_sale s
       WHERE s.id=p.sale_id AND s.operation_id=$1 AND p.state='answered'`,
      [operation],
    )
    const closed = await a.client.close(operation)
    assert.partialDeepStrictEqual(closed, { state: 'completed', chargedCents: cents })
    assert.deepEqual(await a.client.close(operation), closed)
    assert.deepEqual(await wallet(nord.org), { ...before, balance: before.balance - cents })
    assert.deepEqual(await a.client.part({ action: 'fetch', operation, part: 1 }), {
      ...{ state: 'refused', reason: 'closed' },
    })
    assert.equal(
      await one('supplier_cents>0 FROM billing.connect_sale WHERE operation_id=$1', [operation]),
      true,
    )
  })

  await suite.test(
    'a vanished installation: ended after seven days, uncollected data is free',
    async () => {
      const before = await wallet(nord.org)
      const taken = await buy(a.client, 'keywordMetrics', '0.01212'),
        missed = await buy(a.client, 'keywordMetrics', '0.01212')
      await words(1).submit(a.client.transport(taken.operation, 1))
      lose = 1000
      await words(1)
        .submit(a.client.transport(missed.operation, 1))
        .catch(() => undefined)
      lose = 0
      await admin.query(
        'UPDATE billing.connect_part p SET served_at=NULL FROM billing.connect_sale s WHERE s.id=p.sale_id AND s.operation_id=$1',
        [missed.operation],
      )
      await relay.sweep()
      assert.equal(
        await one(
          "count(*)::int FROM billing.connect_sale WHERE state='sent' AND operation_id=ANY($1)",
          [[taken.operation, missed.operation]],
        ),
        2,
        'not due yet',
      )
      await admin.query(
        "UPDATE billing.connect_sale SET touched_at=touched_at-604800001 WHERE state='sent'",
      )
      await relay.sweep()
      assert.deepEqual(await wallet(nord.org), {
        balance: before.balance - taken.cents,
        reserved: before.reserved,
      })
      assert.deepEqual(await a.client.part({ action: 'fetch', operation: taken.operation, part: 1 }), {
        state: 'refused',
        reason: 'closed',
      })
      const closed = await a.client.close(missed.operation)
      assert.ok(closed.state === 'failed')
      assert.equal(closed.chargedCents, 0)
    },
  )

  // Without the check of known numbers before the catalogue, the first installation
  // gets `invalid` for a request that is already paid for.
  await suite.test('a known number returns its result after the catalogue has changed', async () => {
    paid = []
    const { operation } = await buy(a.client, 'keywordMetrics', '0.0125')
    const send = (client: Client, keyword: string, part = 1) =>
      client.part({
        action: 'send',
        operation,
        part,
        path: products.metrics.path,
        body: [{ location_code: 2276, language_code: 'de', keywords: [keyword], tag: 'd'.repeat(64) }],
      })
    let release!: () => void
    hold = new Promise((done) => {
      release = done
    })
    const sent = await send(a.client, 'tulip')
    // The product of the stored order no longer allows this request.
    await admin.query("UPDATE billing.connect_sale SET product='organic' WHERE operation_id=$1", [
      operation,
    ])
    const repeated = await send(a.client, 'tulip')
    // The supplier answers before the first check, so that a failure here holds up nobody.
    release()
    hold = undefined
    const collect = () => a.client.part({ action: 'fetch', operation, part: 1 })
    let first = await collect()
    for (let i = 0; i < 100 && first.state === 'pending'; i++) {
      await new Promise((done) => setTimeout(done, 20))
      first = await collect()
    }
    assert.deepEqual(sent, { state: 'pending' })
    assert.deepEqual(repeated, { state: 'pending' }, 'still at the supplier')
    assert.equal(first.state, 'answered')
    assert.deepEqual(await send(a.client, 'tulip'), first)
    assert.deepEqual(await send(a.client, 'rose'), { state: 'refused', reason: 'changed' })
    assert.deepEqual(await send(a.client, 'rose', 2), { state: 'refused', reason: 'invalid' })
    // For everybody else the number looks like one that never existed.
    const foreign = await send(b.client, 'tulip')
    assert.deepEqual(foreign, { state: 'refused', reason: 'unknown' })
    assert.deepEqual(await send(b.client, 'rose'), foreign)
    assert.deepEqual(await b.client.part({ action: 'fetch', operation, part: 1 }), foreign)
    assert.deepEqual(await b.client.close(operation), foreign)
    assert.equal(paid.length, 1)
    assert.equal((await a.client.close(operation)).state, 'completed')
  })

  await suite.test('limits, balance and price have their own reason', async () => {
    assert.deepEqual((await buy(a.client, 'keywordMetrics', '45')).reply, {
      state: 'refused',
      reason: 'limit',
    })
    assert.deepEqual(
      (await buy(a.client, 'agent', '0.01')).reply,
      { state: 'refused', reason: 'blocked' },
      'agents stay closed',
    )
    assert.deepEqual(
      await a.client.open({
        operation: randomUUID(),
        product: 'organic',
        supplier: 'dataforseo',
        usd: '0.01',
        maximumCents: 1,
        priceVersion: 2,
      }),
      { state: 'refused', reason: 'price' },
    )
    await admin.query('SELECT billing.set_connect_supply_limit(1,$1)', ['test'])
    assert.deepEqual(
      (await buy(a.client, 'organic', '0.01')).reply,
      { state: 'refused', reason: 'blocked' },
      'our limit stays private',
    )
    assert.equal((await a.client.status()).sellableCents, 0)
    await admin.query('DELETE FROM billing.connect_supply_limit')
    const before = await wallet(nord.org)
    assert.equal((await a.client.status()).sellableCents, 0, 'no recorded amount sells nothing')
    assert.deepEqual((await buy(a.client, 'organic', '0.01')).reply, {
      state: 'refused',
      reason: 'blocked',
    })
    assert.deepEqual(await wallet(nord.org), before)
    // Room for one of two at the same moment.
    const spent = await one<number>('billing.connect_supply_used(billing.now_ms())::int')
    await admin.query('SELECT billing.set_connect_supply_limit($1,$2)', [spent + 1, 'test'])
    const both = await Promise.all([buy(a.client, 'organic', '0.01'), buy(a.client, 'organic', '0.01')])
    const open = both.filter((r) => r.reply.state === 'open')
    assert.equal(open.length, 1)
    assert.deepEqual(both.find((r) => r.reply.state !== 'open')?.reply, {
      state: 'refused',
      reason: 'blocked',
    })
    assert.deepEqual(await wallet(nord.org), {
      balance: before.balance,
      reserved: before.reserved + open[0]!.cents,
    })
    assert.equal((await a.client.close(open[0]!.operation)).state, 'failed')
    assert.deepEqual(await wallet(nord.org), before)
    await admin.query('SELECT billing.set_connect_supply_limit(5000,$1)', ['test'])
    const { operation } = await buy(a.client, 'organic', '0.01')
    assert.deepEqual(
      await a.client.part({
        action: 'send',
        operation,
        part: 1,
        path: products.metrics.path,
        body: [{ location_code: 2276, language_code: 'de', keywords: ['x'], tag: 'c'.repeat(64) }],
      }),
      { state: 'refused', reason: 'invalid' },
    )
    await a.client.close(operation)
  })

  await suite.test('changed key, copy and restored backup', async () => {
    const next = identity()
    assert.equal(await a.client.rotate(next), 'renewed')
    const old = a.client
    a = { ...a, key: next, client: linkClient(post, pinned, { ...a, key: next }, quick) }
    assert.equal((await a.client.status()).state, 'active')
    assert.equal((await old.status()).state, 'active', 'ten minutes of overlap')
    const restored = linkClient(post, pinned, { ...a, epoch: randomUUID(), key: next }, quick)
    assert.equal((await restored.status()).state, 'restored')
    assert.equal(await restored.questionSources(true), null)
    assert.deepEqual((await buy(restored, 'organic', '0.01')).reply, {
      state: 'refused',
      reason: 'link',
    })
    assert.equal((await restored.status(true)).state, 'active', 'the operator confirms')
    assert.equal((await a.client.status(true)).state, 'active')
    assert.equal(await old.rotate(identity()), 'copied', 'two successors prove a copy')
    assert.deepEqual((await buy(a.client, 'organic', '0.01')).reply, {
      state: 'refused',
      reason: 'link',
    })
    a = await connect(
      nord,
      { installation: a.installation, epoch: a.epoch, origin: a.origin },
      { link: a.link, key: next },
    )
    assert.equal((await a.client.status()).state, 'active')
  })

  await suite.test('ending during a purchase delivers the result and stops the next one', async () => {
    const { operation } = await buy(b.client, 'keywordMetrics', '0.01212')
    const job = words(1)
    assert.equal((await job.submit(b.client.transport(operation, 1))).items[0]!.state, 'complete')
    const waiting = await buy(b.client, 'keywordMetrics', '0.01212')
    assert.equal(await one('billing.connect_undelivered($1)', [west.org]), true)
    assert.equal(await b.client.leave(), 'changed')
    assert.equal(await b.client.leave(), 'same')
    assert.equal((await b.client.status()).state, 'ended')
    assert.equal(await b.client.questionSources(true), null)
    assert.equal((await b.client.part({ action: 'fetch', operation, part: 1 })).state, 'answered')
    assert.equal((await b.client.close(operation)).state, 'completed')
    paid = []
    await words(1).submit(b.client.transport(waiting.operation, 1))
    assert.equal(paid.length, 0)
    assert.equal((await b.client.close(waiting.operation)).state, 'failed')
    assert.deepEqual((await buy(b.client, 'organic', '0.01')).reply, {
      state: 'refused',
      reason: 'link',
    })
    assert.equal(await one('billing.connect_undelivered($1)', [west.org]), false)
  })

  const agree = async (reference: string, uses: string[], startsAt = 1) => {
    const { rows } = await admin.query<{ created_at: string }>(
      `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
      VALUES($1,'connect','dataforseo',$2,ARRAY['organic'],$3,$4,$5,$6,1) RETURNING created_at`,
      [epoch, config.accounts.dataforseo, uses, reference, 'e'.repeat(64), startsAt],
    )
    // The trigger stamps each agreement in milliseconds. Ties are ordered by UUID.
    await suite.waitFor(
      async () => assert.ok(await one<boolean>('billing.now_ms() > $1', [rows[0]!.created_at])),
      { interval: 1 },
    )
  }
  await suite.test('data rights follow the agreement', async () => {
    const rights = async () =>
      (await a.client.status()).rights.map(({ right }) => [
        right.product,
        right.version,
        right.keep,
        right.export,
        right.effectiveFrom === 0,
      ])
    assert.deepEqual(await rights(), [])
    await agree('agreement-1', ['wallet', 'connect'])
    await agree('agreement-2', ['wallet', 'connect', 'app', 'export'])
    assert.deepEqual(
      await rights(),
      [
        ['organic', 1, false, false, true],
        ['organic', 2, true, true, true],
      ],
      'a better agreement also covers earlier data',
    )
    await agree('agreement-3', ['wallet', 'connect'])
    assert.deepEqual((await rights())[2], ['organic', 3, false, false, false], 'a worse one starts now')
  })

  await suite.test(
    'outside of tests the relay sells only with an agreement and an open switch',
    async () => {
      await admin.query(
        "CREATE OR REPLACE FUNCTION billing.test_profile() RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS 'SELECT false'",
      )
      assert.deepEqual((await buy(a.client, 'organic', '0.01')).reply, {
        state: 'refused',
        reason: 'blocked',
      })
      await agree('organic-sale', ['wallet', 'connect', 'app', 'export'])
      const blocked = await a.client.status()
      assert.ok(blocked.products.every((p) => p.blocked))
      assert.deepEqual(
        blocked.rights.map(({ right }) => right.product),
        Array(4).fill('organic'),
      )
      assert.partialDeepStrictEqual(blocked.rights[3]!.right, {
        version: 4,
        keep: true,
        export: true,
        effectiveFrom: 0,
      })
      await admin.query("SELECT billing.set_purchase_channel('connect','dataforseo',true,'test')")
      const license = () =>
        one("billing.purchase_block('connect','dataforseo',NULL,$1)", [config.accounts.dataforseo])
      assert.equal(await license(), null)
      assert.deepEqual(
        (await a.client.status()).products.filter((p) => !p.blocked),
        [{ product: 'organic', supplier: 'dataforseo', blocked: false }],
      )
      assert.deepEqual(
        (await buy(a.client, 'keywordMetrics', '0.01212')).reply,
        { state: 'refused', reason: 'blocked' },
        'not agreed',
      )
      const before = await wallet(nord.org)
      const offers = (await a.client.status()).products
      assert.deepEqual(await a.client.questionSources(true), { googleQuestions: false, aiMarkets: [] })
      for (const product of [
        'areaMaps',
        'localKeywordMetrics',
        'visibility_app',
        'businessProfiles',
        'visibility',
        'keywordDiscovery',
        'marketLinks',
        'domainSnapshot',
      ]) {
        assert.ok(offers.find((o) => o.supplier === 'dataforseo' && o.product === product)?.blocked)
        assert.deepEqual((await buy(a.client, product, '0.1')).reply, {
          state: 'refused',
          reason: 'blocked',
        })
      }
      assert.deepEqual(await wallet(nord.org), before)
      // The test money has no payment receipt and does not count.
      assert.deepEqual((await buy(a.client, 'organic', '0.01')).reply, {
        state: 'refused',
        reason: 'balance',
      })
      await admin.query(
        `UPDATE billing.supplier_agreement SET revoked_at=created_at
         WHERE reference IN ('agreement-2','organic-sale')`,
      )
      const noSale = async () => {
        assert.equal(await license(), 'agreement')
        const status = await a.client.status()
        assert.ok(status.products.find((p) => p.product === 'organic')?.blocked)
        assert.deepEqual((await buy(a.client, 'organic', '0.01')).reply, {
          state: 'refused',
          reason: 'blocked',
        })
        return status.rights.map(({ right }) => right)
      }
      // The wallet agreements remain valid. They cannot borrow rights from signed history.
      assert.deepEqual(
        await noSale(),
        blocked.rights.map(({ right }) => right),
      )
      await agree('old-preview', ['wallet', 'connect', 'app', 'export'], Date.now() + 86400000)
      assert.equal((await noSale()).length, 5)
    },
  )
})
