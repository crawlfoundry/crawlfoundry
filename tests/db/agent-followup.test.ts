// A finding becomes a task somebody can work off without asking back, whoever opens it.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import type { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import type { KeywordId, Results } from '@crawlfoundry/contracts/keywords'
import {
  addReading,
  createDataWork,
  createPackage,
  getAuditDetails,
  importKeywords,
} from '@crawlfoundry/core'
import { taskBoard, taskDetail } from '@crawlfoundry/core/tasks'
import { presetRights } from '@crawlfoundry/contracts/agent/connections'
import { agentServer, without, type Reply } from '../agent.ts'
import { exampleRates } from '../keyword-orders.ts'
import { searchReport } from '../ranking-losses-fixture.ts'
import { setup } from '../setup.ts'
import { connectSearch } from './index-fixture.ts'
import { result, searchOn, storeReport } from './measured-fixture.ts'
import { at, keywords, page, partialTrackingOrder, today } from './rankings-fixture.ts'
import { crawled } from './two-runs-fixture.ts'

const domain = 'garten.auditfixture'
const [guide, grills, contact] = ['/ratgeber/hochbeet-bauen', '/sortiment/grills', '/kontakt']
const link = (path: string, text: string) => `<a href="${path}">${text}</a>`
const links: Record<string, string> = {
  '/': link(guide, 'Hochbeet') + link(contact, 'Kontakt'),
  [guide]: link(grills, 'Alle Grills'),
  [contact]: link(grills, 'Grills'),
  [grills]: link('/', 'Start'),
}
// The second time the guide has no title and the page about grills is gone.
const website =
  (round: 1 | 2): FetchPage =>
  ({ path }) => {
    const body = links[path]
    if (body === undefined || (round === 2 && path === grills))
      return Promise.resolve({ ok: true, path, status: 404, html: '', redirects: 0 })
    const title = path === guide ? 'Hochbeet bauen in sechs Schritten' : 'Lindenhof Garten ' + path
    const head =
      (round === 2 && path === guide ? '' : `<title>${title}</title>`) +
      `<meta name="description" content="Was auf ${path} steht und wem es im Garten hilft.">`
    const html = `<html lang="de"><head>${head}</head><body><h1>Seite ${path}</h1><main><p>${'Beete, Hecken und Rasen brauchen Pflege. '.repeat(30)}</p>${body}</main></body></html>`
    return Promise.resolve({ ok: true, path, status: 200, redirects: 0, html })
  }
const base = searchOn(domain)
const report: GoogleReport = {
  ...base,
  groups: {
    ...base.groups,
    page: [result(`https://${domain}${guide}`, [310, 9000, 9], [980, 9500, 3])],
  },
}
type Brief = {
  task: { id: string }
  goal: string | null
  rationale: string | null
  acceptance: string[]
  evidence: { label: string; value: string | number | null; url: string | null }[]
  writtenBy: { by: string } | null
  proposed: unknown
  briefVersion: number
}
const dataOf = <T>(reply: Reply) => {
  assert.ok([200, 202].includes(reply.status), reply.text)
  return reply.body.data as T
}

await test('answers lead on to the next step', async (suite) => {
  await using t = await setup()
  const worker = await t.worker()
  const { a, owner } = t.fixture
  await crawled(t, worker, website(1))
  const auditId = await crawled(t, worker, website(2))
  await storeReport(t, await connectSearch(t, a, owner.subject), report)
  // A price list says that the installation has an account with the supplier.
  const rates = exampleRates({ channel: 'selfhost' })
  await using server = await agentServer(t, { providers: { keywordRates: rates } })
  const program = await server.connect('mcp')
  const ask = (name: string, args: object, by = program) =>
    server.call(by, name, { site: domain, ...args })
  // The guides are the same for every website.
  const guides = (task: string) => server.call(program, 'seo_knowledge', { view: 'skills', task })
  const { pages } = await getAuditDetails(t.app, owner, { workspaceId: a, auditId })
  const findingOn = (path: string, rule: 'title_missing' | 'link_broken' | 'http_error') => {
    const page = pages.find((row) => row.path === path)
    assert.ok(page, path)
    assert.ok(
      page.findings.some((row) => row.rule === rule),
      `${rule} on ${path}`,
    )
    return { auditId, urlId: page.urlId, rule }
  }
  const values = ({ evidence }: Brief) =>
    Object.fromEntries(
      evidence.map(({ label, value }) => [label.replace(/\d\d\.\d\d\.\d{4}/, 'DAY'), value]),
    )

  await suite.test(
    'a task from a finding says what, why, with which figures and until when',
    async () => {
      const open = async (path: string, rule: Parameters<typeof findingOn>[1], by = program) => {
        const input = { action: 'create', finding: findingOn(path, rule), priority: 'high' }
        const { task, status } = dataOf<{ task: string; status: string }>(
          await ask('actions_save', input, by),
        )
        assert.equal(status, 'created')
        return dataOf<Brief>(await ask('actions_get', { taskId: task }))
      }
      const title = await open(guide, 'title_missing')
      assert.match(title.goal ?? '', /^Gib der Seite .* Titel/)
      assert.match(title.rationale ?? '', /./)
      assert.deepEqual(title.acceptance, [
        'Der nächste Crawl meldet für diese Seite nicht mehr „Seitentitel fehlt“.',
      ])
      assert.partialDeepStrictEqual(values(title), {
        'Titel am DAY': 'Hochbeet bauen in sechs Schritten',
        'Klicks von Google': 310,
        'Klicks davor': 980,
      })
      // The audit wrote it, so nobody has to confirm it and no agent starts on it by itself.
      assert.deepEqual([title.writtenBy?.by, title.proposed], ['system', null])
      const { rows } = await t.admin.query<{ goal: unknown }>(
        "SELECT body->'goal' AS goal FROM data.work_brief WHERE workspace_id=$1",
        [a],
      )
      assert.deepEqual(rows, [{ goal: null }])

      // Without the right to search figures only these are missing.
      const broken = await open(
        contact,
        'link_broken',
        await server.connect('mcp', { rights: without('search_console', 'read') }),
      )
      assert.partialDeepStrictEqual(values(broken), {
        'Kaputtes Ziel': `${grills} (404), Linktext „Grills“`,
        'Ebenso verlinkt von': `${guide}, Linktext „Alle Grills“`,
      })
      assert.ok(!('Klicks von Google' in values(broken)))
      assert.match(broken.rationale ?? '', /„Seite nicht erreichbar“/)

      const gone = await open(grills, 'http_error')
      assert.deepEqual(
        gone.evidence.filter(({ label }) => label === 'Verlinkt von').map(({ value }) => value),
        [`${contact}, Linktext „Grills“`, `${guide}, Linktext „Alle Grills“`],
      )
      assert.equal(values(gone)['Titel am DAY'], 'Lindenhof Garten ' + grills)
      assert.match(gone.rationale ?? '', /„Interne Links auf Fehlerseiten“/)
    },
  )

  await suite.test('the app opens the same task', async () => {
    const { packageId } = await createPackage(t.app, owner, a, findingOn(guide, 'link_broken'))
    const { summary, stated, order } = await taskDetail(t.app, owner, a, packageId)
    assert.ok(stated.some(({ label, value }) => label === 'Kaputtes Ziel' && value))
    assert.equal(summary?.acceptance.length, 2)
    assert.equal(order?.writer, 'system')
    // It waits in the plan like before, nobody asked an agent.
    const board = await taskBoard(t.app, owner, a)
    assert.ok(!board.tasks.some((task) => task.packageId === packageId))
  })

  await suite.test('two findings of one fault name each other', async () => {
    type Row = { path: string; sameCause: { rule: string; total: number; pages: string[] } | null }
    const rowsOf = async (rule: string) =>
      dataOf<{ items: Row[] }>(await ask('audit_findings', { view: 'rule', auditId: 'latest', rule }))
        .items
    assert.deepEqual(
      (await rowsOf('link_broken')).map(({ path, sameCause }) => [path, sameCause]),
      [guide, contact].map((path) => [path, { rule: 'http_error', total: 1, pages: [grills] }]),
    )
    const [gone] = await rowsOf('http_error')
    assert.deepEqual(gone?.sameCause, { rule: 'link_broken', total: 2, pages: [contact, guide] })
    assert.ok((await rowsOf('title_missing')).every((row) => row.sameCause === null))
  })

  await suite.test('two audits count the same under the same name', async () => {
    type Figure = { metric: string; before: number | null; after: number | null }
    const { body } = await ask('audit_overview', { view: 'compare' })
    const { metrics, common } = body.data as {
      metrics: Figure[]
      common: { pages: number; metrics: Figure[] }
    }
    const of = (rows: Figure[], metric: string) => rows.find((row) => row.metric === metric)
    // Both audits read the same four addresses, so the later figures of both lists are the same.
    // The page about grills answers 404 now. Its earlier findings can no longer be checked, so the
    // whole audits name no earlier figure and only the comparable findings do.
    assert.equal(common.pages, 4)
    assert.ok(common.metrics.length >= 6)
    for (const row of common.metrics) {
      const whole = of(metrics, row.metric)
      assert.equal(whole?.after, row.after, row.metric)
      assert.equal(whole.before, null, row.metric)
      assert.notEqual(row.before, null, row.metric)
    }
    // One page answers 404, three pages have an error of any kind.
    assert.equal(of(metrics, 'http_errors')?.after, 1)
    assert.equal(of(metrics, 'pages_with_errors')?.after, 3)
    assert.equal(of(metrics, 'orphans')?.after, null)
    const gap = (body.missing as { fields: string[]; next?: string }[]).find(({ fields }) =>
      fields.includes('metrics.orphans'),
    )
    assert.match(gap?.next ?? '', /sitemap/)
  })

  await suite.test('a file needs no filter, and a wrong one is named', async () => {
    const file = (kind: string, filter?: object) =>
      ask('exports_create', { kind, format: 'json', filter })
    // Without a period the usual one of the list.
    assert.equal(dataOf<{ rows: number }>(await file('rankings.keywords')).rows, 0)
    const refused = async (kind: string, filter?: object) => {
      const { body } = await file(kind, filter)
      assert.equal(body.error, 'invalid_request')
      return body.fields
    }
    assert.deepEqual(await refused('reports.report', { reportId: randomUUID() }), [
      { path: 'filter.id', issue: 'required' },
      { path: 'filter.reportId', issue: 'unrecognized_keys', allowed: ['id'] },
    ])
    assert.deepEqual(await refused('knowledge.documents', { serach: 'x' }), [
      {
        ...{ path: 'filter.serach', issue: 'unrecognized_keys' },
        allowed: ['category', 'chamber', 'tag', 'state', 'search'],
      },
    ])
    type Kind = { kind: string; needs: string[]; filter?: { properties: object } }
    const kinds = async (kind?: string) =>
      dataOf<{ items: Kind[] }>(await ask('exports_create', { view: 'kinds', kind })).items
    const all = await kinds()
    assert.ok(all.length > 60 && all.every((row) => !('filter' in row)))
    const needs = (kind: string) => all.find((row) => row.kind === kind)?.needs
    assert.deepEqual([needs('rankings.keywords'), needs('reports.report')], [[], ['id']])
    const [report] = await kinds('reports.report')
    assert.deepEqual(Object.keys(report?.filter?.properties ?? {}), ['id'])
  })
  await suite.test('an empty answer or a refusal says why and what comes next', async () => {
    type Gap = { fields: string[]; reason: string; next?: string }
    const nextOf = async (name: string, args: object, by = program) => {
      const reply = await ask(name, args, by)
      dataOf(reply)
      const [gap] = reply.body.missing as Gap[]
      assert.ok(gap?.next, reply.text)
      return gap.next
    }
    // Only tools of this connection are named.
    const reading = await server.connect('mcp', { rights: presetRights('view') })
    for (const view of ['reviews', 'profiles', 'list']) {
      assert.match(await nextOf('local_businesses', { view }), /No business .*local_save.*local_preview/)
      const next = await nextOf('local_businesses', { view }, reading)
      assert.match(next, /No business .*in the app/)
      assert.doesNotMatch(next, /local_/)
    }
    assert.match(
      await nextOf('research_ideas', { view: 'ideas', search: 'balkon' }),
      /keyword_data_preview/,
    )
    const ideas = await nextOf('research_ideas', { view: 'ideas', search: 'balkon' }, reading)
    assert.doesNotMatch(ideas, /keyword_data_preview|research_start/)
    const [none] = (await guides('zzzz')).body.missing as Gap[]
    assert.match(none?.next ?? '', /whole list/)

    // The first call loads the towns. The second says so instead of a missing permission.
    type Towns = { state: string; blocked: string | null }
    const towns = { view: 'places', search: 'Potsdam', market: 'DE' }
    const place = async (by = program) => dataOf<Towns>(await ask('local_businesses', towns, by))
    assert.deepEqual(await place(reading), {
      market: 'DE',
      blocked: 'permission',
      state: 'none',
      places: [],
    })
    assert.match(await nextOf('local_businesses', towns, reading), /A person can start it/)
    for (let i = 0; i < 2; i++) {
      assert.partialDeepStrictEqual(await place(), { state: 'requested', blocked: null })
      assert.match(await nextOf('local_businesses', towns), /Ask again in a minute/)
    }
    // Nobody works on it: it ends, with the reason and the time of the next attempt.
    await t.admin.query('UPDATE data.market_place_load SET requested_at=requested_at-420000')
    assert.equal((await place()).state, 'failed')
    assert.match(
      await nextOf('local_businesses', towns),
      /did not answer\. The next attempt is possible from 20\d\d-.*operator/,
    )

    const words = { view: 'text', title: 'Zzzz', text: 'Qqqq wwww.' }
    assert.match(await nextOf('link_suggestions', words), /word for word/)

    const wish = { action: 'serp_pages', phrases: ['balkon'], market: 'DE', language: 'de' }
    const hinted = await ask('research_preview', wish)
    assert.equal(hinted.body.error, 'not_configured')
    assert.match(hinted.text, /operator .*keyword_data_preview/)
    const alone = await server.connect('mcp', { rights: without('keywords', 'buy') })
    assert.doesNotMatch((await ask('research_preview', wish, alone)).text, /keyword_data_preview/)

    // Who may not start a crawl is not sent to audit_start.
    type Plan = { ready: boolean; notReady: string | null; startIn: string }
    const plan = async (by = program) => dataOf<Plan>(await ask('audit_preview', { view: 'crawl' }, by))
    assert.equal((await plan(reading)).startIn, 'app')
    const mine = await plan()
    assert.equal(mine.startIn, 'here')
    assert.equal(mine.notReady === null, mine.ready)
  })
  await worker.close()
})

await test('a task from a ranking suggestion says what was lost, since when and until when', async (suite) => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const add = async (phrase: string, market: 'DE' | 'AT' = 'DE') => {
    const input = { ...keywords([{ phrase, topic: null }]), market }
    const { ids } = await importKeywords(t.app, owner, a, input)
    return ids[0] ?? assert.fail()
  }
  const measure = (id: KeywordId, day: number, place: number, path: string) => {
    const results = Array.from({ length: 50 }, (_, i) => ({
      ...{ absolute: i + 1, organic: i + 1, title: null },
      url: i + 1 === place ? page(path) : `https://www.rival${i + 1}.example/`,
    }))
    const value: Results = { depth: 50, results }
    return addReading(t.app, owner, a, {
      id,
      reading: { kind: 'serp', source: 'manual', costCents: 0, observedAt: at(day), value },
    })
  }
  const change = today - 10
  const bed = await add('Hochbeet bauen')
  await measure(bed, change - 3, 3, 'hochbeet')
  await measure(bed, change - 1, 9, 'hochbeet')
  await measure(bed, change, 9, 'hochbeet')
  // The same words in another market fell from another place.
  const abroad = await add('Hochbeet bauen', 'AT')
  await measure(abroad, change - 3, 1, 'hochbeet-at')
  await measure(abroad, change - 1, 15, 'hochbeet-at')
  await measure(abroad, change, 15, 'hochbeet-at')
  const lawn = await add('Rasen lüften')
  await measure(lawn, today - 2, 12, 'rasen')
  const source = await searchReport(t, change - 1, [
    { dimension: 'query', key: 'hochbeet bauen', impressions: [9500, 9000], clicks: [980, 470] },
  ])
  const pairs = ['hochbeet', 'hochbeet-at', 'rasen'].map((path, i) => ({
    page: page(path),
    name: i === 2 ? 'Rasen lüften' : 'Hochbeet bauen',
    impressions: 9000,
    clicks: 470,
    position: [9, 15, 12][i],
    previous: { impressions: 9500, clicks: i === 2 ? 470 : 980, position: [3, 1, 12][i] },
  }))
  const dates = {
    current: { from: '2026-03-01', to: '2026-03-28' },
    previous: { from: '2026-02-01', to: '2026-02-28' },
  }
  await t.admin.query(
    `UPDATE data.measurement_source SET snapshot=jsonb_set(jsonb_set(snapshot,'{current,period}',$3::jsonb),
       '{previous,period}',$4::jsonb)||$5::jsonb WHERE workspace_id=$1 AND id=$2`,
    [
      a,
      source,
      dates.current,
      dates.previous,
      {
        partial: false,
        totals: 'direct',
        queryPages: pairs,
        groups: {
          page: pairs.map(({ page, position, previous, clicks, impressions }) => ({
            name: page,
            position,
            previous,
            clicks,
            impressions,
          })),
        },
      },
    ],
  )

  await using server = await agentServer(t)
  const program = await server.connect('mcp')
  const ask = (name: string, args: object, by = program) => server.call(by, name, { site: a, ...args })
  type Suggested = { items: { id: string; title: string; facts: { position?: number } }[] }
  const suggested = async (phrase: string, position: number) =>
    dataOf<Suggested>(await ask('actions_list', { view: 'suggestions' })).items.find(
      ({ title, facts }) => title.includes(phrase) && facts.position === position,
    )?.id ?? assert.fail(phrase)
  const values = ({ evidence }: Brief) => Object.fromEntries(evidence.map((e) => [e.label, e.value]))
  const day = (n: number) =>
    new Date(at(n)).toLocaleDateString('de-DE', { dateStyle: 'medium', timeZone: 'UTC' })
  const open = async (id: string, by = program) => {
    const made = dataOf<{ task: string; status: string }>(
      await ask('actions_save', { action: 'create', suggestion: id }, by),
    )
    assert.equal(made.status, 'created')
    return dataOf<Brief>(await ask('actions_get', { taskId: made.task }))
  }

  await suite.test('both places with their days and the missing clicks', async () => {
    const brief = await open(await suggested('Hochbeet', 9))
    assert.match(brief.goal ?? '', /weiter nach vorn/)
    assert.match(brief.rationale ?? '', /^Die Website ist für dieses Keyword bei Google zurückgefallen/)
    assert.partialDeepStrictEqual(values(brief), {
      Keyword: 'Hochbeet bauen',
      'Mittlere Position davor': 3,
      'Mittlere Position': 9,
      [`Position am ${day(change)}`]: 9,
      Zeitraum: '01.03.2026 – 28.03.2026',
      'Klicks von Google über dieses Keyword': 470,
      'Klicks davor': 980,
      'Fehlende Klicks': 510,
    })
    assert.match(brief.acceptance[0] ?? '', /früheren Position/)
    // No agent starts on it by itself.
    assert.deepEqual([brief.writtenBy?.by, brief.proposed], ['system', null])
  })

  await suite.test('without a right its figures are left out, never zero', async () => {
    const limited = await server.connect('mcp', { rights: without('search_console', 'read') })
    const id = await suggested('Hochbeet', 15)
    const hidden = dataOf<Suggested>(await ask('actions_list', { view: 'suggestions' }, limited))
    assert.ok(!hidden.items.some((item) => item.id === id))
    const brief = await open(id)
    const masked = dataOf<Brief>(await ask('actions_get', { taskId: brief.task.id }, limited))
    assert.ok(!Object.keys(values(masked)).some((label) => /Klicks/.test(label)))
  })

  await suite.test('the app writes the same words, bought figures stay closed to programs', async () => {
    const { suggestions } = await createDataWork(t.app, owner, a, {})
    assert.ok(suggestions && suggestions.length === 1)
    const { packages, created } = await createDataWork(t.app, owner, a, {
      refs: suggestions.map((row) => row.ref),
    })
    assert.equal(created, 1)
    const task = packages.find(
      ({ before }) =>
        before.state === 'retained' &&
        before.snapshot.source === 'ranking' &&
        before.snapshot.keyword === 'Rasen lüften',
    )
    assert.ok(task)
    const { summary, stated } = await taskDetail(t.app, owner, a, task.packageId)
    assert.match(summary?.rationale ?? '', /hinter der ersten Ergebnisseite/)
    assert.equal(summary?.acceptance.length, 1)
    const place = { label: `Position am ${day(today - 2)}`, value: 12 }
    assert.ok(stated.some(({ label, value }) => label === place.label && value === place.value))
    const read = async () =>
      dataOf<Brief>(await ask('actions_get', { taskId: task.packageId })).evidence.length
    assert.ok((await read()) > 0)
    // The reading came with an order this installation may not hand to programs.
    const { order } = await partialTrackingOrder(t, [lawn], at(today - 2))
    await t.admin.query('ALTER TABLE data.keyword_reading DISABLE TRIGGER USER')
    await t.admin.query(
      "UPDATE data.keyword_reading SET order_id=$1,source='provider' WHERE keyword_id=$2",
      [order, lawn],
    )
    assert.equal(await read(), 0)
  })
})
