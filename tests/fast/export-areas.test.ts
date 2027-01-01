import assert from 'node:assert/strict'
import { test } from 'node:test'
import type {
  BacklinkDomainRow,
  BacklinkLinkRow,
  BacklinkPageRow,
} from '@crawlfoundry/contracts/backlinks'
import type { RankingRow } from '@crawlfoundry/contracts/rankings'
import { backlinkExportKey, sameBacklinkList } from '@crawlfoundry/contracts/backlinks'
import { backlinkAreas, disavowText } from '../../apps/web/src/export-backlinks.ts'
import { csvTable } from '../../apps/web/src/export-data.ts'
import { domainKeywordArea, type DomainKeywordRow } from '../../apps/web/src/export-domain-keywords.ts'
import { rankingArea } from '../../apps/web/src/export-rankings.ts'
import { translator } from '../../apps/web/src/messages.ts'

const t = translator('de')
const domain = 'garten.example'
const titles = (content: { statements: { title: string }[] }) => content.statements.map((s) => s.title)
const groups = (content: { groups: { items: { name: string; rows: unknown[] }[] } }) =>
  content.groups.items.map((group) => [group.name, group.rows.length])

const now = Date.UTC(2026, 11, 20, 12)
const earlier = Date.UTC(2026, 10, 20, 12)
let next = 0
function ranking(
  phrase: string,
  status: RankingRow['status'],
  before: number | null,
  position: number | null,
  extra: Partial<RankingRow> = {},
): RankingRow {
  const id = '40000000-0000-4000-8000-' + String(next++).padStart(12, '0')
  return {
    id: id as RankingRow['id'],
    version: 1,
    phrase,
    market: 'DE',
    language: 'de',
    device: 'mobile',
    location: null,
    topic: null,
    lists: [],
    tracked: true,
    measuredAt: status ? now : null,
    position,
    depth: status ? 100 : null,
    measurement: status ? 'measured' : 'never',
    url: position ? 'https://www.garten.example/haus/' : null,
    targetPage: null,
    targetMismatch: false,
    baseline:
      status && status !== 'first'
        ? { measuredAt: earlier, position: before, depth: 100, url: null }
        : null,
    status,
    change: before !== null && position !== null ? before - position : null,
    flags: [],
    features: { ai: 'own', snippet: 'absent', local: 'unknown' },
    volume: 100,
    cpc: { minor: 125, currency: 'EUR' },
    traffic: null,
    serp: null,
    searchConsole: null,
    sparkline: [],
    ...extra,
  }
}

await test('a ranking document separates gains, losses and first measurements', () => {
  const area = rankingArea({ t, locale: 'de', domain })
  const rows = [
    ranking('gestiegen', 'up', 9, 4),
    ranking('neu dabei', 'new', null, 12),
    ranking('gefallen', 'down', 3, 15),
    ranking('verschwunden', 'lost', 8, null),
    ranking('gleich', 'unchanged', 2, 2),
    ranking('erstmals', 'first', null, 6),
    ranking('nie gefunden', 'unchanged', null, null),
    ranking('offen', null, null, null),
  ]
  const content = area.content(rows, 100)
  assert.deepEqual(groups(content), [
    ['Gestiegen', 2],
    ['Gefallen', 2],
    ['Unverändert', 1],
    ['Noch ohne Vergleich', 1],
    ['Nicht gefunden', 1],
    ['Noch nicht gemessen', 1],
  ])
  assert.deepEqual(titles(content), [
    '2 Keywords sind gestiegen',
    '2 Keywords sind gefallen',
    '2 Keywords stehen auf Position 11 bis 20',
  ])
  // Leaving the first 100 results from position 8 loses more than falling from 3 to 15.
  assert.deepEqual(
    content.lead?.rows.map((row) => row.cells.phrase),
    ['verschwunden', 'gefallen'],
  )
  // "erstmals" has no earlier measurement, so the count of the top 10 has none either.
  assert.match(content.figures[0]?.note ?? '', /^43\s%/)
  assert.equal(content.figures[3]?.value, '2 / 2')
  const compared = area.content(rows.slice(0, 5), 100)
  assert.deepEqual([compared.figures[0]?.value, compared.figures[0]?.note], ['2', 'vorher 4'])

  const first = area.content([ranking('erstmals', 'first', null, 6)], 100)
  assert.ok(!titles(first).some((title) => /gestiegen|gefallen/.test(title)))
  assert.ok(!first.sources.some((source) => source.what === 'Vorherige Position'))
  const open = area.content([ranking('offen', null, null, null)], 100)
  assert.deepEqual([open.figures.length, open.statements, open.lead], [1, [], null])
})

await test('a ranking document counts open losses apart and names the checked depth of confirmed ones', () => {
  const area = rankingArea({ t, locale: 'de', domain })
  const doubt = { state: 'open' as const, observedAt: now, depth: 10 }
  const rows = [
    ranking('offener verlust', 'up', 9, 2, { doubt }),
    ranking('zu kurze liste', 'up', 9, 4, { doubt: { ...doubt, state: 'shallow' } }),
    ranking('gefallen', 'down', 3, 9, { depth: 10 }),
    ranking('verloren', 'down', 4, null, { depth: 10 }),
    // Confirmed by a list that ended before the old position.
    ranking('tief verloren', 'lost', 45, null, { depth: 27 }),
  ]
  const content = area.content(rows, 100)
  assert.deepEqual(groups(content), [
    ['Gestiegen', 1],
    ['Gefallen', 3],
    ['Verlust unbestätigt', 1],
  ])
  assert.deepEqual(titles(content), [
    'Ein Keyword ist gestiegen',
    '3 Keywords sind gefallen',
    'Ein Verlust ist noch unbestätigt',
  ])
  assert.equal(
    content.statements[1]?.text,
    '„verloren“ stand auf Position 4 und steht nicht mehr in den ersten 10.',
  )
  // From 4 past 10 are at least seven places, from 45 past 45 at least one.
  assert.deepEqual(
    content.lead?.rows.map((row) => [row.cells.phrase, row.cells.change]),
    [
      ['verloren', 'verloren'],
      ['gefallen', -6],
      ['tief verloren', 'verloren'],
    ],
  )
  const held = content.list.rows.find((row) => row.cells.phrase === 'offener verlust')
  assert.deepEqual([held?.cells.position, held?.cells.change], [2, null])
  const bars = content.charts.flatMap((chart) =>
    chart.kind === 'bars' ? chart.items.map((item) => item.label) : [],
  )
  assert.ok(!bars.includes('offener verlust') && !bars.includes('verloren'))
  assert.ok(bars.includes('zu kurze liste') && bars.includes('gefallen'))
})

await test('a ranking file keeps the columns of the former CSV file first', () => {
  const area = rankingArea({ t, locale: 'de', domain })
  const rows = [ranking('=summe', 'up', 9, 4)]
  const [head, cells] = csvTable(area.columns, rows)
  assert.deepEqual(head?.slice(0, 18), [
    'keyword',
    'market',
    'language',
    'device',
    'location',
    'position',
    'checked_to',
    'previous_position',
    'change',
    'status',
    'url',
    'target_page',
    'volume',
    'search_console_position',
    'ai_overview',
    'featured_snippet',
    'local_pack',
    'measured_at',
  ])
  const value = (key: string) => cells?.[head?.indexOf(key) ?? -1]
  assert.deepEqual(
    [value('position'), value('change'), value('status'), value('cpc'), value('measured_at')],
    [4, 5, 'up', 1.25, new Date(now).toISOString()],
  )
  assert.equal(new Set(area.columns.map((c) => c.label)).size, area.columns.length)
  assert.deepEqual(area.checks(rows), [{ kind: 'keywords', ids: [rows[0]?.id] }])
})

const context = { t, locale: 'de' as const, domain, date: '2026-12-19', span: 30 }
const site = (name: string, extra: Partial<BacklinkDomainRow> = {}): BacklinkDomainRow => ({
  domain: name + '.example',
  authority: 20,
  links: 2,
  nofollow: 1,
  first: '2024-03-01',
  state: 'active',
  spam: 5,
  broken: 0,
  ...extra,
})
await test('a backlink document counts lost domains apart from existing ones', () => {
  const area = backlinkAreas.domains(context)
  const rows = [
    site('alt'),
    site('stark', { authority: 71, links: 6 }),
    site('neu', { state: 'new', authority: 44, first: '2026-12-02' }),
    site('weg', { state: 'lost', authority: 80, links: 90 }),
    site('ohne', { authority: null }),
  ]
  const content = area.content(rows, 100)
  assert.deepEqual(
    content.figures.map((f) => f.value),
    ['4', '1 / 1', '1'],
  )
  assert.equal(content.figures[2]?.note, 'Autorität ab 60')
  assert.equal(content.figures[0]?.note, '12 Links')
  assert.equal(content.scope, 'Verweisende Domains')
  assert.equal(
    backlinkAreas.domains({ ...context, reported: 9100 }).content(rows, 100).scope,
    'Verweisende Domains, gespeicherter Auszug von 9.100',
  )
  assert.deepEqual(groups(content), [
    ['Neu', 1],
    ['Verloren', 1],
    ['Aktiv', 3],
  ])
  assert.deepEqual(
    content.lead?.rows.map((row) => row.id),
    ['weg.example'],
  )
  // One of three rated domains. The unrated one is not counted as weak.
  assert.match(content.statements[2]?.text ?? '', /33\s%/)
  assert.deepEqual(area.checks(rows), [
    { kind: 'backlinks', table: 'domains', domain, date: '2026-12-19' },
  ])
  assert.equal(new Set(area.columns.map((c) => c.label)).size, area.columns.length)
})

const link = (extra: Partial<BacklinkLinkRow> = {}): BacklinkLinkRow => ({
  from: 'https://blog.example/artikel/',
  to: 'https://garten.example/haus/',
  anchor: 'Gartenhaus',
  follow: true,
  attributes: [],
  type: 'text',
  position: null,
  authority: 30,
  domainAuthority: 40,
  first: '2025-01-01',
  seen: '2026-12-19',
  state: 'active',
  status: 200,
  spam: 1,
  title: null,
  before: null,
  after: null,
  outbound: null,
  country: null,
  ...extra,
})
await test('disavow uses only selected source hosts, one safe line per host', () => {
  assert.equal(
    disavowText([site('Blog'), link(), link({ from: 'https://other.example/x' })]),
    'domain:blog.example\ndomain:other.example\n',
  )
  assert.equal(disavowText([site('one'), site('two\ndomain:injected')]), null)
  assert.equal(disavowText([]), null)
})

await test('an export stops when a newer list replaces the first page', () => {
  const first = { domain, listId: 'a'.repeat(64), date: '2026-12-19', total: 40 }
  assert.ok(sameBacklinkList(first, first))
  assert.equal(sameBacklinkList(first, { ...first, listId: 'b'.repeat(64) }), false)
  assert.equal(sameBacklinkList(first, { ...first, date: '2026-12-20' }), false)
  assert.equal(sameBacklinkList(first, { ...first, total: 41 }), false)
  assert.equal(sameBacklinkList(first, { ...first, fromLinks: true }), false)
  const long = { ...first, excerpt: { parts: 12, rows: 12000 } }
  assert.ok(sameBacklinkList(long, { ...long, total: 1000 }))
  assert.equal(sameBacklinkList(long, { ...long, listId: 'b'.repeat(64), total: 1000 }), false)
  assert.equal(sameBacklinkList(long, { ...long, excerpt: { parts: 12, rows: 11999 } }), false)
})

await test('overlapping exports identify a link by its addresses and keep literal null anchors', () => {
  assert.equal(backlinkExportKey(link()), backlinkExportKey(link({ anchor: 'different' })))
  const anchor = { kind: 'empty' as const, links: 1, domains: null, nofollow: null, first: null }
  assert.notEqual(
    backlinkExportKey({ ...anchor, anchor: null }),
    backlinkExportKey({ ...anchor, anchor: 'null' }),
  )
})

await test('links and linked pages put dead targets first and write the attribute', () => {
  const area = backlinkAreas.links(context)
  const rows = [
    link(),
    link({ follow: false, status: 404, to: 'https://garten.example/alt/' }),
    link({ follow: false, attributes: ['sponsored'] }),
    link({ follow: null }),
  ]
  const content = area.content(rows, 100)
  assert.equal(titles(content)[0], 'Ein Link führt ins Leere')
  assert.equal(content.lead?.rows[0]?.cells.to, '/alt/')
  // One of three links with a known attribute.
  assert.match(content.figures[2]?.value ?? '', /^33\s%/)
  const [head, ...lines] = csvTable(area.columns, rows)
  const at = head?.indexOf('attribute') ?? -1
  const paid = link({ follow: false, attributes: ['nofollow', 'sponsored'] })
  assert.equal(csvTable(area.columns, [paid])[1]?.[at], 'nofollow, sponsored')
  assert.deepEqual(
    lines.map((line) => line[at]),
    ['follow', 'nofollow', 'sponsored', null],
  )

  const target = (path: string, status: number | null, links: number): BacklinkPageRow => ({
    url: 'https://garten.example' + path,
    links,
    domains: 1,
    nofollow: null,
    first: null,
    status,
  })
  const pages = backlinkAreas
    .pages(context)
    .content(
      [target('/', 200, 50), target('/weg/', 404, 7), target('/neu/', 301, 3), target('/x/', null, 1)],
      100,
    )
  assert.deepEqual(groups(pages), [
    ['Fehlende Seiten', 1],
    ['Weiterleitungen', 1],
    ['Erreichbar', 1],
    ['Antwort unbekannt', 1],
  ])
  assert.deepEqual(titles(pages), [
    'Eine verlinkte Seite fehlt',
    'Startseite ist am häufigsten verlinkt',
    'Eine verlinkte Seite leitet weiter',
  ])
})

await test('own sources need a market check only for rows from the link database', () => {
  const area = backlinkAreas.domains({
    ...context,
    own: {
      search: '2026-12-10',
      visits: { metric: 'visitors', from: '2026-11-20', to: '2026-12-19' },
    },
  })
  const row = (origins: BacklinkDomainRow['origins'], visits?: number): BacklinkDomainRow => ({
    ...{ domain: 'blog.example', authority: null, links: null, nofollow: null, first: null },
    ...{ state: 'active', spam: null, broken: null, origins },
    ...(visits !== undefined && { visits }),
  })
  assert.deepEqual(area.checks([row(['search', 'visits'], 3)]), [])
  assert.deepEqual(area.checks([row(['search']), row(['links'])]), [
    { kind: 'backlinks', table: 'domains', domain, date: '2026-12-19' },
  ])
  const content = area.content([row(['visits'], 3), row(['search'])], 100)
  assert.deepEqual(content.figures.at(-1), {
    label: 'Besucher',
    value: '3',
    note: 'über diese Links',
  })
  assert.equal(content.sources.length, 3)
  const visits = area.columns.find(({ key }) => key === 'visits')
  assert.equal(visits?.label, 'Besucher')
})

const market = {
  engine: 'google',
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
} as const
const domainKeyword = (
  phrase: string,
  position: number,
  extra: Partial<DomainKeywordRow> = {},
): DomainKeywordRow => ({
  phrase,
  position,
  url: 'https://www.garten.example/haus/',
  host: 'www.garten.example',
  volume: 100,
  traffic: 10,
  difficulty: 20,
  intent: null,
  cpcMinor: 125,
  currency: 'EUR',
  change: null,
  serpTypes: [],
  branded: false,
  pageRank: null,
  serpRank: null,
  pageLinks: null,
  trend: [],
  ...extra,
})

await test('the keywords of a domain name their part and check the documents they come from', () => {
  const rows = [
    domainKeyword('gestiegen', 5, { change: { state: 'up', by: 3 } }),
    domainKeyword('neu', 6, { change: { state: 'new', by: null } }),
    domainKeyword('gefallen', 9, { change: { state: 'down', by: -4 } }),
    domainKeyword('ohne vergleich', 8),
  ]
  const area = domainKeywordArea({
    t,
    locale: 'de',
    kind: 'ranked',
    domain,
    own: true,
    market,
    part: 'Position 4–10',
    saved: rows,
    known: 900,
    documents: () => [{ id: 'liste', date: '2026-12-20' }],
  })
  const content = area.content(rows, 100)
  assert.equal(content.scope, 'Position 4–10, Deutschland, Deutsch, Desktop')
  assert.equal(content.figures[0]?.note, 'gespeicherter Auszug von 900')
  assert.deepEqual(groups(content), [
    ['Gestiegen', 2],
    ['Gefallen', 1],
    ['Noch ohne Vergleich', 1],
  ])
  const foreign = area.content([...rows, domainKeyword('anderer teil', 2)], 100)
  assert.equal(foreign.scope, 'Deutschland, Deutsch, Desktop')
  assert.equal(content.lead?.title, 'Zuerst prüfen: die größten Verluste')
  assert.deepEqual(area.checks(rows), [{ kind: 'domainKeywords', documents: ['liste'] }])
  assert.deepEqual(area.sources(rows), [
    { what: 'Positionen, Suchvolumen, Klicks', source: 'Marktdaten', date: '20.12.2026' },
  ])
  const [head, first] = csvTable(area.columns, rows)
  assert.equal(first?.[head?.indexOf('position') ?? -1], 5)
  assert.equal(first?.[head?.indexOf('cpc') ?? -1], 1.25)
})

await test('a shortened address is exported as such, never as the start page', () => {
  for (const kind of ['ranked', 'paid'] as const) {
    const rows = [domainKeyword('konto', 5, { url: null }), domainKeyword('haus', 6)]
    const documents = () => [{ id: 'liste', date: '2026-12-20' }]
    const area = domainKeywordArea({
      t,
      locale: 'de',
      kind,
      domain,
      own: true,
      market,
      saved: rows,
      documents,
    })
    const [head, first] = csvTable(area.columns, rows)
    assert.equal(first?.[head?.indexOf('url') ?? -1], 'www.garten.example (Adresse gekürzt)')
    assert.doesNotMatch(JSON.stringify(area.content(rows, 100)), /Startseite/)
  }
})

await test('missing keywords are listed by competitor and check only its document', () => {
  const area = domainKeywordArea({
    t,
    locale: 'de',
    kind: 'gap',
    domain,
    own: true,
    market,
    saved: [],
    documents: (rows) =>
      [...new Set(rows.map((row) => row.rival ?? ''))].map((id) => ({ id, date: '2026-12-19' })),
  })
  const rows = [
    domainKeyword('hochbeet', 2, { rival: 'rosenhof.example' }),
    domainKeyword('rasen', 4, { rival: 'beet.example', volume: 900 }),
    domainKeyword('zaun', 7, { rival: 'beet.example' }),
  ]
  const content = area.content(rows, 100)
  assert.equal(content.title, 'Keyword-Lücke')
  assert.deepEqual(groups(content), [
    ['beet.example', 2],
    ['rosenhof.example', 1],
  ])
  assert.equal(titles(content)[0], '3 Keywords fehlen der Website')
  assert.equal(content.list.rows[0]?.cells.phrase, 'rasen')
  assert.deepEqual(area.checks(rows.slice(1)), [{ kind: 'domainKeywords', documents: ['beet.example'] }])
})

await test('an export of a folder names it and checks the links it was counted from', () => {
  const target = { scope: 'folder', path: '/blog/k%C3%BCche' } as const
  const part = { target, loaded: '1 von 100 geladenen, 48.200 insgesamt' }
  const domains = backlinkAreas.domains({ ...context, reported: 48200, part })
  const scope = domains.content([site('alt')], 100).scope
  assert.equal(scope, 'Verweisende Domains, ' + domain + '/blog/küche, ' + part.loaded)
  assert.equal(domains.file, 'backlinks-domains-blog-küche')
  // Such a domain is neither new nor lost, so the export says nothing about it.
  const seen = domains.content([site('alt', { first: '2026-12-17' })], 100)
  assert.ok(!seen.figures.some((figure) => figure.value.includes('/')))
  assert.ok(!seen.explain.some((entry) => /Verloren/.test(entry.title)))
  assert.ok(!seen.list.columns.some((column) => column.key === 'state'))
  assert.ok(!domains.columns.some((column) => column.key === 'state'))
  assert.ok(backlinkAreas.domains(context).columns.some((column) => column.key === 'state'))
  const table = (area: { checks: (rows: never[]) => object[] }) =>
    area.checks([]).map((check) => (check as { table: string }).table)
  assert.deepEqual(table(domains), ['links'])
  assert.deepEqual(table(backlinkAreas.anchors({ ...context, part })), ['links'])
  assert.deepEqual(table(backlinkAreas.pages({ ...context, part })), ['pages'])
  assert.deepEqual(table(backlinkAreas.domains(context)), ['domains'])
})

await test('an export of a list fetched for the folder names that list and withheld paths', () => {
  const target = { scope: 'folder', path: '/blog' } as const
  const id = '50000000-0000-4000-8000-000000000001'
  const part = { target, loaded: '1 von 90 abgerufen' }
  const fetched = { id, type: 'targetLinks' } as const
  const own = { ...context, part, fetched }
  const wanted = [{ kind: 'targetList', group: 'backlinks', documents: [id] }]
  for (const area of [backlinkAreas.domains(own), backlinkAreas.links(own), backlinkAreas.anchors(own)])
    assert.deepEqual(area.checks([]), wanted)

  const row = link({
    from: 'https://quelle.example/',
    fromCut: true,
    to: 'https://' + domain + '/',
    toCut: true,
  })
  // Such a list can name new links, but never a lost one.
  const content = backlinkAreas.links(own).content([row, link({ state: 'new' })], 100)
  assert.deepEqual([content.figures[1]?.label, content.figures[1]?.value], ['Neu', '1'])
  assert.ok(!content.explain.some((entry) => /[Vv]erloren/.test(entry.title + entry.text)))
  const [head, cells] = csvTable(backlinkAreas.links(own).columns, [row])
  const cell = (key: string) => String(cells?.[head?.indexOf(key) ?? -1])
  for (const key of ['from', 'to']) assert.match(cell(key), /^https:\/\/[a-z.]+\/ \(.+\)$/)

  const keywords = domainKeywordArea({
    t,
    locale: 'de',
    domain,
    own: true,
    market,
    saved: [],
    kind: 'ranked',
    documents: () => [{ id, date: context.date }],
    target: { value: target, saved: part.loaded, fetched: true },
  })
  assert.deepEqual(keywords.checks([]), [{ kind: 'targetList', group: 'keywords', documents: [id] }])
})
