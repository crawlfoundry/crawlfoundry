import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Index, Stored } from '@crawlfoundry/contracts/documents'
import {
  historyRows,
  newestHistory,
  trendDomains,
  trendLimit,
  trendRuns,
  trendTable,
  type TrendEntry,
} from '../../apps/web/src/domains-trend-data.ts'

const workspaceId = randomUUID()
const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  engine: 'google',
  location: null,
} as const
const scope = { domain: 'shop.example', market, from: '2026-11-16', to: '2026-12-16' }

// A saved purchase delivery, as the module of the domain overview stores it.
function history(rows: unknown[], options: { id?: string; workspace?: string; domain?: string } = {}) {
  const id = options.id ?? randomUUID()
  return Stored.parse({
    workspaceId: options.workspace ?? workspaceId,
    id,
    kind: 'domainReport',
    title: 'Verlauf',
    createdAt: 1,
    updatedAt: 1,
    version: 1,
    body: {
      kind: 'domainReport',
      domain: options.domain ?? scope.domain,
      market,
      date: '2026-12-01',
      partial: false,
      source: 'Domain history',
      delivery: 'purchase',
      report: { type: 'history', rows },
    },
  })
}

function index(items: { id?: string; workspace?: string; domain?: string; date?: string }[]) {
  return Index.parse({
    workspaceId,
    total: items.length,
    items: items.map((item, i) => ({
      workspaceId: item.workspace ?? workspaceId,
      id: item.id ?? randomUUID(),
      kind: 'domainReport',
      reportType: 'history',
      title: 'Verlauf',
      createdAt: 1,
      updatedAt: 1 + i,
      version: 1,
      snapshot: {
        domain: item.domain ?? scope.domain,
        date: item.date ?? '2026-12-01',
        market,
        source: 'Domain history',
        delivery: 'purchase',
        origin: 'snapshot',
        partial: false,
      },
    })),
  })
}

const row = (month: string, traffic?: number, keywords?: number) => ({
  month,
  organic: { ...(traffic !== undefined && { traffic }), ...(keywords !== undefined && { keywords }) },
})

await test('missing months and missing values stay gaps and never become 0', () => {
  const entries: TrendEntry[] = [
    {
      domain: 'shop.example',
      history: {
        id: 'a',
        date: '2026-12-01',
        partial: false,
        rows: [row('2026-01-01', 100, 10), row('2026-03-01', 0, 12), row('2026-04-01', undefined, 14)],
      },
    },
    {
      domain: 'rival.example',
      history: { id: 'b', date: '2026-12-01', partial: false, rows: [row('2026-02-01', 50, 5)] },
    },
    { domain: 'none.example', history: null },
  ]
  const traffic = trendTable(entries, 'traffic')
  assert.deepEqual(
    traffic.map(({ month }) => month),
    ['2026-01', '2026-02', '2026-03', '2026-04'],
  )
  assert.deepEqual(
    traffic.map(({ values }) => values),
    [
      [100, null, null],
      [null, 50, null],
      [0, null, null],
      [null, null, null],
    ],
  )
  assert.deepEqual(
    trendTable(entries, 'keywords').map(({ values }) => values[0]),
    [10, null, 12, 14],
  )
  // Runs break at each gap. A real 0 is a measured value.
  assert.deepEqual(trendRuns([100, null, 0, 3, null, 7]), [
    { start: 0, values: [100] },
    { start: 2, values: [0, 3] },
    { start: 5, values: [7] },
  ])
  assert.deepEqual(trendRuns([null, null]), [])
  assert.deepEqual(trendTable([{ domain: 'none.example', history: null }], 'traffic'), [])
})

await test('the chart holds at most five unique domains with the website first', () => {
  const rivals = ['a.example', 'b.example', 'shop.example', 'c.example', 'd.example', 'e.example']
  const { shown, omitted } = trendDomains('shop.example', rivals)
  assert.equal(trendLimit, 5)
  assert.deepEqual(shown, ['shop.example', 'a.example', 'b.example', 'c.example', 'd.example'])
  assert.deepEqual(omitted, ['e.example'])
  assert.deepEqual(trendDomains('shop.example', []), { shown: ['shop.example'], omitted: [] })
})

await test('a domain without a saved history is marked missing and the newest saved one wins', () => {
  assert.equal(newestHistory(index([]), workspaceId, scope.domain, market), null)
  const older = randomUUID()
  const newer = randomUUID()
  const found = newestHistory(
    index([
      { id: older, date: '2026-11-20' },
      { id: newer, date: '2026-12-10' },
    ]),
    workspaceId,
    scope.domain,
    market,
  )
  assert.equal(found?.id, newer)
})

await test('foreign workspaces, domains, markets and documents are rejected', () => {
  const foreign = randomUUID()
  assert.equal(
    newestHistory(
      Index.parse({ ...index([]), workspaceId: foreign }),
      workspaceId,
      scope.domain,
      market,
    ),
    undefined,
  )
  assert.equal(
    newestHistory(index([{ workspace: foreign }]), workspaceId, scope.domain, market),
    undefined,
  )
  assert.equal(
    newestHistory(index([{ domain: 'other.example' }]), workspaceId, scope.domain, market),
    undefined,
  )
  assert.equal(
    newestHistory(index([{}]), workspaceId, scope.domain, { ...market, device: 'mobile' }),
    undefined,
  )
  const id = randomUUID()
  const doc = history([row('2026-10-01', 5, 1)], { id })
  assert.deepEqual(historyRows(doc, workspaceId, id, scope)?.rows, [
    { month: '2026-10-01', organic: { traffic: 5, keywords: 1 } },
  ])
  assert.equal(historyRows(history([], { id, workspace: foreign }), workspaceId, id, scope), null)
  assert.equal(historyRows(doc, workspaceId, randomUUID(), scope), null)
  assert.equal(historyRows(history([], { id, domain: 'other.example' }), workspaceId, id, scope), null)
  // A monthly history stays fresh until the month changes.
  assert.equal(
    historyRows(doc, workspaceId, id, { ...scope, from: '2027-01-02', to: '2027-01-05' }),
    null,
  )
})
