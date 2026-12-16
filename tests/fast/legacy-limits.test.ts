import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import {
  ComparisonQuery,
  ImportKeywords,
  MutationResult,
  importLimit,
  rivalLimit,
} from '@crawlfoundry/contracts/keywords'
import { Preferences } from '@crawlfoundry/contracts/settings'
import { DataWorkList, WorkList, openWorkLimit, workListLimit } from '@crawlfoundry/contracts/evidence'
import { locationCodes } from '@crawlfoundry/core/providers'
import { readEntries } from '../../apps/web/src/keyword-input.ts'
import { groupLimit } from '../../apps/web/src/keyword-research-groups.ts'
import { pickLimit } from '../../apps/web/src/domain-overview-picks.ts'
import { trendLimit } from '../../apps/web/src/domains-trend-data.ts'

const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  engine: 'google',
} as const
const entries = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ phrase: 'begriff ' + i, topic: null }))
const importing = (n: number) => ({
  ...market,
  source: 'manual',
  list: null,
  tracked: false,
  maximumCents: 0,
  entries: entries(n),
})

await test('an import takes 200 keywords and rejects 201, without a charge', () => {
  assert.equal(importLimit, 200)
  assert.ok(ImportKeywords.safeParse(importing(200)).success)
  assert.equal(ImportKeywords.safeParse(importing(201)).success, false)
  assert.equal(ImportKeywords.safeParse({ ...importing(1), maximumCents: 1 }).success, false)
  const ids = Array.from({ length: 200 }, () => randomUUID())
  assert.ok(
    MutationResult.safeParse({ workspaceId: randomUUID(), ids, changed: 200, costCents: 0 }).success,
  )
  assert.equal(groupLimit, 200)
  assert.equal(pickLimit, 200)
})

await test('pasted and CSV imports follow the same limit', () => {
  const lines = (n: number) => entries(n).map((e) => e.phrase)
  assert.equal(readEntries(lines(200).join('\n'), false).length, 200)
  assert.throws(() => readEntries(lines(201).join('\n'), false), { row: 201 })
  const csv = (n: number) => ['keyword', ...lines(n)].join('\n')
  assert.equal(readEntries(csv(200), true).length, 200)
  assert.throws(() => readEntries(csv(201), true))
})

await test('a comparison takes 20 competitors while the trend chart keeps five lines', () => {
  const domains = (n: number) => Array.from({ length: n }, (_, i) => 'rival' + i + '.example')
  const { market: code, language, device, location } = market
  const query = (n: number) => ({
    market: code,
    language,
    device,
    location,
    domains: domains(n),
    page: 1,
  })
  assert.equal(rivalLimit, 20)
  assert.ok(ComparisonQuery.safeParse(query(20)).success)
  assert.equal(ComparisonQuery.safeParse(query(21)).success, false)
  assert.equal(trendLimit, 5)
})

await test('legacy measurement markets have supplier locations, languages stay German and English', () => {
  for (const code of ['FR', 'ES', 'IT', 'NL', 'BE', 'PT', 'DE', 'IE'] as const) {
    assert.ok(Preferences.shape.market.safeParse(code).success, code)
    assert.equal(typeof locationCodes[code], 'number')
  }
  assert.equal(Preferences.shape.market.safeParse('SE').success, false)
  assert.equal(Preferences.shape.language.safeParse('fr').success, false)
  assert.deepEqual(Object.keys(locationCodes).sort(), [...Preferences.shape.market.options].sort())
})

await test('work lists hold every open package plus recent decisions', () => {
  assert.equal(openWorkLimit, 200)
  assert.equal(workListLimit, 300)
  const base = { workspaceId: randomUUID(), revision: 0 }
  assert.ok(DataWorkList.safeParse({ ...base, packages: [], created: 200 }).success)
  assert.equal(DataWorkList.safeParse({ ...base, packages: [], created: 201 }).success, false)
  const list = z.toJSONSchema(WorkList).properties?.packages
  assert.equal(typeof list === 'object' ? list.maxItems : undefined, 300)
})
