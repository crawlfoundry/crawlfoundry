// The server reads the figures of a report once for the create dialog, a preview, the saved
// report and scheduled editions. All of them have to agree for the same days.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { DocumentId, Report } from '@crawlfoundry/contracts/documents'
import type { ImportKeywords } from '@crawlfoundry/contracts/keywords'
import { summaryChapter } from '@crawlfoundry/contracts/shared-reports'
import {
  addReading,
  importKeywords,
  readDocument,
  reports,
  sharedReports,
  reportDelivery,
  reportLinks,
  storeDocument,
} from '@crawlfoundry/core'
import { createTask, finishTask } from '@crawlfoundry/core/task-work'
import { agentServer, without } from '../agent.ts'
import { rankingService } from '@crawlfoundry/core/rankings'
import {
  printReport,
  reconcileAutomationCompletions,
  runAutomationPlannerTick,
} from '@crawlfoundry/core/worker'
import { listScopes, mail } from '@crawlfoundry/database'
import { reportPrintFixture } from './report-print-fixture.ts'
import { areaFixture } from '../area-fixture.ts'
import { history, past } from './spending-fixture.ts'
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
            page: Array.from({ length: 25 }, (_, i) => ({
              name: '/page-' + i,
              clicks: 6,
              impressions: 120,
              position: 4,
              previous: null,
            })),
          },
          partial: false,
        },
      ],
    )
    const writer = history(t.admin, {
      organization: t.fixture.org,
      workspace: a,
      customer: t.fixture.customerA,
      epoch: t.epoch,
      actor: owner.subject,
    })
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
      assert.equal(record.title.split(' · ').length, 2)
    })

    await suite.test(
      'the local share includes latest measurements outside the first hundred',
      async () => {
        const area = areaFixture(inside)
        const otherArea = {
          ...area,
          phrase: 'Rosen',
          points: area.points.map((p) => ({
            ...p,
            urls: p.urls?.map((_, i) => 'https://other.example/' + i) ?? null,
          })),
        }
        await t.admin.query(
          `INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
        SELECT $1,gen_random_uuid(),'areaMeasurement','Mitte',
        (CASE WHEN n=0 THEN $2::jsonb ELSE $3::jsonb END)||jsonb_build_object('observedAt',$4::bigint+n),
        $4,$4,repeat(md5(n::text),2) FROM generate_series(0,100) n`,
          [a, otherArea, area, inside],
        )
        const { body } = await reports.preview(t.app, manager, a, {
          period,
          settings: { language: 'en', chapters: ['local'] },
        })
        const section = body?.sections[0]
        assert.equal(section?.metrics?.[0]?.value, '19%')
        assert.equal(section?.table?.total, 101)
        assert.match(section?.text ?? '', /101 area measurements/)
      },
    )

    await suite.test('editions keep the chosen competitor and disclose a replacement', async () => {
      const rival = DocumentId.parse(randomUUID())
      const next = DocumentId.parse(randomUUID())
      for (const [id, domain] of [
        [rival, 'rival.example'],
        [next, 'other.example'],
      ] as const) {
        await storeDocument(t.app, manager, a, {
          id,
          title: domain,
          maximumCents: 0,
          version: null,
          body: { kind: 'competitor', domain, market: 'DE', note: null },
        })
      }
      const make = async () => {
        const id = DocumentId.parse(randomUUID())
        const saved = await reports.create(t.app, manager, a, {
          ...request,
          id,
          rival,
          draft: false,
          settings: { language: 'de', chapters: ['rivals'] },
        })
        assert.ok(saved.body.kind === 'report' && saved.body.rival === rival)
        await sharedReports.changeSchedule(t.app, manager, a, {
          id,
          version: null,
          action: 'save',
          cadence: 'weekly',
          day: 1,
        })
        return id
      }
      const run = async (id: DocumentId) => {
        await sharedReports.issueNow(t.app, manager, a, id)
        const { rows } = await t.admin.query<{ delivery: string }>(
          `SELECT e.delivery FROM app.report_edition e
         JOIN app.report_schedule s ON s.id=e.schedule_id WHERE s.document_id=$1`,
          [id],
        )
        const delivery = rows[0]?.delivery
        assert.ok(delivery)
        assert.equal(await sharedReports.processEdition(worker, delivery), 'ready')
        const edition = await readDocument(t.app, manager, a, 'report', DocumentId.parse(delivery))
        return Report.parse(edition.body).sections[0]?.text ?? ''
      }
      const first = await make()
      const second = await make()
      await t.admin.query(
        'UPDATE data.document SET updated_at=updated_at+10000 WHERE workspace_id=$1 AND id=$2',
        [a, next],
      )
      assert.match(await run(first), /rival\.example/)
      await t.admin.query('DELETE FROM data.document WHERE workspace_id=$1 AND id=$2', [a, rival])
      assert.match(await run(second), /nicht mehr verfügbar.*other\.example/)
    })

    await suite.test(
      'a paid ranking blocks delivery and detached summary figures, not unrelated chapters',
      async () => {
        await past(t.admin, () =>
          writer.keywords({ start: inside, end: inside + 1, kind: 'serp', fees: ['0.01'] }),
        )
        const origin = 'https://app.example'
        const recipients = ['report@kunde.example']
        const id = DocumentId.parse(randomUUID())
        await reports.create(t.app, manager, a, { ...request, id, draft: false })
        await t.admin.query(
          `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
       VALUES('smtp.test',587,'starttls','reports@studio.example',1,$1)`,
          [Date.now()],
        )
        const blocked = { code: 'not_shared', details: { reason: 'report_private' } }
        await assert.rejects(
          reportLinks.createLink(t.app, manager, a, id, { expiry: '30d', confirmed: true }),
          blocked,
        )
        await assert.rejects(
          reportDelivery.send(t.app, manager, origin, a, id, {
            recipients,
            expiry: '30d',
            confirmed: true,
          }),
          blocked,
        )
        assert.equal((await sharedReports.state(t.app, manager, a, id)).restricted, true)
        assert.equal(
          (await reportDelivery.deliveries(t.app, manager, a, id)).items[0]?.failure,
          'not_shared',
        )
        await reportDelivery.savePlan(t.app, manager, origin, a, id, {
          version: 0,
          recipients,
          note: null,
        })
        await sharedReports.changeSchedule(t.app, manager, a, {
          id,
          version: null,
          action: 'save',
          cadence: 'weekly',
          day: 1,
        })
        await sharedReports.issueNow(t.app, manager, a, id)
        const { rows } = await t.admin.query<{ delivery: string }>(
          `SELECT e.delivery FROM app.report_edition e
        JOIN app.report_schedule s ON e.schedule_id=s.id WHERE s.document_id=$1`,
          [id],
        )
        const delivery = rows[0]?.delivery
        assert.ok(delivery)
        assert.equal(await sharedReports.processEdition(worker, delivery), 'ready')
        assert.equal(await sharedReports.processEdition(worker, delivery), 'same')
        await reportDelivery.sendDue(worker)
        const edition = (await sharedReports.schedule(t.app, manager, a, id)).editions[0]
        assert.equal(edition?.mail?.state, 'not_shared')
        assert.equal(
          (await t.admin.query('SELECT 1 FROM app.mail_outbox WHERE recipient=$1', recipients)).rowCount,
          0,
        )
        assert.equal(
          (await t.admin.query('SELECT 1 FROM app.public_report_link WHERE document_id=$1', [delivery]))
            .rowCount,
          0,
        )
      },
    )

    // Use the original chapter text. Free prose would itself require the ranking agreement.
    const searchReport = async (compare: 'none' | 'previous' | 'year' = 'previous') => {
      const { body, title } = await reports.preview(t.app, manager, a, {
        period: { from: iso(today - 30 * day), to: iso(today - day) },
        settings: { language: 'en', chapters: ['search', 'searchPages'], compare },
      })
      assert.ok(body)
      const [search, pages] = body.sections
      assert.ok(search?.chapter === 'search' && pages?.chapter === 'searchPages')
      return { body, title, search, pages }
    }

    const saveSearch = (body: Report, title: string) =>
      storeDocument(t.app, manager, a, {
        id: DocumentId.parse(randomUUID()),
        version: null,
        title,
        maximumCents: 0,
        body,
      })
    const linkFor = (id: DocumentId) =>
      reportLinks.createLink(t.app, manager, a, id, { expiry: '30d', confirmed: true })
    const mail = {
      recipients: ['report@kunde.example'],
      expiry: '30d' as const,
      confirmed: true as const,
    }
    const origin = 'https://app.example'
    await suite.test('the server verifies the chosen comparison', async () => {
      for (const compare of ['previous', 'none', 'year'] as const) {
        const { body, title } = await searchReport(compare)
        assert.equal(body.compare, compare)
        const saved = await saveSearch({ ...body, generatedText: false }, title)
        assert.equal(Report.parse(saved.body).generatedText, true)
        assert.ok(await linkFor(saved.id))
        if (compare !== 'previous') {
          const changed = await saveSearch({ ...body, compare: 'previous' }, title)
          await assert.rejects(linkFor(changed.id), fails('not_shared'))
        }
      }
    })

    await suite.test('a custom title counts on creation, draft edits and copies', async () => {
      const { body, title } = await searchReport()
      const custom = 'Position 2'
      const saved = await saveSearch(body, custom)
      await assert.rejects(linkFor(saved.id), fails('not_shared'))
      const created = await reports.create(t.app, manager, a, {
        id: DocumentId.parse(randomUUID()),
        period: body.period,
        settings: { chapters: ['search'] },
        title: custom,
        draft: false,
      })
      await assert.rejects(linkFor(created.id), fails('not_shared'))
      const draft = await saveSearch({ ...body, draft: true }, title)
      const copy = await reports.copy(t.app, manager, a, {
        from: draft.id,
        id: DocumentId.parse(randomUUID()),
        title: custom,
      })
      assert.equal(Report.parse(copy.body).generatedText, false)
      await reports.update(t.app, manager, a, {
        id: draft.id,
        version: draft.version,
        title: custom,
        draft: false,
      })
      await assert.rejects(linkFor(draft.id), fails('not_shared'))
    })

    await suite.test('a note restricts only its own immediate or planned mail', async () => {
      const { body, title } = await searchReport()
      const { id } = await saveSearch(body, title)
      const note = 'Position 2'
      for (const timing of [{}, { at: Date.now() + day }]) {
        await assert.rejects(
          reportDelivery.deliver(t.app, manager, origin, a, id, { ...mail, note, ...timing }),
          fails('not_shared'),
        )
      }
      assert.equal((await reportLinks.listLinks(t.app, manager, a, id)).items.length, 0)
      assert.ok(await linkFor(id))
      const planned = await reportDelivery.deliver(t.app, manager, origin, a, id, {
        ...mail,
        at: Date.now() + day,
      })
      assert.ok(planned.state === 'planned')
      await t.admin.query(
        'UPDATE app.report_send SET due_at=$1,note=$2 WHERE workspace_id=$3 AND id=$4',
        [Date.now() - 1, note, a, planned.id],
      )
      await reportDelivery.sendDue(worker)
      const { items } = await reportDelivery.deliveries(t.app, manager, a, id)
      assert.equal(items.find((item) => item.id === planned.id)?.failure, 'not_shared')
    })

    await suite.test('an edited introduction or chapter loses the original text approval', async () => {
      const { body, title, search, pages } = await searchReport()
      assert.equal(body.generatedText, true)
      assert.ok(search.chart && pages.table && search.metrics?.length)
      for (const edit of [
        { intro: 'Keyword X ranks third.' },
        { sections: [{ ...search, text: 'Keyword X ranks third.' }, pages] },
        { sections: [{ ...search, metrics: [{ label: 'Clicks', value: '35' }] }, pages] },
        { sections: [{ ...search, chart: { ...search.chart, kind: 'bars' as const } }, pages] },
        { sections: [search, { ...pages, table: { ...pages.table, total: 99 } }] },
      ]) {
        const { id } = await saveSearch({ ...body, ...edit }, title)
        await assert.rejects(linkFor(id), {
          code: 'not_shared',
          details: { reason: 'report_private' },
        })
      }
    })

    await suite.test(
      'a summary may repeat search figures but cannot keep removed ranking figures',
      async () => {
        const { body, title, search: base, pages: original } = await searchReport()
        const search = {
          ...base,
          chapter: 'search' as const,
        }
        const pages = { ...original, chapter: 'searchPages' as const }
        const generated = summaryChapter(
          [search, pages].map((section) => ({
            section,
            chapter: section.chapter,
            period: body.period,
            source: 'googleSearch',
          })),
          'en',
          body.period,
        )
        assert.ok(generated)
        const clicks = generated.section.metrics?.[0]
        assert.ok(clicks && clicks.label === 'Google Search · Clicks' && clicks.value === '150')
        const summary = async (
          label: string,
          value: string,
          extra: { text?: string; next?: string } = {},
        ) => {
          const id = DocumentId.parse(randomUUID())
          await storeDocument(t.app, manager, a, {
            id,
            version: null,
            title,
            maximumCents: 0,
            body: {
              ...body,
              sections: [
                { ...generated.section, ...extra, metrics: [{ ...clicks, label, value }] },
                search,
                pages,
              ],
            },
          })
          return reportLinks.createLink(t.app, manager, a, id, { expiry: '30d', confirmed: true })
        }
        const link = await summary('Google Search · Clicks', '150')
        assert.equal(
          (await reportLinks.openReport(t.app, { id: link.id, secret: link.secret }, randomUUID()))
            .state,
          'ready',
        )
        await assert.rejects(summary('Rankings · Top 10', '3'), { code: 'not_shared' })
        await assert.rejects(summary('Rankings · Clicks', '150'), { code: 'not_shared' })
        await assert.rejects(summary('Google Search · Clicks', '35'), { code: 'not_shared' })
        for (const extra of [
          { text: 'Overview' },
          { text: 'Keyword X ranks third.' },
          { text: '2 chapters from 2 sources, all from stored measurements.' },
          { next: 'Rank 3' },
        ])
          await assert.rejects(summary('Google Search · Clicks', '150', extra), { code: 'not_shared' })
      },
    )

    await suite.test('a link frozen before table totals still uses the original source', async () => {
      const id = DocumentId.parse(randomUUID())
      const { body, title, pages } = await searchReport()
      assert.equal(pages.table?.total, 25)
      // The public projection omits part. Only the original identifies this as free search data.
      const section = { ...pages, chapter: undefined, part: 'search' as const }
      await storeDocument(t.app, manager, a, {
        id,
        version: null,
        title,
        maximumCents: 0,
        body: { ...body, sections: [section] },
      })
      const { id: key, secret } = await reportLinks.createLink(t.app, manager, a, id, {
        expiry: '30d',
        confirmed: true,
      })
      await t.admin.query(
        `UPDATE app.public_report_link SET content=content#-'{sections,0,table,total}' WHERE id=$1`,
        [key],
      )
      const open = () => reportLinks.openReport(t.app, { id: key, secret }, randomUUID())
      const opened = await open()
      assert.ok(opened.state === 'ready')
      assert.deepEqual(opened.report.sections[0]?.table, {
        columns: ['Page', 'Clicks', 'Impressions', 'Position', 'Change'],
        numeric: [1, 2, 3, 4],
        rows: Array.from({ length: 10 }, (_, i) => ['/page-' + i, '6', '120', '4', '–']),
      })
      await t.admin.query(
        `UPDATE app.public_report_link SET content=jsonb_set(content,'{sections,0,text}','"Changed"') WHERE id=$1`,
        [key],
      )
      await assert.rejects(open(), fails('not_found'))
    })

    await suite.test('legacy search reports use the frozen edition once on each path', async () => {
      const { body, title, search } = await searchReport()
      const clearFlag = async (id: DocumentId) => {
        await t.admin.query(
          "UPDATE data.document SET body=body-'generatedText'-'compare' WHERE workspace_id=$1 AND id=$2",
          [a, id],
        )
        return id
      }
      const legacy = async (value: Report = body) => clearFlag((await saveSearch(value, title)).id)
      const flag = async (id: DocumentId) => {
        const { rows } = await t.admin.query<{ flag: boolean | null }>(
          "SELECT body->'generatedText' AS flag FROM data.document WHERE workspace_id=$1 AND id=$2",
          [a, id],
        )
        return rows[0]?.flag
      }
      const frozen = await saveSearch(body, title)
      const { id, secret } = await linkFor(frozen.id)
      await clearFlag(frozen.id)
      const create = await legacy()
      const send = await legacy()
      const from = await legacy()
      const edited = await legacy({ ...body, sections: [{ ...search, text: 'Position 2' }] })
      const missing = await legacy({ ...body, sections: [{ ...search, metrics: undefined }] })
      await t.admin.query(
        `UPDATE data.measurement_source SET snapshot=jsonb_set(snapshot,'{current,values,clicks}','555')
         WHERE workspace_id=$1 AND feature='googleSearch'`,
        [a],
      )
      const opened = await reportLinks.openReport(t.app, { id, secret }, randomUUID())
      assert.equal(opened.state, 'ready')
      assert.ok(await linkFor(create))
      assert.equal((await reportDelivery.send(t.app, manager, origin, a, send, mail)).queued, 1)
      const target = DocumentId.parse(randomUUID())
      await reports.copy(t.app, manager, a, { from, id: target })
      for (const key of [frozen.id, create, send, from, target]) assert.equal(await flag(key), true)
      for (const key of [edited, missing]) {
        await assert.rejects(linkFor(key), fails('not_shared'))
        assert.equal(await flag(key), false)
      }
    })

    await suite.test('new open work cannot hide an older completed task', async () => {
      await past(t.admin, async () => {
        const op = await writer.audit({ start: before, end: before + 1 })
        await t.admin.query(
          `INSERT INTO data.audit(id,workspace_id,operation_id,checked_at,domain,revision,page_limit,pages_checked,finding_count,coverage,source,next_action,number)
          SELECT result_id,workspace_id,id,created_at,'garten.example',1,3,3,0,'complete','http','none',1 FROM jobs.operation WHERE id=$1`,
          [op],
        )
        await t.admin.query(
          `WITH tasks AS (
          INSERT INTO data.work_package(workspace_id,id,created_at,creator,fingerprint,decision,decided_at,decided_by,number)
          SELECT $1,gen_random_uuid(),$2::bigint+n,$3,repeat(md5(n::text),2),
            CASE WHEN n=1 THEN 'applied' END,CASE WHEN n=1 THEN $4::bigint END,CASE WHEN n=1 THEN $3 END,n
          FROM generate_series(1,102) n RETURNING id)
          INSERT INTO data.evidence(id,workspace_id,package_id,audit_id,checked_at,expires_at,baseline,outcome,snapshot,position)
          SELECT gen_random_uuid(),$1,t.id,j.result_id,$2,$5,true,'baseline','{"domain":"garten.example","source":"http"}',0
          FROM tasks t,jobs.operation j WHERE j.id=$6`,
          [a, before, owner.subject, inside, Date.now() + day, op],
        )
      })
      const { readings } = await reports.snapshot(t.app, manager, a, { period })
      assert.deepEqual(
        readings.work.map((task) => task.decidedAt),
        [inside],
      )
      const chapter = (await reports.preview(t.app, manager, a, request)).body?.sections.find(
        (s) => s.chapter === 'work',
      )
      assert.equal(chapter?.table?.total, 102)
      assert.match(chapter?.table?.rows[0]?.[0] ?? '', /^#1 · /)
      assert.equal(chapter?.table?.rows[1]?.[2], 'Nächster Schritt')
      await using server = await agentServer(t)
      const program = await server.connect('api', { rights: without('audit', 'read') })
      const denied = await server.rest(program, 'POST', '/api/v1/sites/' + a + '/reports/preview', {
        ...period,
        chapters: ['work'],
        rows: 24,
      })
      assert.equal(denied.status, 200, denied.text)
      assert.deepEqual((denied.body.data as { sections: unknown[] }).sections, [])

      const id = DocumentId.parse(randomUUID())
      await reports.create(t.app, manager, a, {
        period,
        settings: { chapters: ['work'] },
        id,
        draft: false,
      })
      const { id: key, secret } = await linkFor(id)
      const open = () => reportLinks.openReport(t.app, { id: key, secret }, randomUUID())
      assert.equal((await open()).state, 'ready')
      await t.admin.query(
        `UPDATE data.evidence SET expires_at=$2 WHERE workspace_id=$1 AND package_id IN
         (SELECT id FROM data.work_package WHERE workspace_id=$1 AND number=1)`,
        [a, Date.now() - 1],
      )
      await assert.rejects(open(), fails('not_found'))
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

await test('losing task access after printing removes the work PDF from the mail', async () => {
  await using t = await setup()
  const { a, editor, owner } = t.fixture
  await createTask(t.app, editor, a, {
    from: 'free',
    task: {
      goal: 'Private task',
      rationale: 'Internal reason',
      pages: ['https://garten.example/garten/'],
    },
  })
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const manager = { ...owner, expectedAccess: scope.stamp }
  const { id } = await reports.create(t.app, manager, a, {
    period: { from: iso(Date.now() - day), to: iso(Date.now()) },
    settings: { chapters: ['work'] },
    id: DocumentId.parse(randomUUID()),
    draft: false,
  })
  await t.admin.query(`INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
    VALUES('smtp.test',587,'starttls','reports@studio.example',1,1)`)
  const recipients = ['report@kunde.example']
  await reportDelivery.addRecipients(t.app, manager, a, recipients)
  await using server = await agentServer(t)
  const program = await server.connect('mcp')
  const send = async (confirm?: string) => {
    const result = await server.call(program, 'reports_send', {
      action: 'send',
      reportId: id,
      recipients,
      pdf: true,
      confirm,
    })
    assert.equal(result.status, 200, result.text)
    return result.body.data as { confirm: string; deliveryId: string }
  }
  const worker = await t.worker()
  const kept = process.env.CF_RENDER_ENABLED
  const { jobs, print } = reportPrintFixture(t)
  try {
    process.env.CF_RENDER_ENABLED = '1'
    for (const revoke of [false, true]) {
      const { confirm } = await send()
      assert.ok(confirm)
      const { deliveryId } = await send(confirm)
      const task = await jobs(deliveryId)
      let rendered = ''
      await printReport(worker, task.job, print, (page) => {
        rendered = JSON.stringify(page.sections)
        return Promise.resolve('<p>Garten</p>')
      })
      assert.match(rendered, /\/garten\//)
      assert.doesNotMatch(rendered, /Private task|Internal reason/)
      if (revoke) {
        const removed = await t.admin.query(
          "DELETE FROM app.grant_right WHERE grant_id=$1 AND area='actions' AND need='read'",
          [program.connection.id],
        )
        assert.equal(removed.rowCount, 1)
      }
      const claim = await mail.claim(worker, task.mail)
      assert.ok(claim && 'attachment' in claim)
      assert.equal(claim.attachment?.name, revoke ? undefined : 'report.pdf')
    }
  } finally {
    if (kept === undefined) delete process.env.CF_RENDER_ENABLED
    else process.env.CF_RENDER_ENABLED = kept
    await worker.close()
  }
})

await test('work uses task numbers and own paths only, subject to report and action rights', async () => {
  await using t = await setup()
  const { a, b, editor, owner, reader, other } = t.fixture
  const add = async (path: string) =>
    createTask(t.app, editor, a, {
      from: 'free',
      task: {
        goal: 'Private Alice ' + path,
        rationale: 'Agent Bob 45 EUR',
        pages: ['https://garten.example/' + path],
      },
    })
  const done = await add('start')
  await finishTask(t.app, owner, a, done.packageId, true)
  await add('weiter')
  const period = { from: iso(Date.now() - day), to: iso(Date.now()) }
  const request = { period, settings: { chapters: ['work' as const], language: 'de' as const } }
  const preview = await reports.preview(t.app, reader, a, request)
  const section = preview.body?.sections[0]
  assert.equal(section?.heading, 'Erledigte Arbeit')
  assert.equal(section?.table?.rows.length, 2)
  assert.match(JSON.stringify(section?.table?.rows[0]), /\/start/)
  assert.match(JSON.stringify(section?.table?.rows[1]), /\/weiter/)
  assert.doesNotMatch(JSON.stringify(section), /Alice|Bob|EUR|Private|agentId|packageId|[Cc]ents/)
  assert.equal((await reports.preview(t.app, owner, b, request)).body, null)
  await assert.rejects(reports.preview(t.app, other, a, request), fails('not_found'))
  await assert.rejects(
    reports.create(t.app, reader, a, { ...request, id: DocumentId.parse(randomUUID()), draft: true }),
    fails('forbidden'),
  )
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const manager = { ...owner, expectedAccess: scope.stamp }
  const { id } = await reports.create(t.app, manager, a, {
    ...request,
    id: DocumentId.parse(randomUUID()),
    draft: false,
  })
  const link = await reportLinks.createLink(t.app, manager, a, id, {
    expiry: '30d',
    confirmed: true,
  })
  const access = { id: link.id, secret: link.secret }
  const opened = await reportLinks.openReport(t.app, access, randomUUID())
  assert.ok(opened.state === 'ready')
  assert.deepEqual(opened.report.sections[0]?.table, section?.table)
  await using server = await agentServer(t)
  for (const channel of ['api', 'mcp'] as const) {
    const input = { ...period, ...request.settings, rows: 24 }
    for (const allowed of [true, false]) {
      const program = await server.connect(
        channel,
        allowed ? {} : { rights: without('actions', 'read') },
      )
      const shown =
        channel === 'mcp'
          ? await server.call(program, 'reports_get', { view: 'preview', ...input })
          : await server.rest(program, 'POST', '/api/v1/sites/' + a + '/reports/preview', input)
      assert.equal(shown.status, 200, shown.text)
      if (allowed) {
        const result = shown.body.data as { sections: { table?: { rows: string[][] } }[] }
        assert.deepEqual(result.sections[0]?.table?.rows, section?.table?.rows)
      } else {
        assert.deepEqual(shown.body.missing, [{ fields: ['work'], reason: 'no_right' }])
        assert.doesNotMatch(shown.text, /\/start|\/weiter|Alice|Bob/)
      }
      const saved =
        channel === 'mcp'
          ? await server.call(program, 'reports_get', { view: 'content', reportId: id, rows: 24 })
          : await server.rest(program, 'GET', '/api/v1/sites/' + a + '/reports/' + id + '?rows=24')
      assert.equal(saved.status, 200, saved.text)
      if (allowed) assert.match(saved.text, /\/weiter/)
      else {
        assert.partialDeepStrictEqual(saved.body.data, { sections: [{ withheld: true }] })
        assert.doesNotMatch(saved.text, /\/start|\/weiter|Alice|Bob/)
      }
    }
  }
})
