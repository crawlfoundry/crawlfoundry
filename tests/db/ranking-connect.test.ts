// Keyword figures of the second supplier, bought by a self-hosted installation through Connect.
// Two real databases and a relay on loopback, a simulated supplier, no purchases.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  discoveryRunner,
  guidedSetup,
  importKeywords,
  keywordBatches,
  keywordDataService,
  keywordOrderService,
  policy,
} from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { installationMeter, providerHub, providerKey } from '@crawlfoundry/core/provider-settings'
import { keywordDiscovery } from '@crawlfoundry/database'
import { recordAgreement, setPurchaseChannel } from '../../packages/database/src/purchase-channel.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { hash, value } from './connect-link-fixture.ts'
import { garbled, linkedInstallation, straight } from './connect-linked-fixture.ts'
import { code } from './keyword-discovery-fixture.ts'

const access = { account: randomUUID(), apiKey: randomUUID() }
const seller = { channel: 'connect', supplier: 'seranking' } as const

await test('an installation buys figures of the second supplier through Connect', async (suite) => {
  await using stack = new AsyncDisposableStack()
  // What the supplier does with the next request. It knows every phrase but the last.
  let answer: () => Promise<void> = () => Promise.resolve()
  let asked = 0
  const t = await linkedInstallation(
    stack,
    ['keywordMetrics', 'organic'],
    async (request) => {
      if (!request.url.startsWith('https://api.seranking.com/')) return priceReply(1000)
      asked++
      const { keywords } = JSON.parse(request.body!) as { keywords: string[] }
      await answer()
      return JSON.stringify(
        keywords.map((keyword, i) => ({
          keyword,
          is_data_found: !i || i < keywords.length - 1,
          volume: 240,
          note: access.apiKey,
        })),
      )
    },
    ['wallet', 'connect', 'app', 'export'],
    access,
  )
  const { own, cloud, wire, worker } = t
  const { a, owner } = own.fixture
  const here = <T>(query: string, values: unknown[] = []) => value<T>(own.admin, query, values)

  await cloud.admin.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
    cloud.epoch,
    policy,
  ])
  const agree = (uses: string[]) =>
    recordAgreement(
      cloud.admin,
      {
        ...seller,
        epoch: cloud.epoch,
        accountHash: hash(access.account),
        products: ['keywordMetrics'],
        uses: uses as never,
        startsAt: Date.now() - 1000,
        endsAt: null,
        reference: 'test-ranking',
      },
      hash(randomUUID()),
    )
  // Ten credits for each keyword, two euros for a thousand of them. 40 percent on top.
  await cloud.admin.query(
    `INSERT INTO billing.ranking_probe(channel,epoch,account_hash,key_hash,basis,credits,eur,consumed,proof,checked_at)
     VALUES('connect',$1,$2,$3,'row',10,'2',10,$4,billing.now_ms())`,
    [cloud.epoch, hash(access.account), hash(access.apiKey), hash('probe')],
  )
  const open = (state: boolean) =>
    setPurchaseChannel(cloud.admin, { ...seller, by: 'operator', open: state })
  // Whose SEO data the first setup shows on the card of Connect.
  const setup = guidedSetup(own.app, t.hub, t.service)
  const offered = async () => (await setup.sources(owner)).offersSuppliers

  const source = keywordSource(t.profile)
  assert.ok(source)
  const orders = keywordOrderService(own.app, source.rates)
  const service = keywordDataService(own.app, orders, keywordBatches(orders))
  const add = async (...phrases: string[]) =>
    (
      await importKeywords(own.app, owner, a, {
        ...{ market: 'DE', language: 'de', device: 'mobile', engine: 'google', location: null },
        ...{ source: 'manual', list: null, maximumCents: 0, tracked: false },
        entries: phrases.map((phrase) => ({ phrase, topic: null })),
      })
    ).ids
  const quote = (ids: Awaited<ReturnType<typeof add>>) =>
    service.quote(owner, a, {
      ...{ selection: { kind: 'ids', ids }, source: 'seranking', fresh: true, fillGaps: false },
    })
  const confirm = async (offer: Awaited<ReturnType<typeof quote>>) => {
    const { id, priceVersion, maximumCents } = offer.second!
    const { second } = await service.confirm(owner, a, randomUUID(), {
      ...{ first: null, second: { id, priceVersion, maximumCents }, maximumCents, confirmed: true },
    })
    assert.equal(second, id)
    return id
  }
  const buy = async (...phrases: string[]) => confirm(await quote(await add(...phrases)))
  const hub = providerHub(worker, { providerKey: providerKey(t.connectionKey) })
  await hub.refresh()
  const runner = discoveryRunner(worker, {
    profile: hub.profile,
    supplier: hub.supplier,
    autocomplete: () => undefined,
    meter: installationMeter(worker),
  })
  // A later run of the queue, after the hold of the former one ended.
  const again = async (id: string) => {
    await own.admin.query('UPDATE data.discovery_task SET lease_until=1 WHERE id=$1', [id])
    await runner.step(id)
  }
  const task = (id: string) =>
    here<[string, number | null, number]>(
      'jsonb_build_array(state,charged_cents,held_cents) FROM data.discovery_task WHERE id=$1',
      [id],
    )
  const booked = (id: string) =>
    here<[string, number | null]>(
      'jsonb_build_array(state,charged) FROM billing.connect_order WHERE id=$1',
      [id],
    )
  const sold = async (id: string) => {
    const { state, charged } = await t.sale(id)
    return [state, charged]
  }
  const values = () => here<number>('count(*)::int FROM data.supplier_metric')
  // What the installation may do with data of the first supplier.
  const rights = () =>
    here<unknown[]>(
      'jsonb_agg(jsonb_build_array(product,version,keep,export) ORDER BY product,version) FROM billing.connect_right',
    )

  await suite.test('nothing is offered before every condition of Crawl Foundry holds', async () => {
    const ids = await add('garten', 'holz')
    const before = await rights()
    assert.equal(before.length, 2)
    assert.equal(await code(() => quote(ids)), 'not_configured')
    await agree(['wallet', 'connect', 'app'])
    await open(true)
    await t.refresh()
    assert.equal(await code(() => quote(ids)), 'not_configured', 'the export right is missing')
    assert.deepEqual(await offered(), ['dataforseo'])
    await agree(['wallet', 'connect', 'app', 'export'])
    await t.refresh()
    assert.deepEqual(await offered(), ['dataforseo', 'seranking'])
    const offer = await quote(ids)
    assert.partialDeepStrictEqual(offer.second, { channel: 'connect', markupPercent: 40, units: 20 })
    assert.deepEqual([offer.maximumCents, offer.remainingCents], [6, 4000])
    assert.equal(asked, 0)
    // Another contract about the same kind of data says nothing about the first supplier.
    assert.deepEqual(await rights(), before)
  })

  await suite.test('one purchase is charged once, on both sides and with the values', async () => {
    const seen: string[] = []
    wire.line = async (_, forward) => {
      const reply = await forward()
      seen.push(await reply.clone().text())
      return reply
    }
    const id = await buy('garten', 'holz')
    assert.deepEqual(await booked(id), ['open', null])
    await runner.step(id)
    await runner.step(id)
    assert.deepEqual([asked, await values()], [1, 2])
    assert.deepEqual(await task(id), ['completed', 6, 0])
    await t.upkeep()
    await t.upkeep()
    assert.deepEqual(
      [await booked(id), await sold(id)],
      [
        ['complete', 6],
        ['completed', 6],
      ],
    )
    assert.deepEqual(await t.wallet(), { balance: 9994, reserved: 0 })
    assert.partialDeepStrictEqual((await service.list(owner, a)).items, [{ id, channel: 'connect' }])
    wire.line = straight
    assert.ok(seen.length >= 3)
    assert.ok(!seen.join().includes(access.apiKey))
  })

  await suite.test('a slow answer is collected by a later run and charged once', async () => {
    const [before, count] = [await t.wallet(), asked]
    const late = Promise.withResolvers<void>()
    answer = () => late.promise
    const id = await buy('regen')
    await runner.step(id)
    assert.deepEqual(await task(id), ['running', null, 0])
    await t.upkeep()
    assert.deepEqual(await booked(id), ['open', null])
    late.resolve()
    await delay(200)
    await again(id)
    assert.deepEqual(await task(id), ['completed', 3, 0])
    await t.upkeep()
    assert.deepEqual(
      [await booked(id), await sold(id)],
      [
        ['complete', 3],
        ['completed', 3],
      ],
    )
    assert.equal(asked, count + 1)
    assert.deepEqual(await t.wallet(), { balance: before.balance - 3, reserved: 0 })
  })

  await suite.test('an answer that nobody collects costs nothing', async () => {
    const [before, count] = [await t.wallet(), asked]
    const late = Promise.withResolvers<void>()
    answer = () => late.promise
    const id = await buy('sonne')
    await runner.step(id)
    // The last run gives up while the supplier still works.
    await own.admin.query('UPDATE data.discovery_task SET attempts=5 WHERE id=$1', [id])
    await again(id)
    assert.deepEqual(await task(id), ['unresolved', 0, 3])
    await t.upkeep()
    assert.deepEqual(await booked(id), ['open', null])
    late.resolve()
    await delay(200)
    await t.upkeep()
    assert.deepEqual(
      [await booked(id), await sold(id)],
      [
        ['failed', 0],
        ['failed', 0],
      ],
    )
    assert.equal(asked, count + 1)
    assert.deepEqual(await t.wallet(), before)
    await own.admin.query('UPDATE data.discovery_task SET held_until=1 WHERE id=$1', [id])
    await worker.process(keywordDiscovery.sweep)
    assert.deepEqual(await task(id), ['unresolved', 0, 0])

    // Credit receipts have no USD cost. The twentieth uncollected answer still stops the link.
    const allowed = (product: string) =>
      value<boolean>(
        cloud.admin,
        'billing.connect_losses_ok(grant_id,settled_at,$2) FROM billing.connect_sale WHERE operation_id=$1',
        [id, product],
      )
    await cloud.admin.query('BEGIN')
    try {
      await cloud.admin.query(
        `INSERT INTO billing.connect_part(sale_id,n,request_hash,path,tags,maximum_usd,maximum_credits,
           state,sent_at,closed_at,cost_usd,used_credits)
         SELECT p.sale_id,nr,p.request_hash,p.path,p.tags,0,p.maximum_credits,p.state,p.sent_at,p.closed_at,0,p.used_credits
         FROM billing.connect_part p JOIN billing.connect_sale s ON s.id=p.sale_id
         CROSS JOIN generate_series(2,20) nr WHERE s.operation_id=$1 AND p.n=1`,
        [id],
      )
      assert.equal(await allowed('text'), false)
      assert.equal(await allowed('seranking'), false)
      assert.equal(await allowed('keywordMetrics'), true)
      await cloud.admin.query(
        `UPDATE billing.connect_part p SET served_at=p.closed_at FROM billing.connect_sale s
         WHERE s.id=p.sale_id AND s.operation_id=$1 AND p.n=2`,
        [id],
      )
      assert.equal(await allowed('seranking'), true)
    } finally {
      await cloud.admin.query('ROLLBACK')
    }
  })

  await suite.test('replies lost on the way are asked for again, nothing is bought twice', async () => {
    const count = asked
    answer = () => Promise.resolve()
    const id = await buy('wind')
    wire.line = async (action, forward) => {
      const reply = await forward()
      return action === 'open' ? reply : garbled()
    }
    await runner.step(id)
    wire.line = straight
    assert.deepEqual(await task(id), ['running', null, 0])
    await again(id)
    assert.deepEqual([await task(id), asked], [['completed', 3, 0], count + 1])
    const [before, silent] = [await t.wallet(), await buy('nebel')]
    wire.line = garbled
    await runner.step(silent)
    wire.line = straight
    assert.deepEqual(await task(silent), ['failed', 0, 0])
    await t.upkeep()
    assert.deepEqual([await booked(silent), asked], [['failed', 0], count + 1])
    assert.equal((await t.wallet()).balance, before.balance - 3, 'only the order before counts')
  })

  await suite.test('the limits of the own access keep counting in full', async () => {
    const spent = () => here<number>('billing.spent_before_local_volume(0)::int')
    const before = await spent()
    await own.admin.query(
      "INSERT INTO app.provider_usage(id,kind,maximum_cents,cost_cents,created_at,settled_at) VALUES($1,'dataforseo',50,50,1000,1000)",
      [randomUUID()],
    )
    assert.ok((await here<number>('sum(charged)::int FROM billing.connect_order')) > 0)
    assert.equal(await spent(), before + 50)
  })

  await suite.test('a closed sale ends accepted purchases for free', async () => {
    const [before, count] = [await t.wallet(), asked]
    const offer = await quote(await add('schnee'))
    const id = await buy('hagel')
    await open(false)
    await runner.step(id)
    assert.deepEqual([await task(id), asked], [['failed', 0, 0], count])
    await t.upkeep()
    assert.deepEqual([await booked(id), await t.wallet()], [['failed', 0], before])
    await t.refresh()
    assert.equal(await code(() => confirm(offer)), 'conflict')
    assert.equal(await code(() => buy('frost')), 'not_configured')
    assert.deepEqual(await offered(), ['dataforseo'])
  })
})
