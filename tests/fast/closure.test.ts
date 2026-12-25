import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { Closure } from '@crawlfoundry/contracts/closure'
import { OrgView } from '@crawlfoundry/contracts/organization'
import { archiveRows, daysLeft, findAway, sameText } from '../../apps/web/src/closure-rows.ts'
import { addWebsite, ClosedDomain } from '../../apps/web/src/new-site-steps.ts'

const org = randomUUID()
const client = { id: randomUUID(), name: 'Hotel Seeblick' }
const site = (domain: string, organizationId = org) =>
  WorkspaceOverview.parse({
    domain,
    workspaceId: randomUUID(),
    organization: 'Studio',
    organizationId,
    accessRevision: 'a'.repeat(64),
    revision: 1,
    canStart: false,
    archived: true,
    modules: ['monitoring'],
    origin: null,
    httpReady: false,
    latest: null,
    operations: [],
  })
const hotel = site('hotel.example')
const spa = site('spa.example')
const shop = site('laden.example')
const foreign = site('fremd.example', randomUUID())
const all = [hotel, spa, shop, foreign]
const view = OrgView.parse({
  organization: {
    organizationId: org,
    name: 'Studio',
    accessRevision: 'a'.repeat(64),
    revision: 0,
    role: 'owner',
    scope: 'all',
    level: 'manage',
    billing: true,
    solo: true,
  },
  customers: [client],
  sites: [hotel, spa, shop].map((s) => ({
    workspaceId: s.workspaceId,
    domain: s.domain,
    customerId: s === shop ? null : client.id,
  })),
})
const entry = (part: Partial<Closure>) =>
  Closure.parse({
    kind: 'site',
    id: randomUUID(),
    name: 'hotel.example',
    state: 'archived',
    at: 1,
    dueAt: null,
    blocked: null,
    erasing: false,
    paused: {},
    by: null,
    sites: 0,
    canRestore: true,
    canErase: true,
    canPurge: false,
    ...part,
  })
const short = (rows: ReturnType<typeof archiveRows>) =>
  rows.map((row) => [row.name, row.together, !!row.closure, !!row.site])

await test('the archive names every readable website once, with what it went along with', () => {
  const customer = entry({ kind: 'customer', id: client.id, name: client.name, sites: 2 })
  assert.deepEqual(short(archiveRows([customer], 'archived', view, all)), [
    [client.name, undefined, true, false],
    ['hotel.example', client.name, false, true],
    ['spa.example', client.name, false, true],
  ])
  // A website archived on its own keeps its own entry and its own way back.
  const own = entry({ id: hotel.workspaceId })
  assert.deepEqual(short(archiveRows([customer, own], 'archived', view, all)), [
    [client.name, undefined, true, false],
    ['spa.example', client.name, false, true],
    ['hotel.example', undefined, true, true],
  ])
  // The client claims its websites before the organization, whatever the order.
  const team = entry({ kind: 'organization', id: org, name: 'Studio', sites: 3 })
  assert.deepEqual(short(archiveRows([team, customer], 'archived', view, all)), [
    ['Studio', undefined, true, false],
    ['laden.example', 'Studio', false, true],
    [client.name, undefined, true, false],
    ['hotel.example', client.name, false, true],
    ['spa.example', client.name, false, true],
  ])
})
await test('the trash lists only what was deleted, never a website to open', () => {
  const gone = entry({
    kind: 'customer',
    id: client.id,
    name: client.name,
    state: 'scheduled',
    dueAt: 9,
  })
  assert.deepEqual(short(archiveRows([gone], 'scheduled', view, all)), [
    [client.name, undefined, true, false],
  ])
  assert.deepEqual(archiveRows([gone], 'archived', view, all), [])
})
await test('a search finds what was moved, an empty one finds nothing', () => {
  const items = [entry({}), entry({ name: 'Bäckerei Nord', kind: 'customer' })]
  assert.equal(findAway(items, ' BÄCKER')?.name, 'Bäckerei Nord')
  assert.equal(findAway(items, '  '), undefined)
  assert.equal(findAway(items, 'wald'), undefined)
})
await test('days left never go below zero and the typed name forgives case and spaces', () => {
  assert.equal(daysLeft(30 * 86400000, 0), 30)
  assert.equal(daysLeft(1, 0), 1)
  assert.equal(daysLeft(0, 5), 0)
  assert.ok(sameText(' Hotel.Example ', 'hotel.example'))
  assert.ok(!sameText('hotel', 'hotel.example'))
})
await test('a domain in the trash is named instead of being added again', async () => {
  let steps = 0
  const empty = OrgView.parse({ ...view, customers: [], sites: [] })
  const outcome = await addWebsite(
    {
      view: () => Promise.resolve(empty),
      change: (from) => {
        steps++
        return Promise.resolve({
          organizationId: from.organization.organizationId,
          workspaceId: hotel.workspaceId,
          closed: true,
        } as never)
      },
    },
    { domain: 'hotel.example', client: '' },
  )
  assert.ok(!outcome.site && outcome.error instanceof ClosedDomain)
  assert.equal(steps, 1)
})
