import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { KeywordRow, Position } from '@crawlfoundry/contracts/keywords'
import { OrderId } from '@crawlfoundry/contracts/keyword-orders'
import { CampaignMatrix } from '@crawlfoundry/contracts/rank-campaigns'
import { csvCell } from '../../apps/web/src/delimited.ts'
import { periodStart } from '../../apps/web/src/period.ts'
import {
  campaignHeader,
  campaignRows,
  periodRuns,
  validMatrix,
} from '../../apps/web/src/ranking-export-data.ts'

const now = Date.parse('2026-12-16T10:00:00Z')
const day = 86400000
const workspaceId = randomUUID()
const market = {
  engine: 'google',
  market: 'DE',
  language: 'de',
  device: 'mobile',
  location: null,
} as const
const row = (phrase: string) =>
  KeywordRow.parse({
    ...market,
    id: randomUUID(),
    phrase,
    topic: null,
    version: 1,
    tracked: true,
    source: 'manual',
    lists: [],
    createdAt: now,
    updatedAt: now,
    position: null,
    previous: null,
    metrics: null,
  })
const rows = [row('Rosen'), row('=HYPERLINK("https://evil.example")')]
const campaign = {
  id: OrderId.parse(randomUUID()),
  keywords: rows.map((r) => r.id),
  market,
  depth: 10 as const,
}
const phrases = rows.map((r) => r.phrase)
const at = (organic: number | null, offset: number) =>
  Position.parse({
    organic,
    absolute: organic,
    url: organic ? 'https://example.com/rosen' : null,
    depth: 10,
    observedAt: now - offset * day,
    source: 'provider',
  })
const run = (offset: number) => ({ scheduledAt: now - offset * day })
const notFound = (n: number) => 'Nicht gefunden (Top ' + String(n) + ')'

await test('the export uses the selected period and includes a run exactly at its start', () => {
  const start = periodStart('7', now)
  const runs = [start + day, start, start - 1].map((scheduledAt) => ({
    scheduledAt,
    order: { id: String(scheduledAt) },
  }))
  assert.deepEqual(
    periodRuns(runs as never, start).map((r) => r.scheduledAt),
    [start + day, start],
  )
})

await test('an empty reading stays an empty cell and never becomes a loss', () => {
  const runs = [run(3), run(2), run(1)]
  const points = new Map([
    [rows[0]!.id, [at(4, 3), null, at(6, 1)]],
    [rows[1]!.id, [null, null, null]],
  ])
  const csv = campaignRows(
    campaign,
    runs,
    points,
    rows.map((r) => ({ row: r, points: [] })),
    notFound,
  )
  assert.deepEqual(csv[0], campaignHeader)
  const [first, gap, after] = csv.slice(1, 4)
  assert.equal(first?.[3], 4)
  assert.equal(first?.[5], null)
  assert.deepEqual([gap?.[2], gap?.[3], gap?.[4], gap?.[5]], [null, null, null, null])
  // The run after a gap has no comparable predecessor.
  assert.equal(after?.[3], 6)
  assert.equal(after?.[5], null)
  assert.ok(csv.slice(4).every((line) => line[3] === null && line[5] === null))
})

await test('"not found" appears only for a reading within the checked depth', () => {
  const runs = [run(2), run(1)]
  const points = new Map([[rows[0]!.id, [at(8, 2), at(null, 1)]]])
  const csv = campaignRows(campaign, runs, points, [{ row: rows[0]!, points: [] }], notFound)
  assert.equal(csv[1]?.[5], null)
  assert.equal(csv[2]?.[3], 'Nicht gefunden (Top 10)')
  assert.equal(csv[2]?.[6], 10)
  // A missed check followed by a hit is a comparable improvement, not an invented loss.
  const back = campaignRows(
    campaign,
    runs,
    new Map([[rows[0]!.id, [at(null, 2), at(5, 1)]]]),
    [{ row: rows[0]!, points: [] }],
    notFound,
  )
  assert.equal(back[2]?.[5], 'new')
  const better = campaignRows(
    campaign,
    runs,
    new Map([[rows[0]!.id, [at(8, 2), at(5, 1)]]]),
    [{ row: rows[0]!, points: [] }],
    notFound,
  )
  assert.equal(better[2]?.[5], 3)
})

await test('spreadsheet formulas in keywords are neutralized', () => {
  const points = new Map([[rows[1]!.id, [at(2, 1)]]])
  const csv = campaignRows(campaign, [run(1)], points, [{ row: rows[1]!, points: [] }], notFound)
  assert.equal(csv[1]?.map(csvCell)[0], '"\'=HYPERLINK(""https://evil.example"")"')
  for (const value of ['+1', '-1', '@SUM(A1)']) assert.equal(csvCell(value), '"\'' + value + '"')
  assert.equal(csvCell(-3), '"-3"')
})

await test('matrix pages from another workspace, window or depth are rejected', () => {
  const ids = [randomUUID()]
  const data = CampaignMatrix.parse({
    workspaceId,
    id: campaign.id,
    orders: ids,
    items: rows.map((r) => ({ row: r, points: [at(3, 1)] })),
  })
  assert.equal(validMatrix(campaign, phrases, ids, workspaceId, data), true)
  assert.equal(validMatrix(campaign, phrases, ids, randomUUID(), data), false)
  assert.equal(validMatrix(campaign, phrases, [randomUUID()], workspaceId, data), false)
  assert.equal(validMatrix({ ...campaign, depth: 100 }, phrases, ids, workspaceId, data), false)
})
