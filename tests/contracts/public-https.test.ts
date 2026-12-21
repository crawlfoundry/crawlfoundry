import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { Accepted, PublicStatus, type PublicAudit } from '@crawlfoundry/contracts/audit'
import { prepare, processAudit } from '@crawlfoundry/core/worker'
import { work } from '@crawlfoundry/database'
import { maintain, Maintenance } from '@crawlfoundry/database/operator'
import { publicHttpsGateway } from '@crawlfoundry/worker/gateway'
import { serveBridge } from '@crawlfoundry/worker/bridge'
import { localFetch } from '@crawlfoundry/worker/fetch-client'
import { samples } from '@crawlfoundry/worker/sample'
import { featureClient, ok } from '../features.ts'
import { publicSite, publicGoogle } from '../public-https.ts'
import { local } from '../../tools/local.ts'

await test('Public HTTPS requires an operator grant, a fresh siteOwner and a matching isolated browser', async (suite) => {
  await using handles = new AsyncDisposableStack()
  const google = publicGoogle()
  const { providers, domain, origin, calls, proof, state } = google
  const t = handles.use(await local({ providers, worker: false }))
  const { pg, owner, worker, command, approve, revoke, connect, pulse } = await publicSite(
    handles,
    t,
    google,
  )
  const { a, b, c, foreignOrg } = t.fixture
  const editor = await featureClient(t, 'editor')
  const other = await featureClient(t, 'other')
  const path = 'sources/public-https'
  const status = async () => PublicStatus.parse(await ok(await owner.call(path))).approval
  const start = (body: unknown, key: string = randomUUID(), who = owner, site = a) =>
    who.call(path + '/start', body, site, { 'Idempotency-Key': key })
  const request = async (): Promise<PublicAudit> => {
    const approval = await status()
    assert.ok(approval)
    return {
      approvalId: approval.approvalId,
      version: approval.version,
      origin,
      confirmed: true,
      pageLimit: 2,
    }
  }
  const accepted = async (body: PublicAudit, key: string = randomUUID()) => {
    const response = await start(body, key)
    const data: unknown = await response.json()
    assert.equal(response.status, 202, JSON.stringify(data))
    return Accepted.parse(data).operationId
  }
  await suite.test('operator and exact account required before any public grant', async () => {
    assert.equal(await status(), null)
    await assert.rejects(approve())
    for (const invalid of [
      { confirmed: false },
      { minutes: 1441 },
      { origin: origin + '/' },
      { origin: 'https://garten.example' },
      { origin: 'https://127.0.0.1' },
    ])
      assert.equal(Maintenance.safeParse({ ...command, ...invalid }).success, false)
    await connect()
    for (const invalid of [
      { organization: foreignOrg },
      { workspace: b },
      { workspace: c },
      { origin: 'https://other.auditfixture' },
    ])
      await assert.rejects(maintain(t.urls.migrate, t.epoch, { ...command, ...invalid }))
  })
  const profile = await approve()
  const body = await request()
  await suite.test(
    'inactive, modified, cross-tenant or unconfirmed requests stop before Google',
    async () => {
      const before = calls.length
      assert.equal((await status())?.state, 'offline')
      assert.equal((await start(body)).status, 409)
      await pulse({ ...profile, expiresAt: profile.expiresAt + 1 })
      assert.equal((await status())?.state, 'offline')
      await pulse(profile)
      assert.equal((await status())?.state, 'ready')
      for (const input of [
        { confirmed: false },
        { pageLimit: 5001 },
        { url: origin },
        { owner: true },
        { origin: 'https://other.auditfixture' },
      ])
        assert.equal((await start({ ...body, ...input })).status, 400)
      assert.equal((await start({ ...body, approvalId: randomUUID() })).status, 409)
      assert.equal(PublicStatus.parse(await ok(await editor.call(path))).approval, null)
      assert.ok((await start(body, randomUUID(), editor)).status >= 400)
      assert.equal((await start(body, randomUUID(), other)).status, 404)
      assert.equal(calls.length, before)
    },
  )
  const ip = '93.184.216.10'
  const socket =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\cf-' + randomUUID()
      : resolve('.agent-work/staging/' + randomUUID() + '.sock')
  const received: string[] = []
  let withdraw = false
  const bridge = handles.use(
    await serveBridge(
      socket,
      publicHttpsGateway(
        profile,
        {
          approvalId: profile.approvalId,
          nameserver: '93.184.216.11',
          destinations: [ip],
          own: ['93.184.216.12'],
          contact: 'crawler@' + domain,
        },
        {
          isolated: () => undefined,
          resolve: () => Promise.resolve([ip]),
          send: async (url, _ip, robots) => {
            received.push(url.pathname)
            if (robots) return { status: 404, body: '' }
            if (withdraw) await revoke(profile.approvalId)
            return { status: 200, body: '<title>Garten</title><a href="/detail">Details</a>' }
          },
        },
      ),
    ),
  )
  assert.ok(bridge.listening)
  const client = samples(undefined, localFetch(socket))
  await suite.test(
    'every new run checks Google again, replays do not, and provenance survives revocation',
    async () => {
      const count = () => calls.filter((v) => v === '/webmasters/v3/sites').length
      const before = count()
      const key = randomUUID()
      const op = await accepted(body, key)
      assert.equal(count(), before + 1)
      assert.equal(await accepted(body, key), op)
      assert.equal((await start({ ...body, pageLimit: 1 }, key)).status, 409)
      assert.equal(count(), before + 1)
      const pinned = await pg.query<{
        public_https_approval_id: string
        https_approval_id: string | null
        owner_verified_at: string
      }>(
        'SELECT public_https_approval_id,owner_verified_at,https_approval_id FROM jobs.operation WHERE id=$1',
        [op],
      )
      assert.equal(pinned.rows[0]?.public_https_approval_id, profile.approvalId)
      assert.equal(pinned.rows[0]?.https_approval_id, null)
      assert.ok(pinned.rows[0]?.owner_verified_at)
      assert.equal((await start(body)).status, 409)
      assert.equal(count(), before + 1)
      await processAudit(worker, client, op)
      // Rule set 13: the desktop samples pass the same gateway next to the mobile pages.
      assert.equal(received[0], '/robots.txt')
      assert.deepEqual(received.toSorted(), ['/', '/', '/detail', '/detail', '/robots.txt'])
      const site = (await owner.dashboard()).sites.find((s) => s.workspaceId === a)
      assert.equal(site?.latest?.publicHttps, true)
      assert.equal(site?.offline, true)
      assert.equal(site?.origin, null)
      assert.equal(site?.latest?.pagesChecked, 2)
      received.length = 0
      withdraw = true
      const next = await accepted(body)
      assert.equal(count(), before + 2)
      await processAudit(worker, client, next)
      assert.deepEqual(received, ['/robots.txt', '/'])
      assert.equal((await status())?.state, 'revoked')
      assert.equal((await pg.query('SELECT FROM data.audit WHERE operation_id=$1', [next])).rowCount, 0)
      assert.equal(
        (await owner.dashboard()).sites.find((s) => s.workspaceId === a)?.latest?.publicHttps,
        true,
      )
      assert.equal((await start(body)).status, 409)
    },
  )
  await suite.test(
    'permission loss revokes definitively and a temporary outage produces no job',
    async () => {
      const replacement = await approve()
      await pulse(replacement)
      const current = await request()
      assert.notEqual(current.approvalId, body.approvalId)
      assert.equal((await start(body)).status, 409)
      await assert.rejects(revoke(body.approvalId))
      state.down = true
      assert.equal((await start(current)).status, 503)
      state.down = false
      proof.owner = false
      assert.equal((await start(current)).status, 403)
      assert.equal((await status())?.state, 'revoked')
      proof.owner = true
      await pulse(replacement)
      assert.equal((await start(current)).status, 409)
      assert.equal(
        (
          await pg.query('SELECT FROM jobs.operation WHERE public_https_approval_id=$1', [
            current.approvalId,
          ])
        ).rowCount,
        0,
      )
    },
  )
  await suite.test('a web revocation during the Google request invalidates the response', async () => {
    const grant = await approve()
    await pulse(grant)
    const input = await request()
    const approval = { approvalId: input.approvalId, version: input.version, origin }
    assert.ok((await editor.call(path + '/revoke', approval)).status >= 400)
    assert.equal(
      (await owner.call(path + '/revoke', { ...approval, version: input.version - 1 })).status,
      409,
    )
    let response: Response | undefined
    proof.before = async () => {
      response = await owner.call(path + '/revoke', approval)
    }
    try {
      assert.equal((await start(input)).status, 503)
    } finally {
      delete proof.before
    }
    assert.equal(response?.status, 200)
    assert.equal((await status())?.state, 'revoked')
    assert.equal(
      (
        await pg.query('SELECT FROM jobs.operation WHERE public_https_approval_id=$1', [
          grant.approvalId,
        ])
      ).rowCount,
      0,
    )
  })
  await suite.test(
    'a replacement grant cannot adopt a queued operation, including its proof',
    async () => {
      const grant = await approve()
      await pulse(grant)
      const job = await accepted(await request())
      const replacement = await approve()
      await pulse(replacement)
      const denied = samples(undefined, () => {
        throw new Error('Rejected job must not reach the gateway')
      })
      await processAudit(worker, denied, job)
      assert.equal(
        (await pg.query("SELECT FROM jobs.operation WHERE id=$1 AND reason='access_changed'", [job]))
          .rowCount,
        1,
      )
      const stale = await accepted(await request())
      await pg.query(
        'UPDATE jobs.operation SET owner_verified_at=owner_verified_at-180001-jobs.run_budget(input) WHERE id=$1',
        [stale],
      )
      await processAudit(worker, denied, stale)
      assert.equal(
        (await pg.query("SELECT FROM jobs.operation WHERE id=$1 AND reason='access_changed'", [stale]))
          .rowCount,
        1,
      )
      assert.equal((await pg.query('SELECT FROM billing.hold WHERE NOT settled')).rowCount, 0)
    },
  )
  await suite.test('role and module changes cannot re-enable a previous approval', async () => {
    const initial = await approve()
    await pulse(initial)
    const pending = await accepted(await request())
    const lease = await work.claim(worker, pending, Date.now())
    assert.ok(lease)
    assert.equal((await prepare(worker, lease, Date.now()))?.action, 'run')
    assert.equal(await work.renew(worker, lease), true)
    await pg.query(
      "UPDATE app.organization SET modules_version=modules_version+1,disabled_modules=ARRAY['googleSearch'] WHERE id=$1",
      [command.organization],
    )
    assert.equal((await status())?.state, 'blocked')
    await pg.query(
      "UPDATE app.organization SET modules_version=modules_version+1,disabled_modules='{}' WHERE id=$1",
      [command.organization],
    )
    await pulse(initial)
    assert.equal((await status())?.state, 'blocked')
    assert.equal(await work.renew(worker, lease), false)
    const grant = await approve()
    await pulse(grant)
    assert.equal((await status())?.state, 'ready')
    await pg.query(
      "UPDATE app.google_account SET shared=true,user_id=$1,incarnation=(SELECT incarnation FROM app.membership WHERE user_id=$1 AND organization_id=$2) WHERE provider='gsc'",
      [t.fixture.editor.subject, command.organization],
    )
    assert.equal((await status())?.state, 'blocked')
    await assert.rejects(approve())
  })
  await suite.test(
    'removing the Google binding revokes the approval even if the exact row returns',
    async () => {
      const prior = await pg.query<{ source: string; account: string }>(
        'DELETE FROM data.google_binding RETURNING source,account',
      )
      const row = prior.rows[0]
      assert.ok(row)
      await pg.query('INSERT INTO data.google_binding(source,account) VALUES($1,$2)', [
        row.source,
        row.account,
      ])
      assert.equal((await status())?.state, 'revoked')
    },
  )
  await suite.test('an expired profile cannot even begin an owner check', async () => {
    const old = await status()
    assert.ok(old)
    const id = randomUUID()
    await pg.query(
      `WITH instant AS (SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms)
      INSERT INTO app.public_https_approval(id,workspace_id,organization_id,customer_id,epoch,actor,
        version,origin,source_id,authority,approved_at,expires_at,seen)
      SELECT $2,workspace_id,organization_id,customer_id,epoch,actor,
        version+1,origin,source_id,authority,t.ms-60001,t.ms-1,t.ms
      FROM app.public_https_approval CROSS JOIN instant t WHERE id=$1`,
      [old.approvalId, id],
    )
    assert.equal((await status())?.state, 'expired')
    const before = calls.length
    assert.equal((await start(await request())).status, 409)
    assert.equal(calls.length, before)
  })
})
