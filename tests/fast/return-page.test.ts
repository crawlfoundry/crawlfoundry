// Where the window after a top-up leads back to. The server confirms the path and the tab adds
// the filters it still knows.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Route, Search } from '../../apps/web/src/context.ts'
import { translator } from '../../apps/web/src/messages.ts'
import { noteVisit, returnPage, wayBack } from '../../apps/web/src/return-page.ts'

const org = '11111111-1111-4111-8111-111111111111'
const site = '22222222-2222-4222-8222-222222222222'
const data = {
  directory: { organizations: [{ organizationId: org, slug: 'nord' }] },
  sites: [{ workspaceId: site, organizationId: org, slug: 'garten', orgSlug: 'nord' }],
}
const stored = new Map<string, string>()
const place = { pathname: '/', search: '' }
Object.assign(globalThis, {
  location: place,
  sessionStorage: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  },
})
const visit = (route: Route, address: string, search: Search = {}) => {
  const [pathname = '', query] = address.split('?')
  Object.assign(place, { pathname, search: query ? '?' + query : '' })
  noteVisit(route, search)
}
const gone: [Route, Search][] = []
const back = (path: string) =>
  wayBack(
    {
      data,
      go: (route: Route, search?: Search) => void gone.push([route, search ?? {}]),
      feed: {
        fail(error: unknown) {
          throw error
        },
      },
    } as never,
    path,
  )

await test('the main button names the area', () => {
  const ws = '/o/nord/w/garten'
  const names: [string, string, string][] = [
    ['/', 'Zurück zum Dashboard', 'Back to the dashboard'],
    ['/jobs', 'Zurück zu den Aufträgen', 'Back to the jobs'],
    ['/services', 'Zurück', 'Back'],
    ['/o/nord/invoices', 'Zurück zu den Rechnungen', 'Back to the invoices'],
    ['/o/nord/team', 'Zurück', 'Back'],
    [ws, 'Zurück zur Übersicht', 'Back to the overview'],
    [ws + '/actions', 'Zurück zum Action Center', 'Back to the Action Center'],
    [ws + '/audit', 'Zurück zum Site Audit', 'Back to the site audit'],
    [ws + '/keywords/library', 'Zurück zur Keyword-Datenbank', 'Back to the keyword database'],
    [ws + '/keywords', 'Zurück zur Keyword-Recherche', 'Back to keyword research'],
    [ws + '/rankings', 'Zurück zu den Rankings', 'Back to the rankings'],
    [ws + '/local', 'Zurück zu den lokalen Rankings', 'Back to the local rankings'],
    [ws + '/backlinks', 'Zurück zu den Backlinks', 'Back to the backlinks'],
    [ws + '/domain', 'Zurück zur Domain-Übersicht', 'Back to the domain overview'],
    [ws + '/competitors', 'Zurück zur Wettbewerbsanalyse', 'Back to the competitor analysis'],
    [ws + '/ai/tracking', 'Zurück zur KI-Sichtbarkeit', 'Back to AI visibility'],
    [ws + '/content', 'Zurück zum Content', 'Back to the content'],
    [ws + '/knowledge', 'Zurück zum Wissen', 'Back to the knowledge'],
    [ws + '/reports', 'Zurück zu den Berichten', 'Back to the reports'],
    [ws + '/chat', 'Zurück zum Chat', 'Back to the chat'],
  ]
  assert.deepEqual(
    names.map(([path]) => [
      path,
      translator('de')(back(path).label),
      translator('en')(back(path).label),
    ]),
    names,
  )
})

await test('a new purchase names the page before the balance, a foreign page none', async () => {
  const rankings = '/o/nord/w/garten/rankings'
  visit('/rankings', rankings + '?view=keywords')
  assert.equal(returnPage('/rankings'), rankings)
  visit('/org/guthaben', '/o/nord/funds')
  assert.equal(returnPage('/org/guthaben'), rankings)
  // The filters come back only for the path the server confirmed.
  assert.equal(back(rankings).href, rankings + '?view=keywords')
  assert.equal(back('/o/nord/w/garten/audit').href, '/o/nord/w/garten/audit')
  back(rankings).open()
  await Promise.resolve()
  assert.deepEqual(gone, [['/rankings', { site, ansicht: 'keywords' }]])
  // Personal and operator pages are no place to return to, and neither is the page before an
  // installation that asked for the top-up.
  visit('/konto', '/account')
  assert.equal(returnPage('/org/guthaben'), undefined)
  visit('/rankings', rankings)
  visit('/org/guthaben', '/o/nord/funds', { connect: org })
  assert.equal(returnPage('/org/guthaben'), undefined)
})
