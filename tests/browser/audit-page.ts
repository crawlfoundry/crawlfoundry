import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'
import { Client } from 'pg'
import { openDatabase } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { getOperation, policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import type { local } from '../../tools/local.ts'

export async function auditPage(
  t: Awaited<ReturnType<typeof local>>,
  cleanup: AsyncDisposableStack,
  pages: Record<string, string>,
) {
  const { a, owner } = t.fixture
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  cleanup.defer(() => admin.end())
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  cleanup.defer(() => worker.close())
  await authorizedHttps(t, admin, worker)
  const sample = samples(undefined, ({ path }) =>
    Promise.resolve({
      ok: true,
      path,
      html: pages[path] ?? '',
      status: pages[path] ? 200 : 404,
      redirects: 0,
    }),
  )
  const { operationId } = await startAudit(t.db, owner, a, randomUUID(), { mode: 'http', pageLimit: 25 })
  await processAudit(worker, sample, operationId)
  const { auditId } = await getOperation(t.db, owner, a, operationId)
  assert.ok(auditId)

  const browser = await chromium.launch()
  cleanup.defer(() => browser.close())
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 940 } })).newPage()
  page.setDefaultTimeout(10000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  return { a, auditId, page, errors }
}
