import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Operation } from '@crawlfoundry/contracts/audit'
import { WorkPackage } from '@crawlfoundry/contracts/evidence'
import {
  deadline,
  finding,
  visibleWork,
  weeklyWork,
  workPlan,
  workMilestones,
} from '../../apps/web/src/action-data.ts'

const site = randomUUID()
const now = Date.parse('2026-12-14T01:00Z')
const before = {
  state: 'retained',
  evidenceId: randomUUID(),
  auditId: randomUUID(),
  checkedAt: now - 600000,
  expiresAt: now + 60000,
  outcome: 'baseline',
  snapshot: {
    domain: 'garten.example',
    source: 'sample',
    coverage: 'complete',
    ruleVersion: 1,
    normalization: 1,
    pageLimit: 25,
    criterion: 'rule_passes',
    urlId: randomUUID(),
    rule: 'title_missing',
    severity: 'error',
    path: '/garten/',
    status: 200,
    from: null,
    requested: null,
    placement: null,
    count: 0,
    excerpt: null,
  },
}
function task(state: WorkPackage['state'] = 'waiting') {
  const decision = state === 'open' ? null : state === 'declined' ? 'declined' : 'applied'
  return WorkPackage.parse({
    packageId: randomUUID(),
    workspaceId: site,
    revision: 1,
    createdAt: Date.parse('2026-12-06T23:59Z'),
    decision,
    decidedAt: decision ? Date.parse('2026-12-07T00:00Z') : null,
    before,
    after:
      state === 'fixed'
        ? {
            ...before,
            evidenceId: randomUUID(),
            outcome: 'fixed',
            checkedAt: now - 1,
            expiresAt: now + 50000,
          }
        : null,
    state,
  })
}
function run(status: Operation['status'], item?: WorkPackage) {
  return Operation.parse({
    operationId: randomUUID(),
    workspaceId: site,
    packageId: item?.packageId ?? null,
    status,
    createdAt: now,
    reason: null,
    auditId: status === 'completed' ? randomUUID() : null,
  })
}

await test('the plan keeps a package once, follows the latest recheck and never treats failure as completion', () => {
  const waiting = task(),
    working = task(),
    blocked = task(),
    fixed = task('fixed'),
    open = task('open'),
    declined = task('declined')
  const active = run('running', working)
  const audit = run('completed')
  const queue = run('queued')
  const failed = run('failed', blocked)
  const result = workPlan(
    [waiting, working, blocked, fixed, open, declined],
    [
      active,
      queue,
      failed,
      audit,
      run('failed', working),
      run('completed', fixed),
      run('failed', fixed),
    ],
  )
  assert.deepEqual(result.review, [{ task: blocked, run: failed }, { task: open }])
  assert.deepEqual(result.working, [{ task: working, run: active }])
  assert.deepEqual(result.planned, [{ task: waiting }, { run: queue }])
  assert.deepEqual(result.done, [{ task: fixed }, { task: declined }, { run: audit }])
  const repeat = run('running', fixed)
  assert.deepEqual(workPlan([fixed], [repeat]).working, [{ task: fixed, run: repeat }])
  assert.equal(workPlan([fixed], [run('failed', fixed)]).review.length, 1)
  for (const state of ['still_present', 'not_comparable', 'not_checked'] as const) {
    assert.equal(workPlan([task(state)], []).review.length, 1)
  }
  for (const status of ['acceptance_unknown', 'unresolved', 'blocked'] as const) {
    assert.equal(workPlan([], [run(status)]).review.length, 1)
  }
})

await test('the earliest expiry hides evidence and removes the verified result, even without a new revision', () => {
  const item = task('fixed')
  const end = deadline(item)
  assert.equal(end, now + 50000)
  assert.equal(finding(item)?.path, '/garten/')
  assert.equal(visibleWork([item], end - 1)[0]?.state, 'fixed')
  const expired = visibleWork([item], end)
  assert.ok(expired[0])
  assert.equal(finding(expired[0]), null)
  assert.equal(expired[0].state, 'expired')
  assert.deepEqual(weeklyWork(expired, end).fixed, [0, 0, 0, 0])
  assert.equal(item.state, 'fixed')
  assert.equal(
    visibleWork(
      [{ ...item, before: { state: 'expired', evidenceId: randomUUID(), expiresAt: end } }],
      0,
    )[0]?.state,
    'expired',
  )
})

await test('impact markers follow the Search Console calendar and exclude missing or expired evidence', () => {
  const fixed = task('fixed')
  const events = workMilestones(
    [fixed, task('waiting'), task('declined'), task('open'), task('expired')],
    { from: '2026-12-06', to: '2026-12-13' },
  )
  assert.deepEqual(
    [...events],
    [
      ['2026-12-06', { applied: 2, rechecked: 0 }],
      ['2026-12-13', { applied: 0, rechecked: 1 }],
    ],
  )
  const period = { from: '2026-06-05', to: '2026-06-05' }
  const summer = workMilestones(
    ['06:59', '07:00'].map((time) => ({
      ...task('waiting'),
      decidedAt: Date.parse('2026-06-05T' + time + 'Z'),
    })),
    period,
  )
  assert.deepEqual([...summer], [['2026-06-05', { applied: 1, rechecked: 0 }]])
})

await test('four UTC weeks distinguish decisions from measured results and exclude later events', () => {
  const pending = task('waiting')
  const weekly = weeklyWork(
    [task('fixed'), pending, task('declined'), { ...task('open'), createdAt: now + 1 }],
    now,
  )
  assert.deepEqual(weekly.dates, ['2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14'])
  assert.deepEqual(weekly.created, [0, 3, 0, 0])
  assert.deepEqual(weekly.applied, [0, 0, 2, 0])
  assert.deepEqual(weekly.declined, [0, 0, 1, 0])
  assert.deepEqual(weekly.rechecked, [0, 0, 0, 1])
  assert.deepEqual(weekly.fixed, [0, 0, 0, 1])
})
