// Lost links, the strongest link of each domain and the links of one domain are lists of their own.
// None stands in for the list of all links, in what is shown, compared, bought or handed out.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  BacklinkTable,
  sameBacklinkList,
  type BacklinkTableQuery,
} from '@crawlfoundry/contracts/backlinks'
import { windowEnding } from '@crawlfoundry/contracts/monitoring'
import { exportService, exportSources, policy } from '@crawlfoundry/core'
import { backlinkService } from '@crawlfoundry/core/backlinks'
import { competitorInsightService } from '@crawlfoundry/core/competitor-insights'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { linkCheckService } from '@crawlfoundry/core/link-checks'
import { linkInsightService } from '@crawlfoundry/core/link-insights'
import { openDatabase, work, type Database } from '@crawlfoundry/database'
import { agentServer, toQuery } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'
import { connectSearch } from './index-fixture.ts'
import { playedSupplier } from './market-channel-fixture.ts'
import { buy, date, linking, save } from './market-lists-fixture.ts'
import { result, savePeriod, searchOn, searchSeries, storeReport, through } from './measured-fixture.ts'

const domain = 'garten.example'
const link = (from: string, extra: object = {}) => ({
  ...{ from: 'https://' + from, to: 'https://garten.example/rosen', anchor: 'Rosen' },
  ...{ follow: true, first: date(300), lost: null, ...extra },
})
type Kind = { partial?: boolean; total?: number; linkScope?: string; lostOnly?: true }
const list = (t: TestSystem, ago: number, links: object[], extra: Kind = {}) =>
  buy(t, t.fixture.a, 'marketLinks', ago, {
    ...{ delivery: 'purchase', globalLinks: true, partial: true, total: links.length },
    ...{ links, ...extra },
  })
const reader = (t: TestSystem) => {
  const service = backlinkService(t.app)
  return async (query: Partial<BacklinkTableQuery> = {}) => {
    const input = { domain, span: 30, table: 'links', sort: 'from', descending: false, ...query }
    const table = await service.table(t.fixture.owner, t.fixture.a, input as BacklinkTableQuery)
    assert.ok(table.table === 'links')
    const rows = table.rows.map((row) => [row.from.slice('https://'.length), row.state])
    return { ...table, short: rows }
  }
}

// The same data on an installation that passes supplier data on by the terms of its lists.
async function connected(t: TestSystem, end: AsyncDisposableStack) {
  await t.admin.query('ALTER TABLE app.installation DISABLE TRIGGER service_mode_fixed')
  await t.admin.query("UPDATE app.installation SET service_mode='connect-local'")
  await t.admin.query('ALTER TABLE app.installation ENABLE TRIGGER service_mode_fixed')
  return end.adopt(
    await openDatabase({
      ...{ url: t.urls.app, role: 'app', epoch: t.epoch, policy, serviceMode: 'connect-local' },
    }),
    (db) => db.close(),
  )
}

await test('an own-domain-only import leaves the day open for preview and saving', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const service = backlinkService(t.app)
  const entry = { date: date(1), preview: false, links: [], pages: [] }
  const site = (domain: string) => ({ domain, pages: 2, targets: 1 })
  const empty = await service.importSearch(owner, a, { ...entry, sites: [site(domain)] })
  assert.equal(empty.domains, 0)
  const sites = [site('quelle.example')]
  for (const preview of [true, false]) {
    const receipt = await service.importSearch(owner, a, { ...entry, sites, preview })
    assert.equal(receipt.saved, !preview)
    assert.equal(receipt.added, 1)
    assert.deepEqual(receipt.sample, [{ ...sites[0], known: [] }])
  }
  const next = await service.importSearch(owner, a, {
    ...entry,
    preview: true,
    sites: [],
    pages: [{ url: 'https://' + domain + '/rosen', links: 1, domains: 1 }],
  })
  assert.equal(next.known, 1)
  assert.equal(next.sample[0]?.domain, 'quelle.example')
})

await test('an import in the trash must be restored before replacing that day', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const service = backlinkService(t.app)
  const entry = {
    date: date(1),
    preview: false,
    sites: [{ domain: 'quelle.example', pages: 1, targets: 1 }],
    links: [],
    pages: [],
  }
  await service.importSearch(owner, a, entry)
  await linkInsightService(t.app).removeImport(owner, a, { day: entry.date })
  for (const preview of [true, false])
    await assert.rejects(service.importSearch(owner, a, { ...entry, preview }), { code: 'conflict' })
  const kept = await t.admin.query(
    "SELECT item FROM app.trash_entry WHERE owner=$1 AND kind='backlinks.import' AND item=$2",
    [a, entry.date],
  )
  assert.equal(kept.rowCount, 1)
})

await test('pages with clicks are matched against older saved targets too', async () => {
  await using t = await setup()
  await list(t, 3, [link('eins.example/a', { to: 'https://www.garten.example/alt/' })])
  await list(t, 1, [link('zwei.example/b')])
  const service = backlinkService(t.app)
  await service.importSearch(t.fixture.owner, t.fixture.a, {
    date: date(2),
    preview: false,
    sites: [],
    links: [],
    pages: [{ url: 'https://garten.example/import', links: 1, domains: null }],
  })
  const result = await service.view(t.fixture.owner, t.fixture.a, {
    domain,
    span: 30,
    clicked: [domain + '/alt', domain + '/rosen', domain + '/import', domain + '/neu'],
  })
  assert.deepEqual(result.unlinked, [domain + '/neu'])
  assert.equal(result.partialTargets, true)
})

await test('stored clicks use only the current website and the selected period', async () => {
  await using t = await setup()
  const { a, owner, other } = t.fixture
  await list(t, 1, [link('eins.example/a')])
  const source = await connectSearch(t, a, owner.subject)
  const report = searchOn(domain)
  report.groups.page?.push(result('https://' + domain + '/ohne-klick', [0, 3, 5]))
  await storeReport(t, source, report)
  const service = backlinkService(t.app)
  const query = { domain, span: 30, clicked: 'stored' } as const
  const view = await service.view(owner, a, query)
  assert.deepEqual(view.unlinked, [domain + '/scheren'])
  const week = () => service.view(owner, a, { ...query, span: 7 })
  assert.deepEqual((await week()).unlinked, [])
  const path = 'öl'.repeat(450)
  const page = [result('https://www.' + domain + '/' + path + '/', [1, 2, 3])]
  await savePeriod(t, source, 7, {
    kind: 'search',
    current: searchSeries(windowEnding(Date.parse(through), 7).current, 1),
    previous: null,
    breakdown: { groups: { page }, partial: true },
  })
  assert.deepEqual((await week()).unlinked, [domain + '/' + encodeURIComponent(path)])
  await assert.rejects(service.view(other, a, query), { code: 'not_found' })
  await assert.rejects(service.view(owner, a, { ...query, at: date(1) }), { code: 'invalid_request' })
  await assert.rejects(service.view(owner, a, { ...query, domain: 'fremd.example' }), {
    code: 'invalid_request',
  })
})

await test('two deliveries of equal length on the same day never form one file', async () => {
  await using t = await setup()
  const read = reader(t)
  const delivery = (source: string) =>
    list(
      t,
      1,
      Array.from({ length: 12 }, (_, i) => link(source + '.example/' + i)),
    )
  await delivery('eins')
  const first = await read({ size: 10 })
  const second = await read({ size: 10, page: 2 })
  assert.equal(second.rows.length, 2)
  assert.ok(sameBacklinkList(first, second))
  await delivery('zwei')
  const next = await read({ size: 10, page: 2 })
  assert.ok(next.rows[0]?.from.includes('zwei.example'))
  assert.deepEqual([next.date, next.total], [first.date, first.total])
  assert.notEqual(next.listId, first.listId)
  assert.equal(sameBacklinkList(first, next), false)
})

await test('replacing the extra links after the last part stops the backlink file', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const delivery = randomUUID()
  for (let page = 1; page <= 11; page++) {
    const rows = Array.from({ length: 100 }, (_, i) => link(`list-${page}.example/${i}`))
    const { id } = await list(t, 1, rows, { total: 3000 })
    await t.admin.query('UPDATE data.domain_observation SET delivery=$2,page=$3 WHERE document_id=$1', [
      id,
      delivery,
      page,
    ])
  }
  const extra = (path: string) =>
    list(t, 1, [link('extra.example/' + path)], { linkScope: 'extra.example' })
  await extra('old')
  let replace = false
  const sources: string[] = []
  const db: Database = {
    ...t.app,
    read: async (actor, run) => {
      const value = await t.app.read(actor, run)
      const page = BacklinkTable.safeParse(value).data
      if (page?.table === 'links') {
        const from = page.rows[0]?.from ?? ''
        sources.push(from)
        replace = from.startsWith('https://list-11.example/')
      }
      if (replace && value && typeof value === 'object' && 'allowed' in value) {
        replace = false
        await extra('new')
      }
      return value
    },
  }
  const files = exportService(t.app, exportSources(db))
  const input = { kind: 'backlinks.links', filter: { domain, span: 30 } }
  await assert.rejects(files.create(owner, a, input), { code: 'conflict' })
  assert.match(sources.at(-2) ?? '', /^https:\/\/list-11\.example\//)
  assert.equal(sources.at(-1), 'https://extra.example/new')
  const retry = exportService(t.app, exportSources(t.app))
  assert.equal((await retry.create(owner, a, input)).rows, 1101)
})

await test('a selection of links neither hides nor invents a loss', async () => {
  await using t = await setup()
  const read = reader(t)
  const { a, owner } = t.fixture
  const whole = { partial: false }
  await list(t, 9, [link('eins.example/a'), link('zwei.example/b'), link('weg.example/c')], whole)
  await list(t, 3, [link('eins.example/a'), link('zwei.example/b')], whole)
  const before = await read()
  const known = [
    ['eins.example/a', 'active'],
    ['weg.example/c', 'lost'],
    ['zwei.example/b', 'active'],
  ]
  assert.deepEqual(before.short, known)
  // Newer than the list of all links and much shorter.
  await list(t, 1, [link('eins.example/a'), link('neu.example/d')], { linkScope: 'one_per_domain' })
  await list(t, 0, [link('eins.example/z')], { linkScope: 'eins.example' })
  const after = await read()
  assert.deepEqual(after.short, [
    ['eins.example/a', 'active'],
    ['eins.example/z', 'active'],
    ['neu.example/d', 'active'],
    ...known.slice(1),
  ])
  assert.equal(after.date, date(3))
  const service = backlinkService(t.app)
  const view = await service.view(owner, a, { domain, span: 30 })
  assert.equal(view.modules.links, date(3))
  // Pages and texts of the target count the list of all links only.
  const target = { scope: 'page', path: '/rosen' } as const
  for (const table of ['domains', 'anchors'] as const) {
    const found = await service.table(owner, a, { domain, span: 30, table, target, size: 100 })
    assert.equal(
      found.rows.reduce((sum, row) => sum + ('links' in row ? (row.links ?? 0) : 0), 0),
      2,
      table,
    )
  }
  const { rows } = await linkInsightService(t.app).changes(owner, a, { of: 'links' })
  assert.deepEqual(
    rows.map((row) => [row.state, row.from]),
    [['lost', 'https://weg.example/c']],
  )
})

await test('selections and lost links alone are no list of all links', async () => {
  await using t = await setup()
  const read = reader(t)
  const { a, owner } = t.fixture
  await list(t, 1, [link('eins.example/a'), link('zwei.example/b')], { linkScope: 'one_per_domain' })
  const gone = link('weg.example/c', { lost: date(5) })
  await list(t, 0, [gone], { lostOnly: true, partial: true, total: 40 })
  const found = await read()
  assert.deepEqual([found.date, found.reported, found.total], [date(0), null, 3])
  assert.deepEqual(found.counts, { all: 3, new: 0, lost: 1, follow: 3, broken: 0 })
  const view = await backlinkService(t.app).view(owner, a, { domain, span: 30 })
  assert.equal(view.modules.links ?? null, null)
  // Nor do they keep the full list from being bought.
  const { packages } = await backlinkService(t.app, playedSupplier(t)).prices(owner, a, { domain })
  const parts = packages?.find(({ id }) => id === 'links')?.parts
  assert.deepEqual(
    parts?.flatMap((p) => (/links$/iu.test(p.module) ? [[p.module, p.state, p.maximumCents]] : [])),
    [
      ['links', 'never', 5],
      ['bestLinks', 'fresh', 0],
      ['lostLinks', 'stale', 5],
    ],
  )
})

await test('a failed order shows at its own list', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  await list(t, 2, [link('eins.example/a')])
  const lost = await list(t, 1, [link('weg.example/c', { lost: date(5) })], { lostOnly: true })
  await t.admin.query(
    `UPDATE jobs.market_order SET state='failed',failure='unreadable',charged=0,document_id=NULL WHERE document_id=$1`,
    [lost.id],
  )
  await t.admin.query('DELETE FROM data.domain_observation WHERE document_id=$1', [lost.id])
  const service = backlinkService(t.app, playedSupplier(t))
  const { packages } = await service.prices(owner, a, { domain })
  const parts = packages?.find(({ id }) => id === 'links')?.parts ?? []
  assert.deepEqual(
    parts.flatMap(({ module, failure }) => (failure ? [[module, failure.reason]] : [])),
    [['lostLinks', 'unreadable']],
  )
})

await test('one referring domain is its registrable domain, however it is written', async () => {
  await using t = await setup()
  const read = reader(t)
  await buy(
    t,
    t.fixture.a,
    'linkReport',
    1,
    linking([
      { domain: 'xn--bcher-kva.example', links: 3 },
      { domain: 'shop.co.uk', links: 1 },
      { domain: 'co.uk', links: 90 },
    ]),
  )
  await list(t, 1, [
    link('xn--bcher-kva.example/a'),
    link('blog.xn--bcher-kva.example/b'),
    link('www.xn--bcher-kva.example/c'),
    link('kinderxn--bcher-kva.example/d'),
    link('blog.shop.co.uk/e'),
    link('andere.co.uk/f'),
  ])
  for (const referrer of ['bücher.example', 'www.bücher.example', 'blog.xn--bcher-kva.example']) {
    const found = await read({ referrer })
    assert.equal(found.total, 3, referrer)
    assert.partialDeepStrictEqual(found.referrer, {
      ...{ domain: 'xn--bcher-kva.example', reported: 3, saved: 3, missing: 0, reason: null },
    })
  }
  const shop = await read({ referrer: 'shop.co.uk' })
  assert.deepEqual(shop.short, [['blog.shop.co.uk/e', 'active']])
  assert.equal(shop.referrer?.reported, 1)
  assert.equal((await read({ referrer: 'xn--bcher-kva.example', anchor: 'Tulpen' })).total, 0)
})

await test('texts and pages match exactly, whatever they contain', async () => {
  await using t = await setup()
  const read = reader(t)
  const odd = '100 % „Bio“ \\ _ \' "Käse" <b> $1'
  await list(t, 9, [link('eins.example/a', { anchor: 'Früher' }), link('eins.example/b')], {
    partial: false,
  })
  await list(
    t,
    1,
    [
      link('eins.example/a', { anchor: odd }),
      link('eins.example/b', { anchor: null, to: 'https://garten.example/k%C3%A4se' }),
      link('eins.example/c', { anchor: odd + '!' }),
      link('eins.example/d', { anchor: 'rosen', to: 'https://garten.example/rosen/' }),
    ],
    { partial: false },
  )
  const matching = async (query: Partial<BacklinkTableQuery>) => (await read(query)).short
  assert.deepEqual(await matching({ anchor: odd }), [['eins.example/a', 'active']])
  // An older text of a link that still stands is no loss of it.
  assert.deepEqual(await matching({ anchor: 'Früher' }), [])
  assert.deepEqual(await matching({ anchor: null }), [['eins.example/b', 'active']])
  assert.deepEqual(await matching({ to: 'https://garten.example/käse' }), [['eins.example/b', 'active']])
  assert.deepEqual(await matching({ to: 'https://garten.example/rosen/' }), [
    ['eins.example/d', 'active'],
  ])
  assert.deepEqual(await matching({ referrer: 'eins.example', anchor: 'rosen' }), [
    ['eins.example/d', 'active'],
  ])
  await using server = await agentServer(t)
  for (const way of ['mcp', 'api'] as const) {
    const caller = await server.connect(way)
    const ask = async (input: Record<string, unknown>) => {
      const path = `/api/v1/sites/${t.fixture.a}/backlinks/links${toQuery(input)}`
      const { body } =
        way === 'api'
          ? await server.rest(caller, 'GET', path)
          : await server.call(caller, 'backlinks_list', { site: t.fixture.a, view: 'links', ...input })
      assert.ok(body.data, way + JSON.stringify(body))
      return body.data as { items: { from: string }[]; note: string | null; referrer?: unknown }
    }
    for (const [input, path] of [
      [{ anchor: odd }, 'a'],
      [{ anchor: '' }, 'b'],
      [{ target: '/rosen/', anchor: 'rosen' }, 'd'],
    ] as const) {
      const { items, note } = await ask(input)
      assert.deepEqual(
        [items.map((row) => row.from), note],
        [['https://eins.example/' + path], null],
        way + JSON.stringify(input),
      )
    }
    const { referrer } = await read({ referrer: 'eins.example' })
    assert.deepEqual((await ask({ referrer: 'eins.example' })).referrer, referrer)
  }
})

await test('the filters count ten pages of a thousand links quickly', async () => {
  await using t = await setup()
  const read = reader(t)
  const delivery = randomUUID()
  for (let page = 1; page <= 10; page++) {
    const links = Array.from({ length: 1000 }, (_, i) =>
      link(`${i % 50 ? 'www.domain' + i : 'blog.magazin'}.example/${page}/${i}`, {
        ...{ anchor: i % 100 ? 'Text ' + i : 'Rosen', to: 'https://garten.example/' + (i % 10) },
      }),
    )
    const { id } = await list(t, 1, links, { total: 12_000 })
    await t.admin.query('UPDATE data.domain_observation SET delivery=$2,page=$3 WHERE document_id=$1', [
      id,
      delivery,
      page,
    ])
  }
  const started = performance.now()
  const found = await read({ referrer: 'magazin.example', page: 3, size: 50 })
  assert.deepEqual([found.total, found.rows.length, found.reported], [200, 50, 12_000])
  assert.equal((await read({ anchor: 'Rosen' })).total, 100)
  assert.equal((await read({ to: 'https://garten.example/3' })).total, 1000)
  const took = performance.now() - started
  assert.ok(took < 6000, `three filters took ${took.toFixed()} ms`)
  const { id } = await list(t, 1, [link('more.example/last')], { total: 12_000 })
  await t.admin.query('UPDATE data.domain_observation SET delivery=$2,page=11 WHERE document_id=$1', [
    id,
    delivery,
  ])
  const head = await read()
  assert.equal(head.excerpt?.parts, 11)
  assert.ok(sameBacklinkList(head, await read({ part: 11 })))
  await list(t, 0, [link('more.example/new')], { linkScope: 'more.example' })
  assert.equal(sameBacklinkList(head, await read({ rest: 1 })), false)
})

await test('the links of one domain say how much of them is saved', async () => {
  await using t = await setup()
  const read = reader(t)
  const source = 'magazin.example'
  await buy(t, t.fixture.a, 'linkReport', 2, linking([{ domain: source, links: 9 }]))
  await list(t, 2, [link(source + '/a'), link('eins.example/b')], { total: 5000 })
  const coverage = async () => (await read({ referrer: source })).referrer
  assert.partialDeepStrictEqual(await coverage(), {
    saved: 1,
    missing: 8,
    reason: 'partial',
    fetched: null,
  })
  const links = ['/a', '/b', '/c'].map((path) => link('de.' + source + path))
  await list(t, 1, links, { linkScope: source, total: 7 })
  const own = { date: date(1), rows: 3, total: 7, partial: true }
  assert.partialDeepStrictEqual(await coverage(), { saved: 4, reason: 'partial', fetched: own })
  // Everything the supplier has of it is saved. It only counts differently.
  await list(t, 0, links, { linkScope: source, total: 3 })
  assert.partialDeepStrictEqual(await coverage(), {
    ...{ saved: 4, missing: 5, reason: 'different_counts' },
    fetched: { date: date(0), rows: 3, total: 3, partial: false },
  })
})

await test('links of a selection can be checked, and files follow its release', async () => {
  await using t = await setup()
  const { a, owner, other } = t.fixture
  const worker = await t.worker()
  await using end = new AsyncDisposableStack()
  end.defer(() => worker.close())
  await work.markSiteCrawl(worker, true)
  await list(t, 3, [link('eins.example/a')])
  await list(t, 1, [link('zwei.example/b')], { linkScope: 'one_per_domain' })
  const checks = linkCheckService(t.app)
  const links = [{ from: 'https://zwei.example/b', to: 'https://garten.example/rosen' }]
  const { check } = await checks.start(owner, a, { selection: { kind: 'links', links } })
  assert.equal(check.counts.total, 1)
  assert.equal((await checks.get(owner, a, { id: check.id })).rows.length, 1)
  await assert.rejects(checks.start(other, a, { selection: { kind: 'links', links } }), {
    code: 'not_found',
  })
  const may = (db = t.app) =>
    domainProfileService(db).exportDecision(owner, a, {
      ...{ kind: 'backlinks', table: 'links', domain, date: date(3) },
    })
  assert.deepEqual(await may(), { allowed: true })
  // Its table names a link of a list that may not leave the app.
  const scoped = { delivery: 'purchase', partial: true, total: 1, linkScope: 'drei.example' }
  const real = { ...scoped, links: [link('drei.example/c')] }
  await buy(t, a, 'marketLinks', 1, real, { simulated: false })
  assert.deepEqual(await may(), { allowed: true })
  assert.deepEqual(await may(await connected(t, end)), { allowed: false })
})

await test('missing domains leave with the release of every competitor they name', async () => {
  await using t = await setup()
  await using end = new AsyncDisposableStack()
  const { a, owner, other } = t.fixture
  const compare = (rival: string, ago: number, simulated: boolean) =>
    buy(
      ...([t, a, 'linkReport', ago] as const),
      {
        ...{ delivery: 'purchase', total: 1 },
        report: { type: 'linkGap', rival, rows: [{ domain: 'magazin.example', links: 3, rank: 720 }] },
      },
      { simulated },
    )
  const may = (rivals: string[], db = t.app, actor = owner) =>
    domainProfileService(db).exportDecision(actor, a, { kind: 'linkGaps', rivals })
  await compare('eins.example', 1, true)
  assert.deepEqual(await may(['eins.example']), { allowed: true })
  assert.deepEqual(await may(['www.eins.example']), { allowed: true })
  // Nothing was compared with the second one yet.
  assert.deepEqual(await may(['eins.example', 'zwei.example']), { allowed: false })
  await compare('zwei.example', 4, false)
  assert.deepEqual(await may(['eins.example', 'zwei.example']), { allowed: true })
  await assert.rejects(may(['eins.example'], t.app, other), { code: 'not_found' })

  // One list that may not leave keeps the whole table here. A newer one that may releases it.
  const app = await connected(t, end)
  assert.deepEqual(await may(['eins.example'], app), { allowed: true })
  assert.deepEqual(await may(['zwei.example'], app), { allowed: false })
  assert.deepEqual(await may(['eins.example', 'zwei.example'], app), { allowed: false })
  await assert.rejects(may(['eins.example'], app, other), { code: 'not_found' })
  await compare('zwei.example', 0, true)
  assert.deepEqual(await may(['eins.example', 'zwei.example'], app), { allowed: true })
})

await test('programs get missing domains without a list that may not leave, and of no other website', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, owner } = t.fixture
  const compare = (rival: string, from: string, simulated: boolean) =>
    buy(
      ...([t, a, 'linkReport', 1] as const),
      {
        ...{ delivery: 'purchase', total: 1 },
        report: { type: 'linkGap', rival, rows: [{ domain: from, links: 3, rank: 720 }] },
      },
      { simulated },
    )
  await competitorInsightService(t.app).change(owner, a, {
    domains: ['eins.example', 'zwei.example'],
    state: 'confirmed',
  })
  await compare('eins.example', 'magazin.example', true)
  await compare('zwei.example', 'geheim.example', false)
  const [api, mcp] = [await server.connect('api'), await server.connect('mcp')]
  const file = (site: string) =>
    server.rest(
      ...([api, 'GET'] as const),
      `/api/v1/sites/${site}/competitors/export${toQuery({ type: 'link_gaps', format: 'json' })}`,
    )
  const { body } = await file(a)
  assert.equal((body.data as { rows: number } | undefined)?.rows, 1, JSON.stringify(body))
  const list = await server.call(mcp, 'competitors_get', { site: a, view: 'link_gaps' })
  assert.match(list.text, /magazin\.example/)
  assert.doesNotMatch(list.text, /geheim\.example/)
  assert.equal((await file(b)).body.error, 'not_found')
  const foreign = await server.call(mcp, 'competitors_get', { site: b, view: 'link_gaps' })
  assert.ok(!foreign.body.data, foreign.text)
})

await test('an imported list of lost links is read as one', async () => {
  await using t = await setup()
  const read = reader(t)
  await list(t, 4, [link('eins.example/a')], { partial: false })
  await save(t, t.fixture.a, 'marketLinks', 1, {
    total: 1,
    links: [link('weg.example/c', { lost: date(8) })],
  })
  const found = await read()
  assert.equal(found.date, date(4))
  assert.deepEqual(found.short, [
    ['eins.example/a', 'active'],
    ['weg.example/c', 'lost'],
  ])
})
