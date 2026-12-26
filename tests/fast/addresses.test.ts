// Guard of the readable addresses (ADR 0010, plan 8.17): every view has a registered
// path, every path reads back to the same view, old hash addresses still open, no
// UUID stands where a slug or number belongs and nobody builds addresses by hand.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { reservedSlugs } from '@crawlfoundry/contracts/slugs'
import { addresses } from '@crawlfoundry/core'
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
} from '../../apps/web/src/paths.ts'
import { queryNames } from '../../apps/web/src/path-words.ts'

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
  ['/dashboard', { ansicht: 'planned' }],
  ['/dashboard', { ansicht: 'services' }],
  ['/organisation/neu', {}],
  ['/start', {}],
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
  ['/betreiber', { s: 'payments' }],
  ['/betreiber', { s: 'registration' }],
  ['/tools', {}],
  ['/tools', { tool: 'keywords' }],
  ['/tools', { org, check: 17 }],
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
  ['/org/einstellungen', { org, s: 'connect' }],
  ['/org/einstellungen', { org, s: 'agents' }],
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
      compare: '1',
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
  ['/gebiet', { site, arSurface: 'maps' }],
  ['/gebiet', { site, arSurface: 'maps', areaDoc: doc }],
  ['/gebiet', { site, arSurface: 'profiles' }],
  ['/gebiet', { site, arSurface: 'profiles', lpBusiness: 'c1001', lpAgainst: 'c1002,c1003' }],
  ['/gebiet', { site, arSurface: 'profiles', lpShow: 'low', lpText: 'Beratung', page: 2 }],
  ['/backlinks', { site }],
  ['/backlinks', { site, linkDoc: doc }],
  [
    '/backlinks',
    { site, blDomain: 'example.com', tgScope: 'folder', tgPath: '/blog', blTable: 'links' },
  ],
  ['/domain', { site, term: 'example.com', tgScope: 'folder', tgPath: '/blog' }],
  ['/domain', { site, term: 'example.com', tgScope: 'host' }],
  ['/freigaben', { site }],
  ['/freigaben', { site, entry: '12' }],
  ['/papierkorb', { site }],
  ['/papierkorb', { site, filter: 'keywords', binWho: 'program-0123456789ab' }],
  ['/wissen', { site }],
  ['/wissen', { site, entry: doc }],
  ['/wissen', { site, entry: 'new' }],
  ['/content', { site }],
  ['/content', { site, report: run }],
  ['/content', { site, report: run, url: page }],
  ['/berichte', { site }],
  ['/berichte', { site, entry: doc }],
  ['/berichte', { site, entry: 'new' }],
  ['/domain', { site }],
  ['/domains', { site }],
  ['/domains', { site, entry: doc }],
  ['/domains', { site, cpView: 'topics', rkTopic: 'Rosen' }],
  ['/domains', { site, cpView: 'keywords', cpRel: 'shared' }],
  ['/domains', { site, cpView: 'duel', cpA: 'garten.example', cpB: 'rosenhof.example', zeit: '90' }],
  ['/ki/prompts', { site }],
  ['/ki/prompts', { site, entry: doc }],
  ['/ki/explorer', { site }],
  ['/ki/checker', { site }],
  ['/ki/zitate', { site }],
  ['/ki/zitate', { site, ztView: 'domains' }],
  ['/ki/tracking', { site, kiView: 'topics', kiTopic: 'Hochbeete' }],
  ['/ki/tracking', { site, kiView: 'topics', kiWithout: 'topic' }],
  ['/ki/tracking', { site, kiView: 'topics', kiMark: 'important', kiSort: 'important' }],
  ['/ki/tracking', { site }],
  ['/einstellungen', { site }],
  ['/einstellungen', { site, s: 'crawler' }],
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

await test('server links use the same paths as the browser', () => {
  const { appPaths } = addresses
  assert.equal(appPaths.run('agentur', 'kunde-de', 17), '/o/agentur/w/kunde-de/audit/runs/17')
  assert.equal(appPaths.job('agentur', 3), '/o/agentur/jobs/3')
  assert.equal(appPaths.invitation('tok'), '/invite#tok')
  assert.equal(appPaths.consent('req'), '/oauth/consent#req')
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
