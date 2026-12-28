import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { presetRights } from '@crawlfoundry/contracts/agent/connections'
import { agentConnections, oauth } from '@crawlfoundry/core'
import { configureAgent } from '@crawlfoundry/core/agents'
import { computers, organizations, type Database } from '@crawlfoundry/database'
import { origin } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'
import { agent } from './action-agent-fixture.ts'
import { change } from './closure-fixture.ts'
import { counted } from './lock-fixture.ts'

// Start each command only once the previous one is waiting for the team.
// The database retries deadlocks, so count actual writes and inspect the
// locks before the waiting commands can finish.
async function queued(t: TestSystem, commands: (() => Promise<unknown>)[], check: () => Promise<void>) {
  const { admin } = t
  const started: Promise<unknown>[] = []
  await admin.query('BEGIN')
  try {
    await admin.query('SELECT FROM app.organization WHERE id=$1 FOR UPDATE', [t.fixture.org])
    for (const command of commands) {
      const running = command()
      started.push(running)
      const done = Promise.allSettled([running])
      for (const end = Date.now() + 10_000; ;) {
        if (await Promise.race([done, sleep(10, null)]))
          assert.fail('Command finished before reaching the team lock')
        await admin.query('SELECT pg_stat_clear_snapshot()')
        const { rowCount } = await admin.query(
          `SELECT FROM pg_stat_activity WHERE datname=current_database() AND application_name='cf-app'
             AND cardinality(pg_blocking_pids(pid))>0`,
        )
        if (rowCount === started.length) break
        assert.ok(Date.now() < end, 'Command never reached the team lock')
      }
    }
    await check()
    await admin.query('COMMIT')
  } catch (error) {
    await admin.query('ROLLBACK')
    await Promise.allSettled(started)
    throw error
  }
  return Promise.all(started)
}

async function authorize(db: Database) {
  const redirect = 'http://127.0.0.1:43123/return'
  const client = await oauth.registerClient(db, {
    client_name: 'Client',
    redirect_uris: [redirect],
    token_endpoint_auth_method: 'none',
  })
  assert.ok(client.ok)
  const request = await oauth.beginAuthorize(
    db,
    origin,
    new URLSearchParams({
      client_id: client.client.client_id,
      redirect_uri: redirect,
      response_type: 'code',
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update('x'.repeat(64)).digest('base64url'),
      resource: origin + '/mcp',
      scope: 'mcp offline_access',
      state: 'back',
    }),
  )
  assert.ok(request.ok)
  return request.requestToken
}

for (const channel of ['api', 'oauth'])
  for (const scope of ['customer', 'selection'])
    await test(`archiving and connecting (${channel}, ${scope}) lock the organization first`, async () => {
      await using t = await setup()
      const { admin } = t
      const { a, b, owner, org, customerA } = t.fixture
      const request = channel === 'oauth' ? await authorize(t.app) : null
      const input = {
        label: 'Client',
        sites: [a],
        rights: presetRights('view'),
        lifetimeDays: null,
        ...(scope === 'customer' ? { customerId: customerA } : { selection: 'selected' as const }),
      }
      const { db: app, tries } = counted(t.app)
      const [archive] = await queued(
        t,
        [
          () => change({ app, admin }, owner, org, { kind: 'site', target: b, action: 'archive' }),
          () =>
            request
              ? agentConnections.approveConnection(app, owner, {
                  ...input,
                  request,
                  organizationId: org,
                  confirmed: true,
                })
              : agentConnections.createConnection(app, owner, org, origin, {
                  ...input,
                  kind: 'api',
                  requestId: randomUUID(),
                }),
        ],
        async () => {
          const { rowCount } = await admin.query(
            'SELECT FROM app.membership WHERE organization_id=$1 AND user_id=$2 FOR UPDATE NOWAIT',
            [org, owner.subject],
          )
          assert.equal(rowCount, 1)
        },
      )
      assert.partialDeepStrictEqual(archive, { action: 'archive' })
      assert.equal(tries.count, 2)
    })

for (const demote of [true, false]) {
  const reason = demote ? 'refuses a demoted manager' : 'accepts a current manager'
  await test(`agent creation ${reason} after waiting for the organization`, async () => {
    await using t = await setup()
    const { editor, org, a } = t.fixture
    const level = (value: 'manage' | 'edit') =>
      t.admin.query(
        `UPDATE app.membership SET level=$3
         WHERE organization_id=$1 AND user_id=$2 AND role='member' AND active`,
        [org, editor.subject, value],
      )
    assert.equal((await level('manage')).rowCount, 1)
    const info = await t.app.read(editor, (tx) => organizations.info(tx, org))
    assert.ok(info)
    const actor = { ...editor, expectedAccess: info.accessRevision }
    const input = { ...agent('watcher', 0, a), state: 'paused' as const }
    const { db: app, tries } = counted(t.app)
    const pending = queued(t, [() => configureAgent(app, actor, org, input)], async () => {
      if (demote) {
        await t.admin.query("SET LOCAL lock_timeout='500ms'")
        assert.equal((await level('edit')).rowCount, 1)
      }
    })
    if (demote) await assert.rejects(pending, { code: 'forbidden' })
    else assert.partialDeepStrictEqual(await pending, [{ status: 'created' }])
    assert.equal(tries.count, 1)
    const { rows } = await t.admin.query(
      'SELECT state,budget_cents FROM app.agent WHERE id=$1 AND organization_id=$2',
      [input.agentId, org],
    )
    assert.deepEqual(rows, demote ? [] : [{ state: 'paused', budget_cents: 0 }])
  })
}

await test('pairing a computer waits for the team before consuming its code', async () => {
  await using t = await setup()
  const { owner, org } = t.fixture
  const hash = () => randomBytes(32).toString('hex')
  const code = hash()
  await t.app.write(owner, (tx) =>
    computers.issueCode(tx, org, code, { program: 'codex', language: 'de' }, Date.now()),
  )
  const device = { platform: 'windows', release: '1.0.0' } as const
  const pair = () => t.app.entry((tx) => computers.pair(tx, code, hash(), device, Date.now()))
  const [paired] = await queued(t, [pair], async () => {
    const row = await t.admin.query(
      'SELECT FROM app.agent_computer_code WHERE code_hash=$1 FOR UPDATE NOWAIT',
      [code],
    )
    assert.equal(row.rowCount, 1)
  })
  assert.ok(paired)
  assert.equal(await pair(), null, 'the code can still be used only once')
})
