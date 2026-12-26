// The server reads the figures of a report once for the create dialog, a preview, the saved
// report and scheduled editions. All of them have to agree for the same days.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { DocumentId, Report } from '@crawlfoundry/contracts/documents'
import type { ImportKeywords } from '@crawlfoundry/contracts/keywords'
import { addReading, importKeywords, readDocument, reports, sharedReports } from '@crawlfoundry/core'
import { rankingService } from '@crawlfoundry/core/rankings'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { listScopes } from '@crawlfoundry/database'
import { setup } from '../setup.ts'

const day = 86400000
const iso = (time: number) => new Date(time).toISOString().slice(0, 10)
const fails = (code: string) => (error: unknown) => (error as { code?: string }).code === code
const list = {
  entries: ['rosen', 'rasen', 'hecke'].map((phrase) => ({ phrase, topic: null })),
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

await test('dialog, preview, saved report and edition show the same figures', async (suite) => {
  await using t = await setup()
  const { a, b, owner, other } = t.fixture
  const worker = await t.worker()
  try {
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const manager = { ...owner, expectedAccess: scope.stamp }
    const today = Date.parse(iso(Date.now()))
    const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * day
    const period = { from: iso(monday - 7 * day), to: iso(monday - day) }
    const [rosen, rasen, hecke] = (await importKeywords(t.app, owner, a, list)).ids
    assert.ok(rosen && rasen && hecke)
    const measure = (id: typeof rosen, at: number, own: number | null) =>
      addReading(t.app, owner, a, {
        id,
        reading: {
          kind: 'serp',
          source: 'manual',
          costCents: 0,
          observedAt: at + 6 * 3600000,
          value: {
            depth: 100,
            results: Array.from({ length: 100 }, (_, i) => ({
              absolute: i + 1,
              organic: i + 1,
              url: i + 1 === own ? 'https://garten.example/' + id : `https://r${i}.example/`,
              title: null,
            })),
            features: { ai: 'other', snippet: 'absent', local: 'unknown' },
          },
        },
      })
    const before = monday - 20 * day
    const inside = monday - 3 * day
    await measure(rosen, before, 9)
    await measure(rosen, inside, 4)
    await measure(rasen, before, 3)
    await measure(rasen, inside, 14)
    await measure(hecke, before, null)
    await measure(hecke, inside, 7)
    const days = Array.from({ length: 60 }, (_, i) => iso(today - (60 - i) * day))
    const row = (date: string) => ({ date, clicks: 5, impressions: 100, position: 4 })
    const series = (part: string[]) => ({
      period: { from: part[0], to: part.at(-1) },
      values: { clicks: 5 * part.length, impressions: 100 * part.length, position: 4 },
      days: part.map(row),
    })
    await t.admin.query(
      `INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,id,epoch,
         provider,target,label,sealed,fingerprint,created_at,fetched_at,snapshot)
       SELECT id,organization_id,customer_id,'googleSearch',$2,$3,'gsc','sc-domain:'||domain,'Search',
         repeat('x',48),repeat('a',64),1,$4,$5 FROM app.workspace WHERE id=$1`,
      [
        a,
        randomUUID(),
        t.epoch,
        Date.now(),
        {
          kind: 'search',
          current: series(days.slice(30)),
          previous: series(days.slice(0, 30)),
          groups: {
            page: [{ name: '/', clicks: 150, impressions: 3000, position: 4, previous: null }],
          },
          partial: false,
        },
      ],
    )
    const request = { period, settings: { language: 'de' as const, layout: 'cards' as const } }

    await suite.test('the reader answers with the ranking figures of the rankings pages', async () => {
      const { readings } = await reports.snapshot(t.app, manager, a, { period })
      assert.deepEqual(
        [readings.keywords?.tracked, readings.keywords?.withSerp, readings.keywords?.unconfirmed],
        [3, 3, 0],
      )
      assert.ok(readings.ranks)
      assert.deepEqual(readings.ranks.moved, {
        ...{ up: 1, down: 1, since: 'start' },
        rows: [
          { phrase: 'rasen', before: 3, now: 14, depth: 100 },
          { phrase: 'rosen', before: 9, now: 4, depth: 100 },
        ],
      })
      assert.deepEqual(
        readings.ranks?.near.rows.map((r) => [r.phrase, r.position]),
        [['rasen', 14]],
      )
      const movers = await rankingService(t.app).movers(owner, a, {
        period,
        filter: {},
      })
      // One calculation: the report moves what the rankings call winners and losers.
      assert.deepEqual(
        [readings.ranks.moved.up, readings.ranks.moved.down, readings.ranks.fresh.total],
        [movers.sinceStart.up, movers.sinceStart.down, movers.sinceStart.new],
      )
      assert.deepEqual(
        readings.ranks?.fresh.rows.map((r) => [r.phrase, r.position]),
        [['hecke', 7]],
      )
      assert.equal(readings.ranks?.serp.analyzed, 0)
      assert.equal(readings.ranks?.timeline.at(-1)?.groups.pos4_10, 2)
    })

    await suite.test('a missing chapter names what brings its data', async () => {
      const preview = await reports.preview(t.app, manager, a, request)
      const missing = new Map(preview.missing.map((m) => [m.chapter, m.next?.code]))
      assert.equal(missing.get('visitors'), 'connect_visitors')
      assert.equal(missing.get('ai'), 'measure_visibility')
      assert.equal(missing.has('search'), false)
      // Measured without such a case. New data would not help, so no step pretends it.
      const [pages] = preview.missing.filter(({ chapter }) => chapter === 'cannibal')
      assert.deepEqual([pages?.reason, pages?.next], ['nothing_found', null])
      const options = await reports.options(t.app, manager, a, { period })
      const sources = new Map(options.sources.map((s) => [s.source, s]))
      assert.equal(sources.get('googleSearch')?.next, null)
      assert.equal(sources.get('rankings')?.measured, iso(inside))
      assert.equal(sources.get('visitors')?.next?.code, 'connect_visitors')
      const [first] = sources.get('visitors')?.missing ?? []
      assert.deepEqual(first, { chapter: 'visitors', reason: 'not_connected' })
    })

    await suite.test('a saved report and its scheduled edition match the preview', async () => {
      const id = DocumentId.parse(randomUUID())
      const texts = [{ chapter: 'search' as const, text: 'Die Klicks stimmen.' }]
      const saved = await reports.create(t.app, manager, a, { ...request, id, draft: false, texts })
      const { body: stored } = await readDocument(t.app, manager, a, 'report', saved.id)
      const report = Report.parse(stored)
      const { body } = await reports.preview(t.app, manager, a, request)
      assert.ok(body)
      assert.deepEqual(
        report.sections.map((s) => (s.chapter === 'search' ? { ...s, text: '' } : s)),
        body.sections.map((s) => (s.chapter === 'search' ? { ...s, text: '' } : s)),
      )
      assert.equal(report.sections.find((s) => s.chapter === 'search')?.text, 'Die Klicks stimmen.')
      await sharedReports.changeSchedule(t.app, manager, a, {
        id,
        version: null,
        action: 'save',
        cadence: 'weekly',
        day: 1,
      })
      await reconcileAutomationCompletions(worker)
      const due = Date.now() - 1000
      await t.admin.query(
        "UPDATE jobs.automation_schedule SET next_run_at=$1 WHERE tool_kind='reports' AND scope->>'reportId'=$2",
        [due, id],
      )
      await runAutomationPlannerTick(worker, undefined, () => Date.now())
      const { rows } = await t.admin.query<{ delivery: string }>(
        'SELECT delivery FROM app.report_edition WHERE due_at=$1',
        [due],
      )
      const delivery = rows[0]?.delivery
      assert.ok(delivery)
      assert.equal(await sharedReports.processEdition(worker, delivery), 'ready')
      const record = await readDocument(t.app, manager, a, 'report', DocumentId.parse(delivery))
      const edition = Report.parse(record.body)
      assert.deepEqual(edition.period, period)
      assert.deepEqual(edition.sections, body.sections)
      assert.equal(edition.layout, 'cards')
    })

    await suite.test('foreign websites and modules that are off stay closed', async () => {
      await assert.rejects(reports.snapshot(t.app, other, a, { period }), fails('not_found'))
      await assert.rejects(reports.preview(t.app, other, a, request), fails('not_found'))
      const neighbour = await reports.snapshot(t.app, owner, b, { period })
      assert.equal(neighbour.readings.keywords?.tracked, 0)
      assert.equal(neighbour.readings.googleSearch, undefined)
      await t.admin.query(
        `UPDATE app.organization SET disabled_modules=ARRAY['keywords']
         WHERE id=(SELECT organization_id FROM app.workspace WHERE id=$1)`,
        [a],
      )
      const { readings } = await reports.snapshot(t.app, owner, a, { period })
      assert.equal(readings.keywords, undefined)
      assert.equal(readings.ranks, undefined)
      const client = new Client({ connectionString: t.urls.worker })
      await client.connect()
      try {
        // Without an edition in hand the worker sees no keyword at all.
        const { rows } = await client.query('SELECT count(*)::int AS n FROM data.keyword')
        assert.deepEqual(rows, [{ n: 0 }])
        await assert.rejects(client.query('SELECT app.report_readings($1,$2,$2,NULL)', [a, period.to]), {
          code: '42501',
        })
      } finally {
        await client.end()
      }
    })
  } finally {
    await worker.close()
  }
})
