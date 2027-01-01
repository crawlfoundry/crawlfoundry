import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SearchResults } from '@crawlfoundry/contracts/search'
import { translator } from '../../apps/web/src/messages.ts'
import {
  arrange,
  local,
  looksAsked,
  marked,
  remote,
  type SearchGroup,
} from '../../apps/web/src/search-rows.ts'
import { areaPlaces, starts, type Known } from '../../apps/web/src/search-places.ts'

const site = (n: number, domain: string, modules: string[] = []) => ({
  ...{ workspaceId: 'site-' + n, organizationId: 'org', organization: 'Studio Nord', domain },
  ...{ displayName: domain, modules },
})
const page = (modules: string[]) => {
  const own = site(1, 'garten.example', modules)
  const parts: object = {
    ...{ t: translator('de'), path: '/uebersicht' },
    site: own,
    data: { sites: [own, site(2, 'rosenhof.example'), site(3, 'alte-rosen.example')] },
  }
  return parts as Known & { path: '/uebersicht' }
}
const found = (known: Known, text: string) =>
  local(known, { seekAreas: areaPlaces(known), seekSettings: [], seekChecks: [] }, text)
const names = (groups: SearchGroup[]) =>
  Object.fromEntries(groups.map(({ name, rows }) => [name, rows.map((row) => row.name)]))

await test('areas follow the modules of the website, other websites are found by name', () => {
  const all = page(['keywords', 'reports'])
  assert.deepEqual(names(found(all, 'Rank')).seekAreas?.slice(0, 2), ['Rankings', 'Lokale Rankings'])
  assert.deepEqual(names(found(page([]), 'Rank')), {})
  // What starts with the word comes first.
  assert.deepEqual(names(found(all, 'ROSEN')).seekSites, ['rosenhof.example', 'alte-rosen.example'])
  assert.deepEqual(
    starts(all).map(({ route }) => route),
    ['/action', '/rankings', '/audit', '/keywords'],
  )
  assert.deepEqual(
    starts(page([])).map(({ route }) => route),
    ['/action', '/audit'],
  )
})

await test('nine rows at most, and the own ones stay when the answer arrives', () => {
  const group = (name: SearchGroup['name'], n: number): SearchGroup => ({
    name,
    rows: Array.from({ length: n }, (_, i) => ({
      ...{ key: name + i, icon: 'globe', name: name + i, route: '/dashboard', search: {} },
    })),
  })
  const own = [group('seekAreas', 2), group('seekSites', 1)]
  const sizes = (groups: SearchGroup[]) => groups.map(({ rows }) => rows.length)
  assert.deepEqual(sizes(arrange(own, [], 'x')), [2, 1])
  const four = (['seekKeywords', 'seekPages', 'seekTasks', 'seekReports'] as const).map((name) =>
    group(name, 4),
  )
  assert.deepEqual(sizes(arrange(own, four, 'x')), [2, 1, 2, 2, 1, 1])
  assert.deepEqual(sizes(arrange([], four.slice(0, 1), 'x')), [4])
  assert.deepEqual(sizes(arrange([], four, 'x')), [3, 2, 2, 2])
  // The kind that names what was typed comes first.
  assert.equal(arrange([], four, 'seekTasks0')[0]?.name, 'seekTasks')
})

await test('an answer to an earlier text keeps only what the new one still names', () => {
  const keyword = (n: number, name: string, position: number | null) => ({
    ...{ kind: 'keyword', id: 'k' + n, name, position },
  })
  const answer: object = {
    ...{ workspaceId: 'site-1', incomplete: [] },
    keyword: [keyword(1, 'rosen pflegen', 4), keyword(2, 'rost entfernen', null)],
  }
  const rows = (words?: string[]) => remote(page([]), answer as SearchResults, words)[0]?.rows ?? []
  assert.deepEqual(
    rows().map(({ name, detail }) => [name, detail]),
    // No position means that none was measured, so nothing is said about it.
    [
      ['rosen pflegen', 'Position 4'],
      ['rost entfernen', undefined],
    ],
  )
  assert.deepEqual(rows(['rose']).length, 1)
  assert.deepEqual(rows()[0]?.search, { site: 'site-1', term: 'k1', origin: 'database' })
})

await test('typed words are marked as they are and a question reads like one', () => {
  assert.deepEqual(marked('Rosen pflegen', ['ros', 'pf']), ['', 'Ros', 'en ', 'pf', 'legen'])
  assert.deepEqual(marked('a+b (c)', ['+b', '(c']), ['a', '+b', ' ', '(c', ')'])
  assert.deepEqual(marked('Rosen', []), ['Rosen'])
  for (const text of ['Warum fehlen Klicks', 'rosen?', 'Which pages lost clicks'])
    assert.equal(looksAsked(text), true, text)
  for (const text of ['wasserhahn', 'rosen', 'showroom']) assert.equal(looksAsked(text), false, text)
})
