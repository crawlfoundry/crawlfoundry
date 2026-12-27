import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import { Dashboard, Accepted, Operation } from '@crawlfoundry/contracts/audit'
import { OrganizationResult } from '@crawlfoundry/contracts/organization'
import { processAudit } from '@crawlfoundry/core/worker'
import type { Database } from '@crawlfoundry/database'
import { HandoverResult } from '@crawlfoundry/contracts/site-transfer'
import type { Local } from '../tools/local.ts'
import { login } from './client.ts'
import { ok, type featureClient } from './features.ts'

export async function account(t: Local, profile: string) {
  const cookie = await login(t, profile)
  const root = t.origin + '/api/v1/'
  const team = profile === 'other' ? t.fixture.foreignOrg : t.fixture.org
  const path = root + 'organizations/' + team + '/site-handovers'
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
    const request = (change: unknown, suffix = '/site-handovers') =>
      fetch(root + 'organizations/' + team + suffix, {
        method: 'POST',
        headers,
        body: JSON.stringify({ revision: org.revision, change }),
      })
    return { headers, org, request }
  }
  const request = async (change: unknown) => (await current()).request(change)
  const act = async (change: unknown) => HandoverResult.parse(await ok(await request(change)))
  async function list() {
    const result = await act({ action: 'list' })
    assert.ok(result.action === 'list')
    return result.items
  }
  async function check(workspaceId: string = t.fixture.a) {
    const result = await act({ action: 'check', workspaceId })
    assert.ok(result.action === 'check')
    return result
  }
  async function create(workspaceId?: string) {
    const { scope, blockers } = await check(workspaceId)
    assert.deepEqual(blockers, [])
    const result = await act({ action: 'create', scope })
    assert.ok(result.action === 'create')
    return result
  }
  async function open(code: string) {
    const result = await act({ action: 'inspect', code })
    assert.ok(result.action === 'inspect')
    return result
  }
  return { dashboard, path, list, act, request, current, check, create, open }
}
export type Party = Awaited<ReturnType<typeof account>>

// The receiving owner enters the code and chooses a client. Returns what the current owner confirms.
export async function claimed(to: Party, code: string, customerId: string | null = null) {
  const { blockers, ...seen } = await to.open(code)
  assert.deepEqual(blockers, [])
  const reply = await to.act({ ...seen, action: 'claim', code, customerId })
  assert.ok(reply.action === 'claim')
  return { ...seen, action: 'confirm' as const, confirmed: true, recipient: reply.recipient }
}
export async function move(from: Party, to: Party, workspaceId?: string) {
  const { code } = await from.create(workspaceId)
  const proof = await claimed(to, code)
  const done = await from.act(proof)
  assert.ok(done.action === 'confirm')
  return { site: done.workspaceId, scope: proof.scope }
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

type Website = Awaited<ReturnType<typeof featureClient>>
export async function add(source: Party, domain: string) {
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
