import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import { Dashboard, Accepted, Operation } from '@crawlfoundry/contracts/audit'
import { OrganizationResult } from '@crawlfoundry/contracts/organization'
import { processAudit } from '@crawlfoundry/core/worker'
import type { Database } from '@crawlfoundry/database'
import {
  SiteTransferResult,
  SiteTransfers,
  transferGroups,
  type SiteTransfer,
} from '@crawlfoundry/contracts/site-transfer'
import type { Local } from '../tools/local.ts'
import { login } from './client.ts'
import { ok, type featureClient } from './features.ts'

export async function account(t: Local, profile: string) {
  const cookie = await login(t, profile)
  const root = t.origin + '/api/v1/'
  const team = profile === 'other' ? t.fixture.foreignOrg : t.fixture.org
  const path = root + 'organizations/' + team + '/site-transfers'
  const dashboard = async () =>
    Dashboard.parse(await ok(await fetch(root + 'dashboard', { headers: { cookie } })))
  async function current() {
    const data = await dashboard()
    const org = data.directory?.organizations.find((o) => o.organizationId === team)
    assert.ok(org)
    const headers = {
      cookie,
      origin: t.origin,
      'content-type': 'application/json',
      'X-Crawl-Session': data.identity.session,
      'X-Crawl-Access': org.accessRevision,
    }
    const request = (change: unknown, suffix = '/site-transfers') =>
      fetch(root + 'organizations/' + team + suffix, {
        method: 'POST',
        headers,
        body: JSON.stringify({ revision: org.revision, change }),
      })
    return { headers, org, request }
  }
  async function request(change: unknown) {
    return (await current()).request(change)
  }
  const act = async (change: unknown) => SiteTransferResult.parse(await ok(await request(change)))
  const read = async () => fetch(path, { headers: (await current()).headers })
  const list = async () => SiteTransfers.parse(await ok(await read()))
  async function issue(replace: string | null = null) {
    const result = await act({ action: 'issue', replace })
    assert.equal(result.action, 'issue')
    return result
  }
  async function preview(code: string, workspaceId = t.fixture.a) {
    const result = await act({ action: 'preview', workspaceId, code })
    assert.equal(result.action, 'preview')
    return result.transfer
  }
  return { dashboard, path, read, list, act, request, current, issue, preview }
}

export function confirmed({ blockers, ...proof }: SiteTransfer, code?: string) {
  assert.deepEqual(blockers, [])
  const approved = transferGroups.filter((group) => proof.inventory[group] > 0)
  return code
    ? { ...proof, approved, action: 'offer', code, confirmed: true }
    : { ...proof, approved, action: 'accept', confirmed: true }
}
export async function inspect(t: Local) {
  const pg = new Client({ connectionString: t.urls.migrate })
  await pg.connect()
  const pin = async (
    workspace: string,
    mode: 'ShareLock' | 'ExclusiveLock',
    granted: boolean,
    waiting = 1,
  ) => {
    const deadline = Date.now() + 6500
    while (Date.now() < deadline) {
      const lock = await pg.query(
        `SELECT FROM pg_locks WHERE locktype='advisory'
        AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
        AND ((classid::bigint << 32) | objid::bigint)=hashtextextended('site-transfer:'||$1::text,0)
        AND objsubid=1 AND mode=$2 AND granted=$3`,
        [workspace, mode, granted],
      )
      if (lock.rowCount === waiting) return
      await delay(20)
    }
    assert.fail('Timed out waiting for ' + mode + ' granted=' + String(granted))
  }
  return { pg, pin, [Symbol.asyncDispose]: () => pg.end() }
}

type User = Awaited<ReturnType<typeof account>>
type Website = Awaited<ReturnType<typeof featureClient>>
export async function add(source: User, domain: string) {
  const result = OrganizationResult.parse(
    await ok(
      await (await source.current()).request({ action: 'addSite', domain, confirmed: true }, '/change'),
    ),
  )
  assert.ok(result.workspaceId)
  return result.workspaceId
}
export async function submit(user: Website, site: string, title = '') {
  const reply = await user.call(
    'imports',
    {
      mode: 'export',
      pageLimit: 25,
      files: [
        {
          path: '/',
          html: title + '<h1>Blumen</h1><a href="/news/">News</a><script>do_not_copy()</script>',
        },
        { path: '/news/', html: '<title>Gartentipps</title><h1>Heute</h1>' },
      ],
    },
    site,
    { 'Idempotency-Key': crypto.randomUUID() },
  )
  assert.equal(reply.status, 202)
  return Accepted.parse(await reply.json()).operationId
}
export async function finish(
  worker: Database,
  user: Website,
  site: string,
  op: Awaited<ReturnType<typeof submit>>,
) {
  const reject = () => {
    throw new Error('An export must not connect to a provider')
  }
  await processAudit(worker, { run: reject, lookup: reject }, op)
  const job = Operation.parse(await ok(await user.call('operations/' + op, undefined, site)))
  assert.equal(job.status, 'completed')
  assert.ok(job.auditId)
  return job.auditId
}
