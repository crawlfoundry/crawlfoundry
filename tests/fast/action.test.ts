import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Operation } from '@crawlfoundry/contracts/audit'
import { WorkPackage, type ActionPackage } from '@crawlfoundry/contracts/evidence'
import { deadline, requesterOf } from '@crawlfoundry/contracts/task-work'
import {
  finding,
  liveRank,
  monthlyWork,
  visibleWork,
  withAgentWork,
  workMilestones,
  workPlan,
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
  // Newest first: a later crawl settles an older failure, an earlier one does not.
  assert.deepEqual(workPlan([], [audit, run('failed')]).review, [])
  assert.equal(workPlan([], [run('failed'), audit]).review.length, 1)
  const elsewhere = Operation.parse({ ...run('failed'), workspaceId: randomUUID() })
  assert.equal(workPlan([], [audit, elsewhere]).review.length, 1)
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
  assert.deepEqual(
    monthlyWork(expired, end).map((m) => m.fixed),
    [0, 0, 0, 0, 0, 0],
  )
  assert.equal(item.state, 'fixed')
  assert.equal(
    visibleWork(
      [{ ...item, before: { state: 'expired', evidenceId: randomUUID(), expiresAt: end } }],
      0,
    )[0]?.state,
    'expired',
  )
})

await test('impact markers count retained actions and rechecks on Pacific search days only', () => {
  const first = Date.parse('2026-12-06T08:00:00Z')
  const last = Date.parse('2026-12-14T07:59:59.999Z')
  const fixed = task('fixed')
  const events = workMilestones(
    [
      fixed,
      task('declined'),
      task('expired'),
      { ...task(), decidedAt: first - 1 },
      { ...task(), decidedAt: first },
      { ...task(), decidedAt: last },
      { ...task(), decidedAt: last + 1 },
      ...visibleWork([fixed], deadline(fixed)),
    ],
    { from: '2026-12-06', to: '2026-12-13' },
  )
  assert.deepEqual(
    [...events],
    [
      ['2026-12-06', { applied: 2, rechecked: 0 }],
      ['2026-12-13', { applied: 1, rechecked: 1 }],
    ],
  )
})

await test('six UTC months count work marked as done apart from fixes a later crawl confirmed', () => {
  const months = monthlyWork(
    [
      task('fixed'),
      task('waiting'),
      task('declined'),
      task('open'),
      { ...task('waiting'), decidedAt: now + 1 },
    ],
    now,
  )
  assert.deepEqual(
    months.map((m) => m.month),
    ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'],
  )
  assert.deepEqual(months.at(-1), { month: '2026-12', published: 3, fixed: 1, open: 0 })
  assert.ok(months.slice(0, -1).every((m) => m.published + m.fixed + m.open === 0))
})

await test('a card names who asked for the task and takes agent work only from the board', () => {
  const item = task('open')
  assert.deepEqual(requesterOf(item), { kind: 'source', source: 'site_audit' })
  const work = {
    requester: { kind: 'person', name: 'Robin Keller' },
    lane: 'planned',
    plannedAt: now + 3600000,
  }
  const board = new Map([[item.packageId, work as never]])
  const [joined, untouched] = withAgentWork<ActionPackage>([item, task('waiting')], board)
  assert.deepEqual(joined?.agentWork, work)
  assert.equal(untouched?.agentWork, undefined)
  assert.equal(withAgentWork([item], new Map())[0], item)
})

await test('a finished change stays in its own column until the server calls it done', () => {
  const work = (lane: string, more = {}) => ({ agentWork: { lane, ...more } as never })
  const live = { ...task('waiting'), ...work('live', { deferredUntil: now + 1 }) }
  // Expired evidence must not turn a merged change into finished work.
  const expired = { ...task('waiting'), state: 'expired' as const, ...work('live') }
  const found = { ...task('waiting'), ...work('done') }
  const declined = { ...task('declined'), ...work('live') }
  const groups = workPlan([live, expired, found, declined], [run('failed', live)], now)
  assert.deepEqual(
    groups.live.map((item) => item.task?.packageId),
    [live.packageId, expired.packageId],
  )
  assert.deepEqual(
    groups.done.map((item) => item.task?.packageId),
    [found.packageId, declined.packageId],
  )
  assert.equal(groups.review.length, 0)
  const rank = (canApprove: boolean, waitsForPerson: boolean) =>
    liveRank({ canApprove, waitsForPerson } as never)
  assert.deepEqual(
    [rank(true, true), rank(false, true), rank(false, false), liveRank(undefined)],
    [0, 1, 2, 2],
  )
})
