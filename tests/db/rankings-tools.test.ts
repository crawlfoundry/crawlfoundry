// Reading and maintaining rankings on the server: weekly and monthly courses, one keyword, one
// tag, the result list of a day, removing what was imported, large selections and suggestions.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { addReading, digest, importKeywords, trashService } from '@crawlfoundry/core'
import { emptyTrash } from '@crawlfoundry/core/worker'
import { rankingService, trackKeywords } from '@crawlfoundry/core/rankings'
import { Market, type KeywordId, type Results } from '@crawlfoundry/contracts/keywords'
import { exampleRates } from '../keyword-orders.ts'
import { setup } from '../setup.ts'
import { at, iso, keywords, page, partialTrackingOrder, today } from './rankings-fixture.ts'
import { market as documentMarket } from './market-channel-fixture.ts'

const code = (code: string) => ({ code })
const weekday = (day: number) => (new Date(day * 86400000).getUTCDay() + 6) % 7
function serp(own: number | null, path: string, extra: Partial<Results> = {}): Results {
  const results = Array.from({ length: 30 }, (_, i) => ({
    absolute: i + 1,
    organic: i + 1,
    url: i + 1 === own ? page(path) : `https://www.rival${i + 1}.example/${i + 1}`,
    title: `Titel ${i + 1}`,
  }))
  return { depth: 30, results, ...extra }
}
const market = Market.parse(documentMarket)

await test('rankings on the server', async (suite) => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  const service = rankingService(t.app, exampleRates())
  const trash = trashService(t.app)
  const save = async (phrases: string[], tags: string[]) =>
    (
      await importKeywords(t.app, owner, a, {
        ...keywords(phrases.map((phrase) => ({ phrase, topic: null }))),
        tags,
      })
    ).ids
  const [rosen, hecke] = (await save(['Rosen schneiden', 'Hecke pflanzen'], ['Garten'])) as [
    KeywordId,
    KeywordId,
  ]
  const [teich] = (await save(['Teich anlegen'], ['Wasser', 'Garten'])) as [KeywordId]
  const measure = (id: KeywordId, observedAt: number, value: Results) =>
    addReading(t.app, owner, a, {
      id,
      reading: { kind: 'serp', source: 'manual', costCents: 0, observedAt, value },
    })
  // Every third day of ten weeks, one place better each time.
  const days = Array.from({ length: 24 }, (_, i) => today - 70 + i * 3)
  for (const [i, day] of days.entries()) await measure(rosen, at(day), serp(30 - i, 'rosen'))
  await measure(hecke, at(today - 5), serp(3, 'hecke', { types: ['images'] }))
  await measure(hecke, at(today - 5, 9), serp(8, 'hecke'))
  await measure(teich, at(today - 4), serp(null, 'teich'))
  const period = { from: iso(today - 75), to: iso(today) }
  const base = { period, filter: {} }

  await suite.test('a course keeps the last measured day of each week or month', async () => {
    const all = await service.history(owner, a, rosen, { period })
    assert.equal(all.points.length, days.length)
    const last = (key: (day: number) => string | number) =>
      days.filter((day, i) => key(day) !== (days[i + 1] === undefined ? '' : key(days[i + 1]!))).map(iso)
    const week = await service.history(owner, a, rosen, { period, interval: 'week' })
    assert.deepEqual(
      week.points.map((p) => p.day),
      last((day) => day - weekday(day)),
    )
    const month = await service.history(owner, a, rosen, { period, interval: 'month' })
    assert.deepEqual(
      month.points.map((p) => p.day),
      last((day) => iso(day).slice(0, 7)),
    )
    assert.deepEqual(month.points.at(-1), all.points.at(-1))
    const timeline = await service.timeline(owner, a, { ...base, interval: 'month' })
    const daily = await service.timeline(owner, a, base)
    assert.deepEqual(timeline.points.at(-1), daily.points.at(-1))
    assert.equal(timeline.points.length, new Set(daily.points.map((p) => p.day.slice(0, 7))).size)
  })

  await suite.test('one keyword is the row of the table', async () => {
    const table = await service.table(owner, a, base)
    const row = await service.keyword(owner, a, rosen, { period })
    assert.deepEqual(
      row,
      table.items.find((item) => item.id === rosen),
    )
    assert.equal(row.position, 7)
    await assert.rejects(
      service.keyword(owner, a, randomUUID() as KeywordId, { period }),
      code('not_found'),
    )
    await assert.rejects(service.keyword(owner, b, rosen, { period }), code('not_found'))
    await assert.rejects(service.keyword(other, a, rosen, { period }), code('not_found'))
  })

  await suite.test('tags filter every figure and are groups of their own', async () => {
    const water = await service.summary(owner, a, { period, filter: { tag: 'Wasser' } })
    assert.equal(water.keywords, 1)
    const groups = await service.groups(owner, a, { ...base, by: 'tag' })
    assert.deepEqual(groups.items.map((g) => [g.name, g.keywords]).sort(), [
      ['Garten', 3],
      ['Wasser', 1],
    ])
  })

  await suite.test('the result list of any stored day', async () => {
    const day = days[3]!
    const old = await service.serpPage(owner, a, rosen, { day: iso(day) })
    assert.deepEqual(
      [old.measuredAt, old.source, old.position, old.depth, old.detail, old.types],
      [at(day), 'manual', 27, 30, 'results', null],
    )
    assert.deepEqual(
      [old.items.length, old.items[26]?.owner, old.items[26]?.url, old.items[0]?.owner],
      [30, 'own', page('rosen'), 'other'],
    )
    // The last measurement up to the day counts, and nothing before the first one.
    assert.equal((await service.serpPage(owner, a, rosen, { day: iso(day + 1) })).measuredAt, at(day))
    const none = await service.serpPage(owner, a, rosen, { day: iso(days[0]! - 1) })
    assert.deepEqual([none.measuredAt, none.detail, none.items], [null, 'none', []])
    await assert.rejects(service.serpPage(owner, b, rosen, { day: iso(day) }), code('not_found'))
  })

  await suite.test('an imported measurement leaves alone and comes back', async () => {
    const read = async () => (await service.history(owner, a, hecke, { period })).points
    const before = await read()
    assert.deepEqual(
      before.map((p) => [p.position, p.readingId]),
      [[8, `${hecke}:${at(today - 5, 9)}`]],
    )
    const item = before[0]!.readingId!
    const kind = 'rankings.reading'
    await assert.rejects(trash.put(reader, a, { kind, items: [item] }), code('forbidden'))
    await assert.rejects(trash.put(owner, b, { kind, items: [item] }), code('not_found'))
    await assert.rejects(
      trash.put(owner, a, { kind, items: [`${hecke}:${at(today - 6)}`] }),
      code('not_found'),
    )
    await assert.rejects(trash.put(owner, a, { kind, items: ['anything'] }), code('not_found'))
    const [entry] = await trash.put(owner, a, { kind, items: [item] })
    assert.equal(entry?.label, `Hecke pflanzen, ${iso(today - 5)}`)
    // The earlier measurement of the same day counts again.
    assert.deepEqual(
      (await read()).map((p) => [p.position, p.readingId]),
      [[3, `${hecke}:${at(today - 5)}`]],
    )
    assert.equal((await service.keyword(owner, a, hecke, { period })).position, 3)
    await trash.restore(owner, a, { ids: [entry.id] })
    assert.deepEqual(await read(), before)
    // Bought measurements are the proof of a purchase.
    await t.admin.query('ALTER TABLE data.keyword_reading DISABLE TRIGGER USER')
    const { order } = await partialTrackingOrder(t, [teich], at(today - 4, 5))
    await t.admin.query(
      `UPDATE data.keyword_reading SET source='provider',order_id=$2 WHERE keyword_id=$1`,
      [teich, order],
    )
    await t.admin.query('ALTER TABLE data.keyword_reading ENABLE TRIGGER USER')
    await assert.rejects(
      trash.put(owner, a, { kind, items: [`${teich}:${at(today - 4)}`] }),
      code('not_found'),
    )
    // After 30 days nothing of it is left.
    await trash.put(owner, a, { kind, items: [item] })
    await t.admin.query('UPDATE app.trash_entry SET expires_at=1')
    const worker = await t.worker()
    await emptyTrash(worker).finally(() => worker.close())
    const rest = await t.admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM data.removed_reading',
    )
    assert.equal(rest.rows[0]?.n, 0)
    assert.deepEqual(
      (await read()).map((p) => p.position),
      [3],
    )
  })

  await suite.test('a deleted view waits in the trash of its person', async () => {
    const area = 'rankings'
    const made = await service.saveView(owner, a, { area, name: 'Verluste', state: { flag: 'drop' } })
    const id = made.items[0]!.id
    assert.deepEqual((await service.removeView(owner, a, { area, id })).items, [])
    const [entry] = (await trash.list(owner, a, { kinds: ['rankings.view'] })).items
    assert.deepEqual([entry?.item, entry?.label], [id, 'Verluste'])
    await assert.rejects(service.removeView(owner, a, { area, id }), code('not_found'))
    // The name is free meanwhile and decides about the return.
    const again = await service.saveView(owner, a, { area, name: 'Verluste', state: {} })
    await assert.rejects(trash.restore(owner, a, { ids: [entry!.id] }), code('duplicate'))
    await service.removeView(owner, a, { area, id: again.items[0]!.id })
    await trash.restore(owner, a, { ids: [entry!.id] })
    assert.deepEqual(
      (await service.views(owner, a, area)).items.map((v) => [v.id, v.state]),
      [[id, { flag: 'drop' }]],
    )
    // A reader has no trash. The own view goes at once.
    const own = await service.saveView(reader, a, { area, name: 'Meine', state: {} })
    await service.removeView(reader, a, { area, id: own.items[0]!.id })
    assert.deepEqual((await service.views(reader, a, area)).items, [])
    assert.equal((await trash.list(owner, a, { kinds: ['rankings.view'] })).items.length, 1)
  })

  await suite.test(
    'a thousand keywords are observed and measured with one confirmation each',
    async () => {
      const phrases = Array.from({ length: 501 }, (_, i) => `Beet Nummer ${i}`)
      const markets = [market, { ...market, device: 'mobile' as const }]
      await assert.rejects(trackKeywords(t.app, owner, a, { markets, phrases }))
      const request = { markets, phrases: phrases.slice(1), targetPage: page('beete') }
      await assert.rejects(trackKeywords(t.app, reader, a, request), code('forbidden'))
      const saved = await trackKeywords(t.app, owner, a, request)
      assert.deepEqual([saved.ids.length, saved.refused], [1000, []])
      // Repeating it saves nothing twice.
      assert.deepEqual(await trackKeywords(t.app, owner, a, request), saved)
      const row = await service.keyword(owner, a, saved.ids[999]!, { period })
      assert.deepEqual([row.phrase, row.targetPage], ['Beet Nummer 500', page('beete')])

      await t.admin.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [
        t.fixture.org,
      ])
      const offer = await service.measureQuotes(owner, a, {
        selection: { ids: saved.ids.slice(0, 250) },
        depth: 10,
      })
      assert.deepEqual(
        [offer.keywords, offer.quotes.map((q) => q.items.length), offer.left],
        [250, [100, 100, 50], 0],
      )
      const consent = {
        orders: offer.quotes.map(({ id, priceVersion, maximumCents, externalUsd }) => ({
          ...{ id, priceVersion, maximumCents, externalUsd },
          confirmed: true as const,
        })),
        ...{ maximumCents: offer.maximumCents, externalUsd: null, confirmed: true as const },
      }
      const key = randomUUID()
      const done = await service.confirmMeasurement(owner, a, key, consent)
      assert.deepEqual([done.state, done.orders.length], ['accepted', 3])
      const same = await service.confirmMeasurement(owner, a, key, consent)
      assert.deepEqual(
        same.orders.map((o) => o.id),
        done.orders.map((o) => o.id),
      )
      // More than ten orders still come as one preview, each keyword once.
      const large = await service.measureQuotes(owner, a, { selection: { ids: saved.ids }, depth: 10 })
      const offered = large.quotes.flatMap((q) => q.items.map((item) => item.id))
      assert.deepEqual([large.keywords, large.pending, large.left], [750, 250, 0])
      assert.equal(new Set(offered).size, 750)
      // What is under way is not offered again.
      const rest = await service.measureQuotes(owner, a, {
        selection: { ids: saved.ids.slice(200, 260) },
        depth: 10,
      })
      assert.deepEqual([rest.keywords, rest.pending], [10, 50])
    },
  )

  await suite.test('suggestions come from the saved profile of the website', async () => {
    const id = randomUUID()
    const rank = (phrase: string, position: number, traffic: number) => ({
      phrase,
      traffic,
      organic: [{ position, url: page(phrase) }],
    })
    for (const name of ['library_guard', 'market_report_guard'])
      await t.admin.query(`ALTER TABLE data.document DISABLE TRIGGER ${name}`)
    await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       VALUES($1,$2,'domainSnapshot','Fixture',$3,$4,$5,$5)`,
      [
        a,
        id,
        {
          ...{ kind: 'domainSnapshot', domain: 'garten.example', date: iso(today) },
          ...{ market: documentMarket, partial: false, source: 'Fixture' },
          rows: [rank('rosen schneiden', 4, 90), rank('kompost', 7, 10), rank('laub', 9, 30)],
        },
        digest(id),
        Date.now(),
      ],
    )
    for (const name of ['library_guard', 'market_report_guard'])
      await t.admin.query(`ALTER TABLE data.document ENABLE TRIGGER ${name}`)
    const found = await service.suggestions(reader, a, { markets: [market] })
    assert.equal(found.asOf, iso(today))
    assert.deepEqual(
      found.items.map((i) => [i.key, i.position, i.traffic, i.tracked]),
      [
        ['laub', 9, 30, false],
        ['kompost', 7, 10, false],
        ['rosen schneiden', 4, 90, true],
      ],
    )
    // Observed only when every chosen device is.
    const both = await service.suggestions(owner, a, {
      markets: [market, { ...market, device: 'mobile' }],
      limit: 1,
    })
    assert.deepEqual(
      both.items.map((i) => [i.key, i.tracked]),
      [['rosen schneiden', false]],
    )
    assert.deepEqual(await service.suggestions(owner, b, { markets: [market] }).then((r) => r.items), [])
    await assert.rejects(service.suggestions(other, a, { markets: [market] }), code('not_found'))
  })
})
