import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { WebsiteStates } from '@crawlfoundry/contracts/orders'
import { figureOf, jobTotals, pickRows, siteJobs } from '../../apps/web/src/dashboard-figures.ts'

const organizationId = randomUUID()
const [measured, fresh] = [randomUUID(), randomUUID()]
const site = (workspaceId: string) => ({ workspaceId, modules: ['keywords', 'backlinks'] })

await test('a figure is what was measured, a missing one always says why and is never zero', () => {
  const items = WebsiteStates.parse({
    agents: { completed: 0, waiting: 0, running: 0 },
    states: [],
    items: [measured, fresh].map((workspaceId) => ({
      workspaceId,
      services: {
        audit:
          workspaceId === measured ? { value: 82, previous: 79, asOf: 12 } : { missing: 'not_measured' },
        rankings: { value: 0, previous: 2, asOf: 12 },
        content: { missing: 'module_off' },
        visibility: { missing: 'not_measured' },
        reports: { value: 0, previous: null, asOf: null },
        backlinks: { missing: 'no_right' },
      },
    })),
  }).items!
  const figures = new Map(items.map((item) => [item.workspaceId, item]))
  assert.deepEqual(figureOf(site(measured), 'audit', figures), { value: 82, previous: 79 })
  assert.deepEqual(figureOf(site(fresh), 'audit', figures), { missing: 'unmeasured' })
  assert.deepEqual(figureOf(site(measured), 'audit', undefined), { missing: 'loading' })
  assert.deepEqual(figureOf(site(measured), 'rankings', undefined), { missing: 'loading' })
  assert.deepEqual(figureOf(site(measured), 'rankings', figures), { value: 0, previous: 2 })
  assert.deepEqual(figureOf(site(measured), 'backlinks', figures), { missing: 'noRight' })
  assert.deepEqual(figureOf(site(measured), 'content', figures), { missing: 'off' })
  assert.deepEqual(figureOf(undefined, 'audit', figures), { missing: 'off' })
  const values = items[0]!.services
  values.rankings = { value: 0, previous: null, asOf: 12, partial: true }
  assert.deepEqual(figureOf(site(measured), 'rankings', figures), {
    value: 0,
    previous: null,
    partial: true,
  })
  for (const missing of ['empty', 'failed'] as const) {
    values.rankings = { missing }
    assert.deepEqual(figureOf(site(measured), 'rankings', figures), { missing })
  }
  assert.deepEqual(figureOf({ workspaceId: measured, modules: [] }, 'backlinks', figures), {
    missing: 'noRight',
  })
})

await test('the open jobs of a website start with what needs a person', () => {
  const entry = { organizationId, workspaceId: measured, service: 'audit', count: 1 }
  const { states } = WebsiteStates.parse({
    states: [
      { ...entry, state: 'queued', count: 2 },
      { ...entry, state: 'failed' },
      { ...entry, state: 'running', workspaceId: fresh, service: 'rankings' },
      { ...entry, state: 'partial', workspaceId: null },
      { ...entry, state: 'running', service: 'agents' },
    ],
    agents: { running: 1, waiting: 0, completed: 0 },
  })
  const jobs = siteJobs(states)
  assert.deepEqual(jobs.get(measured), {
    audit: [
      { state: 'failed', count: 1 },
      { state: 'queued', count: 2 },
    ],
  })
  assert.deepEqual(jobTotals(jobs, [measured, fresh]), { running: 1, queued: 2, open: 0, failed: 1 })
  assert.deepEqual(jobTotals(jobs, [fresh]), { running: 1, queued: 0, open: 0, failed: 0 })
  const rows = [{ id: measured }, { id: fresh }, { id: randomUUID() }]
  assert.equal(pickRows(rows, jobs, undefined).length, 3)
  assert.deepEqual(pickRows(rows, jobs, 'attention'), [{ id: measured }])
  assert.deepEqual(pickRows(rows, jobs, 'underway'), [{ id: measured }, { id: fresh }])
  // Nothing disappears while the jobs are still loading.
  assert.equal(pickRows(rows, undefined, 'attention').length, 3)
})
