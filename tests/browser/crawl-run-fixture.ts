import assert from 'node:assert/strict'
import { Client } from 'pg'
import type { Page } from 'playwright'
import type { RenderSummary } from '@crawlfoundry/contracts/evidence'
import type { Fetched } from '@crawlfoundry/contracts/fetch'
import { getOperation, policy } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import { publicRun } from '../db/audit-public-run.ts'
import { product } from './product.ts'

// A finished crawl of a synthetic website in the open app. The fetch adapter never opens a
// connection. `render` stands for what a renderer found, which this crawl does without.
export async function crawlRun({
  page: answer,
  limit,
  render,
  during,
}: {
  page: (path: string) => Fetched | Promise<Fetched>
  limit: number
  render?: RenderSummary
  // Looks at the crawl while it runs. It ends once `page` has answered everything.
  during?: (page: Page, run: string) => Promise<void>
}) {
  const handles = new AsyncDisposableStack()
  try {
    const p = handles.use(await product(undefined, undefined, undefined, { open: false }))
    const { site } = p
    const admin = new Client({ connectionString: site.urls.migrate })
    await admin.connect()
    handles.defer(() => admin.end())
    const worker = await openDatabase({
      url: site.urls.worker,
      role: 'worker',
      epoch: site.epoch,
      policy,
    })
    handles.defer(() => worker.close())
    const { a, owner } = site.fixture
    const t = { app: site.db, admin, fixture: site.fixture, urls: site.urls, epoch: site.epoch }
    const operationId = await publicRun(t, worker, limit, handles)
    const run = site.origin + '/#/lauf?site=' + a + '&job=' + operationId
    await Promise.all([
      processAudit(
        worker,
        samples(undefined, async ({ path }) => answer(path)),
        operationId,
        Date.now,
      ),
      during?.(p.page, run),
    ])
    const { auditId, status } = await getOperation(site.db, owner, a, operationId)
    assert.equal(status, 'completed')
    assert.ok(auditId)
    if (render)
      await admin.query('UPDATE data.audit SET render=$2 WHERE id=$1', [auditId, JSON.stringify(render)])
    return {
      ...p,
      admin,
      auditId,
      operationId,
      run,
      audit: site.origin + '/#/audit?site=' + a,
      [Symbol.asyncDispose]: () => handles.disposeAsync(),
    }
  } catch (error) {
    await handles.disposeAsync()
    throw error
  }
}
