// The second measurement of an installation that buys through Connect: an order of
// its own at the relay, inside the confirmed amount and the limits of the connection.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { keywordOrderService } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { confirmation } from '../keyword-orders.ts'
import { scripted } from '../rank-doubt.ts'
import { value } from './connect-link-fixture.ts'
import { garbled, linkedInstallation, straight } from './connect-linked-fixture.ts'
import { retry, supplier } from './market-dispatch-fixture.ts'

await test('a sudden loss measured through Connect', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const other = supplier()
  const script = scripted()
  const products = ['domainSnapshot', 'keywordMetrics', 'organic']
  // One page and the one of its protection, at the price of this connection.
  const measured = async (request: Parameters<typeof script.simulate>[0]) =>
    (await script.simulate(request)).replaceAll('"cost":0.01', '"cost":0.0012')
  const t = await linkedInstallation(stack, products, (request) =>
    request.url.includes('/serp/') ? measured(request) : other.send(request),
  )
  const { own, cloud, wire } = t
  const { a, org, owner } = own.fixture
  const live = keywordSource(t.profile)
  assert.ok(live)
  const service = keywordOrderService(own.app, live.rates)
  const posts = () => script.calls.filter((method) => method === 'POST').length
  const one = <T>(query: string, values: unknown[] = []) => value<T>(own.admin, query, values)

  const add = async (phrase: string) => {
    const id = KeywordId.parse(randomUUID())
    await own.admin.query(
      `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,
         source,tracked,lists,created_at,updated_at)
       VALUES ($1,$2,$3,$3,'DE','de','mobile','google','','manual',true,'{}',$4,$4)`,
      [a, id, phrase, Date.now()],
    )
    return id
  }
  const offer = async (id: KeywordId) =>
    service.quote(owner, a, {
      kind: 'tracking',
      depth: 10,
      fresh: true,
      targets: [{ id, version: await one<number>('version FROM data.keyword WHERE id=$1', [id]) }],
    })
  const admit = (quote: Awaited<ReturnType<typeof offer>>) =>
    service.admit(owner, a, randomUUID(), confirmation(quote))
  const pass = async (id: string, source: typeof live | null = live) => {
    await retry(own)
    const job = KeywordDelivery.parse({ v: 1, id, organizationId: org, workspaceId: a })
    return processKeywordOrder(t.worker, job, source ?? undefined)
  }
  // Sends, then reads until the order has ended.
  const finish = async (id: string) => {
    for (let n = 0; n < 5; n++) {
      const state = await pass(id)
      if (state === 'completed') return
    }
    assert.fail('The order did not end')
  }
  const second = async (first: string) =>
    (
      await own.admin.query<{ id: string }>('SELECT id FROM jobs.keyword_order WHERE verifies=$1', [
        first,
      ])
    ).rows.map((o) => o.id)
  const doubt = (id: KeywordId) =>
    one<string>('state FROM data.rank_doubt WHERE keyword_id=$1 ORDER BY observed_at DESC LIMIT 1', [id])
  const used = () =>
    one<number>('coalesce(sum(coalesce(charged,maximum)),0)::int FROM billing.connect_order')
  const share = (cents: number) =>
    own.admin.query('UPDATE billing.connect_share SET monthly_limit=$1 WHERE organization_id=$2', [
      cents,
      org,
    ])
  const exposure = (id: string) => one<number>('exposure::int FROM jobs.keyword_order WHERE id=$1', [id])
  // A known position and the confirmed offer whose measurement misses it.
  const known = async (phrase: string) => {
    await share(4000)
    const term = await add(phrase)
    script.next({ position: 3 })
    const before = await offer(term)
    await admit(before)
    await finish(before.id)
    await t.upkeep()
    script.next({ position: null })
    const quote = await offer(term)
    assert.equal(quote.recheck?.quantity, 1)
    return { term, quote }
  }

  await suite.test(
    'two orders fit exactly into the limit that covers the confirmed amount',
    async () => {
      const { term, quote } = await known('ahorn')
      const [sent, booked, confirmed] = [posts(), await used(), await exposure(quote.id)]
      await share(booked + confirmed)
      await admit(quote)
      await finish(quote.id)
      const [recheck, ...more] = await second(quote.id)
      assert.ok(recheck)
      assert.deepEqual(more, [])
      await finish(recheck)
      assert.equal(await doubt(term), 'confirmed')
      assert.equal(posts(), sent + 2)
      let reserved = 0
      for (const id of [quote.id, recheck]) {
        const mine = await one<number>('maximum::int FROM billing.connect_order WHERE id=$1', [id])
        const theirs = await value<number>(
          cloud.admin,
          'maximum::int FROM billing.connect_sale WHERE operation_id=$1',
          [id],
        )
        assert.equal(mine, theirs, 'both sides reserve the same amount')
        reserved += mine
      }
      assert.ok(reserved <= confirmed)
      await t.upkeep()
      assert.ok((await used()) - booked <= confirmed)
      assert.equal(await t.held(), 0)
    },
  )

  await suite.test('a limit used up in between leaves the loss unconfirmed', async () => {
    const { term, quote } = await known('buche')
    const sent = posts()
    await admit(quote)
    await pass(quote.id)
    await share(0)
    await finish(quote.id)
    assert.deepEqual(await second(quote.id), [])
    assert.equal(await doubt(term), 'open')
    assert.equal(posts(), sent + 1)
    assert.equal(await t.held(), 0)
  })

  await suite.test('the own account is charged in no state of the order', async () => {
    const direct = () => one<number>('billing.installation_direct_spent(0)::int')
    const { quote } = await known('eiche')
    assert.equal(await direct(), 0)
    await admit(quote)
    assert.equal(await direct(), 0, 'open')
    wire.line = async (action, forward) => {
      const reply = await forward()
      return action === 'send' ? garbled() : reply
    }
    assert.equal(await pass(quote.id), 'acceptance_unknown')
    wire.line = straight
    assert.equal(await direct(), 0, 'unclear')
    await finish(quote.id)
    await t.upkeep()
    assert.equal(await direct(), 0, 'second measurement waits')
    const [recheck] = await second(quote.id)
    assert.ok(recheck)
    await finish(recheck)
    await t.upkeep()
    assert.equal(await direct(), 0, 'both ended')
  })

  // Last, because nothing can be bought afterwards.
  await suite.test('an ended connection sends no second measurement', async () => {
    const { term, quote } = await known('linde')
    await admit(quote)
    await finish(quote.id)
    const [recheck] = await second(quote.id)
    assert.ok(recheck)
    const sent = posts()
    assert.equal(await t.end(), undefined)
    // Without an account the order waits until its offer has expired.
    await pass(recheck, null)
    await own.admin.query('UPDATE jobs.keyword_order SET expires_at=created_at+1 WHERE id=$1', [recheck])
    await pass(recheck, null)
    assert.equal(posts(), sent)
    assert.equal(await one('sent_at FROM jobs.keyword_order WHERE id=$1', [recheck]), null)
    assert.equal(await doubt(term), 'open')
    assert.equal(await t.held(), 0)
  })
})
