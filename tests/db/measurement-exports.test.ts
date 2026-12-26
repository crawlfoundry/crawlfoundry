// Rankings, local rankings and AI answers as files: the rows of the page, nothing of another website,
// empty instead of zero, and no purchased result that may not leave.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import type { KeywordId } from '@crawlfoundry/contracts/keywords'
import {
  addReading,
  changeQuestions,
  exportService,
  exportSources,
  importKeywords,
  policy,
  readAnswerResults,
  readLocalMeasurement,
  storeDocument,
} from '@crawlfoundry/core'
import { competitorAnalysisService, competitorPoolService } from '@crawlfoundry/core/competitors'
import { rankingService } from '@crawlfoundry/core/rankings'
import { openDatabase, type Database, type Principal } from '@crawlfoundry/database'
import { areaFixture } from '../area-fixture.ts'
import { mapsFixture } from '../maps-fixture.ts'
import { storeMaps } from '../maps-store.ts'
import { setup } from '../setup.ts'
import { at, iso, keywords, page, partialTrackingOrder, today } from './rankings-fixture.ts'
import { visibilityRows } from './visibility-rows.ts'

type Row = Record<string, string | number | null>
const code = (code: string) => ({ code })
function files(db: Database) {
  const service = exportService(db, exportSources(db))
  return async (
    actor: Principal,
    site: WorkspaceId,
    kind: string,
    filter: Record<string, unknown> = {},
  ) => {
    const made = await service.create(actor, site, { kind, format: 'json', filter })
    const chunks: Uint8Array[] = []
    for await (const chunk of (await service.open(actor, site, made.id)).body) chunks.push(chunk)
    const rows = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Row[]
    assert.equal(rows.length, made.rows)
    return rows
  }
}

await test('measurements as files', async (suite) => {
  await using t = await setup()
  const { a, b, org, customerA, owner, other } = t.fixture
  const file = files(t.app)
  const readings = async () => {
    const entries = ['Rosen schneiden', 'Hecke pflanzen', 'Teich anlegen'].map((phrase) => ({
      phrase,
      topic: 'Garten',
    }))
    return (await importKeywords(t.app, owner, a, keywords(entries))).ids
  }
  const [rosen, hecke] = (await readings()) as [KeywordId, KeywordId]
  for (const [id, day, place] of [
    [rosen, 8, 9],
    [rosen, 1, 4],
    [hecke, 1, null],
  ] as const)
    await addReading(t.app, owner, a, {
      id,
      reading: {
        kind: 'serp',
        source: 'manual',
        costCents: 0,
        observedAt: at(today - day),
        value: {
          depth: 10,
          results: Array.from({ length: 10 }, (_, i) => ({
            absolute: i + 1,
            organic: i + 1,
            title: 'Titel ' + i,
            url: i + 1 === place ? page('rosen') : `https://rival${i}.example/`,
          })),
        },
      },
    })
  const period = { from: iso(today - 30), to: iso(today) }
  const base = { period, filter: {} }

  await suite.test('the keyword table shows what the page shows', async () => {
    const rows = await file(owner, a, 'rankings.keywords', base)
    const shown = await rankingService(t.app).table(owner, a, { ...base, page: 1 })
    const pick = (row: Row) => [row.keyword, row.position, row.previous_position, row.checked_to]
    assert.deepEqual(
      rows.map(pick),
      shown.items.map((row) => [row.phrase, row.position, row.baseline?.position ?? null, row.depth]),
    )
    const found = (phrase: string) => rows.find((row) => row.keyword === phrase)!
    assert.deepEqual(pick(found('Rosen schneiden')), ['Rosen schneiden', 4, 9, 10])
    // Not found within ten results is not the same as never measured.
    assert.deepEqual(pick(found('Hecke pflanzen')), ['Hecke pflanzen', null, null, 10])
    assert.deepEqual(pick(found('Teich anlegen')), ['Teich anlegen', null, null, null])
    assert.equal(found('Teich anlegen').measured_at, null)
  })

  await suite.test('courses, groups and competitors', async () => {
    const course = await file(owner, a, 'rankings.history', base)
    assert.deepEqual(
      course.map((row) => [row.keyword, row.day, row.position]).sort(),
      [
        ['Hecke pflanzen', iso(today - 1), null],
        ['Rosen schneiden', iso(today - 1), 4],
        ['Rosen schneiden', iso(today - 8), 9],
      ].sort(),
    )
    const [group] = await file(owner, a, 'rankings.groups', { ...base, by: 'topic' })
    assert.deepEqual([group?.name, group?.keywords, group?.top_10, group?.beyond], ['Garten', 2, 1, 1])
    // The sums per day follow in the background, and no file goes out without them.
    const early = file(owner, a, 'rankings.competitors', base)
    await assert.rejects(early, code('unavailable'))
    await t.admin.query('SELECT data.rank_maintain()')
    const rivals = await file(owner, a, 'rankings.competitors', base)
    const { own, items } = await rankingService(t.app).competitors(owner, a, base)
    assert.deepEqual(
      rivals.map((row) => [row.domain, row.keywords, row.shared, row.average_position]),
      [
        [own.host, own.keywords, null, own.averagePosition],
        ...items.map((row) => [row.host, row.keywords, row.shared, row.averagePosition]),
      ],
    )
    const days = await file(owner, a, 'rankings.competitor_history', base)
    assert.ok(days.length > 0 && days.every((row) => row.day !== null))
  })

  await suite.test('topics, places and a duel with the competitors of the pool', async () => {
    const pool = competitorPoolService(t.app)
    for (const domain of ['rival1.example', 'rival2.example'])
      await pool.change(owner, a, { domain, state: 'confirmed' })
    const analysis = competitorAnalysisService(t.app)
    const { hosts, topics } = await analysis.analysis(owner, a, base)
    assert.deepEqual(await file(owner, a, 'competitors.topics', { ...base, groupBy: 'topics' }), [
      {
        ...{ name: 'Garten', keywords: 2, gap_volume: topics[0]?.gapVolume },
        ...Object.fromEntries(hosts.map(({ host }, i) => ['top10_' + host, topics[0]?.top10[i]])),
      },
    ])
    assert.equal(hosts.length, 3)
    const grid = await rankingService(t.app).competitorHeatmap(owner, a, base)
    const places = await file(owner, a, 'competitors.keywords', { ...base, sort: 'phrase' })
    const found = (phrase: string) => places.find((row) => row.keyword === phrase)
    assert.deepEqual(places.map((row) => row.keyword).sort(), grid.rows.map((row) => row.phrase).sort())
    assert.deepEqual(found('Rosen schneiden'), {
      ...{ keyword: 'Rosen schneiden', volume: null, relation: 'behind', gap: 2, position: 4 },
      ...{ 'position_rival1.example': 2, 'position_rival2.example': 3 },
    })
    assert.equal(found('Teich anlegen')?.['position_rival1.example'], null)
    const sides = { a: 'garten.example', b: 'rival1.example' }
    const duel = await analysis.duel(owner, a, { ...base, ...sides })
    assert.deepEqual(
      await file(owner, a, 'competitors.duel', { ...base, ...sides }),
      duel.points.map((row) => ({
        ...{ keyword: row.phrase, volume: row.volume },
        ...{ 'position_garten.example': row.a, 'position_rival1.example': row.b },
      })),
    )
    assert.equal(duel.points.length, 2)
    const stranger = file(owner, a, 'competitors.duel', { ...base, ...sides, b: 'fremd.example' })
    await assert.rejects(stranger, code('not_found'))
  })

  const rows = visibilityRows(t)
  const time = Date.now() - 60_000
  const asked = await rows.question(a, 'Wer bietet Hochbeete an?')
  await changeQuestions(t.app, owner, a, { action: 'topic', prompts: [asked], topic: 'Beete' })
  await rows.answer(a, asked, 'openai', time, {
    response: 'GartenHaus.',
    citations: ['https://garten.example/a', 'https://lexikon.example/c'],
  })
  await rows.answer(a, asked, 'google_ai_overview', time, { response: 'Niemand.' })
  await rows.count()
  // Answers count in the days of the organization, which may be ahead of UTC.
  const recent = { days: 30 }

  await suite.test('answers, their sources and the table of questions', async () => {
    const answers = await file(owner, a, 'ai_visibility.answers')
    assert.deepEqual(
      answers.map((row) => [row.question, row.mentioned, row.answer]).sort(),
      [
        ['Wer bietet Hochbeete an?', 'no', 'Niemand.'],
        ['Wer bietet Hochbeete an?', 'yes', 'GartenHaus.'],
      ].sort(),
    )
    const cited = await file(owner, a, 'ai_visibility.citations', { period: recent, origin: 'api' })
    assert.deepEqual(
      cited.map((row) => [row.item, row.owner, row.share_percent]),
      [
        ['garten.example/a', 'own', 100],
        ['lexikon.example/c', 'other', 100],
      ],
    )
    const table = await file(owner, a, 'ai_visibility.results', { period: recent })
    const { cells } = await readAnswerResults(t.app, owner, a, { period: recent })
    assert.deepEqual(
      table.map((row) => [row.provider, row.mentioned === 'yes', row.cited_links]).sort(),
      cells.map((cell) => [cell.provider, cell.mentioned, cell.citations]).sort(),
    )
    assert.deepEqual(new Set(table.map((row) => row.topic)), new Set(['Beete']))
  })

  const grid = async (
    day: string,
    change: (points: ReturnType<typeof areaFixture>) => void = () => {},
  ) => {
    const body = areaFixture(Date.parse(day + 'T18:00:00Z'))
    change(body)
    const id = DocumentId.parse(randomUUID())
    await storeDocument(t.app, owner, a, { id, title: 'Mitte', version: null, maximumCents: 0, body })
    return id
  }
  const earlier = await grid('2025-11-02')
  // One point fails, so it has neither a position nor checked results.
  const current = await grid('2025-11-20', (body) => {
    body.points[2]!.urls = null
  })
  await storeMaps(t.urls, a, [mapsFixture(Date.parse('2025-11-20T18:00:00Z'))])

  await suite.test('local points, results, two dates, the course and the others', async () => {
    const read = await readLocalMeasurement(t.app, owner, a, { id: current })
    const points = await file(owner, a, 'local.points', { ids: [earlier, current] })
    assert.deepEqual(
      points.slice(-read.points.length).map((row) => [row.position, row.checked, row.url]),
      read.points.map((point) => [point.rank, point.checked, point.url]),
    )
    assert.deepEqual([points.length, points.at(-read.points.length + 2)?.position], [20, null])
    const results = await file(owner, a, 'local.results', { ids: [current] })
    assert.ok(results.every((row) => typeof row.result_position === 'number' && row.point !== 3))
    const change = await file(owner, a, 'local.comparison', { id: current })
    assert.deepEqual([change.length, change[2]?.status, change[2]?.change], [10, 'gap', null])
    const course = await file(owner, a, 'local.history', { from: '2025-11-01', to: '2025-11-30' })
    assert.deepEqual(new Set(course.map((row) => row.surface)), new Set(['organic', 'maps']))
    assert.equal(course.length, 3)
    const rivals = await file(owner, a, 'local.competitors', { ids: [current] })
    assert.deepEqual(
      rivals.map((row) => row.own),
      ['yes', ...rivals.slice(1).map(() => 'no')],
    )
    const missing = file(owner, a, 'local.points', { ids: [randomUUID()] })
    await assert.rejects(missing, code('not_found'))
  })

  await suite.test('another website and another organization get nothing of it', async () => {
    assert.deepEqual(await file(owner, b, 'rankings.keywords', base), [])
    assert.deepEqual(await file(owner, b, 'ai_visibility.answers'), [])
    await assert.rejects(file(owner, b, 'local.points', { ids: [current] }), code('not_found'))
    for (const [kind, filter] of [
      ['rankings.keywords', base],
      ['competitors.keywords', base],
      ['competitors.topics', { ...base, groupBy: 'topics' }],
      ['ai_visibility.results', { period: recent }],
      ['local.points', { ids: [current] }],
    ] as const)
      await assert.rejects(file(other, a, kind, filter), code('not_found'))
  })

  // The last case, because the first connection belongs to the mode from before.
  await suite.test('with Connect purchased results stay', async () => {
    await t.admin.query('ALTER TABLE app.installation DISABLE TRIGGER service_mode_fixed')
    try {
      await t.admin.query("UPDATE app.installation SET service_mode='connect-local'")
    } finally {
      await t.admin.query('ALTER TABLE app.installation ENABLE TRIGGER service_mode_fixed')
    }
    await using resources = new AsyncDisposableStack()
    const url = t.urls.app
    const mode = { role: 'app' as const, epoch: t.epoch, policy, serviceMode: 'connect-local' as const }
    const app = await openDatabase({ url, ...mode })
    resources.defer(() => app.close())
    const held = files(app)
    await t.admin.query(
      `INSERT INTO jobs.area_run(schedule_id,workspace_id,organization_id,customer_id,epoch,approval_hash,slot_at,
         accepted_at,maximum_cents,state,next_check,documents)
       VALUES(gen_random_uuid(),$1,$2,$3,$4,repeat('a',64),1,1,0,'ready',0,ARRAY[$5::uuid])`,
      [a, org, customerA, t.epoch, current],
    )
    const { order } = await partialTrackingOrder(t, [rosen], at(today - 2))
    await t.admin.query(
      "UPDATE data.keyword_reading SET source='provider',order_id=$2 WHERE keyword_id=$1",
      [rosen, order],
    )
    const refused = code('forbidden')
    await assert.rejects(held(owner, a, 'local.points', { ids: [earlier, current] }), refused)
    await assert.rejects(held(owner, a, 'local.comparison', { id: current }), refused)
    await assert.rejects(
      held(owner, a, 'local.history', { from: '2025-11-01', to: '2025-11-30' }),
      refused,
    )
    await assert.rejects(held(owner, a, 'ai_visibility.results', { period: recent }), refused)
    await assert.rejects(held(owner, a, 'ai_visibility.answers'), refused)
    for (const kind of ['keywords', 'history', 'competitors'])
      await assert.rejects(held(owner, a, 'rankings.' + kind, base), refused)
    for (const [kind, filter] of [
      ['topics', { ...base, groupBy: 'topics' }],
      ['keywords', base],
      ['duel', { ...base, a: 'garten.example', b: 'rival1.example' }],
    ] as const)
      await assert.rejects(held(owner, a, 'competitors.' + kind, filter), refused)
    // What was imported or asked at a provider that allows it is still a file.
    assert.equal((await held(owner, a, 'local.points', { ids: [earlier] })).length, 10)
    assert.equal((await held(owner, a, 'ai_visibility.answers', { source: 'openai' })).length, 1)
  })
})
