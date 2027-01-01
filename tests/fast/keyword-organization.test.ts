import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ConfigureAgent } from '@crawlfoundry/contracts/agents'
import { FreeTaskInput } from '@crawlfoundry/contracts/task-work'
import { AddTopic, UpdateRun } from '@crawlfoundry/contracts/keyword-discovery'
import { PoolChange } from '@crawlfoundry/contracts/competitors'
import { QuestionBatch } from '@crawlfoundry/contracts/visibility-export'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  BulkKeywords,
  BulkResult,
  CreateListInput,
  CreateTagInput,
  KeywordInput,
  Filter,
  KeywordId,
  KeywordList,
  KeywordMatrix,
  ListId,
  ListRules,
  ModifyKeywords,
  SavedView,
  SavedViewId,
  SavedViewState,
  UpdateListInput,
  bulkLimit,
  listLimit,
  savedViewLimit,
} from '@crawlfoundry/contracts/keywords'

await test('list, smart rule, bulk, inline planning, matrix, and saved view contracts enforce boundaries', () => {
  assert.equal(listLimit, 1000)
  assert.equal(savedViewLimit, 100)
  assert.equal(bulkLimit, 10000)

  const validRules = ListRules.parse({
    match: 'all',
    conditions: [
      { field: 'phrase', operator: 'contains', value: 'e-bike' },
      { field: 'volume', operator: 'gte', value: 1000 },
      { field: 'difficulty', operator: 'lte', value: 40 },
      { field: 'position', operator: 'lte', value: 10 },
      { field: 'intent', operator: 'in', values: ['commercial', 'transactional'] },
      { field: 'origin', operator: 'in', values: ['search_console', 'manual'] },
    ],
  })
  assert.equal(validRules.conditions.length, 6)

  assert.equal(ListRules.safeParse({ match: 'all', conditions: [] }).success, false)
  assert.equal(
    ListRules.safeParse({
      match: 'any',
      conditions: [{ field: 'volume', operator: 'missing', value: 5 }],
    }).success,
    false,
  )
  assert.equal(
    ListRules.safeParse({
      match: 'any',
      conditions: [{ field: 'intent', operator: 'in', values: ['commercial', 'commercial'] }],
    }).success,
    false,
  )

  assert.equal(CreateListInput.safeParse({ mode: 'manual', name: 'Q2 Planung' }).success, true)
  assert.equal(
    CreateListInput.safeParse({ mode: 'smart', name: 'Top Chances', rules: validRules }).success,
    true,
  )
  assert.equal(CreateListInput.safeParse({ mode: 'manual', name: '   ' }).success, false)
  assert.equal(UpdateListInput.safeParse({}).success, false)

  assert.equal(
    Filter.safeParse({
      order: 'volume',
      desc: true,
      page: 1,
      topic: 'Bikes',
      topicState: 'unassigned',
    }).success,
    false,
  )
  assert.equal(
    Filter.safeParse({
      order: 'priority',
      desc: true,
      page: 1,
      priority: 'high',
      intent: 'commercial',
      positionBand: 'pos4_10',
    }).success,
    true,
  )

  const id = KeywordId.parse(randomUUID())
  assert.equal(
    ModifyKeywords.safeParse({
      targets: [{ id, version: 0 }],
      change: { type: 'priority', priority: 'urgent' },
    }).success,
    false,
  )
  assert.equal(
    ModifyKeywords.safeParse({
      targets: [{ id, version: 0 }],
      change: { type: 'targetPage', targetPage: 'javascript:alert(1)' },
    }).success,
    false,
  )
  assert.equal(
    ModifyKeywords.safeParse({
      targets: [{ id, version: 0 }],
      change: { type: 'targetPage', targetPage: 'https://alpenrad.example/leasing/' },
    }).success,
    true,
  )

  assert.equal(
    BulkKeywords.safeParse({
      selection: { kind: 'filter', filter: { priority: 'high', intent: 'commercial' } },
      change: { type: 'topic', topic: 'Leasing' },
    }).success,
    true,
  )
  assert.equal(
    BulkKeywords.safeParse({
      selection: { kind: 'ids', ids: [id, id] },
      change: { type: 'track', enabled: true },
    }).success,
    false,
  )

  const ws = WorkspaceId.parse(randomUUID())
  assert.equal(
    BulkResult.safeParse({ workspaceId: ws, ids: [id], changed: 250, costCents: 0 }).success,
    true,
  )
  assert.equal(
    KeywordList.safeParse({
      id: ListId.parse(randomUUID()),
      name: 'Smart',
      mode: 'smart',
      rules: validRules,
      color: 'teal',
      icon: 'target',
      count: 12,
      figures: { withVolume: 8, volume: 5400, difficulty: 31.5, topTen: 2 },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }).success,
    true,
  )
  assert.equal(
    KeywordMatrix.safeParse({
      workspaceId: ws,
      axis: 'position',
      columns: ['top3', 'pos4_10', 'pos11_20', 'pos21_plus', 'unranked'],
      total: 3,
      volume: 2400,
      rows: [
        {
          topic: 'Leasing',
          total: 3,
          volume: 2400,
          cells: [
            { column: 'top3', count: 1, volume: 1000 },
            { column: 'pos4_10', count: 2, volume: 1400 },
            { column: 'pos11_20', count: 0, volume: null },
            { column: 'pos21_plus', count: 0, volume: null },
            { column: 'unranked', count: 0, volume: null },
          ],
        },
      ],
    }).success,
    true,
  )
  const state = SavedViewState.parse({
    order: 'volume',
    desc: true,
    columns: 'standard',
    priority: 'high',
    mode: 'matrix',
    axis: 'intent',
  })
  assert.equal(
    SavedView.safeParse({
      id: SavedViewId.parse(randomUUID()),
      name: 'Matrix Fokus',
      state,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }).success,
    true,
  )
})

await test('new names and questions need visible text, joined scripts and emoji stay intact', () => {
  const valid = (name: string) =>
    [
      FreeTaskInput.shape.goal.safeParse(name),
      ConfigureAgent.shape.name.safeParse(name),
      UpdateRun.shape.name.safeParse(name),
      AddTopic.shape.name.safeParse(name),
      KeywordInput.shape.phrase.safeParse(name),
      CreateTagInput.shape.name.safeParse(name),
      CreateListInput.safeParse({ mode: 'manual', name }),
      PoolChange.shape.label.safeParse(name),
      QuestionBatch.safeParse({
        action: 'add',
        questions: [
          { id: randomUUID(), text: name, brand: 'Rad', market: 'DE', language: 'de', tracked: true },
        ],
      }),
    ].map((result) => result.success)
  assert.ok(valid('\u200b\u200d\ufe0f\u0301'.repeat(5)).every((ok) => !ok))
  assert.ok(valid('Ratgeber für Familien 👨‍👩‍👧‍👦').every(Boolean))
})
