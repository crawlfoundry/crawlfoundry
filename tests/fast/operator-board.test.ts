// What the operator's pages work out from the answers of the server: months, sums, order.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { OperatorBoard, OperatorCauses } from '@crawlfoundry/contracts/operator-board'
import type { AdminProblem } from '../../apps/web/src/admin-checks.ts'
import { signalCount, signals } from '../../apps/web/src/admin-desk-data.ts'
import {
  change,
  columnSum,
  daily,
  monthOf,
  monthRange,
  productRows,
  shifted,
} from '../../apps/web/src/admin-figures-data.ts'
import { advice, causeTone, kindName, serviceRows } from '../../apps/web/src/admin-runs-data.ts'
import { translator } from '../../apps/web/src/messages.ts'
import * as answers from '../browser/operator-answers.ts'

const day = 86_400_000
const at = (text: string) => Date.parse(text + 'Z')

await test('a running month is compared with the same number of days, a finished one as a whole', () => {
  assert.equal(shifted('2026-01', -1), '2025-12')
  assert.equal(shifted('2026-12', 1), '2027-01')
  assert.equal(monthOf(at('2026-11-30T23:59')), '2026-11')

  const running = monthRange('2026-12', at('2026-12-10T12:00'))
  assert.equal(running.until - running.from, 9.5 * day)
  assert.equal(running.before.from, at('2026-11-01T00:00'))
  assert.equal(running.before.until - running.before.from, 9.5 * day)

  const whole = monthRange('2026-11', at('2026-12-10T12:00'))
  assert.deepEqual(whole, {
    from: at('2026-11-01T00:00'),
    until: at('2026-12-01T00:00'),
    before: { from: at('2026-10-01T00:00'), until: at('2026-11-01T00:00') },
  })
  // March 31 has no partner in February, the period before never reaches into March.
  const late = monthRange('2026-03', at('2026-03-31T18:00'))
  assert.equal(late.before.until, late.from)
  // The first moment of a month asks for no empty or reversed period.
  const first = monthRange('2026-12', at('2026-12-01T00:00'))
  assert.ok(first.until > first.from && first.before.until > first.before.from)
})

await test('gifts and unknown costs never count as sales', () => {
  const period = monthRange('2026-11', at('2026-12-10T12:00'))
  const now = answers.figures(period, 'selling')
  const all = columnSum(now, 'all')
  assert.equal(all.revenueCents, now.total.revenueCents)
  assert.equal(all.marginCents, all.revenueCents - all.supplierCents)
  assert.equal(columnSum(now, 'selfhost').revenueCents, 0)
  assert.equal(daily(now, 'cloud').length, 30)

  const before = answers.figures(period.before, 'selling', 0.5)
  assert.equal(Math.round(change(now, before, 'cloud', 'revenueCents')!), 100)
  assert.equal(change(now, null, 'cloud', 'revenueCents'), null)
  // Nothing before means no percentage, not an endless one.
  assert.equal(change(now, answers.figures(period.before, 'empty'), 'all', 'revenueCents'), null)

  const rows = productRows(now, 'all', translator('de'))
  assert.equal(new Set(rows.map((row) => row.name)).size, rows.length, 'one row for each product')
  assert.deepEqual(
    rows.map((row) => row.revenueCents),
    rows.map((row) => row.revenueCents).toSorted((a, b) => b - a),
  )
  const comparison = { ...now, products: [{ ...now.products[0]!, product: 'contentComparison' }] }
  assert.equal(productRows(comparison, 'all', translator('de'))[0]?.name, 'Content-Vergleich')
  assert.equal(kindName(translator('en'), 'contentComparison'), 'Content comparison')
  // A name the page does not know yet is still counted.
  const unknown = { ...now, products: [{ ...now.products[0]!, product: 'constructor' }] }
  assert.deepEqual(
    productRows(unknown, 'all', translator('de')).map((row) => row.name),
    ['Weitere Daten'],
  )
})

await test('the bill rounds once even when two products each cost half a cent', () => {
  const bill = answers.figures(monthRange('2026-11', at('2026-12-10T12:00')), 'empty')
  bill.products = ['localKeywordMetrics', 'visibility_app'].map((product) => ({
    ...bill.total,
    product,
    channel: 'connect',
    supplierCents: 1,
    marginCents: -1,
  }))
  bill.total = { ...bill.total, supplierCents: 1, marginCents: -1 }
  const all = columnSum(bill, 'all')
  assert.equal(all.supplierCents, 1)
  assert.equal(all.marginCents, -1)
  assert.deepEqual(
    productRows(bill, 'all', translator('de')).map((row) => row.name),
    ['Örtliches Suchvolumen', 'Antworten aus ChatGPT und Gemini'],
  )
})

const problem = (change: Partial<AdminProblem>): AdminProblem => ({
  id: 'disk',
  tone: 'red',
  section: 'system',
  title: 'adBackupMissing',
  effect: 'adBackupMissing',
  ...change,
})
await test('what holds up money comes first, then decisions, then what can wait', () => {
  const now = at('2026-12-10T12:00')
  const board = answers.board({ refunds: 2, signups: 1, backlog: 4, welcomeLow: true })
  const list = signals({
    problems: [problem({ id: 'copy', tone: 'amber' }), problem({})],
    board,
    causes: answers.causes(now),
    update: answers.offer(now),
  })
  assert.deepEqual(
    list.map(({ id }) => id),
    [
      'unresolved:none',
      'failed:balance',
      'disk',
      'refunds',
      'signups',
      'copy',
      'stalled:none',
      'limit',
      'backlog',
      'welcome',
      'update',
    ],
  )
  // Two refunds are two entries.
  assert.equal(signalCount(list), 12)
  const refused = signals({
    problems: [],
    board: answers.board({ refunds: 1, connectRefused: true }),
    causes: undefined,
    update: undefined,
  })
  assert.deepEqual(
    refused.map(({ id }) => id),
    ['limit', 'refunds'],
    'customers cannot buy, so the limit moves up',
  )
  // Nothing was read: nothing is claimed.
  assert.deepEqual(signals({ problems: [], board: undefined, causes: undefined, update: undefined }), [])
})

await test('one trouble is one entry', () => {
  const empty = problem({ id: 'dataforseo', section: 'providers', title: 'adProviderEmpty' })
  const causes = answers.causes(at('2026-12-10T12:00'))
  const ids = (problems: AdminProblem[]) =>
    signals({ problems, board: undefined, causes, update: undefined }).map(({ id }) => id)
  assert.ok(ids([]).includes('failed:balance'))
  assert.ok(!ids([empty]).includes('failed:balance'))
})

await test('every service shows its oldest job and a new queue is not lost', () => {
  const queue = (name: string, waiting: number, oldestMs: number | null) => ({
    name,
    waiting,
    oldestMs,
    active: 0,
    failed: 0,
  })
  const queues: OperatorBoard['attention']['queues'] = [
    queue('keyword-data-run', 3, 5000),
    queue('market-data-run', 2, 9000),
    queue('brand-new', 1, null),
  ]
  const rows = new Map(serviceRows(queues).map((row) => [row.id, row]))
  assert.deepEqual([rows.get('data')?.waiting, rows.get('data')?.oldestMs], [5, 9000])
  assert.deepEqual([rows.get('reports')?.waiting, rows.get('reports')?.oldestMs], [1, null])
  assert.equal(rows.get('agents')?.oldestMs, null)
  const comparison = serviceRows([queue('content-comparison', 1, 2000)])
  assert.equal(comparison.find((row) => row.id === 'data')?.waiting, 1)
})

await test('a lost receipt is never bought again and only a sale is matched in the Cloud', () => {
  const lost: Pick<OperatorCauses['items'][number], 'state' | 'reason'> = {
    state: 'unresolved',
    reason: null,
  }
  assert.equal(causeTone(lost), 'red')
  const [cloud, own] = [advice(lost, true).way, advice(lost, false).way]
  assert.ok(cloud.kind === 'file' && cloud.line?.startsWith('reconcile-cloud '))
  assert.ok(own.kind === 'file' && own.line === undefined)
  // A website that refuses is nothing the operator can settle.
  assert.equal(causeTone({ state: 'failed', reason: 'robots' }), 'neutral')
})
