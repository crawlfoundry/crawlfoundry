// What the search field finds without the server: everyday words in both languages, the best match
// first, and never a place this person cannot open.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Feature } from '@crawlfoundry/contracts/modules'
import { translator } from '../../apps/web/src/messages.ts'
import {
  areaPlaces,
  checkPlaces,
  settingPlaces,
  starts,
  type Known,
} from '../../apps/web/src/search-places.ts'
import { local, onwards } from '../../apps/web/src/search-rows.ts'

const here = '00000000-0000-4000-8000-000000000001'
function known(change: { owner?: boolean; modules?: readonly string[]; crawled?: boolean } = {}) {
  const { owner = true, modules = Feature.options, crawled = true } = change
  const site = {
    ...{ workspaceId: here, organizationId: 'org', organization: 'Studio', domain: 'garten.example' },
    ...{ displayName: 'Garten', modules, latest: crawled ? { id: 1 } : null, canStart: owner },
  }
  const organization = {
    ...{ organizationId: 'org', name: 'Studio', billing: owner, pdfStyle: true },
    ...(owner ? { role: 'owner', level: 'manage' } : { role: 'member', level: 'view' }),
  }
  const data = { sites: [site], directory: { organizations: [organization], operator: owner } }
  const parts: object = {
    ...{ t: translator('de'), locale: 'de', path: '/uebersicht', sellsConnect: false, site, data },
  }
  return parts as Known & { path: '/uebersicht' }
}
const manages = { canManage: true, owner: true } as Parameters<typeof settingPlaces>[1]
function found(page: Known, text: string) {
  const places = {
    seekAreas: areaPlaces(page),
    seekSettings: settingPlaces(page, page.data.directory?.operator ? manages : undefined),
    seekChecks: checkPlaces(page),
  }
  return local(page, places, text).flatMap(({ rows }) => rows)
}

await test('everyday words lead to the exact place, in German and English', () => {
  const page = known()
  for (const [text, route, search] of [
    ['Titel zu lang', '/audit', { ansicht: 'findings', rule: 'title_long' }],
    ['title too long', '/audit', { rule: 'title_long' }],
    ['Rechnung', '/org/rechnungen', { org: 'org' }],
    ['invoices', '/org/rechnungen', {}],
    ['Passwort', '/konto', { s: 'security' }],
    ['Passwort ändern', '/konto', { s: 'security' }],
    ['password', '/konto', { s: 'security' }],
    ['Backlink', '/backlinks', {}],
    ['wo finde ich meine Rechnungen', '/org/rechnungen', {}],
    ['Konkurrenz', '/domains', {}],
    ['Ladezeit', '/audit', { ansicht: 'leistung' }],
    ['Guthaben', '/org/guthaben', {}],
    ['Rankings', '/rankings', {}],
    ['Papierkorb', '/papierkorb', {}],
    ['ChatGPT', '/ki/tracking', {}],
  ] as const) {
    const [first] = found(page, text)
    assert.equal(first?.route, route, text)
    assert.deepEqual({ ...first.search, ...search }, first.search, text)
  }
})

await test('the list stays short and starts with the best', () => {
  const page = known()
  for (const letter of 'abcdefghiklmnoprstuvwz') {
    const rows = found(page, letter)
    assert.ok(rows.length <= 5, letter)
    assert.equal(new Set(rows.map(({ key }) => key)).size, rows.length, letter)
  }
  assert.deepEqual(found(page, 'qqqq'), [])
  assert.equal(found(page, 'garten.ex')[0]?.route, '/uebersicht')
  const all = [...areaPlaces(page), ...settingPlaces(page, manages), ...checkPlaces(page)]
  assert.equal(new Set(all.map(({ key }) => key)).size, all.length)
})

await test('nothing leads where the person may not go', () => {
  const reader = known({ owner: false, modules: ['reports'], crawled: false })
  for (const text of ['Rechnung', 'Backlink', 'Papierkorb', 'Team einladen API'])
    assert.deepEqual(found(reader, text), [], text)
  const all = [...areaPlaces(reader), ...settingPlaces(reader)]
  const routes = all.map(({ route }) => route)
  const own = all.filter(({ route }) => route === '/org/einstellungen').map(({ search }) => search.s)
  assert.deepEqual(own, ['archive'])
  for (const route of ['/betreiber', '/org/aktivitaet', '/keywords'] as const)
    assert.ok(!routes.includes(route), route)
  assert.deepEqual(
    starts(reader).map(({ route }) => route),
    ['/action', '/audit', '/berichte'],
  )
  assert.deepEqual(onwards(reader, 'rosen'), [])
  // Before the first crawl a check leads to the audit itself, once.
  assert.deepEqual(
    found(reader, 'Titel lang').map(({ route, search }) => [route, search]),
    [['/audit', { site: here }]],
  )
})

await test('without a match the text goes on as a keyword or a domain', () => {
  const page = known()
  const [keyword, ...others] = onwards(page, 'rosen im topf')
  assert.deepEqual([keyword?.route, keyword?.seed, others.length], ['/keywords', 'rosen im topf', 0])
  const [domain] = onwards(page, 'https://rosenhof.example/beete')
  assert.deepEqual([domain?.route, domain?.search.term], ['/domain', 'rosenhof.example'])
})
