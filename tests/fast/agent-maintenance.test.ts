import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { maintenancePass, measureGiveUpMs } from '@crawlfoundry/core/agent-loop'

const site = WorkspaceId.parse(randomUUID())

await test('results are measured after 28 days and given up after 56', async () => {
  const live = Date.parse('2026-10-01T00:00:00Z')
  const due = (pages: string[]) => ({
    workspaceId: site,
    packageId: PackageId.parse(randomUUID()),
    liveAt: live,
    dueAt: live + 28 * 86_400_000,
    pages,
    before: { clicks: 10, impressions: 100, ctr: 0.1, position: 8 },
  })
  const run = async (now: number, found: boolean) => {
    const done: [string, string][] = []
    const windows: [number, number][] = []
    const result = await maintenancePass({
      clock: () => now,
      retention: false,
      store: {
        restoreDeferred: () => Promise.resolve(0),
        measureDue: () => Promise.resolve([due(['https://example.com/a']), due([])]),
        measureSearch(_w, _pages, from, to) {
          windows.push([from, to])
          return Promise.resolve(
            found
              ? { metrics: { clicks: 20, impressions: 150, ctr: 0.13, position: 6 }, terms: [] }
              : null,
          )
        },
        completeMeasurement(_w, task, outcome) {
          done.push([task, outcome.state])
          return Promise.resolve(outcome.state)
        },
        maintain: () => Promise.resolve(),
      },
    })
    return { result, done, windows }
  }
  const early = await run(live + 30 * 86_400_000, false)
  assert.deepEqual(early.windows, [[live, live + 28 * 86_400_000]])
  assert.deepEqual(
    early.done.map((d) => d[1]),
    ['not_measurable'],
    'only the task without pages',
  )
  const measured = await run(live + 30 * 86_400_000, true)
  assert.deepEqual(
    measured.done.map((d) => d[1]),
    ['done', 'not_measurable'],
  )
  const late = await run(live + measureGiveUpMs, false)
  assert.deepEqual(
    late.done.map((d) => d[1]),
    ['not_measurable', 'not_measurable'],
  )
  assert.equal(measureGiveUpMs, 56 * 86_400_000)
})
