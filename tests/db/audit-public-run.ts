import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { startAudit } from '@crawlfoundry/core'
import { PublicHttpsProfile } from '@crawlfoundry/contracts/fetch'
import { installation, type Database } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { type TestSystem } from '../setup.ts'

const domain = 'garten.auditfixture'
const origin = 'https://' + domain
// Seed an approved HTTP run for the synthetic fetcher without contacting a remote site.
export async function publicRun(
  t: Pick<TestSystem, 'app' | 'admin' | 'fixture' | 'urls'> & { epoch: string },
  worker: Database,
  pageLimit: number,
  heartbeat?: AsyncDisposableStack,
) {
  const { a, org, owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await t.admin.query('UPDATE app.workspace SET domain=$2 WHERE id=$1', [a, domain])
  const { operationId } = await startAudit(t.app, owner, a, randomUUID(), {
    mode: 'sample',
    pageLimit: 2,
  })
  await t.admin.query('UPDATE app.workspace SET offline=true WHERE id=$1', [a])
  const result = await maintain(t.urls.migrate, t.epoch, {
    action: 'approve-public-https',
    email: 'owner@demo.example',
    organization: org,
    workspace: a,
    origin,
    verification: 'file',
    minutes: 60,
    confirmed: true,
  })
  assert.ok('profile' in result)
  const profile = PublicHttpsProfile.parse(result.profile)
  const pulse = async () => installation.heartbeat(worker, true, profile)
  await pulse()
  if (heartbeat) {
    // As in the worker, refresh readiness every ten seconds without overlapping calls.
    let pending: Promise<void> | undefined
    const timer = setInterval(() => {
      if (pending) return
      pending = pulse().then(() => {
        pending = undefined
      })
      // Stop on failure and keep the rejected promise for disposal before the worker closes.
      pending.catch(() => clearInterval(timer))
    }, 10_000)
    heartbeat.defer(async () => {
      clearInterval(timer)
      await pending
    })
  }
  await t.admin.query(
    `UPDATE jobs.operation SET input=jsonb_build_object('mode','http','pageLimit',$3::int),
     public_https_approval_id=$2,owner_verified_at=floor(extract(epoch FROM clock_timestamp())*1000) WHERE id=$1`,
    [operationId, profile.approvalId, pageLimit],
  )
  return operationId
}
