import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import type { Fetched, FetchPage } from '@crawlfoundry/contracts/fetch'
import { processAudit } from '@crawlfoundry/core/worker'
import type { Database } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import type { TestSystem } from '../setup.ts'
import { publicRun } from './audit-public-run.ts'

// Fail on an early return or rejection instead of polling a journal that cannot grow.
export async function duringCrawl(running: Promise<unknown>, ready: () => Promise<boolean>) {
  const stop = new AbortController()
  const timeout = delay(20_000, undefined, { signal: stop.signal }).then(() =>
    assert.fail('Crawl checkpoint timed out'),
  )
  async function poll() {
    while (!(await ready())) await delay(50, undefined, { signal: stop.signal })
  }
  try {
    await Promise.race([
      timeout,
      poll(),
      running.then(() => assert.fail('Crawl ended before checkpoint')),
    ])
  } finally {
    stop.abort()
  }
}

export async function replayAfterLoss(
  t: TestSystem,
  next: Database,
  limit: number,
  count: number,
  page: (path: string) => Fetched,
) {
  const lost = await t.worker()
  let closed = false
  try {
    const id = await publicRun(t, lost, limit)
    const answered: string[] = []
    const release = Promise.withResolvers<void>()
    let blocked = false
    const first: FetchPage = async ({ path, device, resource }) => {
      // Device controls depend on the effect seed. Only primary pages enter the journal.
      if (device || resource) return page(path)
      if (answered.length === count) {
        blocked = true
        await release.promise
        return { ok: false, reason: 'unreachable' }
      }
      answered.push(path)
      return page(path)
    }
    const shutdown = new AbortController()
    const running = processAudit(lost, samples(undefined, first), id, Date.now, shutdown.signal)
    try {
      await duringCrawl(
        running,
        async () =>
          blocked &&
          (await t.admin.query('SELECT seq FROM jobs.audit_crawl WHERE operation_id=$1', [id]))
            .rowCount === count,
      )
      await lost.close()
      closed = true
    } finally {
      // Release the in-process adapter only after the first worker lost its database.
      shutdown.abort()
      release.resolve()
      await running
    }
    const { rows } = await t.admin.query<{ path: string }>(
      "SELECT entry->>'path' AS path FROM jobs.audit_crawl WHERE operation_id=$1 ORDER BY seq",
      [id],
    )
    assert.equal(rows.length, count)
    const journaled = new Set(rows.map((row) => row.path))
    assert.equal(journaled.size, count)
    assert.deepEqual(journaled, new Set(answered))
    // Only lease expiry is simulated. Both worker generations use the real clock.
    const expired = await t.admin.query(
      "UPDATE jobs.operation SET lease_until=0 WHERE id=$1 AND status='running' AND generation=1",
      [id],
    )
    assert.equal(expired.rowCount, 1)
    const requested: string[] = []
    const desktop: string[] = []
    const second: FetchPage = ({ path, resource, device }) => {
      if (!resource) (device ? desktop : requested).push(path)
      return Promise.resolve(page(path))
    }
    await processAudit(next, samples(undefined, second), id, Date.now)
    assert.deepEqual(
      requested.filter((path) => journaled.has(path)),
      [],
    )
    // A late device comparison may refresh one of the new pages before its desktop request.
    const extra = requested.slice(limit - count)
    const {
      rows: [result],
    } = await t.admin.query<{ requests: number }>(
      "SELECT (device->>'requests')::int AS requests FROM data.audit WHERE operation_id=$1",
      [id],
    )
    assert.equal(new Set(requested.slice(0, limit - count)).size, limit - count)
    assert.equal(new Set(requested).size, limit - count)
    assert.equal(new Set(desktop).size, desktop.length)
    assert.equal(new Set(extra).size, extra.length)
    for (const path of extra) assert.ok(desktop.includes(path))
    assert.equal(result?.requests, desktop.length + extra.length)
    return id
  } finally {
    if (!closed) await lost.close()
  }
}
