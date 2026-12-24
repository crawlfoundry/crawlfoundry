import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { Library } from '@crawlfoundry/contracts/keywords'
import { buildChapters } from '../../apps/web/src/reports-chapters.ts'

const workspaceId = WorkspaceId.parse(randomUUID())
const readAt = Date.UTC(2026, 11, 20, 12)
const day = 86400000
const position = (organic: number, observedAt: number) => ({
  source: 'provider',
  observedAt,
  depth: 10,
  absolute: organic,
  organic,
  url: 'https://garten.example/haus/',
})
const keyword = (phrase: string, before: number, now: number, doubt?: 'open' | 'shallow') => ({
  id: randomUUID(),
  phrase,
  market: 'DE',
  language: 'de',
  device: 'mobile',
  engine: 'google',
  location: null,
  tracked: true,
  lists: [],
  tags: [],
  source: 'csv',
  topic: null,
  createdAt: readAt - 9 * day,
  updatedAt: readAt - day,
  version: 1,
  metrics: null,
  position: position(now, readAt - 2 * day),
  previous: position(before, readAt - 3 * day),
  ...(doubt && { doubt: { state: doubt, observedAt: readAt - day, depth: 10 } }),
})

await test('a report lists no change for a keyword whose loss is not confirmed', () => {
  const keywords = Library.parse({
    workspaceId,
    revision: 1,
    total: 3,
    tracked: 3,
    withMetrics: 0,
    withSerp: 3,
    positionPeriod: { from: readAt - 2 * day, to: readAt - 2 * day },
    topTen: 3,
    unconfirmed: 1,
    lists: [],
    items: [
      keyword('Offener Verlust', 9, 2, 'open'),
      keyword('Kurze Liste', 6, 4, 'shallow'),
      keyword('Gefallen', 3, 5),
    ],
    page: 1,
    costCents: 0,
  })
  const chapters = buildChapters(
    { workspaceId, domain: 'garten.example', latest: null, modules: ['keywords'] },
    { readAt, keywords },
    'de',
    '',
    'full',
    'seo',
  )
  const movers = chapters.find((chapter) => chapter.chapter === 'movers')?.section
  assert.deepEqual(
    movers?.table?.rows.map((row) => row[0]),
    ['Kurze Liste', 'Gefallen'],
  )
  assert.match(
    chapters.find((chapter) => chapter.chapter === 'rankShare')?.section.text ?? '',
    /Ein Keyword fehlte in der letzten Messung/,
  )
})
