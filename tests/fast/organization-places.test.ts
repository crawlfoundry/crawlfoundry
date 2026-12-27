import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Organization } from '@crawlfoundry/contracts/organization'
import type { Search } from '../../apps/web/src/context.ts'
import { currentPlace } from '../../apps/web/src/organization-places.ts'

const org = (patch: object = {}) =>
  Organization.parse({
    organizationId: randomUUID(),
    name: 'Studio',
    accessRevision: 'a'.repeat(64),
    revision: 0,
    role: 'owner',
    scope: 'all',
    level: 'manage',
    billing: true,
    solo: true,
    ...patch,
  })
const studio = org(),
  garten = org()
const site = (o: Organization) => ({ workspaceId: randomUUID(), organizationId: o.organizationId })
const sites = [site(studio), site(studio), site(garten)]
const id = studio.organizationId
const client = randomUUID()
const compact = (search: Search) =>
  Object.fromEntries(Object.entries(search).filter(([, value]) => value !== undefined))
const lead = (route: '/org' | '/org/kunden' | '/org/team', search: Search, all = [studio, garten]) => {
  const place = currentPlace({ route, search }, all, sites)
  return [place.route, compact(place.search)]
}

await test('the former lists of websites and clients lead to the dashboard or the client', () => {
  assert.deepEqual(lead('/org', { org: id }), ['/dashboard', { org: id }])
  assert.deepEqual(lead('/org/kunden', { org: id }), ['/dashboard', { org: id }])
  // With one organization there is nothing to choose.
  assert.deepEqual(lead('/org', { org: id }, [studio]), ['/dashboard', {}])
  assert.deepEqual(lead('/org', {}), ['/dashboard', {}])
  // The chosen figure and period stay.
  assert.deepEqual(lead('/org', { org: id, tab: 'google', zeit: '90' }), [
    '/dashboard',
    { org: id, zeit: '90', quelle: 'g' },
  ])
  const target = ['/org/kunden', { org: id, kunde: client }]
  assert.deepEqual(lead('/org', { org: id, filter: client }), target)
  assert.deepEqual(lead('/org/kunden', { org: id, filter: client }), target)
  assert.deepEqual(lead('/org/kunden', { org: id, kunde: client }), target)
  assert.deepEqual(lead('/org/kunden', { org: id, filter: 'none' }), ['/dashboard', { org: id }])
})
await test('the former pages for questions and citations open the tools with the website', () => {
  const [own] = sites
  assert.ok(own)
  const place = (route: '/ki/explorer' | '/ki/checker', search: Search) => {
    const next = currentPlace({ route, search }, [studio, garten], sites)
    return [next.route, compact(next.search)]
  }
  const { workspaceId } = own
  assert.deepEqual(place('/ki/checker', { site: workspaceId }), [
    '/tools',
    { tool: 'checker', site: workspaceId },
  ])
  assert.deepEqual(place('/ki/explorer', { site: workspaceId }), [
    '/tools',
    { tool: 'prompts', site: workspaceId },
  ])
  // A check keeps its number. Its address names the organization that paid it.
  assert.deepEqual(place('/ki/explorer', { site: workspaceId, check: 17 }), [
    '/tools',
    { tool: 'prompts', site: workspaceId, check: 17, org: id },
  ])
})
await test('a former address of the list of entries opens the notes, a plain one the company', () => {
  const place = (search: Search) =>
    compact(currentPlace({ route: '/wissen', search: { site: id, ...search } }, [studio], sites).search)
  assert.deepEqual(place({}), { site: id })
  assert.deepEqual(place({ page: 2 }), { site: id, page: 2, status: 'note' })
  assert.deepEqual(place({ filter: 'offer' }), { site: id, filter: 'offer', status: 'note' })
  assert.deepEqual(place({ page: 2, status: 'usage' }), { site: id, page: 2, status: 'usage' })
  assert.deepEqual(place({ page: 2, entry: client }), { site: id, page: 2, entry: client })
})
await test('people without websites there and unknown organizations keep their address', () => {
  const billing = org({ role: 'member', scope: 'none', level: 'read' })
  const reader = org({ role: 'member', level: 'customer', billing: false })
  for (const o of [billing, reader])
    assert.deepEqual(lead('/org', { org: o.organizationId }, [o]), ['/org', { org: o.organizationId }])
  const foreign = randomUUID()
  assert.deepEqual(lead('/org', { org: foreign }), ['/org', { org: foreign }])
  assert.deepEqual(lead('/org/team', { org: id }), ['/org/team', { org: id }])
})
await test('an invitation for exactly one website opens that website', () => {
  const guest = { ...garten, role: 'member' as const, scope: 'site' as const, billing: false }
  assert.deepEqual(lead('/org', { org: garten.organizationId }, [guest]), [
    '/uebersicht',
    { site: sites[2]?.workspaceId },
  ])
  const two = { ...studio, role: 'member' as const, scope: 'site' as const, billing: false }
  assert.deepEqual(lead('/org', { org: id }, [two]), ['/dashboard', {}])
})
