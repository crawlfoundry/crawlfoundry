import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrgView } from '@crawlfoundry/contracts/organization'
import { clientBlocks, clientHits, organizationBlocks } from '../../apps/web/src/dashboard-blocks.ts'
import type { Customer } from '../../apps/web/src/customers-data.ts'
import type { Website } from '../../apps/web/src/dashboard-data.ts'
import { translator } from '../../apps/web/src/messages.ts'

const t = translator('de')
function row(domain: string, view: OrgView, clicks: number | null = null): Website {
  const { organizationId, name } = view.organization
  return {
    id: randomUUID(),
    domain,
    org: organizationId,
    organization: name,
    index: 0,
    mine: false,
    counts: { completed: 1 },
    b: undefined,
    g:
      clicks === null
        ? undefined
        : {
            from: '2026-11-01',
            to: '2026-11-02',
            fetchedAt: null,
            values: [clicks, clicks * 10, 10, 4],
            previous: [clicks / 2, clicks * 5, 10, 5],
            lines: [
              [clicks / 2, clicks / 2],
              [clicks * 5, clicks * 5],
            ],
            change: 100,
            stale: false,
          },
  }
}
function studio(name: string, clients: string[]) {
  return OrgView.parse({
    organization: {
      organizationId: randomUUID(),
      name,
      accessRevision: 'a'.repeat(64),
      revision: 0,
      role: 'owner',
      scope: 'all',
      level: 'manage',
      billing: true,
      solo: true,
    },
    customers: clients.map((client) => ({ id: randomUUID(), name: client })),
    sites: [],
  })
}
const shape = (blocks: ReturnType<typeof clientBlocks>) =>
  blocks.map((block) => [block.title, block.rows.map((r) => r.domain)])

await test('websites without a client come first, then one row for every client', () => {
  const nord = studio('Studio Nord', ['Hotel', 'Weingut'])
  const own = row('nord.example', nord),
    a = row('hotel.example', nord, 100),
    b = row('hotel-shop.example', nord, 50)
  const clientOf = new Map<string, Customer>([
    [a.id, nord.customers[0]!],
    [b.id, nord.customers[0]!],
  ])
  const input = { t, rows: [own, a, b], views: [nord], clientOf }
  const blocks = clientBlocks(input)
  assert.deepEqual(shape(blocks), [
    ['Ohne Kunde', ['nord.example']],
    ['Kunden', ['Hotel', 'Weingut']],
  ])
  const [hotel, wine] = blocks[1]!.rows
  assert.ok(hotel && 'client' in hotel && wine && 'client' in wine)
  // The figures of a client are those of its websites and nothing else.
  assert.deepEqual([hotel.websites, hotel.g?.values[0], hotel.g?.values[3]], [2, 150, 4])
  assert.deepEqual(hotel.counts, { completed: 2 })
  assert.deepEqual([wine.websites, wine.counts], [0, {}])
  // A search finds a client by its name.
  assert.deepEqual(
    clientHits(input, 'HÔTEL').map((r) => [r.domain, r.websites]),
    [['Hotel', 2]],
  )
  assert.deepEqual(clientHits(input, 'nord'), [])
})
await test('several organizations name themselves in the heads', () => {
  const nord = studio('Studio Nord', ['Hotel']),
    verein = studio('Verein', [])
  const a = row('nord.example', nord),
    b = row('verein.example', verein)
  assert.deepEqual(
    shape(clientBlocks({ t, rows: [a, b], views: [nord, verein], clientOf: new Map() })),
    [
      ['Ohne Kunde', ['nord.example']],
      ['Verein', ['verein.example']],
      ['Kunden von Studio Nord', ['Hotel']],
    ],
  )
  assert.deepEqual(shape(organizationBlocks([a, b])), [
    ['Studio Nord', ['nord.example']],
    ['Verein', ['verein.example']],
  ])
  assert.deepEqual(shape(organizationBlocks([a])), [[undefined, ['nord.example']]])
})
await test('a restricted view lists only its own client and website', () => {
  const nord = studio('Studio Nord', ['Hotel'])
  const seen = row('hotel.example', nord)
  const clientOf = new Map([[seen.id, nord.customers[0]!]])
  const blocks = clientBlocks({ t, rows: [seen], views: [nord], clientOf })
  assert.deepEqual(shape(blocks), [['Kunden', ['Hotel']]])
  // The search of this person knows no other client either.
  assert.deepEqual(clientHits({ t, rows: [seen], views: [nord], clientOf }, 'wein'), [])
})
