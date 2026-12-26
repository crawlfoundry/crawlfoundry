import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { DocumentId, Report } from '@crawlfoundry/contracts/documents'
import { countAnswers, readDocument, sharedReports, storeDocument } from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { listScopes } from '@crawlfoundry/database'
import { setup } from '../setup.ts'

const dayMs = 86400000
const iso = (time: number) => new Date(time).toISOString().slice(0, 10)

await test('an edition repeats the template sections from stored workspace data only', async (suite) => {
  await using t = await setup()
  const { a, b, c, owner } = t.fixture
  const worker = await t.worker()
  try {
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const manager = { ...owner, expectedAccess: scope.stamp }
    const id = DocumentId.parse(randomUUID())
    await storeDocument(t.app, manager, a, {
      id,
      title: 'Wochenbericht',
      version: null,
      maximumCents: 0,
      body: {
        kind: 'report',
        language: 'de',
        period: { from: '2026-01-01', to: '2026-01-31' },
        intro: 'Woche',
        sections: [
          'Rankings',
          'Backlinks',
          'Notiz',
          'Wettbewerbsanalyse',
          'KI-Sichtbarkeit',
          'Erledigte Arbeiten',
        ].map((heading) => ({
          heading,
          date: '2026-01-31',
          source: 'Manual',
          text: 'Text',
        })),
      },
    })
    // The edition covers last Monday to Sunday. Every site gets a tracked
    // keyword with a reading in that week. Only the report's own site counts.
    const today = Date.parse(iso(Date.now()))
    const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * dayMs
    const observed = monday - 3 * dayMs + 12 * 3600000
    for (const [site, count] of [
      [a, 1],
      [b, 3],
      [c, 2],
    ] as const)
      for (let i = 0; i < count; i++) {
        const keyword = randomUUID()
        await t.admin.query(
          `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
           VALUES ($1,$2,$3,$3,'DE','de','desktop','google','','manual',true,'{}',$4,$4)`,
          [site, keyword, 'rosen ' + i, observed - dayMs],
        )
        await t.admin.query(
          `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,position,landing)
           VALUES ($1,$2,'serp',$3,'manual',$4,100,3,'https://garten.example/')`,
          [
            site,
            keyword,
            observed,
            JSON.stringify({
              results: [
                { organic: 2, url: 'https://rival.example/rosen' },
                { organic: 3, url: 'https://www.garten.example/' },
              ],
            }),
          ],
        )
      }
    const store = (site: string, kind: string, body: object, digit: string, doc = randomUUID()) =>
      t.admin.query(
        `INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
         VALUES ($1,$2,$3,'Stored',$4,$5,$5,$6)`,
        [site, doc, kind, JSON.stringify(body), observed, digit.repeat(64)],
      )
    const link = (from: string, first: string | null, lost: string | null) => ({
      from,
      to: 'https://garten.example/rosen',
      anchor: null,
      follow: true,
      first,
      lost,
    })
    const inventory = (links: object[]) => ({
      kind: 'links',
      domain: 'garten.example',
      date: iso(observed),
      partial: false,
      links,
    })
    await store(
      a,
      'links',
      inventory([
        link('https://blog.example/a', iso(observed - dayMs), null),
        link('https://blog.example/b', '2025-01-01', null),
        link('https://forum.example/c', '2025-01-01', iso(observed)),
        link('https://shop.garten.example/own', null, null),
      ]),
      '1',
    )
    // A link inventory for the same domain in another workspace stays invisible.
    await store(b, 'links', inventory([link('https://news.example/x', null, null)]), '2')
    await store(
      a,
      'competitor',
      { kind: 'competitor', domain: 'rival.example', market: 'DE', note: null },
      '3',
    )
    const prompt = randomUUID()
    await store(
      a,
      'prompt',
      {
        kind: 'prompt',
        text: 'Wo kaufe ich Rosen?',
        market: 'DE',
        language: 'de',
        brand: 'Gartenwelt',
        tracked: true,
      },
      '4',
      prompt,
    )
    await store(
      a,
      'answer',
      {
        kind: 'answer',
        prompt,
        model: 'Assistent',
        observedAt: observed,
        response: 'Gartenwelt hat viele Rosen.',
        citations: ['https://garten.example/rosen'],
        sources: [],
        followUps: [],
      },
      '5',
    )
    await sharedReports.changeSchedule(t.app, manager, a, {
      id,
      version: null,
      action: 'save',
      cadence: 'weekly',
      day: 1,
    })
    const edition = async (due: number) => {
      // A report schedule runs on the shared schedule system (automation_legacy.sql).
      await reconcileAutomationCompletions(worker)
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
      return Report.parse(record.body).sections
    }

    await suite.test('sections follow the template and missing data becomes a note', async () => {
      const sections = await edition(Date.now() - 1000)
      assert.deepEqual(
        sections.map((s) => s.heading),
        ['Rankings', 'Backlinks', 'Wettbewerbsanalyse', 'KI-Sichtbarkeit', 'Erledigte Arbeiten'],
      )
      const [rankings, links, rival, answers, work] = sections
      // Referring domains, active, new in the period and lost. Own subdomains are no backlinks.
      assert.deepEqual(
        links?.metrics?.map((m) => m.value),
        ['2', '2', '1', '1'],
      )
      assert.deepEqual(
        rival?.metrics?.map((m) => m.value),
        ['1', '0', '1', '0'],
      )
      assert.deepEqual(
        answers?.metrics?.map((m) => m.value),
        ['1', '1', '1'],
      )
      assert.doesNotMatch(JSON.stringify(sections), /rosen|Rosen|blog\.example|Assistent/)
      assert.deepEqual(rankings?.metrics, [
        { label: 'Beobachtet', value: '1' },
        { label: 'Mit Suchergebnissen', value: '1' },
        { label: 'Keywords in den Top 10', value: '1' },
      ])
      assert.equal(rankings?.date, iso(observed))
      for (const empty of [work]) {
        assert.equal(empty?.metrics, undefined)
        assert.match(empty?.text ?? '', /keine gespeicherten Daten/)
      }
    })

    await suite.test(
      'an open doubt neither stops an edition nor enters it without a permitted order',
      async () => {
        const { rows } = await t.admin.query<{ id: string }>(
          'SELECT id FROM data.keyword WHERE workspace_id=$1',
          [a],
        )
        const keyword = rows[0]?.id
        assert.ok(keyword)
        await t.admin.query(
          `INSERT INTO data.rank_doubt(workspace_id,keyword_id,profile,order_id,observed_at,depth,hits,
           before_position,before_at,value,state)
         VALUES ($1,$2,$3,$4,$5,10,10,3,$6,'{"depth":10,"results":[]}','open')`,
          [a, keyword, 'e'.repeat(64), randomUUID(), observed + 3600000, observed],
        )
        const ranks = (await edition(Date.now() - 900)).find((s) => s.heading === 'Rankings')
        assert.doesNotMatch(ranks?.text ?? '', /unbestätigt/)
        assert.deepEqual(ranks?.metrics?.at(-1), { label: 'Keywords in den Top 10', value: '1' })
      },
    )

    await suite.test('a switched-off module drops its section', async () => {
      await t.admin.query(
        `UPDATE app.organization SET disabled_modules=ARRAY['backlinks']
         WHERE id=(SELECT organization_id FROM app.workspace WHERE id=$1)`,
        [a],
      )
      // From here on the figures come from the counted rows, as in the app.
      await countAnswers(t.app, new AbortController().signal)
      const sections = await edition(Date.now() - 500)
      assert.deepEqual(
        sections.map((s) => s.heading),
        ['Rankings', 'Wettbewerbsanalyse', 'KI-Sichtbarkeit', 'Erledigte Arbeiten'],
      )
      assert.deepEqual(
        sections[2]?.metrics?.map((m) => m.value),
        ['1', '1', '1'],
      )
    })

    await suite.test('only the worker reads edition inputs', async () => {
      const app = new Client({ connectionString: t.urls.app })
      await app.connect()
      try {
        await assert.rejects(app.query('SELECT app.report_edition_read($1)', [randomUUID()]), {
          code: '42501',
        })
      } finally {
        await app.end()
      }
    })
  } finally {
    await worker.close()
  }
})
