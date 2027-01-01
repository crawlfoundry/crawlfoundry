import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { policy, startAudit, getOperation } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import type { samples } from '@crawlfoundry/worker/sample'
import { installation, openDatabase } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import type { Local } from '../../tools/local.ts'
import { login } from '../client.ts'

export async function auditInsights(
  t: Local,
  cleanup: AsyncDisposableStack,
  adapter: ReturnType<typeof samples>,
) {
  const { a, owner } = t.fixture
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  cleanup.defer(() => admin.end())
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  cleanup.defer(() => worker.close())
  const profile = await authorizedHttps(t, admin, worker)
  const run = async () => {
    // The crawler counts as down 45 seconds after its last sign of life.
    await installation.heartbeat(worker, true, profile)
    const { operationId } = await startAudit(t.db, owner, a, randomUUID(), {
      mode: 'http',
      pageLimit: 25,
    })
    await processAudit(worker, adapter, operationId)
    const result = await getOperation(t.db, owner, a, operationId)
    assert.ok(result.auditId)
    return result.auditId
  }
  const root = t.origin + '/api/v1'
  const headersFor = async (profile: string, id: string) => {
    const cookie = await login(t, profile)
    const dashboard = Dashboard.parse(
      await (await fetch(root + '/dashboard', { headers: { cookie } })).json(),
    )
    const site = dashboard.sites.find((s) => s.workspaceId === id)
    assert.ok(site)
    return {
      cookie,
      'X-Crawl-Session': dashboard.identity.session,
      'X-Crawl-Access': site.accessRevision,
    }
  }
  const path = (site: string, id: string) =>
    root + '/workspaces/' + site + '/audits/' + id + '/insights?'
  return { admin, run, path, headersFor }
}
