// A site crawl survives a restart of the worker and of the fetch service
// (order_continuity.sql). Synthetic pages only, no connection is opened.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import type { OperationId } from '@crawlfoundry/contracts/access'
import type { Fetched, FetchJob, FetchPage } from '@crawlfoundry/contracts/fetch'
import { startSiteCrawl } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { work, type Database } from '@crawlfoundry/database'
import { runWorker } from '@crawlfoundry/worker/run'
import { samples } from '@crawlfoundry/worker/sample'
import { setup, type TestSystem } from '../setup.ts'
import { duringCrawl } from './audit-replay.ts'

const pages = 40
const text = 'Rasen, Beete und Hecken brauchen unterschiedliche Pflege. '.repeat(20)
const links = Array.from({ length: 60 }, (_, i) => `<a href="/s${i}">Seite ${i}</a>`).join('')
const page = ({ path }: Pick<FetchJob, 'path'>): Promise<Fetched> =>
  Promise.resolve({
    ok: true,
    path,
    status: 200,
    redirects: 0,
    html: `<html lang="de"><title>Seite ${path}</title><main><h1>Seite</h1><p>${text}</p>${links}</main></html>`,
  })

async function start(t: TestSystem, worker: Database) {
  const { a, editor } = t.fixture
  await t.admin.query("UPDATE app.workspace SET offline=true,domain='garten.auditfixture' WHERE id=$1", [
    a,
  ])
  await work.markSiteCrawl(worker, true)
  return (await startSiteCrawl(t.app, editor, a, randomUUID(), { pageLimit: pages })).operationId
}
const state = async (t: TestSystem, id: string) =>
  (
    await t.admin.query<{ status: string; reason: string | null; pages: number | null }>(
      `SELECT o.status,o.reason,a.pages_checked AS pages FROM jobs.operation o
       LEFT JOIN data.audit a ON a.operation_id=o.id WHERE o.id=$1`,
      [id],
    )
  ).rows[0]
const complete = { status: 'completed', reason: null, pages }
const saved = async (t: TestSystem, id: string) =>
  (await t.admin.query('SELECT FROM jobs.audit_crawl WHERE operation_id=$1', [id])).rowCount ?? 0

// Runs until `count` pages were answered, then loses its process.
async function lose(t: TestSystem, id: OperationId, count: number) {
  const lost = await t.worker()
  const release = Promise.withResolvers<void>()
  const shutdown = new AbortController()
  let answered = 0
  let blocked = false
  const first: FetchPage = async (input) => {
    if (input.device || input.resource) return page(input)
    if (answered >= count) {
      blocked = true
      await release.promise
      return { ok: false, reason: 'unreachable' }
    }
    answered++
    return page(input)
  }
  const running = processAudit(lost, samples(undefined, first), id, Date.now, shutdown.signal)
  try {
    await duringCrawl(running, async () => blocked && (count === 0 || (await saved(t, id)) > 0))
  } finally {
    // Also after a failed check. An open worker would keep the test process alive.
    await lost.close()
    shutdown.abort()
    release.resolve()
    await running.catch(() => undefined)
  }
  await t.admin.query('UPDATE jobs.operation SET lease_until=0 WHERE id=$1', [id])
  await t.admin.query('UPDATE jobs.intent SET next_check_at=1 WHERE operation_id=$1', [id])
}
async function until(t: TestSystem, id: string, wanted: string[], seconds = 40) {
  for (let i = 0; i < seconds * 4; i++) {
    const now = await state(t, id)
    if (now && wanted.includes(now.status)) return now
    await delay(250)
  }
  return state(t, id)
}
const over = ['completed', 'failed', 'blocked', 'unresolved', 'cancelled']

await test('a crawl continues after a long outage, before or after its first stored page', async () => {
  for (const count of [15, 0]) {
    await using t = await setup()
    const first = await t.worker()
    const id = await start(t, first)
    await first.close()
    await lose(t, id, count)
    assert.equal((await saved(t, id)) > 0, count > 0)
    // The last report of the fetch service is older than its 45 seconds.
    await t.admin.query('UPDATE app.service_check SET seen=seen-60000')
    const errors: unknown[] = []
    const stop = await runWorker(
      await t.worker(),
      samples(undefined, page),
      (error) => errors.push(error),
      () => Promise.resolve('public'),
    )
    try {
      assert.deepEqual(await until(t, id, over), complete)
    } finally {
      await stop()
    }
    assert.deepEqual(errors, [])
  }
})

await test('a crawl waits for a fetch service that starts later, and only for that', async () => {
  await using t = await setup()
  const worker = await t.worker()
  try {
    const source = samples(undefined, page)
    const again = () =>
      t.admin.query(
        `WITH o AS (UPDATE jobs.operation SET lease_until=0 WHERE status IN ('running','acceptance_unknown'))
         UPDATE jobs.intent SET next_check_at=1 WHERE resolved_at IS NULL`,
      )
    // Started and lost, then new and never started: both wait without a request.
    const id = await start(t, worker)
    await work.markSiteCrawl(worker, false)
    await processAudit(
      worker,
      samples(undefined, () => assert.fail('No request may be sent')),
      id,
    )
    assert.deepEqual(await state(t, id), { status: 'running', reason: null, pages: null })
    await work.markSiteCrawl(worker, true)
    await again()
    await lose(t, id, 15)
    await work.markSiteCrawl(worker, false)
    await processAudit(
      worker,
      samples(undefined, () => assert.fail('No request may be sent')),
      id,
    )
    assert.partialDeepStrictEqual(await state(t, id), { status: 'acceptance_unknown' })
    await work.markSiteCrawl(worker, true)
    await again()
    await processAudit(worker, source, id)
    assert.deepEqual(await state(t, id), complete)

    // A withdrawn approval ends the next crawl at once, even without the service.
    const next = await start(t, worker)
    await lose(t, next, 15)
    await work.markSiteCrawl(worker, false)
    await t.admin.query('UPDATE app.public_https_approval SET revoked_at=$1 WHERE revoked_at IS NULL', [
      Date.now(),
    ])
    await processAudit(worker, source, next)
    assert.partialDeepStrictEqual(await state(t, next), { status: 'failed', reason: 'interrupted' })
  } finally {
    await worker.close()
  }
})

await test('a fetch service that leaves during the crawl does not end it', async () => {
  await using t = await setup()
  const worker = await t.worker()
  try {
    const id = await start(t, worker)
    let answered = 0
    const leaving: FetchPage = async (input) => {
      if (input.device || input.resource) return page(input)
      if (++answered <= 15) return page(input)
      await work.markSiteCrawl(worker, false)
      await delay(4000)
      return { ok: false, reason: 'unreachable' }
    }
    await processAudit(worker, samples(undefined, leaving), id)
    assert.partialDeepStrictEqual(await state(t, id), { status: 'acceptance_unknown' })
    await work.markSiteCrawl(worker, true)
    await t.admin.query('UPDATE jobs.intent SET next_check_at=1 WHERE operation_id=$1', [id])
    await processAudit(worker, samples(undefined, page), id)
    assert.deepEqual(await state(t, id), complete)
  } finally {
    await worker.close()
  }
})

await test('a crawl that never stores a page starts at most three more times', async () => {
  await using t = await setup()
  const worker = await t.worker()
  try {
    const id = await start(t, worker)
    for (let i = 0; i < 4; i++) await lose(t, id, 0)
    await processAudit(worker, samples(undefined, page), id)
    assert.partialDeepStrictEqual(await state(t, id), { status: 'failed', reason: 'interrupted' })
  } finally {
    await worker.close()
  }
})
