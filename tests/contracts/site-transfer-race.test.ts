import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { OrganizationResult, TeamView } from '@crawlfoundry/contracts/organization'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { account, confirmed, inspect } from '../site-transfer.ts'

await test('an in-flight site write and transfer cannot cross the inventory check in either order', async () => {
  await using t = await local({ worker: false })
  await using probe = await inspect(t)
  const { pg } = probe
  const { a, b, foreignOrg } = t.fixture
  const owner = await featureClient(t, 'owner')
  const source = await account(t, 'owner'),
    destination = await account(t, 'other')
  const ticket = await destination.issue()
  const original = confirmed(await source.preview(ticket.code), ticket.code)
  const update = { revision: 0, market: 'DE', language: 'de', name: 'Wiese', pageLimit: 20 }
  const pin = async (mode: 'ShareLock' | 'ExclusiveLock', granted: boolean) => {
    const deadline = Date.now() + 6500
    while (Date.now() < deadline) {
      const lock = await pg.query(
        `SELECT FROM pg_locks WHERE locktype='advisory'
        AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
        AND ((classid::bigint << 32) | objid::bigint)=hashtextextended('site-transfer:'||$1::text,0)
        AND objsubid=1 AND mode=$2 AND granted=$3`,
        [a, mode, granted],
      )
      if (lock.rowCount) return
      await delay(20)
    }
    assert.fail('Timed out waiting for ' + mode + ' granted=' + String(granted))
  }
  await pg.query('BEGIN')
  try {
    await pg.query('SELECT FROM app.workspace WHERE id=$1 FOR UPDATE', [a])
    const pending = owner.call('settings', update)
    await pin('ShareLock', true)
    const stale = source.request(original)
    await pin('ExclusiveLock', false)
    await pg.query('COMMIT')
    await ok(await pending)
    await expectProblem(await stale, 409)
  } catch (e) {
    await pg.query('ROLLBACK')
    throw e
  }
  const snapshot = await source.preview(ticket.code)
  assert.equal(snapshot.inventory.pageLimit, 20)
  await pg.query('BEGIN')
  try {
    await pg.query('SELECT FROM billing.wallet WHERE organization_id=$1 FOR UPDATE', [foreignOrg])
    const offered = source.request(confirmed(snapshot, ticket.code))
    await pin('ExclusiveLock', true)
    const late = owner.call('settings', { ...update, revision: 1, pageLimit: 10 })
    await pin('ShareLock', false)
    await ok(await owner.call('settings', update, b))
    await pg.query('COMMIT')
    await ok(await offered)
    await expectProblem(await late, 403)
  } catch (e) {
    await pg.query('ROLLBACK')
    throw e
  }
  const [proposal] = (await destination.list()).transfers
  assert.ok(proposal)
  assert.equal(proposal.inventory.pageLimit, 20)
  await destination.act(confirmed(proposal))
  const receipt = (await destination.dashboard()).sites.find((s) => s.workspaceId === a)
  assert.equal(receipt?.pageLimit, 20)
  assert.equal(receipt?.displayName, undefined)
})

await test('mixed invitations block handover and sibling-only invitations stay valid', async () => {
  await using t = await local({ worker: false })
  const { a, b } = t.fixture
  const source = await account(t, 'owner'),
    target = await account(t, 'other')
  const change = async (command: unknown) =>
    OrganizationResult.parse(await ok(await (await source.current()).request(command, '/change')))
  const team = async () =>
    TeamView.parse(
      await ok(
        await fetch(source.path.replace('/site-transfers', '/team'), {
          headers: (await source.current()).headers,
        }),
      ),
    )
  const invite = async (email: string, targets: string[]) =>
    change({
      action: 'invite',
      email,
      permission: { role: 'member', scope: 'site', level: 'read', billing: false, targets },
    })
  await invite('mixed@example.test', [a, b])
  const ticket = await target.issue()
  assert.deepEqual((await source.preview(ticket.code)).blockers, ['invitations'])
  const [entry] = (await team()).invitations
  assert.ok(entry)
  await change({ action: 'revoke', invitationId: entry.id })
  await invite('first@example.test', [a])
  await invite('second@example.test', [b])
  await source.act(confirmed(await source.preview(ticket.code), ticket.code))
  const group = await change({ action: 'addCustomer', name: 'Gärtnerei' })
  await expectProblem(
    await (
      await source.current()
    ).request({ action: 'assign', workspaceId: a, customerId: group.customerId }, '/change'),
    403,
  )
  const [offer] = (await target.list()).transfers
  assert.ok(offer)
  await target.act(confirmed(offer))
  assert.deepEqual(
    (await team()).invitations.map((i) => i.email),
    ['second@example.test'],
  )
})
