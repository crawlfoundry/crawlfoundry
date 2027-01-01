// Rankings read model on a real RLS database: points, results and day sums
// follow every stored reading, survive the archive and the backfill, and stay
// inside the website, the organization and the active data profile.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addReading, importKeywords } from '@crawlfoundry/core'
import { competitorAnalysisService, competitorPoolService } from '@crawlfoundry/core/competitors'
import { rankingService } from '@crawlfoundry/core/rankings'
import type { ImportKeywords } from '@crawlfoundry/contracts/keywords'
import { setup } from '../setup.ts'

const day = 86400000
const today = Math.floor(Date.now() / day)
const iso = (n: number) => new Date(n * day).toISOString().slice(0, 10)
const at = (n: number, hour = 6) => n * day + hour * 3600000
const body = {
  entries: [
    { phrase: 'Rosen schneiden', topic: 'Pflege' },
    { phrase: 'Rasen düngen', topic: null },
    { phrase: 'Hecke pflanzen', topic: null },
  ],
  tracked: true,
  maximumCents: 0,
  source: 'manual',
  list: 'Kern',
  market: 'DE',
  language: 'de',
  engine: 'google',
  device: 'desktop',
  location: null,
} satisfies ImportKeywords
// A full result list to `depth` with the own page at `own` (organic), rivals
// elsewhere and an ad on top when there is room.
function serp(own: number | null, depth = 100, page = 'https://garten.example/rosen') {
  const ad = depth < 100 ? 1 : 0
  const results = []
  if (ad) results.push({ absolute: 1, organic: null, url: 'https://ads.example/a', title: null })
  for (let organic = 1; organic <= depth; organic++)
    results.push({
      absolute: organic + ad,
      organic,
      url: organic === own ? page : `https://www.rival${organic}.example/${organic}`,
      title: null,
    })
  return { depth, results, features: { ai: 'other', snippet: 'absent', local: 'unknown' } } as const
}
const code = async (run: () => Promise<unknown>) => {
  try {
    await run()
    return 'ok'
  } catch (error) {
    return (error as { code?: string }).code ?? String(error)
  }
}

await test('rankings read model', async (suite) => {
  await using t = await setup()
  const { a, b, c, owner, editor, reader, other } = t.fixture
  const service = rankingService(t.app)
  const [rosen, rasen, hecke] = (await importKeywords(t.app, owner, a, body)).ids
  assert.ok(rosen && rasen && hecke)
  await importKeywords(t.app, owner, b, body)
  const read = (id: string, n: number, own: number | null, depth = 100, page?: string) =>
    addReading(t.app, owner, a, {
      id: id as never,
      reading: {
        kind: 'serp',
        source: 'manual',
        costCents: 0,
        observedAt: at(n),
        value: serp(own, depth, page),
      },
    })
  // Rosen climbs 8 → 3, Rasen falls out of a full check, Hecke is new.
  await read(rosen, today - 20, 8)
  await read(rosen, today - 10, 5)
  await read(rosen, today - 1, 3, 100, 'https://garten.example/rosen-schnitt')
  await read(rasen, today - 20, 4)
  await read(rasen, today - 1, null)
  await read(hecke, today - 20, null)
  await read(hecke, today - 1, 9)
  const period = { from: iso(today - 13), to: iso(today) }

  await suite.test('summary compares the latest measurements of both periods', async () => {
    const summary = await service.summary(owner, a, { period, filter: {} })
    assert.equal(summary.keywords, 3)
    assert.equal(summary.current.measured, 3)
    assert.equal(summary.current.ranked, 2)
    assert.equal(summary.current.notFound, 1)
    assert.equal(summary.current.top3, 1)
    assert.equal(summary.current.top10, 2)
    assert.equal(summary.current.averagePosition, 6)
    assert.equal(summary.previous.measured, 3)
    assert.equal(summary.previous.ranked, 2)
    assert.equal(summary.comparable, 3)
    assert.deepEqual(
      { up: summary.sinceLast.up, lost: summary.sinceLast.lost, new: summary.sinceLast.new },
      { up: 1, lost: 1, new: 1 },
    )
    const expected = Math.round(((1100 + 270) / (3 * 2760)) * 10000) / 100
    assert.equal(summary.current.visibility, expected)
    const filtered = await service.summary(owner, a, { period, filter: { topic: 'Pflege' } })
    assert.equal(filtered.keywords, 1)
    assert.equal(filtered.current.ranked, 1)
  })

  await suite.test('day sums match the points and the full rebuild', async () => {
    const before = (
      await t.admin.query(
        'SELECT * FROM data.rank_day ORDER BY workspace_id,day,profile,shadow,device,market,language,location,topic',
      )
    ).rows
    await t.admin.query('SELECT data.rank_day_rebuild(NULL)')
    const after = (
      await t.admin.query(
        'SELECT * FROM data.rank_day ORDER BY workspace_id,day,profile,shadow,device,market,language,location,topic',
      )
    ).rows
    assert.deepEqual(after, before)
    const timeline = await service.timeline(owner, a, { period, filter: {} })
    assert.equal(timeline.source, 'daySums')
    // Every day shows the newest measurement of each keyword up to that day,
    // including the measurements from before the period.
    assert.equal(timeline.points.length, 14)
    const clipped = { from: iso(today - 11), to: iso(today - 2) }
    const middle = await service.timeline(owner, a, { period: clipped, filter: {} })
    assert.deepEqual(middle.points, timeline.points.slice(2, -2))
    const measured = await service.timeline(owner, a, { period: clipped, filter: {}, measured: true })
    assert.deepEqual(
      measured.points.map((p) => p.day),
      [iso(today - 10)],
    )
    assert.deepEqual(timeline.points[0], {
      ...timeline.points[0],
      day: iso(today - 13),
      measured: 3,
      ranked: 2,
    })
    assert.equal(timeline.points.find((p) => p.day === iso(today - 10))?.averagePosition, 4.5)
    assert.deepEqual(timeline.points.at(-1), {
      ...timeline.points.at(-1),
      day: iso(today),
      measured: 3,
      ranked: 2,
      notFound: 1,
    })
    const points = await service.timeline(owner, a, { period, filter: { list: 'Kern' } })
    assert.equal(points.source, 'points')
    assert.deepEqual(
      points.points.map((p) => p.measured),
      timeline.points.map((p) => p.measured),
    )
  })

  await suite.test('table pages, sorts, filters and explains every row', async () => {
    const table = await service.table(owner, a, { period, filter: {}, sort: 'position' })
    assert.equal(table.total, 3)
    assert.deepEqual(
      table.items.map((r) => [r.phrase, r.position, r.status, r.change]),
      [
        ['Rosen schneiden', 3, 'up', 2],
        ['Hecke pflanzen', 9, 'new', null],
        ['Rasen düngen', null, 'lost', null],
      ],
    )
    const top = table.items[0]!
    assert.equal(top.url, 'https://garten.example/rosen-schnitt')
    assert.deepEqual(top.features, { ai: 'other', snippet: 'absent', local: 'unknown' })
    assert.equal(top.sparkline.length, 2)
    const page = await service.table(owner, a, {
      period,
      filter: {},
      sort: 'phrase',
      page: 2,
      pageSize: 2,
    })
    assert.equal(page.total, 3)
    assert.deepEqual(
      page.items.map((r) => r.phrase),
      ['Rosen schneiden'],
    )
    const past = await service.table(owner, a, { period, filter: {}, page: 5, pageSize: 2 })
    assert.equal(past.total, 3)
    assert.equal(past.items.length, 0)
    const lost = await service.table(owner, a, { period, filter: {}, status: 'lost' })
    assert.deepEqual(
      lost.items.map((r) => r.phrase),
      ['Rasen düngen'],
    )
    const band = await service.table(owner, a, { period, filter: {}, band: 'top3' })
    assert.equal(band.total, 1)
    const movers = await service.movers(owner, a, { period, filter: {} })
    assert.equal(movers.lists.previous.up?.[0]?.phrase, 'Rosen schneiden')
    assert.equal(movers.lists.previous.lost?.[0]?.phrase, 'Rasen düngen')
    // Against the state when the period began: Rosen 8 → 3, Rasen 4 → lost, Hecke new.
    assert.deepEqual(
      [movers.sinceStart.up, movers.sinceStart.lost, movers.sinceStart.new, movers.sinceStart.first],
      [1, 1, 1, 0],
    )
    const csv = await service.exportCsv(owner, a, { period, filter: {}, sort: 'phrase' })
    assert.equal(csv.text.split('\r\n').length, 5)
    assert.match(csv.text, /^keyword,market,/)
  })

  await suite.test('history shows competitors and the change of the ranking page', async () => {
    const history = await service.history(owner, a, rosen, {
      period: { from: iso(today - 30), to: iso(today) },
    })
    assert.deepEqual(
      history.points.map((p) => p.position),
      [8, 5, 3],
    )
    assert.equal(history.urlChanges.length, 1)
    assert.equal(history.urlChanges[0]?.to, 'https://garten.example/rosen-schnitt')
    assert.equal(history.urls.length, 2)
    assert.equal(history.competitors.length, 5)
    assert.ok(history.competitors.every((x) => !x.fixed && x.host !== 'garten.example'))
    await assert.rejects(
      service.history(owner, a, '00000000-0000-4000-8000-000000000000' as never, { period }),
      { code: 'not_found' },
    )
  })

  await suite.test('competitors come from stored results and the fixed list', async () => {
    const added = await service.addCompetitor(owner, a, { domain: 'www.Rival2.example', label: 'Zwei' })
    assert.deepEqual(
      added.items.map((x) => [x.host, x.label]),
      [['rival2.example', 'Zwei']],
    )
    // Host sums follow within a minute through the worker maintenance.
    const pending = await service.competitorTimeline(owner, a, { period, filter: {} })
    assert.ok(pending.pendingDays > 0)
    const waiting = await service.competitors(owner, a, { period, filter: {} })
    assert.equal(waiting.pendingDays, pending.pendingDays)
    await t.admin.query('SELECT data.rank_maintain()')
    const overview = await service.competitors(owner, a, { period, filter: {} })
    // The exact path over the results agrees for the latest measurements.
    const exact = await service.competitors(owner, a, { period, filter: { list: 'Kern' } })
    assert.deepEqual(
      [exact.sample, exact.own.keywords, exact.items.find((x) => x.fixed)?.keywords],
      [3, 2, 3],
    )
    assert.equal(overview.sample, 3)
    assert.equal(overview.pendingDays, 0)
    assert.equal(overview.own.keywords, 2)
    const fixed = overview.items.find((x) => x.fixed)
    assert.equal(fixed?.host, 'rival2.example')
    assert.equal(fixed?.keywords, 3)
    const analysis = competitorAnalysisService(t.app)
    const short = await analysis.analysis(owner, a, { period })
    assert.equal(short.compared, 1)
    const longer = await analysis.analysis(owner, a, { period: { ...period, from: iso(today - 20) } })
    assert.equal(longer.compared, 3)
    assert.equal(longer.hosts.find((h) => h.own)?.entered, 1)
    assert.equal(longer.hosts.find((h) => h.own)?.left, 1)
    assert.ok(!overview.items.some((x) => x.host === 'garten.example'))
    assert.equal(
      await code(() => service.addCompetitor(owner, a, { domain: 'garten.example' })),
      'invalid_request',
    )
    for (let i = 0; i < 9; i++) await service.addCompetitor(owner, a, { domain: `extra${i}.example` })
    assert.equal(
      await code(() => service.addCompetitor(owner, a, { domain: 'eleven.example' })),
      'limit_reached',
    )
    // Relabeling an existing host works at the limit.
    assert.equal(
      await code(() => service.addCompetitor(owner, a, { domain: 'rival2.example', label: 'Neu' })),
      'ok',
    )
    const removed = await service.removeCompetitor(owner, a, { domain: 'extra0.example' })
    assert.equal(removed.items.length, 9)
    assert.equal(
      await code(() => service.removeCompetitor(owner, a, { domain: 'extra0.example' })),
      'not_found',
    )
  })

  await suite.test('tenant, website and role boundaries', async () => {
    // The reader of website a reads, but never changes competitors.
    assert.equal((await service.summary(reader, a, { period, filter: {} })).keywords, 3)
    assert.equal((await service.fixedCompetitors(reader, a)).canManage, false)
    assert.equal(
      await code(() => service.addCompetitor(reader, a, { domain: 'x.example' })),
      'forbidden',
    )
    assert.equal(
      await code(() => service.removeCompetitor(reader, a, { domain: 'rival2.example' })),
      'forbidden',
    )
    // Website b has keywords but no measurements, and no competitors of a.
    const summaryB = await service.summary(owner, b, { period, filter: {} })
    assert.equal(summaryB.keywords, 3)
    assert.equal(summaryB.current.measured, 0)
    assert.equal((await service.fixedCompetitors(owner, b)).items.length, 0)
    assert.equal(await code(() => service.history(owner, b, rosen, { period })), 'not_found')
    // The reader has no grant on b, the foreign owner none on a.
    assert.notEqual(await code(() => service.summary(reader, b, { period, filter: {} })), 'ok')
    assert.notEqual(await code(() => service.summary(other, a, { period, filter: {} })), 'ok')
    assert.notEqual(await code(() => service.table(other, a, { period, filter: {} })), 'ok')
    assert.notEqual(await code(() => service.addCompetitor(other, a, { domain: 'x.example' })), 'ok')
    assert.notEqual(await code(() => service.summary(owner, c, { period, filter: {} })), 'ok')
    assert.equal((await service.fixedCompetitors(editor, a)).canManage, true)
    // Direct reads of the tables stay inside the bound website.
    const foreign = await service.summary(other, c, { period, filter: {} })
    assert.equal(foreign.current.measured, 0)
  })

  await suite.test('provider points need the active data profile', async () => {
    const profile = 'f'.repeat(64)
    await t.admin.query(
      `INSERT INTO data.rank_point(workspace_id,keyword_id,day,profile,observed_at,source,device,market,language,
        location,depth,"position",absolute,url,results)
       VALUES ($1,$2,$3,$4,$5,'provider','desktop','DE','de','',100,1,1,'https://garten.example/',0)`,
      [a, hecke, today, profile, at(today)],
    )
    const summary = await service.summary(owner, a, { period, filter: {} })
    assert.equal(summary.current.groups.pos1, 0)
    const table = await service.table(owner, a, { period, filter: {}, status: 'new' })
    assert.equal(table.items[0]?.position, 9)
    // The state keeps the difference a supplier profile makes in its own rows,
    // equal to a full rebuild.
    const stored =
      'SELECT * FROM data.rank_step ORDER BY workspace_id,profile,device,market,language,location,topic,day'
    const kept = (await t.admin.query(stored)).rows
    assert.ok(kept.some((r: { profile: string }) => r.profile === profile))
    await t.admin.query('SELECT data.rank_step_rebuild(NULL)')
    assert.deepEqual((await t.admin.query(stored)).rows, kept)
    await t.admin.query('DELETE FROM data.rank_point WHERE profile=$1', [profile])
    assert.equal(
      (await t.admin.query('SELECT FROM data.rank_step WHERE profile=$1', [profile])).rowCount,
      0,
    )
  })

  await suite.test('rewrites, the archive and the backfill keep the read model', async () => {
    // A rewritten reading replaces its point and results.
    await t.admin.query(
      `UPDATE data.keyword_reading SET "position"=2,absolute=3,value=jsonb_set(value,'{depth}','50')
       WHERE keyword_id=$1 AND observed_at=$2`,
      [rosen, at(today - 1)],
    )
    const point = await t.admin.query<{ position: number; depth: number }>(
      'SELECT "position",depth FROM data.rank_point WHERE keyword_id=$1 AND day=$2',
      [rosen, today - 1],
    )
    assert.deepEqual(point.rows, [{ position: 2, depth: 100 }])
    const snapshot = async () =>
      (
        await t.admin.query<{ points: number; hits: number; measured: number }>(
          `SELECT (SELECT count(*) FROM data.rank_point)::int AS points,(SELECT count(*) FROM data.rank_hit)::int AS hits,
            (SELECT coalesce(sum(measured),0) FROM data.rank_day)::int AS measured`,
        )
      ).rows[0]
    const kept = await snapshot()
    // The backfill is idempotent.
    await t.admin.query('SELECT data.rank_backfill()')
    assert.deepEqual(await snapshot(), kept)
    const archivedHits = await t.admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM data.rank_hit WHERE keyword_id=$1 AND day=$2',
      [rosen, today - 20],
    )
    // Archived readings leave their points in place.
    await t.admin.query(
      `INSERT INTO data.keyword_position(workspace_id,keyword_id,observed_at,source,profile,depth,"position",absolute,landing,archived_at)
       SELECT workspace_id,keyword_id,observed_at,source,profile,depth,"position",absolute,landing,$3
       FROM data.keyword_reading WHERE keyword_id=$1 AND kind='serp' AND observed_at<$2`,
      [rosen, at(today - 15), Date.now()],
    )
    await t.admin.query(
      `DELETE FROM data.keyword_reading WHERE keyword_id=$1 AND kind='serp' AND observed_at<$2`,
      [rosen, at(today - 15)],
    )
    assert.deepEqual(await snapshot(), kept)
    await t.admin.query('TRUNCATE data.rank_point CASCADE')
    await t.admin.query('DELETE FROM data.rank_day')
    await t.admin.query('SELECT data.rank_backfill()')
    const rebuilt = await snapshot()
    assert.equal(rebuilt?.points, kept?.points)
    assert.equal(rebuilt?.measured, kept?.measured)
    // The archived day has no result list any more.
    assert.equal(rebuilt?.hits, (kept?.hits ?? 0) - (archivedHits.rows[0]?.n ?? 0))
    // Deleting a keyword removes its points and day sums.
    await t.admin.query('DELETE FROM data.keyword WHERE id=$1', [hecke])
    await t.admin.query('SELECT data.rank_day_rebuild(NULL)')
    const sums = await snapshot()
    assert.equal(sums?.points, (kept?.points ?? 0) - 2)
  })
})

await test('list membership and duel totals include the last keyword outside the drawing limits', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const rival = 'rosenhof.example'
  const pool = competitorAnalysisService(t.app)
  await competitorPoolService(t.app).change(owner, a, {
    domain: rival,
    state: 'confirmed',
    source: 'analysis',
  })
  await t.admin.query(
    `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
     SELECT $1,gen_random_uuid(),'rose '||n,'rose '||n,'DE','de','desktop','google','','manual',true,ARRAY['Garten'],$2,$2
     FROM generate_series(1,5001) n`,
    [a, at(today)],
  )
  await t.admin.query(
    `INSERT INTO data.rank_point(workspace_id,keyword_id,day,profile,observed_at,source,device,market,language,
       location,depth,"position",absolute,url,results)
     SELECT workspace_id,id,$2,'',$3,'manual','desktop','DE','de','',100,1,1,'https://garten.example/',1
     FROM data.keyword WHERE workspace_id=$1 AND phrase LIKE 'rose %'`,
    [a, today, at(today)],
  )
  const period = { from: iso(today), to: iso(today) }
  const analysis = await pool.analysis(owner, a, { period })
  assert.equal(analysis.compared, 0)
  assert.equal(analysis.lists.find((l) => l.topic === 'Garten')?.keywords, 5001)
  const duel = await pool.duel(owner, a, { period, a: 'garten.example', b: rival })
  assert.equal(duel.points.length, 2000)
  assert.deepEqual([duel.total, duel.winsA, duel.winsB, duel.shared], [5001, 5001, 0, 0])
})
