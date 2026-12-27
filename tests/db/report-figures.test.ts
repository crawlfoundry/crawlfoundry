// A report and the single answers read the same stored data, so they name the same figures.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId, type AreaMeasurement } from '@crawlfoundry/contracts/documents'
import type { KeywordId, Results } from '@crawlfoundry/contracts/keywords'
import { shiftDay, windowEnding } from '@crawlfoundry/contracts/monitoring'
import {
  buildChapters,
  reportParts,
  reportSections,
  reportText,
  reportTitle,
} from '@crawlfoundry/contracts/shared-reports'
import { addReading, importKeywords, reports, storeDocument } from '@crawlfoundry/core'
import { agentServer, type Reply } from '../agent.ts'
import { areaFixture } from '../area-fixture.ts'
import { setup } from '../setup.ts'
import { connectSearch } from './index-fixture.ts'
import { buy, linking } from './market-lists-fixture.ts'
import {
  connectVisitors,
  savePeriod,
  search,
  storeReport,
  through,
  traffic,
} from './measured-fixture.ts'

const day = 86400000
const iso = (time: number) => new Date(time).toISOString().slice(0, 10)
type Metric = { label: string; value: string; previous?: string; change?: string }
type Section = { chapter: string; text?: string; metrics?: Metric[]; table?: { rows: string[][] } }
type Preview = { sections: Section[] }
type Missing = { fields: string[]; reason: string; next?: string }
const world = async (use: AsyncDisposableStack) => {
  const t = use.use(await setup())
  const server = use.use(await agentServer(t))
  await t.admin.query("UPDATE app.workspace SET domain='garten.example' WHERE id=$1", [t.fixture.a])
  const program = await server.connect('mcp')
  const read = (reply: Reply) => {
    assert.equal(reply.status, 200, reply.text)
    const { data, missing, period } = reply.body
    return { data, missing: missing as Missing[], period }
  }
  const ask = async <T>(name: string, args: object) => {
    const answer = read(await server.call(program, name, args))
    return { ...answer, data: answer.data as T }
  }
  const report = async (args: object) => {
    const answer = await ask<Preview>('reports_get', { view: 'preview', rows: 10, ...args })
    const chapter = (key: string) => answer.data.sections.find((s) => s.chapter === key)
    const why = (field: string) => answer.missing.find(({ fields }) => fields.includes(field))
    return { ...answer, chapter, why }
  }
  return { t, ask, report }
}
const march = { from: '2026-03-01', to: through }
const before = { from: '2026-01-29', to: '2026-02-28' }
// Clicks grow with the day of the month, visits stay the same.
const days = ({ from, to }: { from: string; to: string }) => {
  const list = Array.from({ length: 90 }, (_, i) => shiftDay(from, i)).filter((date) => date <= to)
  return {
    search: list.map((date) => ({
      ...{ date, clicks: 100 + Number(date.slice(5, 7)) * 7, impressions: 900, position: 5 },
    })),
    visitors: list.map((date) => ({
      ...{ date, visitors: 2, visits: 2, views: 3, bounce: 50, duration: 30 },
    })),
  }
}
// Two errors, three warnings and four notices, which are stored as warnings.
async function audited(t: Awaited<ReturnType<typeof setup>>, at: number) {
  const [operation, result] = [randomUUID(), randomUUID()]
  const none = { ok: 10, redirect: 0, clientError: 0, serverError: 0, unknown: 0 }
  const stats = {
    ...{ version: 1, checked: 10, errors: 2, affected: 7, indexable: 10, noindex: 0, http: none },
    rules: { title_missing: 2, description_missing: 3, title_long: 4 },
    levels: { error: 2, warning: 3, notice: 2 },
    canonical: { self: 10, other: 0, none: 0, problem: 0, unmeasured: 0 },
    hreflang: { with: 0, problems: 0, without: 10 },
    ...{ markup: { measured: 10, with: 0, attention: 0 }, sitemap: null, links: null },
    ...{ depth: null, structure: null },
  }
  // Publication expects a leased worker, so the result is stored directly.
  const tables = ['jobs.operation', 'data.audit']
  for (const table of tables) await t.admin.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
  await t.admin.query(
    `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
       result_id,price_version,access_revision,number)
     SELECT $1,w.organization_id,w.id,w.customer_id,$5,'{"mode":"http","pageLimit":50}',$3,'completed',$4,1,'stamp',900
     FROM app.workspace w WHERE w.id=$2`,
    [operation, t.fixture.a, at, result, t.fixture.owner.subject],
  )
  await t.admin.query(
    `INSERT INTO data.audit(id,workspace_id,operation_id,domain,revision,checked_at,page_limit,pages_checked,
       finding_count,warning_count,coverage,interrupted,source,next_action,rule_version,stats,number)
     VALUES ($1,$2,$3,'garten.example',900,$4,50,10,9,7,'complete',false,'http','review_findings',13,$5,900)`,
    [result, t.fixture.a, operation, at, stats],
  )
  for (const table of tables) await t.admin.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
}
const sum = (rows: { clicks: number }[]) => rows.reduce((all, { clicks }) => all + clicks, 0)

await test('a month compares with the one before, in the report as in the single answers', async (suite) => {
  await using use = new AsyncDisposableStack()
  const { t, ask, report } = await world(use)
  const { a, owner } = t.fixture
  const [google, counter] = [await connectSearch(t, a, owner.subject), await connectVisitors(t, a)]
  // The stored report reaches back to January 31, two days short of the comparison.
  await storeReport(t, google, search)
  await suite.test('days that are not stored leave a reason, not a gap', async () => {
    const short = await report(march)
    assert.equal(short.why('search.previous')?.reason, 'no_comparison')
    assert.equal(short.why('search.table')?.reason, 'not_delivered')
    assert.equal(short.chapter('search')?.metrics?.[0]?.previous, undefined)
  })

  await suite.test('a month with a single day does not look like a collapse', async () => {
    type Row = { from: string; to: string; known?: number }
    const span = { from: '2026-01-01', to: through }
    for (const name of ['search_performance', 'visitors'])
      for (const interval of ['month', 'week']) {
        const { data } = await ask<{ series: Row[] }>(name, { ...span, interval })
        const stored = await ask<{ series: Row[] }>(name, { ...span, interval: 'day' })
        const inside = ({ from, to }: Row) =>
          stored.data.series.filter((row) => row.from >= from && row.from <= to).length
        assert.ok(data.series.length > 1, name)
        for (const row of data.series) {
          const length = (Date.parse(row.to) - Date.parse(row.from)) / day + 1
          const expected = inside(row) < length ? inside(row) : undefined
          assert.equal(row.known, expected, `${name} ${interval} ${row.from}`)
        }
        assert.ok(
          data.series.some(({ known }) => known),
          `${name} ${interval}`,
        )
        for (const row of stored.data.series) assert.ok(!('known' in row), name)
      }
  })

  const long = windowEnding(Date.parse(through), 90).current
  const rows = days(long)
  const values = { clicks: sum(rows.search), impressions: 81000, position: 5 }
  await savePeriod(t, google, 90, {
    ...{ kind: 'search', previous: null },
    current: { period: long, values, days: rows.search },
  })
  await savePeriod(t, counter, 90, {
    ...{ kind: 'traffic', previous: null },
    current: { period: long, values: traffic.current.values, days: rows.visitors },
  })
  type Figures = Record<string, number>
  type Performance = { figures: Figures; before: Figures; change: Figures }
  await suite.test('the same clicks, impressions, visits and views', async () => {
    const found = await report(march)
    assert.deepEqual(found.period, { ...march, compare: before, interval: null })
    for (const [name, chapter, keys] of [
      ['search_performance', 'search', ['clicks', 'impressions']],
      ['visitors', 'visitors', ['visits', 'views']],
    ] as const) {
      const { data } = await ask<Performance>(name, march)
      const metrics = found.chapter(chapter)?.metrics ?? []
      const shown = metrics.map((m) => [m.value, m.previous].map((v) => Number(v?.replaceAll('.', ''))))
      for (const key of keys) {
        const pair = [data.figures[key], data.before[key]]
        assert.ok(
          shown.some((row) => row.join() === pair.join()),
          `${key} ${pair.join()} in ${JSON.stringify(metrics)}`,
        )
      }
      assert.equal(found.why(chapter + '.previous'), undefined)
    }
  })
  await suite.test('people of several days are no missing measurement', async () => {
    // They cannot be added up.
    const { missing } = await ask<object>('visitors', march)
    const people = missing.find(({ fields }) => fields.includes('figures.visitors'))
    assert.equal(people?.reason, 'not_delivered')
    assert.match(people?.next ?? '', /count twice/)
  })
  await suite.test('only what moved: the clicks, not the visits that stayed the same', async () => {
    const moved = await report({ ...march, depth: 'changes' })
    assert.ok(moved.chapter('search'))
    for (const { metrics = [] } of moved.data.sections)
      for (const { label, value, previous } of metrics) assert.notEqual(value, previous, label)
    assert.equal(moved.chapter('visitors'), undefined)
    assert.equal(moved.why('visitors')?.reason, 'nothing_found')
  })
  await suite.test('the first call names the biggest loss as well', async () => {
    type Overview = { areas: { figures: { name: string; value: number; previous?: number }[] }[] }
    const { data } = await ask<Overview>('sites_overview', { areas: ['search_console', 'visitors'] })
    for (const { figures } of data.areas)
      for (const { name, previous } of figures) assert.equal(typeof previous, 'number', name)
  })
})

await test('movers, local shares and the audit of a report are those of their own answers', async (suite) => {
  await using use = new AsyncDisposableStack()
  const { t, ask, report } = await world(use)
  const { a, owner } = t.fixture
  const now = Date.now()
  const span = { from: iso(now - 29 * day), to: iso(now) }
  await audited(t, now - 3 * day)
  const { ids } = await importKeywords(t.app, owner, a, {
    ...{ market: 'DE', language: 'de', engine: 'google', device: 'desktop', location: null },
    ...{ source: 'manual', list: null, tracked: true, maximumCents: 0 },
    entries: ['hochbeet bauen', 'rosen'].map((phrase) => ({ phrase, topic: null })),
  })
  const place = (position: number): Results => ({
    depth: 10,
    results: Array.from({ length: 10 }, (_, i) => ({
      ...{ absolute: i + 1, organic: i + 1, title: 'Titel' },
      url: i + 1 === position ? 'https://garten.example/beet' : `https://andere${i}.example/`,
    })),
  })
  // The loss lies before the last measurement, so that one alone shows no movement.
  for (const [ago, lost, won] of [
    [40, 3, 8],
    [20, 9, 5],
    [2, 9, 5],
  ] as const)
    for (const [i, position] of [lost, won].entries())
      await addReading(t.app, owner, a, {
        id: ids[i] as KeywordId,
        reading: {
          ...{ kind: 'serp', source: 'manual', costCents: 0, observedAt: now - ago * day },
          value: place(position),
        },
      })
  const store = (body: AreaMeasurement) =>
    storeDocument(t.app, owner, a, {
      ...{ id: DocumentId.parse(randomUUID()), title: 'Mitte', version: null, maximumCents: 0 },
      body,
    })
  const later = { ...areaFixture(now - 2 * day), domain: 'garten.example' }
  const earlier = { ...areaFixture(now - 20 * day), domain: 'garten.example' }
  const [open, lost] = later.points
  assert.ok(open && lost)
  open.urls = null
  lost.urls = ['https://a.example/', 'https://b.example/', 'https://c.example/']
  await store(earlier)
  await store(later)

  const found = await report(span)
  type Overview = {
    areas: { area: string; figures: { name: string; value: number; previous?: number }[] }[]
  }
  const { data } = await ask<Overview>('sites_overview', { areas: ['local', 'audit'], ...span })
  const figure = (name: string) =>
    data.areas.flatMap(({ figures }) => figures).find((row) => row.name === name)
  const shown = (chapter: string, label: string) =>
    found.chapter(chapter)?.metrics?.find((metric) => metric.label === label)?.value
  await suite.test('winners and losers since the start of the period', async () => {
    type Movers = { items: { phrase: string; position: number | null; previousPosition: number }[] }
    const movers = await ask<Record<string, unknown> & Movers>('rankings_get', {
      view: 'movers',
      ...span,
    })
    const text = JSON.stringify(movers.data)
    for (const phrase of ['hochbeet bauen', 'rosen']) assert.match(text, new RegExp(phrase))
    assert.deepEqual(
      found.chapter('movers')?.table?.rows.map((row) => row.slice(0, 3)),
      [
        ['hochbeet bauen', '3', '9'],
        ['rosen', '8', '5'],
      ],
    )
  })
  await suite.test('the local share counts measured points of the newest measurement', () => {
    assert.equal(shown('local', 'In Top 3'), figure('points_top3')?.value + '\u00a0%')
    // Both measurements stand in the table, each with its day.
    const local = found.chapter('local')?.table?.rows ?? []
    assert.equal(new Set(local.map((row) => row.join())).size, 2)
    assert.equal(typeof figure('points_top3')?.previous, 'number')
  })
  await suite.test('health and warnings of the audit, named in the summary', () => {
    assert.equal(shown('health', 'Health Score'), figure('health_score')?.value + '/100')
    assert.equal(shown('health', 'Warnungen'), String(figure('warnings')?.value))
    // A quantity never reads like a result.
    const summary = found.chapter('summary')?.metrics?.map(({ label }) => label) ?? []
    assert.ok(summary.includes('Website-Zustand · Health Score'), summary.join())
  })
})

// Bought lists as in the backlinks area: one strong domain left, a weaker one came.
type Referrer = [domain: string, links: number, rank: number, since: number]
const stayed: Referrer[] = [
  ['naturgarten.example', 40, 388, 540],
  ['alpen.example', 3, 120, 700],
]
const left: Referrer[] = [
  ['zaun.example', 1, 150, 300],
  ['gartenmagazin.example', 4, 640, 620],
]
const came: Referrer = ['stadtblatt.example', 1, 350, 12]
async function boughtLinks(t: Awaited<ReturnType<typeof setup>>, simulated: boolean) {
  const accounts: string[] = []
  for (const [ago, rows] of [
    [32, [...stayed, ...left]],
    [2, [...stayed, came]],
  ] as const) {
    const lists = [
      linking(
        rows.map(([domain, links, rank, since]) => ({
          ...{ domain, links, rank, first: iso(Date.now() - since * day) },
        })),
      ),
      {
        ...{ delivery: 'purchase', total: 1 },
        report: {
          type: 'linkTotals',
          rows: [{ links: rows.reduce((n, [, links]) => n + links, 0), domains: rows.length }],
        },
      },
    ]
    for (const body of lists)
      accounts.push((await buy(t, t.fixture.a, 'linkReport', ago, body, { simulated })).account)
  }
  return accounts
}
const imported = () => ({
  ...{ kind: 'links' as const, domain: 'garten.example', partial: false },
  date: iso(Date.now() - 5 * day),
  links: [
    {
      ...{ from: 'https://eigen.example/', to: 'https://garten.example/', anchor: null },
      ...{ follow: true, first: iso(Date.now() - 400 * day), lost: null },
    },
  ],
})
// The supplier allows reports for this client.
async function agreed(
  t: Awaited<ReturnType<typeof setup>>,
  accounts: string[],
  { org, site, customer }: { org: string; site: string; customer: string },
) {
  const ids = accounts.map(() => randomUUID())
  for (const [i, account] of accounts.entries())
    await t.admin.query(
      `INSERT INTO billing.supplier_contract(id,epoch,mode,organization_id,workspace_id,supplier,account_hash,
         channel,product,recipient,reference,evidence_hash,expires_at)
       VALUES($1,$2,'selfhost',$3,$4,'dataforseo',$5,'report','marketLinks',$6,'test',$7,$8)`,
      [
        ...[ids[i], t.epoch, org, site, account, customer],
        ...[randomUUID().replaceAll('-', '').repeat(2), Date.now() + 60000],
      ],
    )
  return ids
}
const lastDays = () => ({ from: iso(Date.now() - 29 * day), to: iso(Date.now()) })
type Steps = { steps: { code: string; text: string }[] }

await test('a report reads the links of the backlinks page and names the biggest loss', async () => {
  await using use = new AsyncDisposableStack()
  const { t, ask, report } = await world(use)
  const empty = await report({ ...lastDays(), chapters: ['links'] })
  assert.equal(empty.why('links')?.reason, 'not_measured')
  // Another competitor would bring no links.
  const { steps } = empty.data as Preview & Steps
  assert.deepEqual(
    steps.map(({ code }) => code),
    ['read_links'],
  )
  await boughtLinks(t, true)
  const found = await report(lastDays())
  const links = found.chapter('links')
  type Summary = Record<'totals' | 'before', { links: number; linkingDomains: number }>
  const { data } = await ask<Summary>('backlinks_get', { view: 'summary', domain: 'garten.example' })
  const metric = (label: string) => links?.metrics?.find((row) => row.label === label)
  assert.partialDeepStrictEqual(metric('Backlinks'), {
    ...{ value: String(data.totals.links), previous: String(data.before.links) },
  })
  assert.partialDeepStrictEqual(metric('Verweisende Domains'), {
    ...{ value: String(data.totals.linkingDomains), previous: String(data.before.linkingDomains) },
  })
  assert.equal(metric('Verlorene Domains')?.value, '2')
  assert.match(links?.text ?? '', /Größter Verlust ist gartenmagazin\.example mit der Autorität 64/)
  assert.deepEqual(
    links?.table?.rows.map((row) => row.slice(0, 3)),
    [
      ['gartenmagazin.example', '64', 'Verloren'],
      ['zaun.example', '15', 'Verloren'],
      ['stadtblatt.example', '35', 'Neu'],
    ],
  )
  assert.equal(found.why('links'), undefined)
  const changes = await report({ ...lastDays(), depth: 'changes' })
  assert.equal(changes.chapter('links')?.table?.rows[0]?.[0], 'gartenmagazin.example')
})

await test('bought links stay out of a report until the agreement covers it', async (suite) => {
  await using use = new AsyncDisposableStack()
  const { t, report } = await world(use)
  const { a, org, owner, customerA } = t.fixture
  const accounts = await boughtLinks(t, false)
  // The release check answers no for everything while the installation is unknown.
  await t.admin.query(
    "SELECT set_config('cf.epoch',epoch::text,false),set_config('cf.policy',policy,false) FROM app.installation",
  )
  const settings = { language: 'de' as const, chapters: ['links' as const] }
  const inApp = () => reports.preview(t.app, owner, a, { period: lastDays(), settings })
  const released = async (links: 'own' | 'bought') => {
    const period = lastDays()
    const section = { chapter: 'links', links, date: period.to }
    const { rows } = await t.admin.query<{ free: boolean }>(
      "SELECT app.report_channel($1,$2,'report',$3) AS free",
      [a, { period, sections: [section] }, customerA],
    )
    return rows[0]?.free
  }
  await suite.test('the reason is the agreement, in the app and for a program', async () => {
    const { body, missing, withheld } = await inApp()
    assert.deepEqual([body, missing], [null, []])
    assert.deepEqual(withheld, [{ chapter: 'links', reason: 'not_shared' }])
    const found = await report({ ...lastDays(), chapters: ['links'] })
    assert.equal(found.why('links')?.reason, 'not_shared')
    // While the administrator allowed programs nothing at all, that comes first.
    assert.match(found.why('links')?.next ?? '', /administrator/)
    assert.deepEqual((found.data as Preview & Steps).steps, [])
    // A report that shows such lists all the same never leaves.
    assert.deepEqual([await released('bought'), await released('own')], [false, true])
  })
  await suite.test('an imported list of their own goes in', async () => {
    await storeDocument(t.app, owner, a, {
      ...{ id: DocumentId.parse(randomUUID()), title: 'Eigene', version: null, maximumCents: 0 },
      body: imported(),
    })
    const { body, withheld } = await inApp()
    assert.match(JSON.stringify(body?.sections[0]?.metrics), /Verweisende Domains","value":"1"/)
    assert.equal(withheld, undefined)
    assert.ok((await report({ ...lastDays(), chapters: ['links'] })).chapter('links'))
  })
  await suite.test('with the agreement for reports the bought lists count', async () => {
    await agreed(t, accounts, { org, site: a, customer: customerA })
    const { body } = await inApp()
    assert.match(body?.sections[0]?.text ?? '', /gartenmagazin\.example/)
    assert.equal(await released('bought'), true)
  })
})

await test('only the server says where the links of a report come from', async (suite) => {
  await using use = new AsyncDisposableStack()
  const { t } = await world(use)
  const { a, org, owner, customerA } = t.fixture
  await t.admin.query(
    "SELECT set_config('cf.epoch',epoch::text,false),set_config('cf.policy',policy,false) FROM app.installation",
  )
  const accounts = await boughtLinks(t, false)
  const period = lastDays()
  const figures = {
    ...{ heading: 'Backlinks', date: period.to, text: 'Größter Verlust ist gartenmagazin.example.' },
    metrics: [
      { label: 'Verweisende Domains', value: '3', previous: '4', change: '-25 %' },
      { label: 'Backlinks', value: '44', previous: '48' },
    ],
  }
  type Body = Extract<Parameters<typeof storeDocument>[3], { body: unknown }>['body']
  const saved = async (
    body: object,
    id = DocumentId.parse(randomUUID()),
    version: number | null = null,
    title = 'Bericht',
  ) => {
    const { version: next } = await storeDocument(t.app, owner, a, {
      ...{ id, title, version, maximumCents: 0 as const },
      body: { kind: 'report', period, intro: 'Monat', draft: true, ...body } as Body,
    })
    return { id, version: next }
  }
  const leaves = async (id: string) => {
    const { rows } = await t.admin.query<{ free: boolean }>(
      "SELECT app.report_channel(workspace_id,body,'report',$2) AS free FROM data.document WHERE id=$1",
      [id, customerA],
    )
    return rows[0]?.free
  }
  const old = { from: '2020-01-01', to: '2020-01-31' }
  for (const [name, section, body = {}] of [
    ['another source', { chapter: 'links', source: 'Backlinks' }],
    ['another language', { chapter: 'links', source: 'Base de liens' }],
    ['an old kind of section', { part: 'backlinks', source: 'Backlinks' }],
    ['a claimed origin', { chapter: 'links', source: 'Backlinks', links: 'own' }],
    ['another period', { chapter: 'links', source: 'Backlinks', date: old.to }, { period: old }],
    [
      'another period and origin',
      { part: 'backlinks', source: 'x', date: old.to, links: 'bought' },
      { period: old },
    ],
    ['no kind at all', { source: 'Eigener Text' }],
  ] as [string, object, object?][])
    await suite.test(`bought figures under ${name} stay`, async () => {
      const { id } = await saved({ ...body, sections: [{ ...figures, ...section }] })
      assert.equal(await leaves(id), false)
    })
  await suite.test('a report from before the origin was stored counts as bought', async () => {
    const { id } = await saved({ sections: [{ ...figures, chapter: 'links', source: 'Backlinks' }] })
    await t.admin.query("UPDATE data.document SET body=body#-'{sections,0,links}' WHERE id=$1", [id])
    assert.equal(await leaves(id), false)
  })
  await suite.test('bought lists keep their origin through edits and copies', async () => {
    const agreements = await agreed(t, accounts, { org, site: a, customer: customerA })
    const id = DocumentId.parse(randomUUID())
    const settings = { language: 'de' as const, chapters: ['links' as const] }
    const { version } = await reports.create(t.app, owner, a, { id, period, settings, draft: true })
    assert.equal(await leaves(id), true)
    const sections = [{ from: 0, heading: 'Eigene Links', text: 'Quelle Backlinks' }]
    await reports.update(t.app, owner, a, { id, version, sections })
    const copy = DocumentId.parse(randomUUID())
    await reports.copy(t.app, owner, a, { from: id, id: copy })
    for (const agreement of agreements)
      await t.admin.query('UPDATE billing.supplier_contract SET revoked_at=issued_at+1 WHERE id=$1', [
        agreement,
      ])
    assert.deepEqual([await leaves(id), await leaves(copy)], [false, false])
  })
  await suite.test('the editor of the app sends an imported list, and it goes out', async () => {
    await storeDocument(t.app, owner, a, {
      ...{ id: DocumentId.parse(randomUUID()), title: 'Eigene', version: null, maximumCents: 0 },
      body: imported(),
    })
    const { site, readings } = await reports.snapshot(t.app, owner, a, { period })
    for (const language of ['de', 'en'] as const) {
      const parts = reportParts(site, readings, language, 'Tracking')
      const chapters = buildChapters(site, readings, language, 'full', 'seo')
      for (const section of [
        ...reportSections(parts, period, language),
        ...chapters.map((chapter) => chapter.section),
      ].filter((s) => s.part === 'backlinks' || s.chapter === 'links')) {
        const title = reportTitle(language, undefined, period)
        const intro = reportText(language)('rpDefaultIntro', { domain: site.domain })
        const custom = await saved({ language, sections: [section] })
        assert.equal(await leaves(custom.id), false)
        const { id, version } = await saved(
          { language, intro, sections: [section] },
          undefined,
          null,
          title,
        )
        assert.equal(await leaves(id), true, JSON.stringify(section))
        // The same section with a figure of the bought list.
        const metrics = section.metrics?.map((metric, i) => (i ? metric : { ...metric, value: '44' }))
        await saved({ language, intro, sections: [{ ...section, metrics }] }, id, version, title)
        assert.equal(await leaves(id), false)
      }
    }
  })
})
