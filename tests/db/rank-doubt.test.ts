import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { OrderAttention } from '@crawlfoundry/contracts/order-attention'
import { OrderKeywords } from '@crawlfoundry/contracts/rankings'
import { login } from '../client.ts'
import { ok } from '../features.ts'
import { exampleRates } from '../keyword-orders.ts'
import { doubtSuite } from '../rank-doubt.ts'

for (const channel of ['cloud', 'selfhost'] as const)
  await test('a sudden loss is measured once more before it counts · ' + channel, async () => {
    await using t = await doubtSuite(exampleRates({ channel }))
    const [term] = (await t.add(['Rosen schneiden'])).map((k) => k.id)
    assert.ok(term)
    const before = await t.measure([term], { position: 3 })
    // Without a known position nothing can get lost.
    assert.equal(before.quote.recheck, undefined)
    assert.deepEqual(await t.readings(term), [3])

    const loss = await t.measure([term], { position: null })
    assert.equal(loss.state, 'completed')
    assert.equal(loss.quote.recheck?.quantity, 1)
    // The customer still sees 3 with a note. No point, no version, no loss.
    assert.deepEqual(await t.readings(term), [3])
    assert.deepEqual(await t.doubts(term), [['checking', 3]])
    const shown = (await t.detail(term)).entry
    assert.equal(shown.position?.organic, 3)
    assert.equal(shown.doubt?.state, 'checking')
    const [recheck, ...more] = await t.second(loss.quote.id)
    assert.ok(recheck)
    assert.equal(more.length, 0)
    // A repeated delivery of the first order buys nothing.
    await t.run(loss.quote.id)
    assert.equal((await t.second(loss.quote.id)).length, 1)

    // The second measurement finds the page again.
    t.source.next({ position: 4 })
    assert.equal(await t.run(recheck.id), 'completed')
    assert.deepEqual(await t.readings(term), [3, 4])
    assert.deepEqual(await t.doubts(term), [['refuted', 3]])
    assert.equal((await t.detail(term)).entry.doubt, undefined)

    // Two misses in a row are a loss, stored once with the second measurement.
    const gone = await t.measure([term], { position: null })
    const [proof] = await t.second(gone.quote.id)
    assert.ok(proof)
    t.source.next({ position: null })
    assert.equal(await t.run(proof.id), 'completed')
    assert.deepEqual(await t.readings(term), [3, 4, null])
    assert.deepEqual(await t.doubts(term), [
      ['refuted', 3],
      ['confirmed', 4],
    ])
    assert.equal((await t.second(proof.id)).length, 0)
    assert.equal((await t.db.query('SELECT FROM jobs.keyword_order')).rowCount, 5)

    // Five purchases, five requests, nothing left reserved.
    assert.equal(t.source.calls.filter((method) => method === 'POST').length, 5)
    const { balance, reserved, charged } = await t.wallet()
    if (channel === 'cloud') {
      assert.deepEqual([balance, reserved], [1000 - charged, 0])
      assert.ok(charged <= before.quote.maximumCents + loss.quote.maximumCents + gone.quote.maximumCents)
    } else assert.deepEqual([reserved, charged], [0, 0])
  })

await test('a list that does not reach the old position or a corrected search proves nothing', async () => {
  await using t = await doubtSuite()
  const [deep, spelled] = (await t.add(['Tiefer Begriff', 'Küche'])).map((k) => k.id)
  assert.ok(deep && spelled)
  await t.measure([deep], { position: 45 }, 100)
  const flat = await t.measure([deep], { position: null }, 30)
  assert.equal(flat.quote.recheck, undefined)
  assert.deepEqual(await t.readings(deep), [45])
  assert.deepEqual(await t.doubts(deep), [['shallow', 45]])
  assert.equal((await t.second(flat.quote.id)).length, 0)

  await t.measure([spelled], { position: 5 })
  const other = await t.measure([spelled], {
    position: null,
    spell: { type: 'showing_results_for', keyword: 'Küchen' },
  })
  assert.deepEqual(await t.readings(spelled), [5])
  assert.deepEqual(await t.doubts(spelled), [['shallow', 5]])
  assert.equal((await t.second(other.quote.id)).length, 0)
  assert.deepEqual((await t.detail(spelled)).entry.doubt?.searched, {
    kind: 'replaced',
    phrase: 'Küchen',
  })
  assert.equal((await t.wallet()).reserved, 0)
})

await test('when the second measurement cannot start, the next regular one decides without another purchase', async () => {
  await using t = await doubtSuite()
  const [term] = (await t.add(['Kompost'])).map((k) => k.id)
  assert.ok(term)
  await t.measure([term], { position: 3 })
  // The confirmed budget is gone by the time the first order ends.
  t.source.next({ position: null })
  const { version } = (await t.detail(term)).entry
  const quote = await t.offer([{ id: term, version }], { kind: 'tracking', depth: 10, fresh: true })
  assert.equal((await t.order(quote)).status, 202)
  await t.db.query("UPDATE billing.budget SET maximum=0 WHERE kind='organization' AND subject=$1", [
    t.site.fixture.org,
  ])
  const kept = await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM jobs.keyword_order')
  assert.equal(await t.run(quote.id), 'completed')
  assert.deepEqual(await t.doubts(term), [['open', 3]])
  // Neither a half created order nor a lost first result remains.
  assert.deepEqual(
    (await t.db.query('SELECT count(*)::int AS n FROM jobs.keyword_order')).rows,
    kept.rows,
  )
  assert.equal((await t.detail(term)).entry.doubt?.state, 'open')

  await t.db.query(
    "UPDATE billing.budget SET maximum=2147483647 WHERE kind='organization' AND subject=$1",
    [t.site.fixture.org],
  )
  const regular = await t.measure([term], { position: null })
  assert.equal(regular.quote.recheck, undefined)
  assert.deepEqual(await t.doubts(term), [['confirmed', 3]])
  assert.deepEqual(await t.readings(term), [3, null])
  assert.equal((await t.second(regular.quote.id)).length, 0)
})

await test('a list that ended early confirms a loss from the seventh day on', async () => {
  await using t = await doubtSuite()
  const [term] = (await t.add(['Hecke'])).map((k) => k.id)
  assert.ok(term)
  const { quote } = await t.measure([term], { position: 45 }, 100)
  await t.db.query('BEGIN')
  const decide = (day: number, value: Parameters<typeof t.decide>[3]) =>
    t.decide(quote.id, term, day, value)
  const list = (hits: number, ended = true) => ({ hits, ...(ended && { ended, depth: 100 }) })
  const state = async () => (await t.doubts(term)).filter(([s]) => s !== 'shallow')
  for (let day = 0; day < 7; day++) {
    assert.equal(await decide(day, list(27)), true)
    assert.deepEqual(await state(), [['open', 45]])
  }
  // Day seven with a list of 30 that does not end proves nothing either.
  assert.equal(await decide(7, list(30, false)), true)
  assert.deepEqual(await state(), [['open', 45]])
  assert.equal(await decide(8, list(27)), false)
  assert.deepEqual(await state(), [['confirmed', 45]])
  await t.db.query('ROLLBACK')
})

await test('ended sessions of the buyer stop the second measurement, signing out does not', async (suites) => {
  for (const [name, ended] of [
    ['ended sessions', true],
    ['signing out', false],
  ] as const)
    await suites.test(name, async () => {
      await using t = await doubtSuite()
      const [term] = (await t.add(['Tulpen'])).map((k) => k.id)
      assert.ok(term)
      await t.measure([term], { position: 3 })
      t.source.next({ position: null })
      const { version } = (await t.detail(term)).entry
      const quote = await t.offer([{ id: term, version }], { kind: 'tracking', depth: 10, fresh: true })
      assert.equal((await t.order(quote)).status, 202)
      // Sent before the access ends, settled afterwards.
      await t.send(quote.id)
      const { subject } = t.site.fixture.owner
      await t.db.query('DELETE FROM auth.session WHERE "userId"=$1', [subject])
      if (ended) await t.db.query('SELECT app.withdraw_orders($1)', [subject])
      assert.equal(await t.run(quote.id), 'completed')
      assert.deepEqual(await t.doubts(term), [[ended ? 'open' : 'checking', 3]])
      assert.equal((await t.second(quote.id)).length, ended ? 0 : 1)
      assert.deepEqual(await t.readings(term), [3])
    })
})

await test('a second measurement refused without a purchase leaves the loss unconfirmed', async () => {
  await using t = await doubtSuite(exampleRates({ channel: 'cloud' }))
  const [term] = (await t.add(['Nelken'])).map((k) => k.id)
  assert.ok(term)
  await t.measure([term], { position: 3 })
  const loss = await t.measure([term], { position: null })
  const [recheck] = await t.second(loss.quote.id)
  assert.ok(recheck)
  await t.send(recheck.id)
  assert.deepEqual(await t.doubts(term), [['checking', 3]])
  // The same steps as jobs.close_unbought, which ends an order Connect refused.
  await t.db.query(
    `SELECT billing.settle_keyword(jsonb_populate_record(o,'{"sent_at":null,"tags":null}'),0,
       floor(extract(epoch FROM clock_timestamp())*1000)::bigint,false)
     FROM jobs.keyword_order o WHERE id=$1`,
    [recheck.id],
  )
  await t.db.query(
    `UPDATE jobs.keyword_order SET state='blocked',failure='declined',charged=0,
       settled_at=floor(extract(epoch FROM clock_timestamp())*1000),sent_at=NULL,tags=NULL,
       result=NULL,receipt=NULL,lease_until=NULL,next_check_at=NULL WHERE id=$1`,
    [recheck.id],
  )
  assert.deepEqual(await t.doubts(term), [['open', 3]])
  assert.deepEqual(await t.readings(term), [3])
  assert.equal((await t.detail(term)).entry.position?.organic, 3)
  assert.equal((await t.wallet()).reserved, 0)
  // The next regular measurement decides, without a further purchase.
  const next = await t.measure([term], { position: null })
  assert.equal((await t.second(next.quote.id)).length, 0)
  assert.deepEqual(await t.readings(term), [3, null])
  assert.deepEqual(await t.doubts(term), [['confirmed', 3]])
})

await test('second measurements and doubts stay with the own website and role', async () => {
  await using t = await doubtSuite()
  const [term] = (await t.add(['Beet'])).map((k) => k.id)
  assert.ok(term)
  await t.measure([term], { position: 3 })
  const loss = await t.measure([term], { position: null })
  const { a, b, org, foreignOrg } = t.site.fixture
  const { rows } = await t.db.query<{ generation: number }>(
    'SELECT generation FROM jobs.keyword_order WHERE id=$1',
    [loss.quote.id],
  )
  const fence = rows[0]!.generation
  await t.db.query("UPDATE data.rank_doubt SET state='open' WHERE keyword_id=$1", [term])
  const worker = new Client({ connectionString: t.site.urls.worker })
  await worker.connect()
  try {
    // The worker role may not read the installation row.
    const { rows: installed } = await t.db.query<{ epoch: string; policy: string }>(
      'SELECT epoch::text,policy FROM app.installation',
    )
    await worker.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
      installed[0]?.epoch,
      installed[0]?.policy,
    ])
    const targets = async (site: string, team: string, generation: number) =>
      (
        await worker.query<{ found: { id: string }[] }>(
          'SELECT jobs.recheck_targets($1,$2,$3,$4) AS found',
          [loss.quote.id, site, team, generation],
        )
      ).rows[0]?.found.map((row) => row.id)
    assert.deepEqual(await targets(a, org, fence), [term])
    assert.deepEqual(await targets(b, org, fence), [])
    assert.deepEqual(await targets(a, foreignOrg, fence), [])
    assert.deepEqual(await targets(a, org, fence - 1), [])
  } finally {
    await worker.end()
  }
  await assert.rejects(
    t.db.query('SELECT jobs.recheck_targets($1,$2,$3,$4)', [loss.quote.id, a, org, fence]),
    { code: '42501' },
  )
})

await test('an unknown owner below the previous position cannot prove a loss or trigger another order', async () => {
  await using t = await doubtSuite()
  const [term] = (await t.add(['Gartenhaus'])).map((k) => k.id)
  assert.ok(term)
  await t.measure([term], { position: 2 })
  const gap = await t.measure([term], { position: null, hits: 10, hidden: 8 })
  assert.deepEqual(await t.doubts(term), [['shallow', 2]])
  const detail = await t.detail(term)
  assert.deepEqual(detail.results?.value.unknown, [8])
  assert.equal(detail.entry.position?.organic, 2)
  assert.deepEqual(await t.readings(term), [2])
  assert.deepEqual(await t.second(gap.quote.id), [])
})

await test('complete pages with few results open a doubt without a second purchase', async () => {
  await using t = await doubtSuite()
  const [term] = (await t.add(['Farn'])).map((k) => k.id)
  assert.ok(term)
  await t.measure([term], { position: 9 })
  // One ordered page, delivered completely, with eight organic results.
  const loss = await t.measure([term], { position: null, hits: 8 })
  assert.equal(loss.state, 'partial')
  assert.deepEqual(await t.doubts(term), [['open', 9]])
  assert.deepEqual(await t.readings(term), [9])
  assert.equal((await t.second(loss.quote.id)).length, 0)
  assert.equal((await t.wallet()).reserved, 0)

  await t.db.query('BEGIN')
  const decide = (day: number, value: Parameters<typeof t.decide>[3]) =>
    t.decide(loss.quote.id, term, day, value)
  const page = { hits: 8 }
  const whole = { ...page, whole: true }
  assert.equal(await decide(1, whole), true)
  // Not delivered completely, corrected or with an unknown place: no proof, also later.
  assert.equal(await decide(9, page), true)
  assert.equal(await decide(9, { ...whole, searched: { kind: 'replaced' } }), true)
  assert.equal(await decide(9, { ...whole, unknown: [4] }), true)
  assert.deepEqual((await t.doubts(term)).at(0), ['open', 9])
  assert.equal(await decide(10, whole), false)
  assert.deepEqual((await t.doubts(term)).at(0), ['confirmed', 9])
  await t.db.query('ROLLBACK')
})

await test('an order never decides about a position below its own depth', async (suites) => {
  for (const [name, answer, depth] of [
    ['complete page with eight results', { position: null, hits: 8 }, 8],
    ['ten places, one of them unreadable', { position: null, hits: 10, hidden: 4 }, 10],
  ] as const)
    await suites.test(name, async () => {
      await using t = await doubtSuite()
      const [term] = (await t.add(['Quitte'])).map((k) => k.id)
      assert.ok(term)
      const deep = await t.measure([term], { position: 45 }, 100)
      const flat = await t.measure([term], answer)
      const untouched = async () => {
        assert.deepEqual(await t.readings(term), [45])
        assert.equal((await t.second(flat.quote.id)).length, 0)
        assert.equal((await t.wallet()).reserved, 0)
      }
      assert.equal(flat.quote.recheck, undefined)
      assert.deepEqual(await t.doubts(term), [['shallow', 45]])
      await untouched()
      const shown = (await t.detail(term)).entry
      assert.deepEqual([shown.position?.organic, shown.doubt?.state], [45, 'shallow'])
      // The run names the checked depth, not a loss.
      const { items } = OrderKeywords.parse(
        await ok(await t.user.call('rankings/orders/' + flat.quote.id + '/keywords')),
      )
      assert.deepEqual(
        items.map((i) => [i.state, i.position, i.depth, i.unconfirmed, i.unknown]),
        [['delivered', null, depth, undefined, depth === 10 ? true : undefined]],
      )

      await t.db.query('BEGIN')
      const value = { hits: answer.hits, ...(depth === 10 ? { unknown: [4] } : { whole: true }) }
      assert.equal(await t.decide(flat.quote.id, term, 7, value), true)
      const open = async () => (await t.doubts(term)).filter(([state]) => state !== 'shallow')
      assert.deepEqual(await open(), [])
      // A deep list that really ended opens the case. Only an equally deep one confirms it.
      const ended = { hits: 27, depth: 100, ended: true }
      assert.equal(await t.decide(deep.quote.id, term, 8, ended), true)
      assert.deepEqual(await open(), [['open', 45]])
      assert.equal(await t.decide(flat.quote.id, term, 16, value), true)
      assert.deepEqual(await open(), [['open', 45]])
      assert.equal(await t.decide(deep.quote.id, term, 17, ended), false)
      assert.deepEqual(await open(), [['confirmed', 45]])
      await t.db.query('ROLLBACK')
      await untouched()
    })
})

await test('a withheld measurement is never offered as missing again', async () => {
  await using t = await doubtSuite()
  const { site } = t
  const [failed, held] = (await t.add(['Hecke', 'Minze'])).map((k) => k.id)
  assert.ok(failed && held)
  await t.measure([failed, held], { position: 3 })
  const part = await t.measure([failed, held], { position: null, refuse: 'Hecke' })
  assert.equal(part.state, 'partial')
  assert.deepEqual(await t.doubts(held), [['checking', 3]])
  assert.deepEqual(await t.doubts(failed), [])

  const cookie = await login(site, 'owner')
  const root = site.origin + '/api/v1/dashboard'
  const missing = async () => {
    const data = Dashboard.parse(await ok(await fetch(root, { headers: { cookie } })))
    const response = await fetch(root + '/orders/attention', {
      method: 'POST',
      headers: {
        cookie,
        origin: site.origin,
        'Content-Type': 'application/json',
        'X-Crawl-Session': data.identity.session,
      },
      body: JSON.stringify({ view: data.view }),
    })
    const { groups } = OrderAttention.parse(await ok(response))
    return groups.flatMap((g) => g.rankings.map((r) => r.phrases))
  }
  assert.deepEqual(await missing(), [['Hecke']])
  // The second measurement fails too. Its keyword still has the known position.
  const [recheck] = await t.second(part.quote.id)
  assert.ok(recheck)
  t.source.next({ position: null, refuse: 'Minze' })
  await t.run(recheck.id)
  assert.deepEqual(await t.doubts(held), [['open', 3]])
  assert.deepEqual(await missing(), [['Hecke']])
})

await test('only lost keywords are measured again, once, even when deliveries overlap', async () => {
  await using t = await doubtSuite()
  const [known, fresh] = (await t.add(['Quitte', 'Pflaume'])).map((k) => k.id)
  assert.ok(known && fresh)
  await t.measure([known], { position: 3 })
  t.source.next({ position: null })
  const targets = await Promise.all(
    [known, fresh].map(async (id) => ({ id, version: (await t.detail(id)).entry.version })),
  )
  const quote = await t.offer(targets, { kind: 'tracking', depth: 10, fresh: true })
  assert.equal(quote.recheck?.quantity, 1)
  assert.equal((await t.order(quote)).status, 202)
  await t.send(quote.id)
  await t.db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [quote.id])
  // One delivery may give up on the lease of the other. Neither may buy twice.
  await Promise.allSettled([t.send(quote.id), t.send(quote.id)])
  await t.run(quote.id)
  assert.equal((await t.second(quote.id)).length, 1)
  const { rows } = await t.db.query<{ ids: string[] }>(
    `SELECT ARRAY(SELECT i->>'id' FROM jsonb_array_elements(plan#>'{quote,items}') i) AS ids
     FROM jobs.keyword_order WHERE verifies=$1`,
    [quote.id],
  )
  assert.deepEqual(rows, [{ ids: [known] }])
  assert.deepEqual(await t.readings(fresh), [null])
  assert.deepEqual(await t.doubts(fresh), [])
})

await test('ended sessions stop a waiting second measurement before it is sent', async () => {
  await using t = await doubtSuite(exampleRates({ channel: 'cloud' }))
  const [term] = (await t.add(['Birne'])).map((k) => k.id)
  assert.ok(term)
  await t.measure([term], { position: 3 })
  const loss = await t.measure([term], { position: null })
  const [recheck] = await t.second(loss.quote.id)
  assert.ok(recheck)
  const sent = () => t.source.calls.filter((method) => method === 'POST').length
  const [requests, { balance }] = [sent(), await t.wallet()]
  const { subject } = t.site.fixture.owner
  await t.db.query('DELETE FROM auth.session WHERE "userId"=$1', [subject])
  await t.db.query('SELECT app.withdraw_orders($1)', [subject])
  await t.run(recheck.id)
  assert.equal(sent(), requests)
  assert.deepEqual(await t.doubts(term), [['open', 3]])
  assert.deepEqual(await t.readings(term), [3])
  const after = await t.wallet()
  assert.deepEqual([after.balance, after.reserved], [balance, 0])
})
