import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { Operation } from '@crawlfoundry/contracts/audit'
import { ActionPackage, SearchWorkPackage } from '@crawlfoundry/contracts/evidence'
import { nextStep } from '../../apps/web/src/agent-plans.ts'
import { pauseEnd } from '../../apps/web/src/agents-labels.ts'

const workspaceId = WorkspaceId.parse(randomUUID())
const now = Date.parse('2026-03-19T13:40:00Z')
const before = {
  state: 'retained',
  outcome: 'baseline',
  evidenceId: randomUUID(),
  auditId: randomUUID(),
  checkedAt: now - 100,
  expiresAt: now + 100,
  snapshot: {
    domain: 'werkstatt.example',
    source: 'export',
    coverage: 'complete',
    ruleVersion: 3,
    normalization: 1,
    pageLimit: 25,
    criterion: 'rule_passes',
    urlId: randomUUID(),
    rule: 'title_missing',
    severity: 'error',
    path: '/',
    status: null,
    from: null,
    requested: null,
    placement: null,
    count: 0,
    excerpt: null,
  },
}
const task = ActionPackage.parse({
  packageId: randomUUID(),
  workspaceId,
  revision: 1,
  createdAt: now,
  decision: null,
  decidedAt: null,
  before,
  after: null,
  state: 'open',
})
const applied = ActionPackage.parse({ ...task, decision: 'applied', decidedAt: now, state: 'waiting' })
const assignment = { name: 'Editor', approvedAt: null, approvedBy: null, mine: true }
function run(status: Operation['status']) {
  return Operation.parse({
    operationId: randomUUID(),
    workspaceId,
    packageId: task.packageId,
    status,
    createdAt: now,
    reason: null,
    auditId: status === 'completed' ? randomUUID() : null,
  })
}

await test('an agent proposes the current human step without treating approval as an implementation', () => {
  const open = { ...task, assignment }
  const ready = { ...assignment, approvedAt: now, approvedBy: 'Owner' }
  assert.equal(nextStep(task), 'apReview')
  assert.equal(nextStep(open), 'apApproval')
  assert.equal(nextStep({ ...open, assignment: { ...assignment, name: null } }), 'acReassign')
  assert.equal(nextStep({ ...open, assignment: ready }), 'apManual')
  assert.equal(nextStep({ ...open, assignment: { ...ready, mine: false } }), 'apAssigned')
  assert.equal(nextStep(applied), 'apRecheck')
  assert.equal(
    nextStep(ActionPackage.parse({ ...applied, requiresNewBaseline: true })),
    'auNewBaselineNote',
  )
  assert.equal(
    nextStep(ActionPackage.parse({ ...applied, state: 'declined', decision: 'declined' })),
    'declinedInfo',
  )
})

await test('a recheck under way or inconclusive never reads as a fix', () => {
  const current = run('running')
  assert.equal(nextStep(applied, current), 'apTrack')
  assert.equal(nextStep(applied, run('failed')), 'apRetry')
  assert.equal(nextStep(applied, run('cancelled')), 'apRetry')
  assert.equal(nextStep(applied, { ...current, cancelRequested: true }), 'cancelAuditPending')
  assert.equal(nextStep(applied, run('acceptance_unknown')), 'apUnclear')
  assert.equal(nextStep(applied, run('unresolved')), 'apUnclear')
  for (const [state, expected] of [
    ['fixed', 'apResult'],
    ['not_checked', 'uncheckedInfo'],
    ['not_comparable', 'compareInfo'],
    ['still_present', 'stillInfo'],
  ] as const) {
    const after = {
      ...before,
      outcome: state,
      evidenceId: randomUUID(),
      auditId: randomUUID(),
      checkedAt: now + 1,
    }
    const result = ActionPackage.parse({ ...applied, state, after })
    assert.equal(nextStep(result, run('completed')), expected)
    assert.equal(nextStep(result, run('queued')), 'apTrack')
  }
})

await test('a search measurement has no technical verdict', () => {
  const search = SearchWorkPackage.parse({
    ...applied,
    kind: 'search',
    assignment: { ...assignment, approvedAt: now, approvedBy: 'Owner' },
    before: {
      state: 'retained',
      outcome: 'baseline',
      evidenceId: randomUUID(),
      checkedAt: now - 100,
      expiresAt: now + 100,
      snapshot: {
        url: 'https://werkstatt.example/',
        query: null,
        criterion: 'clicks',
        span: 7,
        period: { from: '2026-03-01', to: '2026-03-07' },
        values: { clicks: 4, impressions: 31, position: 2 },
        previous: null,
      },
    },
  })
  assert.equal(nextStep(search), 'apMeasure')
  const after = { ...search.before, outcome: 'improved', evidenceId: randomUUID(), checkedAt: now + 1 }
  assert.equal(
    nextStep(SearchWorkPackage.parse({ ...search, after, state: 'improved' })),
    'apSearchResult',
  )
})

await test('a budget pause names the day it ends in the language of the page, unless that has passed', () => {
  const until = Date.UTC(2027, 0, 1, 12)
  assert.equal(pauseEnd('de', until, until - 1), '1.\u00a0Januar')
  assert.equal(pauseEnd('en', until, until - 1), 'January\u00a01')
  assert.equal(pauseEnd('de', until, until), undefined)
  assert.equal(pauseEnd('de', null), undefined)
})
