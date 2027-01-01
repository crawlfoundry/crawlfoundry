// Rankings model additions on a real RLS database: one count per keyword and
// day, topic and volume sums, flags and column filters, host sums with their
// retention, measuring selections, missing order items and saved views.
import { trackingExtras } from '../../apps/web/src/rankings-price.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { addReading, importKeywords } from '@crawlfoundry/core'
import { rankingService } from '@crawlfoundry/core/rankings'
import { normalize, type KeywordId } from '@crawlfoundry/contracts/keywords'
import type { RankingQuery } from '@crawlfoundry/contracts/rankings'
import { fold } from '../../packages/core/src/keyword-discovery-text.ts'
import { exampleRates } from '../keyword-orders.ts'
import { setup } from '../setup.ts'
import { at, iso, today, keywords, page, partialTrackingOrder } from './rankings-fixture.ts'

// A full result list with own pages at the given organic positions.
function serp(own: Record<number, string>) {
  const results = []
  for (let organic = 1; organic <= 100; organic++)
    results.push({
      absolute: organic,
      organic,
      url: own[organic] ?? `https://www.rival${organic}.example/${organic}`,
      title: null,
    })
  return { depth: 100, results, features: { ai: 'other', snippet: 'absent', local: 'unknown' } } as const
}
const code = async (run: () => Promise<unknown>) => {
  try {
    await run()
    return 'ok'
  } catch (error) {
    return (error as { code?: string }).code ?? String(error)
  }
}

await test('rankings model', async (suite) => {
  await using t = await setup()
  const { a, b, org, customerA, owner, reader, other } = t.fixture
  const service = rankingService(t.app, exampleRates())
  const [rosen, rasen, hecke, baum, neu] = (
    await importKeywords(
      t.app,
      owner,
      a,
      keywords([
        { phrase: 'Rosen schneiden', topic: 'Pflege' },
        { phrase: 'Rasen düngen', topic: null },
        { phrase: 'Hecke pflanzen', topic: null },
        { phrase: 'Baum fällen', topic: 'Holz' },
        { phrase: 'Teich anlegen', topic: null },
      ]),
    )
  ).ids
  assert.ok(rosen && rasen && hecke && baum && neu)
  await t.admin.query('UPDATE data.keyword SET target_page=$2 WHERE id=$1', [baum, page('baum')])
  const serpAt = (id: KeywordId, observedAt: number, own: Record<number, string>, workspace = a) =>
    addReading(t.app, owner, workspace, {
      id,
      reading: { kind: 'serp', source: 'manual', costCents: 0, observedAt, value: serp(own) },
    })
  await addReading(t.app, owner, a, {
    id: rosen,
    reading: {
      kind: 'metrics',
      source: 'manual',
      costCents: 0,
      observedAt: at(today - 30),
      value: {
        volume: 1000,
        difficulty: null,
        competition: null,
        cpc: null,
        intent: null,
        trend: [],
      },
    },
  })
  // Rosen falls 4 → 15, Rasen changes its page, Hecke ranks with two pages,
  // Baum ranks with another page than its target.
  await serpAt(rosen, at(today - 10), { 4: page('rosen') })
  await serpAt(rosen, at(today - 1), { 15: page('rosen') })
  await serpAt(rasen, at(today - 10), { 3: page('rasen') })
  // Two measurements of one day arrive out of order: the newest counts.
  await serpAt(rasen, at(today - 1, 9), { 3: page('rasen-neu') })
  await serpAt(rasen, at(today - 1, 6), { 20: page('rasen-neu') })
  await serpAt(hecke, at(today - 1), { 2: page('hecke'), 5: page('hecke-schnitt') })
  await serpAt(baum, at(today - 10), { 6: page('baum-faellen') })
  await serpAt(baum, at(today - 1), { 6: page('baum-faellen') })
  const period = { from: iso(today - 13), to: iso(today) }
  async function assertDaySumsMatchRebuild() {
    const sums =
      'SELECT * FROM data.rank_day ORDER BY workspace_id,day,profile,shadow,device,market,language,location,topic'
    const before = (await t.admin.query(sums)).rows
    await t.admin.query('SELECT data.rank_day_rebuild(NULL)')
    assert.deepEqual((await t.admin.query(sums)).rows, before)
  }

  await suite.test('one measurement per keyword and day counts, the newest one', async () => {
    const timeline = await service.timeline(owner, a, { period, filter: {} })
    const last = timeline.points.find((p) => p.day === iso(today - 1))
    assert.equal(last?.measured, 4)
    const table = await service.table(owner, a, { period, filter: {}, sort: 'phrase' })
    assert.equal(table.items.find((r) => r.id === rasen)?.position, 3)
    await assertDaySumsMatchRebuild()
  })

  await suite.test('topic sums follow the keyword topic', async () => {
    const topic = await service.timeline(owner, a, { period, filter: { topic: 'Pflege' } })
    assert.equal(topic.source, 'daySums')
    const exact = await service.timeline(owner, a, { period, filter: { topic: 'Pflege', list: 'Kern' } })
    assert.equal(exact.source, 'points')
    assert.deepEqual(topic.points, exact.points)
    await t.admin.query(`UPDATE data.keyword SET topic='Pflege' WHERE id=$1`, [rasen])
    const moved = await service.timeline(owner, a, { period, filter: { topic: 'Pflege' } })
    // Every day from the first measurement on shows the state of both keywords.
    assert.equal(moved.points.length, 11)
    assert.ok(moved.points.every((p) => p.measured === 2))
    await assertDaySumsMatchRebuild()
    await t.admin.query(`UPDATE data.keyword SET topic=NULL WHERE id=$1`, [rasen])
  })

  await suite.test('visibility weighted by search volume', async () => {
    // One of four measured keywords has a volume: below 80 %, so nothing is weighted.
    const all = await service.summary(owner, a, { period, filter: {} })
    assert.deepEqual(
      [all.current.volumeKnown, all.current.visibilityVolume, all.previous.visibilityVolume],
      [1, null, null],
    )
    const plain = await service.timeline(owner, a, { period, filter: {} })
    assert.ok(plain.points.every((p) => p.volumeKnown === 1 && p.visibilityVolume === null))
    // The topic holds only that keyword: weighted on every day.
    const filter = { topic: 'Pflege' }
    const summary = await service.summary(owner, a, { period, filter })
    assert.equal(summary.current.volumeKnown, 1)
    const { rows } = await t.admin.query<{ ctr: number }>('SELECT data.rank_ctr(15)::int AS ctr')
    assert.equal(summary.current.visibilityVolume, Math.round((rows[0]!.ctr / 2760) * 10000) / 100)
    const timeline = await service.timeline(owner, a, { period, filter })
    assert.equal(timeline.points.at(-1)?.visibilityVolume, summary.current.visibilityVolume)
    assert.ok(timeline.points.every((p) => p.volumeKnown === 1 && p.visibilityVolume !== null))
    // Without any known volume the weighted value stays empty.
    const none = await service.summary(owner, a, { period, filter: { topic: 'Holz' } })
    assert.equal(none.current.visibilityVolume, null)
  })

  await suite.test('flags, column filters and facets', async () => {
    const table = await service.table(owner, a, { period, filter: {}, sort: 'phrase', facets: true })
    const flags = Object.fromEntries(table.items.map((r) => [r.phrase, r.flags]))
    assert.deepEqual(flags, {
      'Baum fällen': ['targetMismatch'],
      'Hecke pflanzen': ['multipleUrls'],
      'Rasen düngen': ['urlChanged'],
      'Rosen schneiden': ['leftTop10', 'drop'],
      // Observed without a measurement.
      'Teich anlegen': [],
    })
    assert.equal(table.flaggedCount, 4)
    assert.ok(table.items.every((r) => r.version >= (r.measurement === 'never' ? 0 : 1)))
    assert.deepEqual(table.facets?.flags.find((f) => f.value === 'drop')?.count, 1)
    assert.deepEqual(
      table.facets?.topics.map((f) => [f.value, f.count]),
      [
        [null, 3],
        ['Holz', 1],
        ['Pflege', 1],
      ],
    )
    const drop = await service.table(owner, a, { period, filter: {}, flag: 'drop', facets: true })
    assert.deepEqual(
      drop.items.map((r) => r.phrase),
      ['Rosen schneiden'],
    )
    // The flag facet ignores the flag filter, the other facets follow it.
    assert.equal(drop.flaggedCount, 4)
    assert.equal(drop.facets?.topics.length, 1)
    const ranged = await service.table(owner, a, {
      period,
      filter: {},
      position: { min: 3, max: 6 },
      excludePhrase: 'baum',
      topics: [null],
    })
    assert.deepEqual(
      ranged.items.map((r) => r.phrase),
      ['Rasen düngen'],
    )
    const volume = await service.table(owner, a, { period, filter: {}, volume: { min: 500 } })
    assert.deepEqual(
      volume.items.map((r) => r.phrase),
      ['Rosen schneiden'],
    )
    const change = await service.table(owner, a, {
      period,
      filter: {},
      change: { max: -1 },
      excludeUrl: 'baum',
    })
    assert.deepEqual(
      change.items.map((r) => r.phrase),
      ['Rosen schneiden'],
    )
    assert.equal(
      (await service.table(owner, a, { period, filter: {}, lists: ['Kern'], devices: ['mobile'] }))
        .total,
      0,
    )
  })

  await suite.test('history keeps the first ten results of each measurement', async () => {
    const history = await service.history(owner, a, rosen, { period })
    const last = history.points.at(-1)
    assert.equal(last?.top10.length, 10)
    assert.equal(last?.top10[0]?.host, 'rival1.example')
    const hecke10 = (await service.history(owner, a, hecke, { period })).points.at(-1)?.top10
    assert.deepEqual(
      hecke10?.filter((x) => x.own).map((x) => x.position),
      [2, 5],
    )
  })

  await suite.test('competitor days from host sums agree with the results', async () => {
    // Leaders differ by design (period sums against the latest measurement),
    // so the comparison uses a fixed competitor.
    await service.addCompetitor(owner, a, { domain: 'rival4.example' })
    await t.admin.query('SELECT data.rank_maintain()')
    const sums = await service.competitorTimeline(owner, a, { period, filter: {}, limit: 0 })
    const exact = await service.competitorTimeline(owner, a, {
      period,
      filter: { list: 'Kern' },
      limit: 0,
    })
    assert.equal(sums.items[0]?.host, 'rival4.example')
    assert.equal(sums.source, 'hostSums')
    assert.equal(exact.source, 'points')
    assert.equal(sums.pendingDays, 0)
    assert.deepEqual(sums.own, exact.own)
    assert.deepEqual(sums.items, exact.items)
    assert.equal(sums.own.points.at(-1)?.keywords, 4)
    assert.equal(sums.own.points.at(-1)?.sample, 4)
  })

  await suite.test('results older than 400 days become host sums', async () => {
    await t.admin.query('BEGIN')
    try {
      const before = await t.admin.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM data.rank_host_day',
      )
      // A day without host sums is folded before its results go.
      await t.admin.query('DELETE FROM data.rank_host_day WHERE day=$1', [today - 10])
      await t.admin.query(
        `CREATE OR REPLACE FUNCTION data.rank_horizon() RETURNS integer LANGUAGE sql STABLE
         AS 'SELECT ${today + 1}'`,
      )
      await t.admin.query('SELECT data.rank_maintain()')
      const left = await t.admin.query<{ hits: number; days: number; points: number }>(
        `SELECT (SELECT count(*)::int FROM data.rank_hit) AS hits,
          (SELECT count(*)::int FROM data.rank_host_day) AS days,
          (SELECT count(*)::int FROM data.rank_point) AS points`,
      )
      assert.deepEqual(left.rows[0], { hits: 0, days: before.rows[0]!.n, points: 7 })
    } finally {
      await t.admin.query('ROLLBACK')
    }
  })

  const { rows } = await t.admin.query<{ domain: string }>(
    'SELECT domain FROM app.workspace WHERE id=$1',
    [b],
  )
  const own = (path: string) => `https://${rows[0]!.domain}/${path}`
  await suite.test('every day shows the last known state of every observed keyword', async () => {
    const ids = (
      await importKeywords(
        t.app,
        owner,
        b,
        keywords(
          ['eins', 'zwei', 'drei', 'vier', 'fünf', 'sechs'].map((phrase) => ({ phrase, topic: null })),
        ),
      )
    ).ids
    const [eins, zwei, drei, vier, fuenf, sechs] = ids
    assert.ok(eins && zwei && drei && vier && fuenf && sechs)
    const read = (id: KeywordId, n: number, positions: Record<number, string>) =>
      serpAt(id, at(n), positions, b)
    // Two first places, two days later three new keywords outside the top 10.
    await read(eins, today - 3, { 1: own('eins') })
    await read(zwei, today - 3, { 1: own('zwei') })
    await read(drei, today - 1, { 22: own('drei') })
    await read(vier, today - 1, {})
    await read(fuenf, today - 1, {})
    await t.admin.query('SELECT data.rank_maintain()')
    const q = { period: { from: iso(today - 6), to: iso(today) }, filter: {} }
    const summary = await service.summary(owner, b, q)
    assert.equal(summary.keywords, 6)
    assert.equal(summary.current.measured, 5)
    assert.equal(summary.current.top10, 2)
    assert.equal(summary.current.visibility, 40)
    const timeline = await service.timeline(owner, b, q)
    assert.deepEqual(
      timeline.points.map((p) => [p.day, p.measured, p.visibility]),
      [
        [iso(today - 3), 2, 100],
        [iso(today - 2), 2, 100],
        [iso(today - 1), 5, 40],
        [iso(today), 5, 40],
      ],
    )
    // Competitor series and card agree with the tile, from host sums and from the results.
    const series = await service.competitorTimeline(owner, b, { ...q, limit: 1 })
    assert.equal(series.source, 'hostSums')
    assert.deepEqual(
      series.own.points.map((p) => [p.day, p.visibility]),
      timeline.points.map((p) => [p.day, p.visibility]),
    )
    const exact = await service.competitorTimeline(owner, b, {
      ...q,
      filter: { list: 'Kern' },
      limit: 1,
    })
    assert.equal(exact.source, 'points')
    assert.deepEqual(exact.own, series.own)
    const card = await service.competitors(owner, b, q)
    assert.equal(card.own.visibility, 40)
    assert.equal(card.own.top10, 2)
    // New: a position now and none before. Never measured keywords are rows too.
    const table = await service.table(owner, b, { ...q, sort: 'phrase', facets: true })
    assert.equal(table.total, summary.keywords)
    assert.deepEqual(
      table.items.map((r) => [r.phrase, r.status, r.measurement, r.measuredAt === null]),
      [
        ['drei', 'new', 'measured', false],
        ['eins', 'new', 'measured', false],
        ['fünf', 'first', 'measured', false],
        ['sechs', null, 'never', true],
        ['vier', 'first', 'measured', false],
        ['zwei', 'new', 'measured', false],
      ],
    )
    assert.deepEqual(
      table.facets?.measurements.map((f) => [f.value, f.count]),
      [
        ['measured', 5],
        ['never', 1],
      ],
    )
    const never = await service.table(owner, b, { ...q, measurement: 'never' })
    assert.deepEqual(
      never.items.map((r) => r.phrase),
      ['sechs'],
    )
    const movers = await service.movers(owner, b, q)
    assert.deepEqual([movers.sinceLast.new, movers.sinceStart.new, movers.sinceStart.first], [3, 3, 2])
    // Search volume bought by keyword research counts for points and rows.
    await t.admin.query(
      `INSERT INTO data.discovery_metric(workspace_id,market,language,key,phrase,volume,measured_at)
       VALUES ($1,'DE','de','fuenf','fünf',70,$2),($1,'DE','de','drei','drei',500,$2)`,
      [b, Date.now()],
    )
    const weighted = await service.summary(owner, b, q)
    assert.equal(weighted.current.volumeKnown, 2)
    const rowsWithVolume = await service.table(owner, b, { ...q, sort: 'volume', desc: true })
    assert.deepEqual(
      rowsWithVolume.items.slice(0, 2).map((r) => [r.phrase, r.volume]),
      [
        ['drei', 500],
        ['fünf', 70],
      ],
    )
    // Later changes keep the stored state equal to a full rebuild.
    await read(eins, today - 2, { 30: own('eins') })
    await t.admin.query('UPDATE data.keyword SET topic=$2 WHERE id=$1', [zwei, 'Neu'])
    await t.admin.query('DELETE FROM data.rank_point WHERE keyword_id=$1 AND day=$2', [vier, today - 1])
    const stored =
      'SELECT * FROM data.rank_step ORDER BY workspace_id,profile,device,market,language,location,topic,day'
    const before = (await t.admin.query(stored)).rows
    await t.admin.query('SELECT data.rank_step_rebuild(NULL)')
    assert.deepEqual((await t.admin.query(stored)).rows, before)
    const moved = await service.timeline(owner, b, q)
    assert.deepEqual(
      moved.points.map((p) => [p.day, p.measured, p.visibility]),
      [
        [iso(today - 3), 2, 100],
        [iso(today - 2), 2, 50],
        [iso(today - 1), 4, 25],
        [iso(today), 4, 25],
      ],
    )
  })

  await suite.test('few volumes leave visibility unweighted in every card', async () => {
    // The live case: two first places, two days later five keywords outside the
    // top 10. Two of seven have a volume, one of them without a hit.
    const phrases = ['portrait', 'marke', 'auto koeln', 'fahrzeug', 'automotive', 'autofoto', 'oldtimer']
    const ids = (
      await importKeywords(t.app, owner, b, {
        ...keywords(
          phrases.map((phrase) => ({ phrase, topic: null })),
          'Live',
        ),
        market: 'AT',
        language: 'de',
      })
    ).ids
    // Before 06:00 UTC today's reading takes an hour that already passed.
    const read = (i: number, n: number, positions: Record<number, string>) =>
      serpAt(ids[i]!, Math.min(at(n), Date.now() - 60000), positions, b)
    await read(0, today - 2, { 1: own('portrait') })
    await read(1, today - 2, { 1: own('marke') })
    await read(2, today, { 24: own('koeln') })
    await read(3, today, { 25: own('fahrzeug') })
    await read(4, today, { 22: own('automotive') })
    await read(5, today, {})
    await read(6, today, {})
    const volumes = async (entries: [string, number][]) => {
      for (const [phrase, volume] of entries)
        await t.admin.query(
          `INSERT INTO data.discovery_metric(workspace_id,market,language,key,phrase,volume,measured_at)
           VALUES ($1,'AT','de',$2,$2,$3,$4)`,
          [b, phrase, volume, Date.now()],
        )
      await t.admin.query('SELECT data.rank_maintain()')
    }
    await volumes([
      ['autofoto', 170],
      ['portrait', 10],
    ])
    const q: RankingQuery = {
      period: { from: iso(today - 6), to: iso(today) },
      filter: { market: 'AT' },
    }
    const exactFilter: RankingQuery = { ...q, filter: { market: 'AT', list: 'Live' } }
    const cards = async (query: RankingQuery) => {
      const summary = await service.summary(owner, b, query)
      const timeline = await service.timeline(owner, b, query)
      const rivals = await service.competitors(owner, b, query)
      const series = await service.competitorTimeline(owner, b, { ...query, limit: 0 })
      return { summary, timeline, rivals, series }
    }
    const plain = await cards(q)
    assert.deepEqual(
      [
        plain.summary.current.measured,
        plain.summary.current.volumeKnown,
        plain.summary.current.visibility,
      ],
      [7, 2, 28.57],
    )
    assert.equal(plain.summary.current.visibilityVolume, null)
    assert.ok(plain.timeline.points.every((p) => p.visibilityVolume === null))
    assert.deepEqual(
      plain.timeline.points.map((p) => p.visibility),
      [100, 100, 28.57],
    )
    assert.deepEqual([plain.rivals.weighted, plain.rivals.own.visibility], [false, 28.57])
    assert.equal(plain.series.weighted, false)
    assert.deepEqual(
      plain.series.own.points.map((p) => p.visibility),
      [100, 100, 28.57],
    )
    const exact = await cards(exactFilter)
    assert.deepEqual(exact.series.own, plain.series.own)
    assert.equal(exact.rivals.own.visibility, 28.57)
    // The earlier measurement has full coverage, but today's broader set does not.
    await volumes([['marke', 1000]])
    const prior = { ...q, period: { from: iso(today - 2), to: iso(today - 1) } }
    assert.equal((await service.timeline(owner, b, prior)).points.at(-1)?.visibilityVolume, 100)
    const compared = await service.timeline(owner, b, { ...prior, weightAt: iso(today) })
    assert.equal(compared.points.at(-1)?.visibilityVolume, null)
    // Six of seven with a volume: weighted everywhere, the own site equals the tile.
    await volumes([
      ['auto koeln', 300],
      ['fahrzeug', 200],
      ['automotive', 100],
    ])
    for (const query of [q, exactFilter]) {
      const weighted = await cards(query)
      const tile = weighted.summary.current.visibilityVolume
      assert.equal(tile, Math.round(((1010 * 2760) / (1780 * 2760)) * 10000) / 100)
      assert.equal(weighted.timeline.points.at(-1)?.visibilityVolume, tile)
      assert.deepEqual(
        weighted.timeline.points.map((p) => p.visibilityVolume),
        [100, 100, tile],
      )
      assert.deepEqual([weighted.rivals.weighted, weighted.rivals.own.visibility], [true, tile])
      assert.deepEqual(
        [weighted.series.weighted, weighted.series.own.points.map((p) => p.visibility)],
        [true, [100, 100, tile]],
      )
    }
  })

  await suite.test('the research key in SQL equals the keyword research fold', async () => {
    const phrases = [
      'Autofotografie Düsseldorf',
      'Straße & Öl – Tipps',
      'Café crème',
      "Ford's „Mustang“ 2024",
      'Æsir œuvre',
      'Smørrebrød',
      'AI-Fotos 🚗 heute',
      '  viele   Leerzeichen  ',
      'Ελληνικά λέξη',
      'naïve résumé',
    ]
    for (const phrase of phrases) {
      const { rows } = await t.admin.query<{ key: string }>('SELECT data.rank_fold($1) AS key', [
        normalize(phrase),
      ])
      assert.equal(rows[0]?.key, fold(phrase), phrase)
    }
  })

  await suite.test('measuring a selection quotes orders of at most 100 keywords', async () => {
    await t.admin.query('UPDATE billing.wallet SET balance=100000 WHERE organization_id=$1', [org])
    const many = (
      await importKeywords(
        t.app,
        owner,
        a,
        keywords(
          Array.from({ length: 150 }, (_, i) => ({ phrase: `Gartenidee ${i}`, topic: null })),
          'Masse',
        ),
      )
    ).ids
    const quotes = await service.measureQuotes(owner, a, { selection: { ids: many } })
    assert.equal(quotes.keywords, 150)
    assert.deepEqual(
      quotes.quotes.map((q) => q.items.length),
      [100, 50],
    )
    assert.equal(
      quotes.maximumCents,
      quotes.quotes.reduce((sum, q) => sum + q.maximumCents, 0),
    )
    assert.equal(quotes.operatorCost, null)
    // The free preview prices the same split without a quote.
    const offers = 'SELECT count(*)::int AS n FROM jobs.keyword_order'
    const stored = (await t.admin.query<{ n: number }>(offers)).rows[0]?.n
    const preview = await service.measurePrice(owner, a, { selection: { ids: many } })
    assert.deepEqual(
      [preview.keywords, preview.orders, preview.maximumCents, preview.operatorCost],
      [150, 2, quotes.maximumCents, null],
    )
    assert.equal((await t.admin.query<{ n: number }>(offers)).rows[0]?.n, stored)
    const fresh = await service.measurePrice(owner, a, { count: 150, depth: 100 })
    assert.equal(fresh.maximumCents, preview.maximumCents)
    const shallow = await service.measurePrice(owner, a, { count: 150, depth: 10 })
    assert.ok(shallow.maximumCents < fresh.maximumCents)
    const singlePrice = await service.measurePrice(owner, a, { count: 1, depth: 10 })
    const doublePrice = await service.measurePrice(owner, a, { count: 2, depth: 10 })
    assert.equal(doublePrice.steps?.length, 10)
    for (const step of doublePrice.steps ?? []) {
      const first = singlePrice.steps?.find((row) => row.depth === step.depth)
      assert.ok(first)
      assert.deepEqual(trackingExtras(singlePrice, doublePrice, step.depth, true), {
        depthCents: step.maximumCents - doublePrice.maximumCents,
        secondDeviceCents: step.maximumCents - first.maximumCents,
      })
    }
    assert.equal(await code(() => service.measurePrice(reader, a, { count: 1 })), 'forbidden')
    // A person sees every item before new keywords are saved, and what is left to spend: the own
    // limit of the month is below the balance.
    assert.equal(preview.offer, undefined)
    const limit = {
      scope: 'organization',
      period: 'monthly',
      remainingCents: 5000,
      canRaise: true,
      raise: null,
    }
    assert.deepEqual(fresh.offer, {
      lines: fresh.offer?.lines,
      eurPerUsd: null,
      availableCents: 5000,
      limit,
      blocked: null,
    })
    assert.deepEqual(shallow.offer?.limit, limit)
    for (const quote of quotes.quotes) assert.deepEqual(quote.limit, limit)
    assert.equal(
      fresh.offer?.lines.reduce((sum, line) => sum + (line.cents ?? 0), 0),
      fresh.maximumCents,
    )
    assert.equal(fresh.offer?.lines[0]?.quantity, 150)
    await t.admin.query('UPDATE billing.wallet SET balance=0 WHERE organization_id=$1', [org])
    const short = await service.measurePrice(owner, a, { count: 150, depth: 100 })
    assert.equal(short.offer?.blocked, 'balance')
    assert.deepEqual(short.offer?.limit, limit)
    await t.admin.query('UPDATE billing.wallet SET balance=100000 WHERE organization_id=$1', [org])
    const monthly = (maximum: number) =>
      t.admin.query(
        `UPDATE billing.budget SET maximum=$2
         WHERE kind='organization' AND subject=$1 AND unit='cents' AND period='monthly'`,
        [org, maximum],
      )
    try {
      await monthly(2147483647)
      const unlimited = await service.measurePrice(owner, a, { count: 150, depth: 100 })
      assert.equal(unlimited.offer?.limit, null)
      assert.equal(unlimited.offer.availableCents, 100000)
    } finally {
      await monthly(5000)
    }
    await assert.rejects(service.measurePrice(owner, a, {}), /Either a selection or a count/)
    const flagged = await service.measureQuotes(owner, a, {
      selection: { query: { period, filter: {}, flag: 'any', baseline: 'previous', sort: 'phrase' } },
    })
    assert.equal(flagged.keywords, 4)
    assert.equal(
      await code(() => service.measureQuotes(reader, a, { selection: { ids: [rosen] } })),
      'forbidden',
    )
  })

  await suite.test('missing items of a finished order', async () => {
    const { order, items } = await partialTrackingOrder(t, [rosen, neu], at(today - 1, 5))
    const retry = await service.retryQuotes(owner, a, { orderId: order })
    assert.equal(retry.keywords, 1)
    assert.deepEqual(
      retry.quotes[0]?.items.map((i) => i.id),
      [neu],
    )
    assert.equal(retry.quotes[0]?.depth, 100)
    assert.equal(await code(() => service.retryQuotes(reader, a, { orderId: order })), 'forbidden')
    assert.equal(await code(() => service.retryQuotes(other, a, { orderId: order })), 'not_found')
    assert.equal(await code(() => service.retryQuotes(owner, b, { orderId: order })), 'not_found')

    // A run stopped before it was sent measured nothing and offers every keyword again.
    const stopped = randomUUID()
    await t.admin.query(
      `INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,
        session_hash,access_stamp,modules_stamp,scope_key,plan,state,price,price_version,exposure,
        created_at,expires_at,accepted_at,generation,settled_at,charged,cancelled_at,cancelled_by)
       VALUES ($1,$2,$3,$4,$5,$6,repeat('a',64),repeat('b',64),repeat('c',64),repeat('e',64),$7,'cancelled',
        5,1,1,$8::bigint,$8::bigint+300000,$8::bigint,1,$8::bigint+60000,0,$8::bigint+60000,$6)`,
      [
        stopped,
        a,
        org,
        customerA,
        t.epoch,
        owner.subject,
        { quote: { kind: 'tracking', depth: 10, items } },
        Date.now(),
      ],
    )
    const cancelled = await service.orderKeywords(owner, a, stopped)
    assert.deepEqual(
      cancelled.items.map((row) => row.state),
      ['missing', 'missing'],
    )
    const again = await service.retryQuotes(owner, a, { orderId: stopped })
    assert.equal(again.keywords, 2)
    assert.deepEqual(again.quotes[0]?.items.map((i) => i.id).sort(), [rosen, neu].sort())
    assert.equal(again.quotes[0]?.depth, 10)
  })

  await suite.test('saved views belong to one person and website', async () => {
    const empty = await service.views(owner, a, 'rankings')
    assert.deepEqual(empty.items, [])
    const created = await service.saveView(owner, a, {
      area: 'rankings',
      name: 'Verluste',
      state: { flag: 'drop', sort: 'change' },
    })
    const view = created.items[0]!
    assert.equal(view.version, 1)
    const updated = await service.saveView(owner, a, {
      area: 'rankings',
      id: view.id,
      version: 1,
      name: 'Verluste Top 10',
      state: { flag: 'leftTop10' },
    })
    assert.equal(updated.items[0]?.version, 2)
    assert.equal(
      await code(() =>
        service.saveView(owner, a, {
          area: 'rankings',
          id: view.id,
          version: 1,
          name: 'Alt',
          state: {},
        }),
      ),
      'conflict',
    )
    assert.equal(
      await code(() =>
        service.saveView(owner, a, { area: 'rankings', name: 'Verluste Top 10', state: {} }),
      ),
      'duplicate',
    )
    assert.equal(
      await code(() =>
        service.saveView(owner, a, { area: 'rankings', name: 'Groß', state: { x: 'x'.repeat(17000) } }),
      ),
      'invalid_request',
    )
    // Readers keep their own views and never see others.
    const own = await service.saveView(reader, a, { area: 'rankings', name: 'Meine', state: {} })
    assert.deepEqual(
      own.items.map((v) => v.name),
      ['Meine'],
    )
    assert.equal(
      await code(() =>
        service.saveView(reader, a, {
          area: 'rankings',
          id: view.id,
          version: 2,
          name: 'Fremd',
          state: {},
        }),
      ),
      'not_found',
    )
    assert.equal(
      await code(() => service.removeView(reader, a, { area: 'rankings', id: view.id })),
      'not_found',
    )
    assert.equal(await code(() => service.views(other, a, 'rankings')), 'not_found')
    assert.equal(
      await code(() => service.saveView(other, a, { area: 'rankings', name: 'X', state: {} })),
      'not_found',
    )
    // Another area of the same website is separate.
    assert.deepEqual((await service.views(owner, a, 'keywordResearch')).items, [])
    const direct = await t.admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.saved_view WHERE workspace_id=$1',
      [a],
    )
    assert.equal(direct.rows[0]?.n, 2)
    for (let i = 0; i < 49; i++)
      await service.saveView(owner, a, { area: 'rankings', name: `Ansicht ${i}`, state: {} })
    assert.equal(
      await code(() => service.saveView(owner, a, { area: 'rankings', name: 'Zu viel', state: {} })),
      'limit_reached',
    )
    const removed = await service.removeView(owner, a, { area: 'rankings', id: view.id })
    assert.equal(removed.items.length, 49)
  })
})

await test('the ranking price and order cover only phrases without search commands', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const service = rankingService(t.app, exampleRates())
  const { ids } = await importKeywords(
    t.app,
    owner,
    a,
    keywords([
      { phrase: 'Rosen', topic: null },
      { phrase: '"rosen" -gelb site:x.de', topic: null },
    ]),
  )
  assert.equal(ids.length, 2)
  const single = await service.measurePrice(owner, a, { selection: { ids: [ids[0]!] } })
  const mixed = await service.measurePrice(owner, a, { selection: { ids } })
  const batch = await service.measureQuotes(owner, a, { selection: { ids } })
  const added = await service.measurePrice(owner, a, {
    count: ids.length,
    candidates: { kind: 'ids', ids },
  })
  const rejected = await service.measurePrice(owner, a, {
    count: 1,
    candidates: { kind: 'ids', ids: [ids[1]!] },
  })
  assert.equal(rejected.keywords, 0)
  assert.equal(rejected.maximumCents, 0)
  assert.equal(rejected.offer, undefined)
  assert.equal(added.unsuited, 1)
  assert.equal(added.maximumCents, single.maximumCents)
  assert.equal(mixed.unsuited, 1)
  assert.equal(mixed.keywords, 1)
  assert.equal(mixed.maximumCents, single.maximumCents)
  assert.equal(batch.maximumCents, single.maximumCents)
  assert.equal(batch.unsuited, 1)
  assert.deepEqual(
    batch.quotes.flatMap((q) => q.items.map((row) => row.id)),
    [ids[0]],
  )
})
