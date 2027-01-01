// Guard of the readable addresses (ADR 0010, plan 8.17): every view has a registered
// path, every path reads back to the same view, old hash addresses still open, no
// UUID stands where a slug or number belongs and nobody builds addresses by hand.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { reservedSlugs } from '@crawlfoundry/contracts/slugs'
import { addresses } from '@crawlfoundry/core'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { searchTarget, targetSearch } from '../../apps/web/src/target-search.ts'
import { routes, searchSchema, type Route, type Search } from '../../apps/web/src/context.ts'
import {
  fromPath,
  pathTable,
  readLegacyHash,
  routeAt,
  toPath,
  type AddressBook,
  type NumberKind,
  handoverMark,
} from '../../apps/web/src/paths.ts'
import { queryNames } from '../../apps/web/src/path-words.ts'
import { setupPages } from '../../apps/web/src/setup-words.ts'

const org = '11111111-1111-4111-8111-111111111111'
const site = '22222222-2222-4222-8222-222222222222'
const other = '33333333-3333-4333-8333-333333333333'
const run = '44444444-4444-4444-8444-444444444444'
const before = '55555555-5555-4555-8555-555555555555'
const doc = '66666666-6666-4666-8666-666666666666'
const work = '77777777-7777-4777-8777-777777777777'
const job = '88888888-8888-4888-8888-888888888888'
const page = '99999999-9999-4999-8999-999999999999'
const numbers: Record<NumberKind, [string, number][]> = {
  run: [
    [run, 17],
    [before, 16],
  ],
  document: [[doc, 4]],
  package: [[work, 9]],
}
const book = (overrides: Partial<AddressBook> = {}): AddressBook => ({
  directory: true,
  orgSlug: (id) => (id === org ? 'agentur' : undefined),
  orgId: (slug) => (slug === 'agentur' ? org : undefined),
  site: (id) =>
    id === site ? { slug: 'kunde-de', org } : id === other ? { slug: 'zweite-de', org } : undefined,
  siteId: (owner, slug) =>
    owner === org ? (slug === 'kunde-de' ? site : slug === 'zweite-de' ? other : undefined) : undefined,
  number: (kind, ws, id) =>
    ws === site ? (numbers[kind].find(([key]) => key === id)?.[1] ?? null) : null,
  object: (kind, ws, n) =>
    ws === site ? (numbers[kind].find(([, value]) => value === n)?.[0] ?? null) : null,
  job: (id) => (id === job ? { org, number: 3 } : null),
  operation: (owner, n) => (owner === org && n === 3 ? { id: job, workspaceId: site } : null),
  moved: () => null,
  ...overrides,
})
const template = (path: string) => new RegExp('^' + path.replace(/\$[a-z]+/g, '[^/]+') + '$')
const registered = (href: string) =>
  pathTable.some((path) => template(path).test(href.split('?')[0] ?? ''))
const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

// One sample per view, with the objects a view can carry.
const samples: [Route, Search][] = [
  ['/dashboard', {}],
  ['/dashboard', { ansicht: 'jobs' }],
  ['/dashboard', { ansicht: 'jobs', odArea: 'rankings', odState: 'partial', odFrom: 1234 }],
  ['/dashboard', { ansicht: 'jobs', orderAgent: `agent:${job}`, odAgents: 'waiting' }],
  ['/dashboard', { ansicht: 'jobs', orderAgent: other }],
  ['/dashboard', { ansicht: 'jobs', receipt: job, filter: site }],
  ['/dashboard', { ansicht: 'planned' }],
  ['/dashboard', { ansicht: 'services' }],
  ['/organisation/neu', {}],
  ['/start', {}],
  ['/einrichtung', {}],
  ...setupPages.map((s): [Route, Search] => ['/einrichtung', { s }]),
  ['/einrichtung', { s: 'providers', setup: 'google' }],
  ['/einrichtung', { s: 'providers', setup: 'github', github: 'ready' }],
  ['/einrichtung', { s: 'sources', setup: 'dataforseo', sheet: 2, from: 'finish' }],
  ['/einladung', {}],
  ['/passwort', {}],
  ['/adresse', {}],
  ['/oauth/authorize', {}],
  ['/verbinden', { entry: work }],
  ['/konto', {}],
  ['/konto', { s: 'notifications' }],
  ['/konto', { s: 'security' }],
  ['/betreiber', {}],
  ['/betreiber', { s: 'providers' }],
  ['/betreiber', { s: 'connect' }],
  ['/betreiber', { s: 'system' }],
  ['/betreiber', { s: 'users' }],
  ['/betreiber', { s: 'users', entry: 'Zk3v9QpLw2XsT7bNc1RfYh8GdM4JaE6u' }],
  ['/betreiber', { s: 'users', entry: work }],
  ['/betreiber', { s: 'organizations' }],
  ['/betreiber', { s: 'organizations', entry: work }],
  ['/betreiber', { s: 'figures' }],
  ['/betreiber', { s: 'figures', adMonth: '2026-11' }],
  ['/betreiber', { s: 'runs' }],
  ['/betreiber', { s: 'sales' }],
  ['/betreiber', { s: 'payments' }],
  ['/betreiber', { s: 'payments', setup: 'polar-test' }],
  ['/betreiber', { s: 'payments', setup: 'stripe-live', sheet: 2 }],
  ['/betreiber', { s: 'providers', setup: 'openrouter' }],
  ['/betreiber', { s: 'providers', setup: 'mail' }],
  ['/betreiber', { s: 'providers', setup: 'google', sheet: 3 }],
  ['/betreiber', { s: 'registration' }],
  ['/tools', {}],
  ['/tools', { tool: 'keywords' }],
  ['/tools', { org, check: 17 }],
  ['/tools', { tool: 'prompts', site }],
  ['/tools', { tool: 'prompts', site, tpModels: 'own' }],
  ['/tools', { tool: 'prompts', tpModels: 'own' }],
  ['/tools', { org, check: 17, site }],
  ['/org', { org }],
  ['/organisation', { org }],
  ['/org/kunden', { org }],
  ['/org/aktivitaet', { org, filter: site }],
  ['/org/team', { org }],
  ['/org/guthaben', { org }],
  ['/org/rechnungen', { org }],
  ['/org/berichte', { org }],
  ['/org/papierkorb', { org }],
  ['/org/papierkorb', { org, filter: 'reports', binWho: 'people' }],
  ['/org/einstellungen', { org }],
  ['/org/einstellungen', { org, s: 'connections' }],
  ['/org/einstellungen', { org, s: 'connections', setup: 'umami', site }],
  ['/org/einstellungen', { org, s: 'connect' }],
  ['/org/einstellungen', { org, s: 'agents' }],
  ['/org/einstellungen', { org, s: 'agents', ansicht: 'schluessel' }],
  ['/org/einstellungen', { org, s: 'agents', agent: 3 }],
  ['/org/einstellungen', { org, s: 'agents', guide: 'claude-code' }],
  ['/org/einstellungen', { org, s: 'agents', guide: 'own' }],
  ['/lauf', { site, job }],
  ['/audit', { site, ansicht: 'automation' }],
  ['/uebersicht', { site }],
  ['/uebersicht', { site, tab: 'besucher' }],
  ['/uebersicht', { site, tab: 'google', zeit: '90' }],
  ['/audit', { site }],
  ['/audit', { site, report: run }],
  ['/audit', { site, report: run, ansicht: 'findings', rule: 'title_missing' }],
  ['/audit', { site, ansicht: 'urls', url: page }],
  ['/audit', { site, report: run, ansicht: 'urls', url: page }],
  ['/audit', { site, report: run, ansicht: 'vergleich', entry: before }],
  ['/audit', { site, ansicht: 'history' }],
  ['/audit', { site, ansicht: 'leistung' }],
  ['/action', { site }],
  ['/action', { site, ansicht: 'list' }],
  ['/action', { site, action: 'vorschlaege' }],
  ['/action', { site, action: 'wirkung' }],
  ['/action', { site, action: 'meldungen' }],
  ['/action', { site, task: work }],
  ['/keywords', { site }],
  ['/keywords', { site, kwView: 'trends' }],
  ['/keywords', { site, kwView: 'trends', trShow: 'soon', trSort: '-average', trLayout: 'schedule' }],
  ['/domain', { site, doTab: 'checks' }],
  ['/domain', { site, doTab: 'checks', dcList: '#7', dcSort: '-authority', dcLayout: 'cloud' }],
  ['/domain', { site, doTab: 'checks', dcKind: 'page', dcAuthority: 40, dcTraffic: 5000, dcSpam: 39 }],
  ['/keywords', { site, kwRun: 7 }],
  [
    '/keywords',
    { site, kwRun: 7, kwList: 'questions', kwWord: 'wie', kwSort: 'difficulty', kwAsc: '1' },
  ],
  ['/keywords', { site, kwRun: 7, kwList: 'topics', kwTopic: '0123456789abcdef', kwDifficulty: 'easy' }],
  ['/keywords', { site, kwRun: 7, tcLook: 'keywords', kwTopic: 'none,0123456789abcdef' }],
  [
    '/keywords',
    {
      ...{ site, kwRun: 7, tcSort: '-volume', tcText: 'leasing', tcStep: 'create_content,defend' },
      ...{ tcVolume: '100-', tcDifficulty: '-40', tcOpen: '0123456789abcdef', page: 2 },
    },
  ],
  [
    '/keywords',
    { site, kwRun: 7, kwText: 'leasing -privat', kwVolume: '100', kwFrom: 'search_console', page: 2 },
  ],
  ['/datenbank', { site }],
  ['/keyword', { site, term: 'gartenbau hamburg' }],
  ['/ergebnisse', { site }],
  ['/ergebnisse', { site, kwText: 'hecke', page: 2 }],
  [
    '/ergebnisse',
    { site, term: 'hecke schneiden', kwMarket: 'DE', kwLanguage: 'de', kwDevice: 'desktop' },
  ],
  ['/ergebnisse', { site, term: 'hecke', rsView: 'history', kwMarket: 'DE' }],
  ['/ergebnisse', { site, term: '24/7 gärtner?', rsView: 'compare', kwLocation: 'Berlin,Germany' }],
  ['/rankings', { site }],
  [
    '/rankings',
    {
      site,
      range: '16m',
      compare: 'previous',
      device: 'mobile',
      rkShow: 'up',
      rkSort: 'volume',
      direction: 'desc',
      rkSize: 100,
      rkTag: 'Kern|Saison',
      rkUrl: '/rosen',
      rkNoUrl: '/blog/',
      rkPos: '1-10',
      rkDelta: '-20_-5',
      rkFlag: 'drop',
      rkPlace: '~|Berlin',
      rkTopic: 'Pflege',
      kwText: 'rosen',
      kwOut: 'gratis',
      kwVolume: '100-',
      page: 3,
    },
  ],
  ['/rankings', { site, ansicht: 'wettbewerber', rkShow: 'flagged' }],
  ['/rankings', { site, ansicht: 'messungen' }],
  ['/rankings', { site, ansicht: 'rueckgaenge' }],
  [
    '/rankings',
    { site, ansicht: 'rueckgaenge', rkLoss: 'gärtnerei & café / hamburg', device: 'mobile' },
  ],
  [
    '/rankings',
    {
      site,
      ansicht: 'rueckgaenge',
      rkLoss: 'rosen',
      rkLossAt: 'DE-de~Berlin, Mitte',
      rkLossSort: 'volume',
    },
  ],
  ['/gebiet', { site }],
  ['/gebiet', { site, areaDoc: doc }],
  ['/gebiet', { site, arPlace: '66666666', device: 'desktop' }],
  ['/gebiet', { site, arSurface: 'maps' }],
  ['/gebiet', { site, arSurface: 'maps', areaDoc: doc }],
  ['/gebiet', { site, arSurface: 'profiles' }],
  ['/gebiet', { site, arSurface: 'profiles', lpBusiness: 'c1001', lpAgainst: 'c1002,c1003' }],
  ['/gebiet', { site, arSurface: 'profiles', lpShow: 'low', lpText: 'Beratung', page: 2 }],
  ['/backlinks', { site }],
  ['/backlinks', { site, linkDoc: doc }],
  [
    '/backlinks',
    {
      ...{ site, blDomain: 'example.com', tgScope: 'folder', tgPath: '/blog' },
      ...{ blView: 'links', blTable: 'links' },
    },
  ],
  ['/backlinks', { site, blView: 'links', blOpen: 'verlinkt.example', blKind: 'nofollow' }],
  ['/backlinks', { site, blView: 'links', blBand: '60', blPlace: 'content', blOrigin: 'search' }],
  ['/backlinks', { site, blView: 'chances' }],
  ['/backlinks', { site, blView: 'chances', blWin: 'lost' }],
  ['/backlinks', { site, blView: 'chances', blWin: 'pages' }],
  ['/domain', { site, term: 'example.com', tgScope: 'folder', tgPath: '/blog' }],
  ['/domain', { site, term: 'example.com', tgScope: 'host' }],
  ['/freigaben', { site }],
  ['/freigaben', { site, entry: '12' }],
  ['/chat', { site }],
  ['/chat', { site, chat: doc }],
  ['/papierkorb', { site }],
  ['/papierkorb', { site, filter: 'keywords', binWho: 'program-0123456789ab' }],
  ['/wissen', { site }],
  ['/wissen', { site, entry: doc }],
  ['/wissen', { site, entry: 'new' }],
  ['/wissen', { site, entry: 'proposal' }],
  ['/wissen', { site, status: 'note', page: 2 }],
  ['/wissen', { site, status: 'sources', filter: 'client' }],
  ['/wissen', { site, status: 'usage' }],
  ['/content', { site }],
  ['/content', { site, coWhy: 'near', coSort: '-potential', coSize: 50, page: 2 }],
  ['/content', { site, coLook: 'map', coAll: '1' }],
  ['/content', { site, url: page }],
  ['/content', { site, url: page, ansicht: 'leistung', zeit: '90' }],
  ['/content', { site, url: page, coPart: 'links' }],
  ['/content', { site, coView: 'planning' }],
  ['/content', { site, coView: 'planning', term: 'Rosen schneiden wann' }],
  ['/content', { site, coView: 'comparisons' }],
  ['/content', { site, coView: 'comparisons', comparison: 17, cvStep: 2 }],
  ['/content', { site, coView: 'compare' }],
  ['/content', { site, coView: 'compare', url: page }],
  ['/berichte', { site }],
  ['/berichte', { site, entry: doc }],
  ['/berichte', { site, entry: 'new' }],
  ['/domain', { site }],
  ['/domains', { site }],
  ['/domains', { site, entry: doc }],
  ['/domains', { site, cpView: 'topics', rkTopic: 'Rosen' }],
  ['/domains', { site, cpView: 'keywords', cpRel: 'shared' }],
  [
    '/domains',
    {
      site,
      cpView: 'keywords',
      cpRel: 'onlyUs',
      cpFrom: 'tracked',
      cpSort: 'distance',
      cpRivals: 'rosenhof.example,garten.example',
      cpMin: 2,
      cpHidden: '1',
      cpOpen: 'hecke schneiden',
      direction: 'desc',
    },
  ],
  ['/dashboard', { compare: 'year', range: '1m' }],
  ['/rankings', { site, compare: 'none' }],
  ['/domains', { site, cpView: 'duel', cpA: 'garten.example', cpB: 'rosenhof.example', zeit: '90' }],
  ['/ki/prompts', { site }],
  ['/ki/prompts', { site, entry: doc }],
  ['/ki/prompts', { site, kfView: 'find' }],
  ['/ki/prompts', { site, kfView: 'find', kwRun: 7 }],
  [
    '/ki/prompts',
    { site, kfView: 'find', kwRun: 7, kfOnly: 'demand', kfBy: '-trend', kfItem: 'was kostet das' },
  ],
  ['/ki/explorer', { site }],
  ['/ki/checker', { site }],
  ['/content', { site, coView: 'comparisons' }],
  ['/ki/zitate', { site }],
  ['/ki/zitate', { site, ztView: 'domains' }],
  ['/ki/tracking', { site, kiView: 'topics', kiTopic: 'Hochbeete' }],
  ['/ki/tracking', { site, kiView: 'topics', kiWithout: 'topic' }],
  ['/ki/tracking', { site, kiView: 'topics', kiMark: 'important', kiSort: 'important' }],
  ['/ki/tracking', { site }],
  ['/einstellungen', { site }],
  ['/einstellungen', { site, s: 'crawler' }],
  ['/einstellungen', { site, s: 'tracking' }],
  ['/einstellungen', { site, s: 'connections', setup: 'visitors' }],
  ['/einstellungen', { site, s: 'connections', setup: 'google' }],
]

await test('every internal view has a registered readable path', () => {
  assert.equal(new Set(pathTable).size, pathTable.length)
  const covered = new Set(samples.map(([route]) => route))
  for (const route of routes) if (route !== '/') assert.ok(covered.has(route), 'no sample for ' + route)
  for (const [route, search] of samples) {
    const { href, missing } = toPath(route, searchSchema.parse(search), book())
    assert.deepEqual(missing, [], route)
    assert.ok(registered(href), route + ' → ' + href)
  }
})

await test('former addresses of the operator pages lead to their place in the settings', () => {
  for (const former of ['/operator', '/betreiber'])
    for (const [path, now] of [
      ['', '/admin'],
      ['/providers', '/admin/providers'],
      ['/users', '/admin/users'],
    ]) {
      const { state } = fromPath(former + (path ?? ''), new URLSearchParams(), book())
      assert.ok(state, former + path)
      assert.equal(toPath(state.route, state.search, book()).href, now)
      assert.equal(routeAt(former + (path ?? '')), '/betreiber')
    }
})

await test('former pages of the website settings lead to the page that took their place', () => {
  const settings = '/o/agentur/w/kunde-de/settings/'
  for (const [former, now] of [
    ['agents', 'access'],
    ['notifications', 'crawler'],
  ] as const) {
    const { state } = fromPath(settings + former, new URLSearchParams(), book())
    assert.ok(state, former)
    assert.equal(state.search.s, now)
    assert.equal(toPath(state.route, state.search, book()).href, settings + now)
    // An old hash address arrives with the former name.
    const search = searchSchema.parse({ site, s: former })
    assert.equal(toPath('/einstellungen', search, book()).href, settings + now)
  }
  // The organization keeps its page about agents.
  const kept = toPath('/org/einstellungen', searchSchema.parse({ org, s: 'agents' }), book()).href
  assert.match(kept, /\/settings\/agents$/)
})

// Former addresses only knew the period before.
await test('a former comparison opens the period before', () => {
  const { state } = fromPath('/o/agentur/w/kunde-de/rankings', new URLSearchParams('compare=1'), book())
  assert.equal(state?.search.compare, 'previous')
  assert.equal(searchSchema.parse({ site, compare: 'gestern' }).compare, undefined)
})

await test('each path reads back to the same view', () => {
  for (const [route, search] of samples) {
    const { href } = toPath(route, searchSchema.parse(search), book())
    const url = new URL(href, 'http://app.test')
    const back = fromPath(url.pathname, url.searchParams, book())
    assert.ok(back.state, href)
    const expected = searchSchema.parse(search)
    // The schedules of one website read back as the website filter of the organization.
    // Without the organization directory the same address opens the single organization view.
    assert.equal(back.state.route, route === '/organisation' ? '/org' : route, href)
    // The form of an address already tells its screen. All organization pages share one, and
    // the schedules of one website need the query to differ from those of the organization.
    const early = url.pathname.endsWith('/schedules') ? '/dashboard' : back.state.route
    assert.equal(routeAt(url.pathname), early.startsWith('/org/') ? '/org' : early, href)
    for (const [key, value] of Object.entries(expected))
      if (key !== 'org' || !('site' in expected))
        assert.equal((back.state.search as Record<string, unknown>)[key], value, href + ' ' + key)
  }
})

await test('a folder or page of a domain opens only with a valid pair', () => {
  const target = (search: object) => searchTarget(searchSchema.parse({ site, ...search }))
  assert.deepEqual(target({ tgScope: 'folder', tgPath: '/blog/' }), { scope: 'folder', path: '/blog' })
  assert.deepEqual(target({ tgScope: 'page', tgPath: '/' }), { scope: 'page', path: '/' })
  assert.deepEqual(target({ tgScope: 'host' }), { scope: 'host', path: '' })
  for (const search of [
    {},
    { tgPath: '/blog' },
    { tgScope: 'folder' },
    { tgScope: 'other', tgPath: '/blog' },
    { tgScope: 'folder', tgPath: '/login' },
    { url: 'https://example.com/blog', linkScope: 'folder' },
  ])
    assert.equal(target(search), undefined, JSON.stringify(search))
  const { href } = toPath(
    '/backlinks',
    searchSchema.parse({ site, blDomain: 'example.com', tgScope: 'folder', tgPath: '/blog' }),
    book(),
  )
  const query = new URL(href, 'http://app.test').searchParams
  assert.deepEqual([query.get('scope'), query.get('under')], ['folder', '/blog'])
  // The whole domain leaves no trace in the address.
  assert.deepEqual(targetSearch(undefined), { tgScope: undefined, tgPath: undefined })
})

await test('earlier addresses of the backlinks lead to their tab', () => {
  const pathOf = (search: object) =>
    toPath('/backlinks', searchSchema.parse({ site, ...search }), book()).href.replace(
      /^.*?\/backlinks/u,
      '',
    )
  assert.equal(pathOf({ blTable: 'anchors' }), '/links?table=anchors')
  assert.equal(pathOf({ ansicht: 'seiten' }), '/opportunities/pages')
  assert.equal(pathOf({ blView: 'links' }), '/links')
  assert.equal(pathOf({}), '')
})

await test('an address without a view has no screen either', () => {
  for (const path of [
    '/unknown',
    '/constructor',
    '/toString',
    '/__proto__',
    '/connect/17',
    '/o/agentur/w/kunde-de/nirgends',
  ]) {
    assert.equal(routeAt(path), undefined, path)
    assert.equal(fromPath(path, new URLSearchParams(), book()).state, undefined, path)
  }
  // Only the programs of the settings have a guide.
  for (const place of [
    'agents/keys/3',
    'agents/connect',
    'agents/connect/nirgends',
    'agents/connect/codex/3',
    'github/connect/codex',
  ]) {
    const { state } = fromPath('/o/agentur/settings/' + place, new URLSearchParams(), book())
    assert.equal(state, undefined, place)
  }
})

await test('every Site Audit tab has an address that reads back, with a trend period too', () => {
  const views = [
    'findings',
    'urls',
    'statistik',
    'leistung',
    'daten',
    'links',
    'index',
    'vergleich',
    'history',
  ]
  for (const ansicht of [undefined, ...views])
    for (const auditSpan of [undefined, '90d']) {
      const { href } = toPath('/audit', searchSchema.parse({ site, ansicht, auditSpan }), book())
      const url = new URL(href, 'http://app.test')
      const back = fromPath(url.pathname, url.searchParams, book())
      assert.equal(back.state?.route, '/audit', href)
      assert.equal(back.state?.search.ansicht, ansicht, href)
      assert.equal(back.state?.search.auditSpan, auditSpan, href)
    }
})

await test('the former addresses of content in one audit open the same page', () => {
  const at = (path: string) =>
    fromPath('/o/agentur/w/kunde-de/content' + path, new URLSearchParams(), book())
  assert.deepEqual(at('/runs/17').state, { route: '/content', search: { site } })
  assert.deepEqual(at('/runs/17/page/~' + page).state, {
    route: '/content',
    search: { site, url: page },
  })
  // An audit that is long gone opens the newest figures as well.
  assert.deepEqual(at('/runs/99').missing, [])
  const href = toPath('/content', searchSchema.parse({ site, report: run, url: page }), book()).href
  assert.equal(href, '/o/agentur/w/kunde-de/content/page/~' + page)
  for (const path of ['/runs', '/runs/x', '/page', '/page/~x', '/planning/a/b', '/nirgends'])
    assert.equal(at(path).state, undefined, path)
})

await test('readable paths carry slugs and numbers instead of UUIDs', () => {
  for (const [route, search] of samples) {
    const { href } = toPath(route, searchSchema.parse(search), book())
    const path = href.split('?')[0] ?? ''
    // A page address keeps its URL ID after "~": pages have no number of their own.
    // A connect request comes from another installation and has no number (ADR 0010).
    const readable = route === '/verbinden' ? path.replace(/^\/connect\/[0-9a-f-]{36}$/, '') : path
    assert.doesNotMatch(readable.replace(/\/~[0-9a-f-]{36}/, ''), uuid, href)
    assert.doesNotMatch(href.split('?')[1] ?? '', uuid, href)
  }
  assert.equal(
    toPath('/audit', { site, report: run }, book()).href,
    '/o/agentur/w/kunde-de/audit/runs/17',
  )
  assert.equal(
    toPath('/audit', { site, report: run, ansicht: 'vergleich', entry: before }, book()).href,
    '/o/agentur/w/kunde-de/audit/compare/16...17',
  )
  assert.equal(toPath('/lauf', { site, job }, book()).href, '/o/agentur/jobs/3')
  assert.equal(
    toPath('/audit', { site, ansicht: 'automation' }, book()).href,
    '/o/agentur/schedules?site=kunde-de',
  )
  assert.equal(toPath('/dashboard', { ansicht: 'jobs' }, book()).href, '/jobs')
  assert.equal(
    toPath('/uebersicht', { site, zeit: '90' }, book()).href,
    '/o/agentur/w/kunde-de?period=90',
  )
  assert.equal(
    toPath('/org/aktivitaet', { org, filter: site }, book()).href,
    '/o/agentur/activity?ws=kunde-de',
  )
})

await test('missing numbers and slugs are loaded, foreign ones look missing', () => {
  const empty = book({ number: () => undefined, object: () => undefined, job: () => undefined })
  assert.deepEqual(toPath('/audit', { site, report: run }, empty).missing, [
    { kind: 'numbers', workspaceId: site },
  ])
  assert.deepEqual(toPath('/lauf', { site, job }, empty).missing, [
    { kind: 'operation', operationId: job },
  ])
  const unknown = book({ moved: () => undefined })
  assert.deepEqual(fromPath('/o/fremd/w/x', new URLSearchParams(), unknown).missing, [
    { kind: 'slug', org: 'fremd', ws: 'x' },
  ])
  // A slug the server did not resolve for this caller has no view and no hint.
  const foreign = fromPath('/o/fremd/w/x/audit', new URLSearchParams(), book())
  assert.equal(foreign.state, undefined)
  assert.equal(foreign.moved, undefined)
  // An unknown number has no view either.
  assert.equal(
    fromPath('/o/agentur/w/kunde-de/audit/runs/99', new URLSearchParams(), book()).state,
    undefined,
  )
  assert.equal(
    fromPath('/o/agentur/w/kunde-de/nirgends', new URLSearchParams(), book()).state,
    undefined,
  )
  // An old slug of a target the caller may open is moved to the current slug.
  const moved = book({ orgId: () => undefined, moved: () => ({ org: 'agentur-neu' }) })
  assert.deepEqual(fromPath('/o/agentur/team', new URLSearchParams(), moved).moved, {
    org: 'agentur-neu',
  })
})

await test('schedules without a website stay on the organization dashboard', () => {
  const { state } = fromPath('/o/agentur/schedules', new URLSearchParams(), book())
  assert.equal(state?.route, '/dashboard')
  assert.equal(state?.search.ansicht, 'planned')
  assert.equal(state?.search.site, undefined)
})

await test('query parameters resolve former website and organization names through the address book', () => {
  const path = '/o/agentur/schedules'
  const params = new URLSearchParams({ site: 'alt' })
  const pending = fromPath(path, params, book({ moved: () => undefined }))
  assert.deepEqual(pending.missing, [{ kind: 'slug', org: 'agentur', ws: 'alt' }])
  const known = book({
    moved: (team, ws) =>
      (team === 'agentur' || team === 'frueher') && ws === 'alt'
        ? { org: 'agentur', ws: 'kunde-de' }
        : null,
  })
  const resolved = fromPath(path, params, known)
  assert.equal(resolved.state?.route, '/audit')
  assert.equal(resolved.state?.search.site, site)
  assert.equal(resolved.state?.search.ansicht, 'automation')
  const filter = fromPath(path, new URLSearchParams({ ws: 'frueher/alt' }), known)
  assert.equal(filter.state?.search.filter, site)
  assert.notEqual(fromPath(path, params, book()).state?.search.site, site)
})

await test('old hash addresses still open their view', () => {
  assert.deepEqual(readLegacyHash('#/audit?site=' + site + '&ansicht=urls'), {
    kind: 'view',
    route: '/audit',
    search: { site, ansicht: 'urls' },
  })
  assert.deepEqual(readLegacyHash('#/org/team?org=' + org), {
    kind: 'view',
    route: '/org/team',
    search: { org },
  })
  assert.deepEqual(readLegacyHash('#/einladung?invite=abc'), { kind: 'invite', token: 'abc' })
  assert.deepEqual(readLegacyHash('#/oauth/authorize?request=xyz'), { kind: 'consent', request: 'xyz' })
  assert.deepEqual(readLegacyHash('#/gibt-es-nicht'), { kind: 'view', route: '/dashboard', search: {} })
  assert.equal(readLegacyHash('#abc'), undefined)
  assert.equal(readLegacyHash(''), undefined)
})

await test('old lab addresses open the comparison list without reusing a run number', () => {
  for (const suffix of ['ai/lab', 'ai/lab/17', 'ki/labor']) {
    const path = '/o/agentur/w/kunde-de/' + suffix
    const { state } = fromPath(path, new URLSearchParams('lab=17&step=2&comparison=17'), book())
    assert.equal(state?.route, '/content')
    assert.ok(state)
    assert.equal(
      toPath(state.route, state.search, book()).href,
      '/o/agentur/w/kunde-de/content/comparisons',
    )
  }
  assert.deepEqual(readLegacyHash('#/ki/labor?site=' + site + '&lab=17'), {
    kind: 'view',
    route: '/content',
    search: { site, coView: 'comparisons' },
  })
})

await test('server links use the same paths as the browser', () => {
  const { appPaths, sitePaths } = addresses
  const list = appPaths.workspace('agentur', 'kunde-de', sitePaths.comparisons)
  const version = appPaths.workspace('agentur', 'kunde-de', sitePaths.comparison(17))
  assert.equal(list, '/o/agentur/w/kunde-de/content/comparisons')
  assert.equal(version, list + '/17')
  assert.ok(registered(list) && registered(version))
  assert.equal(appPaths.run('agentur', 'kunde-de', 17), '/o/agentur/w/kunde-de/audit/runs/17')
  assert.equal(appPaths.job('agentur', 3), '/o/agentur/jobs/3')
  assert.equal(appPaths.invitation('tok'), '/invite#tok')
  assert.equal(appPaths.consent('req'), '/oauth/consent#req')
  assert.equal(appPaths.handover('CODE'), '/' + handoverMark + 'CODE')
  for (const href of [
    appPaths.run('agentur', 'kunde-de', 17),
    appPaths.job('agentur', 3),
    appPaths.workspace('agentur', 'kunde-de', '/overview/search'),
  ])
    assert.ok(registered(href), href)
})

await test('the reserved slugs are the same in SQL and TypeScript', () => {
  const sql = readFileSync(
    join(import.meta.dirname, '../../packages/database/migrations/address_slugs.sql'),
    'utf8',
  )
  const list = /reserved_slug[\s\S]*?ARRAY\[([\s\S]*?)\]/.exec(sql)?.[1] ?? ''
  const words = [...list.matchAll(/'([^']+)'/g)].map((match) => match[1])
  assert.deepEqual([...words].sort(), [...reservedSlugs].sort())
})

await test('no address name takes the place of another query value', () => {
  // A value without a word of its own stands in the address under its internal name.
  const own = Object.keys(searchSchema.shape).filter((key) => !queryNames.to(key))
  assert.ok(own.includes('from'))
  assert.deepEqual(
    own.filter((key) => queryNames.from(key)),
    [],
  )
})

await test('nobody builds app addresses by hand', () => {
  const offenders: string[] = []
  const scan = (dir: string, allowed: string[]) => {
    for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
      if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue
      const file = join(entry.parentPath, entry.name)
      if (allowed.some((name) => file.endsWith(name))) continue
      const text = readFileSync(file, 'utf8')
      if (/['"`]#\/|['"`]\/#\/|['"`]\/o\/['"`$]/.test(text)) offenders.push(file)
    }
  }
  const root = join(import.meta.dirname, '../..')
  scan(join(root, 'apps/web/src'), ['paths.ts', 'old-addresses.ts'])
  scan(join(root, 'apps/server/src'), [])
  scan(join(root, 'packages/core/src'), ['addresses.ts'])
  assert.deepEqual(offenders, [])
})

// A new address must have an explicit entry. Permission checks still run per operation.
const webAccess: Record<string, string> = {
  '/': 'sites.list',
  '/services': 'sites.connections',
  '/jobs': 'runs.list',
  '/jobs/schedules': 'automation.schedules.list',
  '/new': 'sites.create',
  '/account': '!account',
  '/account/$section': '!account',
  '/admin': '!operator',
  '/admin/$section': '!operator',
  '/admin/users/$user': '!operator',
  '/admin/organizations/$team': '!operator',
  '/admin/payments/$setup': '!operator',
  '/admin/providers/$setup': '!operator',
  '/operator': '!operator',
  '/operator/$section': '!operator',
  '/betreiber': '!operator',
  '/betreiber/$section': '!operator',
  '/start': '!login',
  '/setup': '!operator',
  '/setup/$page': '!operator',
  '/setup/$page/$setup': '!operator',
  '/invite': '!login',
  '/reset': '!login',
  '/email': '!login',
  '/oauth/consent': '!grant',
  '/connect/$request': '!grant',
  '/tools': 'ai_visibility.checks backlinks.domain_checks',
  '/tools/$tool':
    'ai_visibility.tool_preview backlinks.preview_domain_check ai_visibility.brand_report ai_visibility.cited_domains research.ideas',
  '/o/$org': 'sites.figures',
  '/o/$org/clients': 'sites.customers',
  '/o/$org/activity': 'team.activity',
  '/o/$org/team': 'team.members',
  '/o/$org/funds': 'team.balance',
  '/o/$org/invoices': 'team.invoices',
  '/o/$org/reports': 'reports.team_list',
  '/o/$org/settings': 'sites.connections',
  '/o/$org/settings/$section': 'sites.connections',
  '/o/$org/settings/connections/$service': 'sites.connections',
  '/o/$org/settings/agents/$n': 'actions.agent',
  '/o/$org/settings/agents/keys': '!grant',
  '/o/$org/trash': 'items.trash',
  '/o/$org/settings/agents/connect/$program': '!grant',
  '/o/$org/jobs': 'runs.organization.list',
  '/o/$org/jobs/$n': 'runs.organization.get',
  '/o/$org/schedules': 'automation.organization.list',
  '/o/$org/checks/$n': 'ai_visibility.check backlinks.domain_check',
  '/o/$org/w/$ws': 'sites.overview',
  '/o/$org/w/$ws/overview/$tab': 'sites.context',
  '/o/$org/w/$ws/audit': 'audit.overview',
  '/o/$org/w/$ws/audit/$view': 'audit.pages',
  '/o/$org/w/$ws/audit/findings/$rule': 'audit.finding_pages',
  '/o/$org/w/$ws/audit/page/$page': 'audit.page',
  '/o/$org/w/$ws/audit/runs/$n': 'audit.run',
  '/o/$org/w/$ws/audit/runs/$n/$view': 'audit.statistics',
  '/o/$org/w/$ws/audit/runs/$n/findings/$rule': 'audit.finding_pages',
  '/o/$org/w/$ws/audit/runs/$n/page/$page': 'audit.page_by_id',
  '/o/$org/w/$ws/audit/compare/$compare': 'audit.compare',
  '/o/$org/w/$ws/actions': 'actions.tasks',
  '/o/$org/w/$ws/actions/$view': 'actions.changes',
  '/o/$org/w/$ws/actions/packages/$n': 'actions.task',
  '/o/$org/w/$ws/keywords': 'keywords.list',
  '/o/$org/w/$ws/keywords/r/$n': 'research.get',
  '/o/$org/w/$ws/keywords/library': 'keywords.lists',
  '/o/$org/w/$ws/keywords/trends': 'research.trends',
  '/o/$org/w/$ws/keywords/k/$phrase': 'keywords.get',
  '/o/$org/w/$ws/keywords/results': 'research.serps',
  '/o/$org/w/$ws/keywords/results/$phrase': 'research.serp',
  '/o/$org/w/$ws/keywords/results/$phrase/$view': 'research.serp_history',
  '/o/$org/w/$ws/rankings': 'rankings.summary',
  '/o/$org/w/$ws/rankings/losses': 'rankings.movers',
  '/o/$org/w/$ws/rankings/losses/$phrase': 'rankings.diagnosis',
  '/o/$org/w/$ws/local': 'local.summary',
  '/o/$org/w/$ws/local/$n': 'local.measurement',
  '/o/$org/w/$ws/local/maps': 'local.grids',
  '/o/$org/w/$ws/local/maps/$n': 'local.grid',
  '/o/$org/w/$ws/backlinks': 'backlinks.overview',
  '/o/$org/w/$ws/backlinks/links': 'backlinks.links',
  '/o/$org/w/$ws/backlinks/opportunities': 'backlinks.link_gaps',
  '/o/$org/w/$ws/backlinks/opportunities/$list': 'backlinks.lost_link_tasks',
  '/o/$org/w/$ws/backlinks/analyses/$n': 'backlinks.check',
  '/o/$org/w/$ws/knowledge': 'knowledge.documents',
  '/o/$org/w/$ws/knowledge/$n': 'knowledge.document',
  '/o/$org/w/$ws/content': 'content.pages',
  '/o/$org/w/$ws/content/page/$page': 'content.page',
  '/o/$org/w/$ws/content/planning': 'content.plan',
  '/o/$org/w/$ws/content/planning/$phrase': 'content.brief',
  '/o/$org/w/$ws/content/comparisons': 'content.comparisons',
  '/o/$org/w/$ws/content/comparisons/$n': 'content.comparison',
  '/o/$org/w/$ws/content/compare': 'audit.site_comparison',
  '/o/$org/w/$ws/content/compare/$page': 'audit.page_by_id',
  '/o/$org/w/$ws/content/runs/$n': 'content.care',
  '/o/$org/w/$ws/content/runs/$n/page/$page': 'content.page_by_id',
  '/o/$org/w/$ws/reports': 'reports.list',
  '/o/$org/w/$ws/reports/$n': 'reports.content',
  '/o/$org/w/$ws/approvals': 'sites.approvals',
  '/o/$org/w/$ws/approvals/$n': '!approve',
  '/o/$org/w/$ws/domain': 'domains.summary',
  '/o/$org/w/$ws/domain/$tab': 'domains.overview',
  '/o/$org/w/$ws/competitors': 'competitors.list',
  '/o/$org/w/$ws/competitors/studies': 'competitors.study_list competitors.study_plan',
  '/o/$org/w/$ws/competitors/studies/$n': 'competitors.study_detail competitors.study_pages',
  '/o/$org/w/$ws/competitors/$n': 'competitors.get',
  '/o/$org/w/$ws/competitors/duel/$a/$b': 'competitors.duel',
  '/o/$org/w/$ws/ai/prompts': 'ai_visibility.prompts',
  '/o/$org/w/$ws/ai/prompts/$n': 'ai_visibility.prompt',
  '/o/$org/w/$ws/ai/prompts/find': 'ai_visibility.prompt_suggestions',
  '/o/$org/w/$ws/ai/prompts/find/$n': 'ai_visibility.measured_questions',
  '/o/$org/w/$ws/ai/explorer': 'ai_visibility.explorations',
  '/o/$org/w/$ws/ai/checker': 'ai_visibility.citations',
  '/o/$org/w/$ws/ai/tracking': 'ai_visibility.summary',
  '/o/$org/w/$ws/ai/tracking/topics': 'ai_visibility.topics',
  '/o/$org/w/$ws/ai/citations': 'ai_visibility.citations',
  '/o/$org/w/$ws/ai/citations/domains': 'ai_visibility.cited_domains',
  '/o/$org/w/$ws/chat': '!chat',
  '/o/$org/w/$ws/chat/$chat': '!chat',
  '/o/$org/w/$ws/trash': 'items.trash',
  '/o/$org/w/$ws/settings': 'sites.card',
  '/o/$org/w/$ws/settings/$section': 'sites.update',
  '/o/$org/w/$ws/settings/connections/$service': 'sites.connections',
}
const personal: Record<string, string> = {
  '!account': 'personal account and session settings',
  '!login': 'personal sign-in or verification',
  '!grant': 'issue a credential or authorize a connection',
  '!operator': 'operator setup and provider credentials',
  '!approve': 'personal approval outside a spending mandate',
  '!chat': 'personal conversation, which only its person reads',
}

await test('every web address has a REST capability and an MCP tool or a personal reason', () => {
  assert.deepEqual(Object.keys(webAccess).sort(), [...pathTable].sort())
  const rest = new Set(capabilities.capabilities.map((entry) => entry.id))
  const mcp = new Set(capabilities.tools.flatMap((tool) => [...tool.uses.values()].map((use) => use.id)))
  for (const [path, names] of Object.entries(webAccess)) {
    if (personal[names]) continue
    for (const id of names.split(' ')) {
      assert.ok(rest.has(id), path + ' REST ' + id)
      assert.ok(mcp.has(id), path + ' MCP ' + id)
    }
  }
})

await test('a study link uses the site slugs and the public run number', () => {
  const path = addresses.appPaths.workspace('agentur', 'kunde-de', addresses.sitePaths.study(17))
  assert.equal(path, '/o/agentur/w/kunde-de/competitors/studies/17')
  assert.equal(addresses.sitePaths.study(), '/competitors/studies')
})

await test('a broken search in a bookmark does not hide rankings on every reload', () => {
  const read = (term: string) =>
    fromPath('/o/agentur/w/kunde-de/rankings', new URLSearchParams('view=keywords&q=' + term), book())
  assert.equal(read('a%00b').state?.search.kwText, undefined)
  assert.equal(read('rad').state?.search.kwText, 'rad')
})
