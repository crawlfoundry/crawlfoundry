// Data depth of the rankings read model on a real RLS database: element
// types, feature hosts and page 1 from the same purchase, the new table
// columns and every new read (docs/rankings-read.md, "Data depth").
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addReading, importKeywords } from '@crawlfoundry/core'
import { rankingService } from '@crawlfoundry/core/rankings'
import type { Results } from '@crawlfoundry/contracts/keywords'
import { exampleRates } from '../keyword-orders.ts'
import { setup } from '../setup.ts'
import { at, iso, today, keywords, page, partialTrackingOrder } from './rankings-fixture.ts'

const code = async (run: () => Promise<unknown>) => {
  try {
    await run()
    return 'ok'
  } catch (error) {
    return (error as { code?: string }).code ?? String(error)
  }
}
// A full result list with own pages at the given organic positions.
function serp(own: Record<number, string>, extra: Partial<Results> = {}): Results {
  const results = []
  for (let organic = 1; organic <= 100; organic++)
    results.push({
      absolute: organic,
      organic,
      url: own[organic] ?? `https://www.rival${organic}.example/${organic}`,
      title: organic <= 20 ? `Titel ${organic}` : null,
    })
  return { depth: 100, results, ...extra }
}

await test('rankings data depth', async (suite) => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  const service = rankingService(t.app, exampleRates())
  const [rosen, rasen, hecke, baum, teich] = (
    await importKeywords(
      t.app,
      owner,
      a,
      keywords([
        { phrase: 'Rosen schneiden', topic: 'Pflege' },
        { phrase: 'Rasen düngen', topic: null },
        { phrase: 'Hecke pflanzen', topic: null },
        { phrase: 'Baum fällen', topic: null },
        { phrase: 'Teich anlegen', topic: null },
      ]),
    )
  ).ids
  assert.ok(rosen && rasen && hecke && baum && teich)
  const read = (id: string, observedAt: number, value: Results) =>
    addReading(t.app, owner, a, {
      id: id as never,
      reading: { kind: 'serp', source: 'manual', costCents: 0, observedAt, value },
    })
  const metrics = (id: string, volume: number, cpc: { minor: number; currency: 'EUR' } | null) =>
    addReading(t.app, owner, a, {
      id: id as never,
      reading: {
        kind: 'metrics',
        source: 'manual',
        costCents: 0,
        observedAt: at(today - 30),
        value: { volume, difficulty: null, competition: null, cpc, intent: null, trend: [] },
      },
    })
  await metrics(rosen, 1000, { minor: 120, currency: 'EUR' })
  await metrics(hecke, 500, null)
  await service.addCompetitor(owner, a, { domain: 'rival1.example' })
  // Rosen: 4 → 15, AI overview and snippet appear. Rasen changes its page
  // and was measured before types were stored. Hecke ranks with two pages.
  // Baum is not found, a local pack shows another host.
  await read(rosen, at(today - 10), serp({ 4: page('rosen') }, { types: ['people_also_ask'] }))
  await read(
    rosen,
    at(today - 1),
    serp(
      { 15: page('rosen') },
      {
        features: { ai: 'own', snippet: 'other', local: 'absent' },
        types: ['ai_overview', 'featured_snippet', 'people_also_ask'],
        hosts: { ai: ['garten.example', 'rival1.example'], snippet: ['rival2.example'] },
        page: [
          {
            type: 'ai_overview',
            absolute: 1,
            organic: null,
            title: null,
            url: null,
            host: null,
            text: 'Antwort',
          },
          {
            type: 'organic',
            absolute: 2,
            organic: 1,
            title: 'Titel 1',
            url: 'https://www.rival1.example/1',
            host: 'www.rival1.example',
            text: 'Snippet',
          },
          {
            type: 'organic',
            absolute: 3,
            organic: 2,
            title: '<b>Titel</b>',
            url: page('rosen'),
            host: 'garten.example',
            text: null,
          },
        ],
      },
    ),
  )
  await read(rasen, at(today - 10), serp({ 3: page('rasen') }))
  await read(rasen, at(today - 1), serp({ 3: page('rasen-neu') }, { types: ['images'] }))
  await read(hecke, at(today - 1), serp({ 2: page('hecke'), 5: page('hecke-schnitt') }, { types: [] }))
  await read(
    baum,
    at(today - 1),
    serp(
      {},
      { types: ['local_pack'], hosts: { local: ['rival3.example'] }, features: { local: 'other' } },
    ),
  )
  const period = { from: iso(today - 13), to: iso(today) }
  const base = { period, filter: {} }

  await suite.test('page 1 leaves the reading and only the newest one stays', async () => {
    const stored = await t.admin.query<{ kept: number }>(
      `SELECT count(*) FILTER (WHERE value ? 'page')::int AS kept FROM data.keyword_reading WHERE kind='serp'`,
    )
    assert.equal(stored.rows[0]?.kept, 0)
    const pages = await t.admin.query('SELECT keyword_id,observed_at FROM data.rank_serp_page')
    assert.deepEqual(pages.rows, [{ keyword_id: rosen, observed_at: String(at(today - 1)) }])
    const hosts = await t.admin.query<{ feature: string; host: string }>(
      'SELECT feature,host FROM data.rank_feature_hit WHERE keyword_id=$1 ORDER BY feature,host',
      [rosen],
    )
    assert.deepEqual(
      hosts.rows.map((r) => `${r.feature}:${r.host}`),
      ['ai:garten.example', 'ai:rival1.example', 'snippet:rival2.example'],
    )
  })

  await suite.test('summary and table carry demand, clicks, CPC and element types', async () => {
    const summary = await service.summary(owner, a, base)
    assert.equal(summary.current.nearTop10, 1)
    // Hecke at 2 with 500 searches: 500 x 15.8 % = 79. Rosen at 15 gets none.
    assert.equal(summary.current.estimatedClicks, 79)
    assert.deepEqual(summary.current.demand, {
      pos1_3: 500,
      pos4_10: 0,
      pos11_20: 1000,
      pos21_100: 0,
      notFound: 0,
      unknownVolume: 2,
    })
    const timeline = await service.timeline(owner, a, base)
    assert.equal(timeline.points.at(-1)?.estimatedClicks, 79)
    // Teich is tracked and never measured. The others were created before
    // the keywords were measured, so they never count.
    assert.equal(timeline.points.at(-1)?.never, 1)
    const table = await service.table(owner, a, { ...base, sort: 'traffic', desc: true })
    assert.equal(table.items[0]?.id, hecke)
    const row = (id: string) => table.items.find((r) => r.id === id)
    assert.deepEqual(row(rosen)?.cpc, { minor: 120, currency: 'EUR' })
    assert.equal(row(rosen)?.traffic, 0)
    assert.equal(row(rosen)?.absolute, 15)
    assert.deepEqual(row(rosen)?.above, ['ai_overview', 'organic', 'organic'])
    assert.equal(row(hecke)?.above, null)
    assert.equal(row(teich)?.absolute, null)
    assert.equal(row(hecke)?.traffic, 79)
    assert.deepEqual(row(rosen)?.serp, ['ai_overview', 'featured_snippet', 'people_also_ask'])
    assert.deepEqual(row(hecke)?.serp, [])
    assert.equal(row(teich)?.traffic, null)
    // Rasen before the types were stored stays unknown, never empty.
    const old = await service.table(owner, a, {
      period: { from: iso(today - 13), to: iso(today - 5) },
      filter: {},
    })
    assert.equal(old.items.find((r) => r.id === rasen)?.serp, null)
    assert.equal(old.items.find((r) => r.id === rosen)?.above, null)
    const byCpc = await service.table(owner, a, { ...base, sort: 'cpc', desc: true })
    assert.equal(byCpc.items[0]?.id, rosen)
  })

  await suite.test('heatmap columns are measurement days', async () => {
    const heat = await service.heatmap(owner, a, { ...base, sort: 'phrase', pageSize: 25 })
    assert.deepEqual(heat.columns, [
      { from: iso(today - 10), to: iso(today - 10) },
      { from: iso(today - 1), to: iso(today - 1) },
    ])
    assert.equal(heat.total, 5)
    const cells = (id: string) => heat.rows.find((r) => r.id === id)?.cells
    assert.deepEqual(cells(rosen), [
      { position: 4, depth: 100, class: 'top10' },
      { position: 15, depth: 100, class: 'top20' },
    ])
    assert.deepEqual(cells(baum), [null, { position: null, depth: 100, class: 'notFound' }])
    assert.deepEqual(cells(teich), [null, null])
    // Rasen ranks with another page on the second day.
    assert.deepEqual(heat.rows.find((r) => r.id === rasen)?.urls, [
      { url: page('rasen'), changed: false },
      { url: page('rasen-neu'), changed: true },
    ])
    assert.deepEqual(heat.rows.find((r) => r.id === baum)?.urls, [null, { url: null, changed: false }])
  })

  await suite.test('scatter plots measured keywords with a volume', async () => {
    const plot = await service.scatter(owner, a, base)
    assert.equal(plot.aggregated, false)
    assert.equal(plot.plotted, 2)
    assert.equal(plot.withoutVolume, 2)
    assert.deepEqual(plot.points.find((p) => p.keyword?.id === hecke)?.top, [
      { id: hecke, phrase: 'Hecke pflanzen', position: 2, volume: 500 },
    ])
    assert.deepEqual(
      plot.points.map((p) => [p.keyword?.id, p.position, p.volume]).sort(),
      [
        [hecke, 2, 500],
        [rosen, 15, 1000],
      ].sort(),
    )
  })

  await suite.test('pages, directories, topics and lists', async () => {
    const pages = await service.groups(owner, a, { ...base, by: 'page', sort: 'name' })
    assert.deepEqual(
      pages.items.map((g) => g.name),
      [page('hecke'), page('rasen-neu'), page('rosen')],
    )
    const rose = pages.items.find((g) => g.name === page('rosen'))
    assert.equal(rose?.averagePosition, 15)
    assert.equal(rose?.change, -11)
    assert.equal(rose?.traffic, 0)
    assert.deepEqual(rose?.best, { phrase: 'Rosen schneiden', position: 15 })
    assert.equal(pages.items.find((g) => g.name === page('hecke'))?.conflicts, 1)
    assert.deepEqual(pages.items.find((g) => g.name === page('hecke'))?.rivals, {
      total: 1,
      items: [{ url: page('hecke-schnitt'), path: '/hecke-schnitt', keywords: 1 }],
    })
    assert.deepEqual(rose?.rivals, { total: 0, items: [] })
    assert.equal(pages.withConflict, 1)
    const conflicted = await service.groups(owner, a, { ...base, by: 'page', conflicted: true })
    assert.deepEqual(
      [conflicted.total, conflicted.withConflict, conflicted.items.map((g) => g.name)],
      [1, 1, [page('hecke')]],
    )
    assert.deepEqual(rose?.distribution, {
      top3: 0,
      top10: 0,
      top20: 1,
      top100: 0,
      notFound: 0,
      beyond: 0,
    })
    const dirs = await service.groups(owner, a, { ...base, by: 'directory', pageSize: 10 })
    assert.equal(dirs.items[0]?.rivals, null)
    assert.deepEqual(
      dirs.items.map((g) => [g.name, g.keywords, g.pages]),
      [['garten.example/', 3, 3]],
    )
    const topics = await service.groups(owner, a, { ...base, by: 'topic', sort: 'name' })
    assert.deepEqual(
      topics.items.map((g) => [g.name, g.keywords]),
      [
        ['Pflege', 1],
        [null, 3],
      ],
    )
    assert.equal(topics.items[1]?.distribution.notFound, 1)
    const lists = await service.groups(owner, a, { ...base, by: 'list' })
    assert.deepEqual(
      lists.items.map((g) => [g.name, g.keywords]),
      [['Kern', 4]],
    )
  })

  await suite.test('cannibalization: several own pages or a page change', async () => {
    const result = await service.cannibalization(owner, a, base)
    assert.deepEqual([result.measured, result.keywords, result.switches, result.share], [4, 2, 1, 50])
    assert.equal(result.pages, 4)
    const hedge = result.items.find((i) => i.id === hecke)
    assert.deepEqual(hedge?.urls, [
      { url: page('hecke'), position: 2 },
      { url: page('hecke-schnitt'), position: 5 },
    ])
    const lawn = result.items.find((i) => i.id === rasen)
    assert.deepEqual(lawn?.switches, [
      { day: iso(today - 1), from: page('rasen'), to: page('rasen-neu') },
    ])
    assert.deepEqual(lawn?.band, [
      { from: iso(today - 10), to: iso(today - 10), url: page('rasen') },
      { from: iso(today - 1), to: iso(today - 1), url: page('rasen-neu') },
    ])
  })

  await suite.test('competitor overlap, counters and the comparison grid', async () => {
    const overlap = await service.overlap(owner, a, { ...base, pageSize: 100 })
    assert.equal(overlap.sample, 4)
    const rival = overlap.items.find((h) => h.host === 'rival1.example')
    // Rival 1 is first everywhere: ahead wherever the website ranks, alone for Baum.
    assert.equal(rival?.fixed, true)
    assert.equal(rival?.only, 1)
    assert.equal(rival?.shared, 3)
    assert.equal(rival?.ahead, 3)
    assert.equal(rival?.behind, 0)
    assert.equal(rival?.top3, 4)
    assert.equal(rival?.aiCitations, 1)
    assert.equal(overlap.items.find((h) => h.host === 'rival2.example')?.snippets, 1)
    assert.ok(!overlap.items.some((h) => h.host === 'garten.example'))
    const grid = await service.competitorHeatmap(owner, a, { ...base, sort: 'phrase' })
    assert.deepEqual(grid.hosts, ['rival1.example'])
    const row = grid.rows.find((r) => r.id === rosen)
    assert.deepEqual(row?.own, { position: 15, depth: 100, class: 'top20' })
    assert.deepEqual(row?.cells, [{ position: 1, depth: 100, class: 'top3' }])
    assert.deepEqual(grid.rows.find((r) => r.id === teich)?.cells, [null])
    // Rival 1 is first in every list: behind three times, alone once.
    assert.deepEqual(grid.relations, { ahead: 0, behind: 3, onlyThem: 1, onlyUs: 0 })
    assert.equal(row?.volume, 1000)
    const typed = { source: 'manual', observedAt: at(today - 30) }
    assert.deepEqual(row?.volumeSource, typed)
    // Nobody knows a volume, so nobody measured one.
    assert.deepEqual(
      grid.rows.filter((r) => r.volume === null).map((r) => 'volumeSource' in r),
      [false, false, false],
    )
    assert.equal(row?.relation, 'behind')
    const alone = await service.competitorHeatmap(owner, a, { ...base, relation: 'onlyThem' })
    assert.deepEqual([alone.total, alone.rows.map((r) => r.id)], [1, [baum]])
    assert.deepEqual(alone.relations, grid.relations)
    assert.equal(row?.gap, 14)
    const behind = await service.competitorHeatmap(owner, a, { ...base, gap: 'behind', pageSize: 10 })
    assert.deepEqual(
      behind.rows.map((r) => [r.id, r.gap]),
      [
        [baum, 100],
        [rosen, 14],
        [rasen, 2],
        [hecke, 1],
        [teich, null],
      ],
    )
    const ahead = await service.competitorHeatmap(owner, a, { ...base, gap: 'ahead' })
    assert.deepEqual(
      ahead.rows.map((r) => r.id),
      [hecke, rasen, rosen, baum, teich],
    )
  })

  await suite.test('result pages: landscape, owners and changes', async () => {
    const overview = await service.serp(owner, a, base)
    assert.deepEqual([overview.analyzed, overview.unknown], [4, 0])
    assert.equal(overview.ownAiCitations, 1)
    assert.equal(overview.changes, 2)
    assert.equal(overview.changed, 1)
    assert.equal(overview.added, 2)
    assert.deepEqual(
      overview.latest.map(({ id, type, day }) => [id, type, day]),
      [
        [rosen, 'ai_overview', iso(today - 1)],
        [rosen, 'featured_snippet', iso(today - 1)],
      ],
    )
    const feature = (type: string) => overview.features.find((f) => f.type === type)
    assert.deepEqual(feature('ai_overview'), {
      type: 'ai_overview',
      keywords: 1,
      share: 25,
      owners: { own: 1, competitor: 0, other: 0, unknown: 0 },
      hosts: [
        { host: 'garten.example', keywords: 1, owner: 'own' },
        { host: 'rival1.example', keywords: 1, owner: 'competitor' },
      ],
    })
    assert.equal(feature('images')?.hosts, null)
    assert.deepEqual(feature('featured_snippet')?.owners, {
      own: 0,
      competitor: 0,
      other: 1,
      unknown: 0,
    })
    assert.deepEqual(feature('local_pack')?.owners, { own: 0, competitor: 0, other: 1, unknown: 0 })
    assert.equal(feature('images')?.share, 25)
    assert.equal(feature('people_also_ask')?.keywords, 1)
    const ai = await service.serpKeywords(owner, a, { ...base, type: 'ai_overview' })
    assert.deepEqual(
      ai.items.map((i) => i.id),
      [rosen],
    )
    assert.deepEqual(
      ai.items[0]?.owners.find((o) => o.feature === 'ai'),
      {
        feature: 'ai',
        owner: 'own',
        hosts: ['garten.example', 'rival1.example'],
      },
    )
    const changed = await service.serpKeywords(owner, a, { ...base, changed: true })
    assert.deepEqual(
      changed.items.map((i) => i.id),
      [rosen],
    )
    assert.equal(changed.items[0]?.volume, 1000)
    assert.deepEqual(changed.items[0]?.volumeSource, { source: 'manual', observedAt: at(today - 30) })
    assert.deepEqual(changed.items[0]?.added, ['ai_overview', 'featured_snippet'])
    assert.deepEqual(changed.items[0]?.removed, [])
    assert.deepEqual(changed.items[0]?.changes, [
      { day: iso(today - 1), type: 'ai_overview', change: 'added' },
      { day: iso(today - 1), type: 'featured_snippet', change: 'added' },
    ])
  })

  await suite.test('page 1 of the newest measurement', async () => {
    const first = await service.serpPage(owner, a, rosen)
    assert.equal(first.measuredAt, at(today - 1))
    assert.deepEqual([first.source, first.detail, first.position], ['manual', 'page', 15])
    assert.deepEqual(
      first.items.map((i) => [i.type, i.owner]),
      [
        ['ai_overview', 'unknown'],
        ['organic', 'competitor'],
        ['organic', 'own'],
      ],
    )
    assert.equal(first.items[2]?.title, '<b>Titel</b>')
    // Without a stored page the organic results of the measurement answer.
    const plain = await service.serpPage(owner, a, hecke)
    assert.deepEqual(
      [plain.measuredAt, plain.detail, plain.items.length, plain.items[1]?.owner],
      [at(today - 1), 'results', 100, 'own'],
    )
    const none = await service.serpPage(owner, a, teich)
    assert.deepEqual([none.measuredAt, none.detail, none.items], [null, 'none', []])
  })

  await suite.test('keywords of a measurement order', async () => {
    const { order } = await partialTrackingOrder(t, [rosen, teich], at(today - 1, 5))
    const result = await service.orderKeywords(reader, a, order)
    assert.equal(result.depth, 100)
    assert.deepEqual(
      result.items.map((i) => [i.id, i.state, i.position]),
      [
        [rosen, 'delivered', 15],
        [teich, 'missing', null],
      ],
    )
    assert.equal(await code(() => service.orderKeywords(owner, b, order)), 'not_found')
    assert.equal(await code(() => service.orderKeywords(other, a, order)), 'not_found')
  })

  await suite.test('readers see every read, other tenants none', async () => {
    assert.equal((await service.serp(reader, a, base)).analyzed, 4)
    for (const run of [
      () => service.heatmap(other, a, base),
      () => service.scatter(other, a, base),
      () => service.groups(other, a, { ...base, by: 'page' }),
      () => service.cannibalization(other, a, base),
      () => service.overlap(other, a, base),
      () => service.competitorHeatmap(other, a, base),
      () => service.serp(other, a, base),
      () => service.serpKeywords(other, a, base),
      () => service.serpPage(other, a, rosen),
    ])
      assert.equal(await code(run), 'not_found')
    assert.equal(await code(() => service.serpPage(owner, b, rosen)), 'not_found')
  })

  await suite.test('every read answers for old, early and never measured keywords', async () => {
    // Website B: one keyword measured before element types and feature
    // sources were stored, one only before the period, one never.
    const ids = (
      await importKeywords(
        t.app,
        owner,
        b,
        keywords(
          [
            { phrase: 'Rad alt', topic: null },
            { phrase: 'Rad vorher', topic: null },
            { phrase: 'Rad nie', topic: null },
          ],
          null,
        ),
      )
    ).ids
    const [early, , never] = ids
    assert.ok(early && never)
    const radhaus = (path: string) => `https://radhaus.example/${path}`
    const old = (id: string, observedAt: number) =>
      addReading(t.app, owner, b, {
        id: id as never,
        reading: {
          kind: 'serp',
          source: 'manual',
          costCents: 0,
          observedAt,
          value: { depth: 100, results: serp({ 2: radhaus('a'), 6: radhaus('b') }).results },
        },
      })
    await old(ids[0]!, at(today - 3))
    await old(ids[1]!, at(today - 40))
    const stored = await t.admin.query<{ serp: string | null; ai: string | null }>(
      'SELECT serp,ai FROM data.rank_point WHERE keyword_id=$1',
      [ids[0]],
    )
    assert.deepEqual(stored.rows, [{ serp: null, ai: null }])
    const all = { period, filter: {} }
    const q = { ...all, pageSize: 10 as const }
    const answers: unknown[] = [
      await service.summary(owner, b, all),
      await service.timeline(owner, b, all),
      await service.table(owner, b, q),
      await service.heatmap(owner, b, q),
      await service.scatter(owner, b, all),
      await service.cannibalization(owner, b, q),
      await service.overlap(owner, b, q),
      await service.competitorHeatmap(owner, b, { ...q, gap: 'behind' }),
      await service.serp(owner, b, all),
      await service.serpPage(owner, b, early),
      await service.serpPage(owner, b, never),
    ]
    for (const by of ['page', 'directory', 'topic', 'list'] as const)
      answers.push(await service.groups(owner, b, { ...q, by, conflicted: by === 'page' }))
    for (const sort of ['position', 'phrase', 'traffic', 'cpc', 'volume'] as const)
      for (const type of [undefined, 'ai_overview', 'local_pack', 'images'] as const)
        answers.push(await service.serpKeywords(owner, b, { ...q, sort, ...(type && { type }) }))
    answers.push(await service.serpKeywords(owner, b, { ...q, changed: true }))
    assert.equal(answers.length, 36)
    // The state on the last day carries the measurement before the period.
    const list = await service.serpKeywords(owner, b, { ...q, sort: 'phrase' })
    assert.deepEqual(
      list.items.map((i) => [i.phrase, i.types, i.owners]),
      [
        ['Rad alt', null, []],
        ['Rad vorher', null, []],
      ],
    )
    const overview = await service.serp(owner, b, all)
    assert.deepEqual([overview.analyzed, overview.unknown, overview.features], [0, 2, []])
    const timeline = await service.timeline(owner, b, all)
    assert.equal(timeline.points.at(-1)?.never, 1)
    const groups = await service.groups(owner, b, { ...q, by: 'page' })
    assert.deepEqual(groups.items[0]?.rivals?.items, [{ url: radhaus('b'), path: '/b', keywords: 2 }])
  })

  await suite.test('an older reading never replaces a newer page 1', async () => {
    await read(rosen, at(today - 2), serp({ 9: page('rosen') }, { page: [pageItem()] }))
    const after = await t.admin.query<{ observed_at: string }>(
      'SELECT observed_at FROM data.rank_serp_page WHERE keyword_id=$1',
      [rosen],
    )
    assert.equal(after.rows[0]?.observed_at, String(at(today - 1)))
  })

  await suite.test(
    'volume and CPC keep independent timestamps and agree across filters and roles',
    async () => {
      await t.admin.query(
        `INSERT INTO data.discovery_metric(
        workspace_id,market,language,key,phrase,volume,cpc_minor,cpc_currency,measured_at)
      VALUES ($1,'DE','de','rosen schneiden','Rosen schneiden',NULL,250,'USD',$2),
             ($1,'DE','de','hecke pflanzen','Hecke pflanzen',700,NULL,NULL,$2)`,
        [a, at(today - 2)],
      )
      const query = { ...base, sort: 'cpc' as const, desc: true, volume: { min: 650 } }
      const table = await service.table(reader, a, query)
      assert.deepEqual(
        table.items.map(({ id, volume, cpc }) => [id, volume, cpc]),
        [
          [rosen, 1000, { minor: 250, currency: 'USD' }],
          [hecke, 700, null],
        ],
      )
      // Every figure names its own source, also where the volume and the click price differ.
      const [first, second] = [
        { source: 'manual', observedAt: at(today - 30) },
        { source: 'research', observedAt: at(today - 2) },
      ]
      assert.deepEqual(
        table.items.map(({ volumeSource, cpcSource }) => [volumeSource, cpcSource]),
        [
          [first, second],
          [second, undefined],
        ],
      )
      assert.deepEqual((await service.table(owner, a, query)).items, table.items)
      assert.equal(await code(() => service.table(other, a, query)), 'not_found')
    },
  )

  await suite.test('a shortened address keeps the place and is no page of the website', async () => {
    const [cut] = (
      await importKeywords(t.app, owner, a, keywords([{ phrase: 'Zaun streichen', topic: null }]))
    ).ids
    assert.ok(cut)
    const value = serp({ 4: 'https://garten.example/', 6: page('zaun') })
    const [first, start] = [value.results[1], value.results[3]]
    assert.ok(first && start)
    Object.assign(first, { url: 'https://rival2.example/', cut: true })
    Object.assign(start, { cut: true })
    await read(cut, at(today - 1), value)
    const table = await service.table(owner, a, { ...base, sort: 'phrase' })
    const row = table.items.find((r) => r.id === cut)
    assert.deepEqual([row?.position, row?.url], [4, null])
    const stored = await t.admin.query<{ own_urls: number; cut: number }>(
      `SELECT p.own_urls,(SELECT count(*)::int FROM data.rank_hit h WHERE h.keyword_id=p.keyword_id AND h.cut) AS cut
       FROM data.rank_point p WHERE p.keyword_id=$1`,
      [cut],
    )
    assert.deepEqual(stored.rows, [{ own_urls: 1, cut: 2 }])
    const history = await service.history(owner, a, cut, { period: base.period })
    const point = history.points.at(-1)
    assert.deepEqual(
      point?.top10.filter((hit) => hit.cut).map((hit) => [hit.position, hit.host]),
      [
        [2, 'rival2.example'],
        [4, 'garten.example'],
      ],
    )
    const doubled = await service.cannibalization(owner, a, base)
    assert.ok(!doubled.items.some((item) => item.id === cut))
  })
})

function pageItem() {
  return { type: 'organic', absolute: 1, organic: 1, title: 'Alt', url: null, host: null, text: null }
}
