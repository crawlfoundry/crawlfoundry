import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { simulateGithubDraft } from '../../packages/core/src/github-draft.ts'

const scope = {
  org: OrganizationId.parse(randomUUID()),
  site: WorkspaceId.parse(randomUUID()),
  actor: 'manager',
  writable: true,
  revision: 3,
  stamp: 'a'.repeat(64),
}
const proposal = {
  proposalId: randomUUID(),
  runId: randomUUID(),
  state: 'approved',
  source: 'instruction',
  summary: 'Title',
  instruction: { steps: ['Adjust title'], pages: [] },
  briefVersion: 2,
  createdAt: 1,
  approvedAt: 2,
}
const task = {
  workspaceId: scope.site,
  packageId: randomUUID(),
  revision: 3,
  briefVersion: 2,
  proposal,
  dismissal: null,
  decision: null,
}
const repo = {
  organizationId: scope.org,
  workspaceId: scope.site,
  installationId: 7,
  repositoryId: 8,
  baseBranch: 'main',
  base: 'a'.repeat(40),
  head: 'b'.repeat(40),
  diffDigest: 'c'.repeat(64),
}
const access = {
  installationId: 7,
  repositoryId: 8,
  canManage: true,
  pullRequests: 'write',
  isolated: true,
} as const
const result = simulateGithubDraft(scope, 'session', task, repo, access)
assert.equal(result.status, 'review')
const reviewed = result.review.digest
const denied = { status: 'denied' }

await test('a reviewed result reproduces exactly one local draft identity and grants no execution', () => {
  const replay = () => simulateGithubDraft(scope, 'session', task, repo, access, reviewed)
  const draft = replay()
  assert.equal(draft.status, 'simulated')
  assert.equal(draft.executionAllowed, false)
  assert.equal(draft.draft, true)
  assert.equal(draft.review.head, repo.head)
  assert.equal(draft.review.packageId, task.packageId)
  assert.deepEqual(replay(), draft)
  assert.deepEqual(simulateGithubDraft(scope, 'session', task, repo, access, 'bad'), denied)
})

await test('recheck access and isolation even on replay', () => {
  for (const kind of ['mcp', 'api'] as const)
    assert.deepEqual(simulateGithubDraft(scope, kind, task, repo, access, reviewed), denied)
  for (const change of [
    { writable: false },
    { actor: 'other' },
    { stamp: 'd'.repeat(64) },
    { revision: 4 },
    { site: WorkspaceId.parse(randomUUID()) },
    { org: OrganizationId.parse(randomUUID()) },
  ])
    assert.deepEqual(
      simulateGithubDraft({ ...scope, ...change }, 'session', task, repo, access, reviewed),
      denied,
    )
  for (const change of [
    { canManage: false },
    { isolated: false },
    { pullRequests: 'read' },
    { installationId: 9 },
    { repositoryId: 10 },
  ] as const)
    assert.deepEqual(
      simulateGithubDraft(scope, 'session', task, repo, { ...access, ...change }, reviewed),
      denied,
    )
})

await test('reject stale work, substituted instructions, repository changes and extra payloads', () => {
  for (const change of [
    { workspaceId: randomUUID() },
    { packageId: randomUUID() },
    { decision: 'applied' },
    { dismissal: {} },
    { briefVersion: 3 },
    { proposal: null },
    ...[
      { state: 'ready' },
      { state: 'withdrawn' },
      { approvedAt: null },
      { runId: randomUUID() },
      { proposalId: randomUUID() },
      { instruction: { steps: ['Other'], pages: [] } },
    ].map((edit) => ({ proposal: { ...proposal, ...edit } })),
  ])
    assert.deepEqual(
      simulateGithubDraft(scope, 'session', { ...task, ...change }, repo, access, reviewed),
      denied,
    )
  for (const change of [
    { workspaceId: randomUUID() },
    { organizationId: randomUUID() },
    { baseBranch: 'other' },
    { base: 'd'.repeat(40) },
    { head: 'e'.repeat(40) },
    { head: repo.base },
    { diffDigest: 'f'.repeat(64) },
    { token: 'fake' },
  ])
    assert.deepEqual(
      simulateGithubDraft(scope, 'session', task, { ...repo, ...change }, access, reviewed),
      denied,
    )
  const moved = { installationId: 11, repositoryId: 12 }
  assert.deepEqual(
    simulateGithubDraft(
      scope,
      'session',
      task,
      { ...repo, ...moved },
      { ...access, ...moved },
      reviewed,
    ),
    denied,
  )
})
