import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AuditInsightQuery, ReachFilter } from '@crawlfoundry/contracts/audit-insights'
import { internalAuthority, type AuthorityGraph } from '../../packages/core/src/internal-authority.ts'

type Link = AuthorityGraph['links'][number]
const edge = (src: number, targets: number[], weights = targets.map(() => 1)): Link => [
  src,
  targets,
  [],
  weights,
]
const rate = (eligible: number[], links: Link[]) => internalAuthority({ eligible, links })
const values = (result: ReadonlyMap<number, number> | null) =>
  result && Object.fromEntries([...result].sort(([a], [b]) => a - b))

await test('symmetric pages share their mean rank', () => {
  assert.deepEqual(values(rate([0, 1, 2], [edge(0, [1]), edge(1, [2]), edge(2, [0])])), {
    0: 50,
    1: 50,
    2: 50,
  })
  assert.deepEqual(values(rate([0, 1, 2, 3], [edge(1, [0]), edge(2, [0]), edge(3, [0])])), {
    0: 100,
    1: 33.3,
    2: 33.3,
    3: 33.3,
  })
  // Pages without links share the mass of pages without outgoing links evenly.
  assert.deepEqual(values(rate([0, 1, 2], [edge(0, [1])])), { 0: 25, 1: 100, 2: 25 })
})

await test('two pages and one link span the full range', () => {
  assert.deepEqual(values(rate([0, 1], [edge(0, [1])])), { 0: 0, 1: 100 })
  assert.deepEqual(values(rate([1, 0], [edge(0, [1])])), { 0: 0, 1: 100 })
})

await test('ineligible pages and self links are excluded after weighting', () => {
  const clean = rate([0, 1, 2], [edge(0, [1]), edge(1, [2])])
  assert.deepEqual(values(clean), { 0: 0, 1: 50, 2: 100 })
  const noisy = rate(
    [0, 1, 2],
    [edge(0, [0, 1, 5], [4, 1, 9]), edge(5, [1, 2], [9, 9]), edge(1, [2, 1]), edge(7, [0])],
  )
  assert.deepEqual(values(noisy), values(clean))
  assert.equal(noisy?.has(5), false)
})

await test('weights split the outgoing mass of a page', () => {
  assert.deepEqual(values(rate([0, 1, 2], [edge(0, [1, 2], [3, 1])])), { 0: 0, 1: 100, 2: 50 })
  assert.deepEqual(values(rate([0, 1, 2], [edge(0, [1, 2], [2, 2])])), { 0: 0, 1: 75, 2: 75 })
  assert.deepEqual(values(rate([0, 1, 2], [edge(0, [2, 1], [3, 1])])), { 0: 0, 1: 50, 2: 100 })
})

await test('no distribution without two eligible pages and one eligible link', () => {
  assert.equal(internalAuthority({ links: [edge(0, [1])] }), null)
  assert.equal(rate([], []), null)
  assert.equal(rate([0], [edge(0, [1])]), null)
  assert.equal(rate([0, 1], []), null)
  assert.equal(rate([0, 1], [edge(0, [0]), edge(1, [1])]), null)
  assert.equal(rate([0, 1], [edge(0, [2]), edge(2, [1])]), null)
})

await test('older or invalid data yields no number', () => {
  assert.equal(rate([0, 1], [[0, [1], []]]), null)
  assert.equal(rate([0, 1], [edge(0, [1], [1, 1])]), null)
  for (const weight of [0, -1, NaN, Infinity]) assert.equal(rate([0, 1], [edge(0, [1], [weight])]), null)
  // Invalid values on edges outside the eligible graph still invalidate the run.
  assert.equal(rate([0, 1], [edge(0, [1]), edge(5, [6], [-1])]), null)
  for (const page of [-1, 0.5, 10000, NaN]) {
    assert.equal(rate([page, 1], [edge(0, [1])]), null)
    assert.equal(rate([0, 1], [edge(0, [1]), edge(1, [page])]), null)
    assert.equal(rate([0, 1], [edge(0, [1]), edge(page, [1])]), null)
  }
})

await test('limits of 10000 pages and 500000 links', () => {
  const pages = Array.from({ length: 10000 }, (_, i) => i)
  const ring = rate(
    pages,
    pages.map((i) => edge(i, [(i + 1) % 10000])),
  )
  assert.equal(ring?.size, 10000)
  assert.ok([...(ring?.values() ?? [])].every((value) => value === 50))
  assert.equal(rate([...pages, 0], [edge(0, [1])]), null)
  const many = (count: number) =>
    edge(
      0,
      Array.from({ length: count }, () => 1),
    )
  assert.deepEqual(values(rate([0, 1], [many(500000)])), { 0: 0, 1: 100 })
  assert.equal(rate([0, 1], [many(500001)]), null)
})

await test('values stay between 0 and 100 with one decimal', () => {
  const result = rate(
    [0, 1, 2, 3, 4, 5, 6],
    [edge(0, [1, 2, 3]), edge(1, [0]), edge(2, [3, 4], [5, 1]), edge(4, [5]), edge(5, [0, 6])],
  )
  const scores = [...(result?.values() ?? [])]
  assert.equal(scores.length, 7)
  // Pages 1 and 2 receive the same share from page 0 only.
  assert.equal(result?.get(1), result?.get(2))
  assert.ok(scores.every((v) => v >= 0 && v <= 100 && Math.round(v * 10) / 10 === v))
})

await test('authority filters extend the depth query', () => {
  assert.deepEqual(ReachFilter.options.slice(-2), ['authorityHigh', 'authorityLow'])
  for (const filter of ['authorityHigh', 'authorityLow'])
    assert.equal(AuditInsightQuery.safeParse({ part: 'depth', filter }).success, true)
  assert.equal(AuditInsightQuery.safeParse({ part: 'depth', filter: 'authority' }).success, false)
})
