import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listenRepository, repositoryReader } from '@crawlfoundry/core/repository-socket'
import { test } from 'node:test'
import { PackageId } from '@crawlfoundry/contracts/access'
import { type RepositoryPermit, RepositoryReadResult } from '@crawlfoundry/contracts/repository-source'
import { digest } from '@crawlfoundry/core'
import {
  changeRepositoryRead,
  readRepositoryFiles,
  repositorySource,
} from '@crawlfoundry/core/repository-read'
import { agents, repositoryRead } from '@crawlfoundry/database'
import * as repository from '@crawlfoundry/database/repository'
import { createApp } from '@crawlfoundry/server/app'
import { setup, type TestSystem } from '../setup.ts'
import { site } from './action-agent-fixture.ts'
import { isolatedAgent, localIntegration, manualSandbox } from './sandbox-access-fixture.ts'

const denied = { code: 'forbidden' }
const origin = 'http://127.0.0.1:3100'

async function request(t: TestSystem, stack: AsyncDisposableStack) {
  const { owner, org, a } = t.fixture
  const db = await isolatedAgent(t, (e) => assert.fail(e))
  stack.defer(() => db.close())
  const { id, wakeId, lease, claim, instruct } = await manualSandbox(t, db)
  const connection = {
    organizationId: org,
    workspaceId: a,
    installationId: 23,
    repositoryId: 84,
    revision: 1,
    owner: 'studio',
    repo: 'site',
    baseBranch: 'main',
    root: 'web',
    access: 'read' as const,
  }
  await site(t, owner, a, 'start', async (tx, s) => {
    const { installationId, repositoryId, owner: account, repo, baseBranch } = connection
    const projects = [{ repositoryId, owner: account, repo, baseBranch }]
    const row = { installationId, account, kind: null, all: false, projects }
    assert.equal(await repository.confirmAccount(tx, s, row), 'stored')
    const settings = await repository.change(tx, s, 0, connection)
    assert.deepEqual(settings?.connection, connection)
  })
  const access = await site(t, owner, a, 'read', (_tx, s) => Promise.resolve(s.stamp))
  const actor = { ...owner, expectedAccess: access }
  const approval = {
    action: 'grant' as const,
    confirmed: true as const,
    wakeId,
    repositoryId: 84,
    revision: 1,
    commit: 'a'.repeat(40),
    paths: ['web/src/index.ts', 'web/README.md'],
  }
  const grant = () => changeRepositoryRead(t.app, actor, a, id, approval)
  const revoke = () => changeRepositoryRead(t.app, actor, a, id, { action: 'revoke', wakeId })
  const signal = new AbortController().signal
  let fetches = 0
  let beforeReturn: () => Promise<unknown> = async () => {}
  const source = repositorySource(db, (permit, abort) =>
    readRepositoryFiles(
      t.app,
      {
        async readFiles(binding, commit, paths, live) {
          fetches++
          assert.deepEqual(binding, connection)
          assert.equal(commit, approval.commit)
          assert.deepEqual(paths, approval.paths)
          assert.equal(live?.aborted, false)
          await beforeReturn()
          return paths.map((path) => ({ path, mode: '100644', type: 'blob', content: 'export {}' }))
        },
      },
      permit,
      abort,
    ),
  )
  const authorize = () => source.authorize(lease, signal)
  const read = (permit: RepositoryPermit) => source.read(permit, signal)
  return {
    id,
    lease,
    claim,
    instruct,
    approval,
    grant,
    revoke,
    authorize,
    read,
    actor,
    db,
    fetches: () => fetches,
    duringRead: (callback: typeof beforeReturn) => {
      beforeReturn = callback
    },
  }
}

await test('one interactive approval sends only the selected files through a single-use broker claim', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { a, b, c, owner, editor, other, foreignOrg } = t.fixture
  const r = await request(t, stack)
  const { id, approval, actor, lease } = r
  const server = await createApp({
    db: t.app,
    origin,
    github: localIntegration(),
    auth: {
      login: () => Promise.resolve([]),
      logout: () => Promise.resolve([]),
      renewed: () => [],
      close: async () => {},
      actor: () => Promise.resolve(owner),
    },
  })
  stack.defer(() => server.close())
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    server.app.request(
      new Request(origin + '/api/v1/workspaces/' + a + '/tasks/' + id + '/repository-read', {
        method: 'POST',
        headers: {
          host: '127.0.0.1:3100',
          origin,
          'content-type': 'application/json',
          'X-Crawl-Session': digest(owner.sessionId),
          'X-Crawl-Access': actor.expectedAccess,
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    )
  for (const headers of [
    { 'X-Crawl-Session': '' },
    { 'X-Crawl-Access': 'stale' },
    { Authorization: 'Bearer fake' },
  ])
    assert.equal((await post(approval, headers)).status, 403)
  for (const patch of [
    { confirmed: false },
    { paths: [] },
    { paths: ['web/.env'] },
    { grantId: randomUUID() },
  ])
    assert.equal((await post({ ...approval, ...patch })).status, 400)
  for (const patch of [
    { revision: 2 },
    { repositoryId: 85 },
    { paths: ['other/site.ts'] },
    { wakeId: randomUUID() },
  ])
    assert.equal((await post({ ...approval, ...patch })).status, 409)
  await assert.rejects(
    site(t, editor, a, 'start', (tx, s) => repositoryRead.grant(tx, s, id, approval)),
    denied,
  )
  for (const [who, workspace] of [
    [other, c],
    [owner, b],
  ] as const)
    assert.equal(
      await site(t, who, workspace, 'start', (tx, s) => repositoryRead.grant(tx, s, id, approval)),
      null,
    )
  assert.equal(
    await site(t, owner, a, 'start', (tx, s) =>
      repositoryRead.grant(tx, s, PackageId.parse(randomUUID()), approval),
    ),
    null,
  )
  for (const paths of [
    ['web/x.ts', 'web/X.ts'],
    ['web/private/index.html'],
    ['web/../src/a.ts'],
    ['web/a.json'],
  ])
    assert.equal(
      await site(t, owner, a, 'start', (tx, s) =>
        repositoryRead.grant(tx, s, id, { ...approval, paths }),
      ),
      null,
    )
  const response = await post(approval)
  assert.equal(response.status, 200)
  const receipt = RepositoryReadResult.parse(await response.json())
  assert.equal(receipt.state, 'granted')
  assert.deepEqual(await r.grant(), receipt)
  await r.claim()
  const permit = await r.authorize()
  assert.ok(permit)
  assert.equal(permit.expiresAt, receipt.expiresAt)
  assert.ok(permit.expiresAt > Date.now() && permit.expiresAt <= Date.now() + 300000)
  const permissions = await t.admin.query(`
    SELECT role FROM (VALUES ('cf_worker'),('cf_app'),('cf_agent')) AS services(role)
    WHERE has_table_privilege(role,'jobs.repository_read','SELECT,INSERT,UPDATE,DELETE')
       OR has_function_privilege(role,'jobs.repository_permit(jobs.agent_run)','EXECUTE')
       OR has_function_privilege(role,'jobs.sandbox_allowed(jobs.agent_run)','EXECUTE')
       OR (role<>'cf_app' AND (
         has_function_privilege(role,'app.grant_repository_read(uuid,uuid,uuid,bigint,integer,text,jsonb)','EXECUTE')
         OR has_function_privilege(role,'app.revoke_repository_read(uuid,uuid,uuid)','EXECUTE')))
  `)
  assert.deepEqual(permissions.rows, [])
  const worker = await t.worker()
  stack.defer(() => worker.close())
  for (const db of [worker, r.db])
    await assert.rejects(
      db.process((tx) => repositoryRead.connection(tx, permit, true)),
      denied,
    )
  await assert.rejects(
    worker.process((tx) => repositoryRead.authorize(tx, lease)),
    denied,
  )
  await assert.rejects(
    t.app.write(owner, (tx) => repositoryRead.connection(tx, permit, true)),
    denied,
  )
  await assert.rejects(
    t.app.write(owner, (tx) => repositoryRead.authorize(tx, lease)),
    denied,
  )
  await assert.rejects(
    r.db.process((tx) => repositoryRead.authorize(tx, { ...lease, generation: 2 })),
    denied,
  )
  for (const patch of [
    { grantId: randomUUID() },
    { generation: 2 },
    { organizationId: foreignOrg },
    { workspaceId: b },
    { packageId: PackageId.parse(randomUUID()) },
    { commit: 'b'.repeat(40) },
    { paths: ['web/other.ts'] },
    { revision: 2 },
    { expiresAt: permit.expiresAt + 1 },
  ])
    await assert.rejects(r.read({ ...permit, ...patch }), denied)
  assert.equal(r.fetches(), 0)
  // The actual server/worker wire crosses a local named pipe on Windows,
  // and a private Unix socket on deployment targets. No TCP listener.
  const key = 'cf-' + randomUUID()
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\' + key : join(tmpdir(), key)
  stack.defer(await listenRepository(endpoint, r.read))
  const through = repositoryReader(() => Promise.resolve(endpoint))
  const signal = AbortSignal.timeout(10_000)
  await assert.rejects(through({ ...permit, grantId: randomUUID() }, signal))
  await assert.rejects(through({ ...permit, expiresAt: Date.now() - 1 }, signal))
  await assert.rejects(through(permit, AbortSignal.abort()))
  assert.equal(r.fetches(), 0)
  const results = await Promise.allSettled([through(permit, signal), through(permit, signal)])
  assert.equal(results.filter((x) => x.status === 'rejected').length, 1)
  const result = results.find((x) => x.status === 'fulfilled')
  assert.deepEqual(
    result?.value.files.map((file) => file.path),
    approval.paths,
  )
  assert.equal(r.fetches(), 1)
  assert.deepEqual(await r.authorize(), permit)
  await r.instruct()
  assert.equal(await r.authorize(), null)
  assert.equal(await t.app.entry((tx) => repositoryRead.connection(tx, permit, false)), null)
})

await test('revocation during the fetch discards the files and never reopens this manual start', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const r = await request(t, stack)
  await r.claim()
  assert.equal(await r.authorize(), null)
  await r.grant()
  const permit = await r.authorize()
  assert.ok(permit)
  r.duringRead(r.revoke)
  await assert.rejects(r.read(permit), denied)
  assert.equal(r.fetches(), 1)
  assert.equal(await r.authorize(), null)
  assert.deepEqual(await r.revoke(), { state: 'revoked', wakeId: r.approval.wakeId })
  await assert.rejects(r.grant(), { code: 'conflict' })
})

for (const [reason, disable] of Object.entries({
  'approval expired':
    'UPDATE jobs.repository_read SET granted_at=granted_at-300000,expires_at=expires_at-300000',
  'workspace authority changed': "UPDATE app.membership SET revision=revision+1 WHERE role='owner'",
  'repository binding replaced': 'UPDATE app.repository_connection SET revision=revision+1',
  'lease expired': "UPDATE jobs.agent_run SET lease_until=0 WHERE state='running'",
})) {
  await test('neither the worker nor the broker authorizes a read after ' + reason, async () => {
    await using t = await setup()
    await using stack = new AsyncDisposableStack()
    const r = await request(t, stack)
    await r.grant()
    await r.claim()
    const permit = await r.authorize()
    assert.ok(permit)
    await t.admin.query(disable)
    assert.equal(await r.authorize(), null)
    await assert.rejects(r.read(permit), denied)
    assert.equal(r.fetches(), 0)
    if (reason === 'lease expired') {
      const { runId } = r.lease
      await assert.rejects(r.grant(), { code: 'conflict' })
      // Delivery cannot replay a paid run. Recovery fences its old generation.
      assert.equal(await r.db.process((tx) => agents.claimRun(tx, runId, Date.now())), null)
      assert.equal(await r.db.process((tx) => agents.holdRun(tx, r.lease)), true)
      assert.equal(
        await r.db.process((tx) => repositoryRead.authorize(tx, { runId, generation: 2 })),
        null,
      )
      await assert.rejects(r.authorize(), denied)
      await assert.rejects(r.read(permit), denied)
      assert.equal(r.fetches(), 0)
    }
  })
}
