import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainReport } from '@crawlfoundry/contracts/domain-report'
import {
  comparisonBase,
  joinable,
  rivalShare,
  sharedSide,
  stackTotal,
  stackValues,
  topTen,
} from '../../apps/web/src/market-report-data.ts'

const own = 'shop.example'
const rivals = (rows: unknown[]) => {
  const report = DomainReport.parse({ type: 'rivals', rows })
  assert.equal(report.type, 'rivals')
  return report.type === 'rivals' ? report.rows : []
}

await test('the overlap share needs a known, positive and compatible competitor total', () => {
  const [known, zero, missing, smaller, open] = rivals([
    { domain: 'a.example', intersections: 12, full: { organic: { keywords: 3400 } } },
    { domain: 'b.example', intersections: 0, full: { organic: { keywords: 0 } } },
    { domain: 'c.example', intersections: 12, full: { paid: { keywords: 50 } } },
    { domain: 'd.example', intersections: 40, full: { organic: { keywords: 30 } } },
    { domain: 'e.example', full: { organic: { keywords: 30 } } },
  ])
  assert.deepEqual(rivalShare(known!), { shared: 12, base: 3400, ratio: 12 / 3400 })
  assert.equal(rivalShare(zero!), undefined)
  // Paid totals are no base for organic overlap.
  assert.equal(rivalShare(missing!), undefined)
  assert.equal(rivalShare(smaller!), undefined)
  assert.equal(rivalShare(open!), undefined)
})

await test('own and competitor values come from their shared segments only', () => {
  const [row] = rivals([
    {
      domain: 'a.example',
      intersections: 10,
      ownShared: { organic: { traffic: 40, pos1: 1, pos2_3: 2, pos4_10: 3 } },
      shared: { organic: { traffic: 90, pos1: 9, pos2_3: 9, pos4_10: 9 } },
    },
  ])
  assert.deepEqual(sharedSide(row!.ownShared?.organic, row!.intersections), { traffic: 40, top10: 6 })
  // 27 top 10 results cannot exist among ten shared keywords.
  assert.deepEqual(sharedSide(row!.shared?.organic, row!.intersections), {
    traffic: 90,
    top10: undefined,
  })
  assert.deepEqual(sharedSide(undefined, 10), { traffic: undefined, top10: undefined })
  // A missing group leaves top 10 unknown instead of a smaller sum.
  assert.equal(topTen({ pos1: 1, pos4_10: 3 }), undefined)
})

await test('the comparison group keeps the foreign target and the current group first', () => {
  assert.deepEqual(comparisonBase(own, own, undefined), [])
  assert.deepEqual(comparisonBase(own, 'other.example', 'a.example,b.example'), [
    'other.example',
    'a.example',
    'b.example',
  ])
  // A link with the target already in it or with an invalid entry adds nothing twice or unchecked.
  assert.deepEqual(comparisonBase(own, 'other.example', 'other.example,a.example'), [
    'other.example',
    'a.example',
  ])
  assert.deepEqual(comparisonBase(own, own, 'https://a.example/'), [])
  assert.deepEqual(comparisonBase(own, own, 'www.shop.example'), [])
  assert.ok(joinable('c.example', own, ['a.example']))
  assert.ok(!joinable('www.a.example', own, ['a.example']))
  assert.ok(!joinable('blog.shop.example', own, []))
})

await test('stacked months use complete position groups and leave missing months empty', () => {
  const values = stackValues({ pos1: 2, pos2_3: 3, pos4_10: 5, pos11_20: 0, pos21_30: 1 })
  // 21–100 needs all four underlying counts.
  assert.deepEqual(values, [5, 5, 0, undefined])
  assert.deepEqual(stackTotal(values), { total: 10, partial: true })
  assert.deepEqual(
    stackTotal(
      stackValues({
        pos1: 1,
        pos2_3: 1,
        pos4_10: 1,
        pos11_20: 1,
        pos21_30: 1,
        pos31_40: 1,
        pos41_50: 1,
        pos51_100: 1,
      }),
    ),
    { total: 8, partial: false },
  )
  assert.deepEqual(stackTotal(stackValues({ keywords: 900 })), { total: undefined, partial: false })
  assert.deepEqual(stackTotal([]), { total: undefined, partial: false })
})
