// A request that was recorded as sent and that Crawl Foundry refuses for good, for
// example after an update of its catalogue. The order ends for free only once it is
// certain that nothing was bought. Any doubt keeps the order and its money waiting.
//
// Without connect_unbought.sql a refused order stays open for a day in every case.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { keywordOrderService } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { confirmation } from '../keyword-orders.ts'
import { metrics, rankings } from '../keyword-supplier.ts'
import { role, value } from './connect-link-fixture.ts'
import { garbled, linkedInstallation, straight } from './connect-linked-fixture.ts'
import { order, retry, row, run, supplier } from './market-dispatch-fixture.ts'

await test('purchases through Connect that Crawl Foundry refuses', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const { bought, send } = supplier()
  const search = rankings()
  const measured: string[] = []
  const products = ['domainSnapshot', 'keywordMetrics', 'organic']
  const t = await linkedInstallation(stack, products, (request) => {
    const metric = request.url.endsWith('/keyword_overview/live')
    if (!metric && !request.url.includes('/serp/')) return send(request)
    if (request.method === 'POST') measured.push(metric ? 'metrics' : 'serp')
    return metric ? Promise.resolve(metrics(request, { cost: 0.01212 })) : search.simulate(request)
  })
  const { own, cloud, profile, wire } = t
  const processor = run(t.worker, profile, () => assert.fail('no direct access to the supplier'))
  const process = async (id: string) => {
    await retry(own)
    await processor.processOrder(id)
    return row(own, id)
  }
  // The relay no longer accepts this request for the order. A stored sale of
  // another product stands in for a changed catalogue.
  const outdated = (id: string) =>
    cloud.admin.query("UPDATE billing.connect_sale SET product='visibility' WHERE operation_id=$1", [id])
  const refuse = (id: string, then?: typeof straight) => {
    let refused = false
    wire.line = async (action, forward) => {
      if (refused && then) return then(action, forward)
      if (action !== 'send') return forward()
      await outdated(id)
      const reply = await forward()
      refused = true
      return reply
    }
  }
  const money = async () => ({ wallet: await t.wallet(), held: await t.held() })
  // What the installation books for an order through Connect.
  const booked = (id: string) =>
    value(own.admin, 'jsonb_build_array(state,charged) FROM billing.connect_order WHERE id=$1', [id])
  const free = async (id: string, before: Awaited<ReturnType<typeof money>>) => {
    assert.deepEqual(await row(own, id), { id, state: 'failed', failure: 'declined', sent: false })
    assert.equal(await value(own.admin, 'charged FROM jobs.market_order WHERE id=$1', [id]), 0)
    const { state, charged } = await t.sale(id)
    assert.deepEqual([state, charged], ['failed', 0])
    assert.deepEqual(await money(), before, 'the reserved money is free again')
  }

  await suite.test('it ends for free at once, and the same purchase works again', async () => {
    const before = await money()
    const id = await order(own, profile, 'blumen.example')
    refuse(id)
    await process(id)
    wire.line = straight
    assert.deepEqual(bought, [])
    await free(id, before)
    await t.upkeep()
    assert.deepEqual(await booked(id), ['failed', 0])
    const again = await order(own, profile, 'blumen.example')
    assert.equal((await process(again))?.state, 'complete')
    assert.deepEqual(bought, ['blumen.example'])
  })

  await suite.test('no account of the operator stands behind an order through Connect', async () => {
    const app = await role(stack, own.urls.app, own.epoch)
    const named = (id: string) =>
      app(own.fixture.owner, "jobs.failure_supplier($1,true,'balance')", [id])
    const id = await value<string>(own.admin, 'id FROM billing.connect_order LIMIT 1')
    assert.equal(await named(id), null)
    assert.equal(await named(randomUUID()), 'dataforseo')
  })

  for (const lost of ['fetch', 'close'])
    await suite.test(`without a reply to ${lost} the order waits and ends later`, async () => {
      const [count, before] = [bought.length, await money()]
      const id = await order(own, profile, lost + '.example')
      refuse(id, (action, forward) => (action === lost ? garbled() : forward()))
      const open = await process(id)
      wire.line = straight
      assert.deepEqual([open?.state, open?.sent], ['checking', true])
      assert.notDeepEqual(await money(), before, 'the money stays reserved')
      await process(id)
      assert.equal(bought.length, count)
      await free(id, before)
    })

  await suite.test('a request that did arrive is never free, whatever the refusal says', async () => {
    const id = await order(own, profile, 'doch.example')
    // An older relay refused known numbers too. The request arrived before the refusal.
    refuse(id, async (_, forward) => {
      await cloud.admin.query(
        `INSERT INTO billing.connect_part(sale_id,n,request_hash,path,tags,maximum_usd,state,sent_at,review_at)
         VALUES($1,1,$2,'serp/google/organic/task_post',ARRAY[]::text[],0.01,'sent',billing.now_ms(),billing.now_ms()+240000)
         ON CONFLICT DO NOTHING`,
        [(await t.sale(id)).id, 'a'.repeat(64)],
      )
      return forward()
    })
    const open = await process(id)
    wire.line = straight
    assert.deepEqual([open?.state, open?.sent], ['checking', true])
    assert.equal((await t.sale(id)).state, 'sent', 'the order stays open there too')
  })

  await suite.test('an answer that exists still arrives after the change', async () => {
    const count = bought.length
    const id = await order(own, profile, 'spaet.example')
    wire.line = async (action, forward) => {
      const reply = await forward()
      return action === 'send' ? garbled() : reply
    }
    assert.equal((await process(id))?.state, 'checking')
    wire.line = straight
    await outdated(id)
    assert.equal((await process(id))?.state, 'complete')
    assert.equal(bought.length, count + 1)
  })

  // Both delivered purchases above reserved 10 cents and cost 2. The three refused ones
  // are free, and the one that did arrive keeps its 10 cents.
  await suite.test('the next upkeep charges the delivered purchases and no others', async () => {
    const before = await t.wallet()
    await t.upkeep()
    const { rows } = await cloud.admin.query(
      `SELECT state,charged::int,count(*)::int AS orders FROM billing.connect_sale
       GROUP BY state,charged ORDER BY state`,
    )
    assert.deepEqual(rows, [
      { state: 'completed', charged: 2, orders: 2 },
      { state: 'failed', charged: 0, orders: 3 },
      { state: 'sent', charged: null, orders: 1 },
    ])
    assert.deepEqual(await t.wallet(), {
      balance: before.balance - 4,
      reserved: before.reserved - 20,
    })
  })

  await suite.test('only the worker closes an order, and its money returns once', async () => {
    // Nothing older may be charged between the two readings.
    await t.upkeep()
    const before = await money()
    const id = await order(own, profile, 'einmal.example')
    refuse(id, garbled)
    await process(id)
    wire.line = straight
    await own.admin.query(
      `UPDATE jobs.market_order SET lease_until=(extract(epoch FROM clock_timestamp())*1000)::bigint+90000
       WHERE id=$1`,
      [id],
    )
    const generation = await value<number>(own.admin, 'generation FROM jobs.market_order WHERE id=$1', [
      id,
    ])
    const call = 'jobs.close_unbought($1,$2)'
    const { rows } = await own.admin.query<{ rolname: string }>(
      `SELECT rolname FROM pg_roles WHERE rolname ~ '^cf_' AND rolname<>'cf_migrate'
         AND has_function_privilege(oid,'jobs.close_unbought(uuid,integer)','EXECUTE')`,
    )
    assert.deepEqual(rows, [{ rolname: 'cf_worker' }])
    const app = await role(stack, own.urls.app, own.epoch)
    await assert.rejects(app(own.fixture.owner, call, [id, generation]), { code: '42501' })
    const [first, second] = [
      await role(stack, own.urls.worker, own.epoch),
      await role(stack, own.urls.worker, own.epoch),
    ]
    assert.equal(await first(null, call, [id, generation - 1]), false, 'an older delivery')
    assert.notEqual(await t.held(), before.held)
    const both = await Promise.all([first, second].map((close) => close(null, call, [id, generation])))
    assert.deepEqual(both.toSorted(), [false, true])
    assert.equal(await first(null, call, [id, generation]), false)
    assert.equal(await t.held(), before.held)
    await t.upkeep()
    await free(id, before)
    assert.deepEqual(await booked(id), ['failed', 0])
  })

  // Keywords use the same function. Their first try without an answer already leaves
  // an empty receipt, which must not keep the order open.
  const source = keywordSource(profile)
  assert.ok(source)
  const { a, org, owner } = own.fixture
  async function measure(kind: 'metrics' | 'serp', phrase: string) {
    const id = KeywordId.parse(randomUUID())
    await own.admin.query(
      `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,
         source,tracked,lists,created_at,updated_at)
       VALUES ($1,$2,$3,$3,'DE','de','mobile','google','','manual',true,'{}',$4,$4)`,
      [a, id, phrase, Date.now()],
    )
    return { kind, depth: kind === 'serp' ? (10 as const) : null, targets: [{ id, version: 0 }] }
  }
  async function buy(target: Awaited<ReturnType<typeof measure>>) {
    const service = keywordOrderService(own.app, source?.rates)
    const quote = await service.quote(owner, a, { ...target, fresh: true })
    await service.admit(owner, a, randomUUID(), confirmation(quote))
    return KeywordDelivery.parse({ v: 1, id: quote.id, organizationId: org, workspaceId: a })
  }
  const pass = async (job: KeywordDelivery) => {
    await retry(own)
    return processKeywordOrder(t.worker, job, source)
  }
  const stored = async ({ id }: KeywordDelivery) =>
    (
      await own.admin.query(
        `SELECT state,failure,charged,sent_at IS NOT NULL AS sent,receipt IS NOT NULL AS receipt
         FROM jobs.keyword_order WHERE id=$1`,
        [id],
      )
    ).rows[0] as unknown
  const ended = { state: 'blocked', failure: 'declined', charged: 0, sent: false, receipt: false }
  for (const kind of ['metrics', 'serp'] as const) {
    await suite.test(
      `${kind}: it ends for free at once, and the same purchase works again`,
      async () => {
        const [count, before] = [measured.length, await money()]
        const target = await measure(kind, 'tulpen ' + kind)
        const job = await buy(target)
        refuse(job.id)
        assert.equal(await pass(job), 'blocked')
        wire.line = straight
        assert.deepEqual(await stored(job), ended)
        assert.equal(measured.length, count)
        const { state, charged } = await t.sale(job.id)
        assert.deepEqual([state, charged], ['failed', 0])
        assert.deepEqual(await money(), before, 'the reserved money is free again')
        assert.equal(await pass(await buy(target)), kind === 'metrics' ? 'completed' : 'waiting')
        assert.deepEqual(measured.slice(count), [kind])
      },
    )
    await suite.test(`${kind}: without a reply to the closing it waits and ends later`, async () => {
      const [count, before] = [measured.length, await money()]
      const job = await buy(await measure(kind, 'rosen ' + kind))
      refuse(job.id, (action, forward) => (action === 'close' ? garbled() : forward()))
      assert.equal(await pass(job), 'acceptance_unknown')
      wire.line = straight
      assert.notDeepEqual(await money(), before, 'the money stays reserved')
      assert.equal(await pass(job), 'blocked')
      assert.deepEqual(await stored(job), ended)
      assert.equal(await pass(job), null, 'the money returns only once')
      assert.deepEqual(await money(), before)
      assert.equal(measured.length, count)
    })
    await suite.test(`${kind}: an answer that exists still arrives after the change`, async () => {
      const count = measured.length
      const job = await buy(await measure(kind, 'nelken ' + kind))
      wire.line = async (action, forward) => {
        const reply = await forward()
        return action === 'send' ? garbled() : reply
      }
      assert.equal(await pass(job), 'acceptance_unknown')
      wire.line = straight
      await outdated(job.id)
      const state = await pass(job)
      assert.ok(state === 'completed' || (kind === 'serp' && state === 'waiting'), String(state))
      assert.deepEqual(measured.slice(count), [kind])
    })
  }
})
