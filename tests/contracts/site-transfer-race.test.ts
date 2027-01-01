import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { OrganizationResult, TeamView } from '@crawlfoundry/contracts/organization'
import { local } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { account, claimed, inspect, move } from '../site-transfer.ts'

await test('an in-flight site write and handover cannot cross the inventory check in either order', async () => {
  await using t = await local({ worker: false })
  await using probe = await inspect(t)
  const { pg } = probe
  const { a, b, foreignOrg } = t.fixture
  const owner = await featureClient(t, 'owner')
  const source = await account(t, 'owner'),
    destination = await account(t, 'other')
  const { scope } = await source.check()
  const update = {
    revision: 0,
    market: 'DE',
    language: 'de',
    name: 'Wiese',
    pageLimit: 20,
    crawl: { rendering: 'auto', maxDepth: null, exclude: [] },
  }
  await pg.query('BEGIN')
  try {
    await pg.query('SELECT FROM app.workspace WHERE id=$1 FOR UPDATE', [a])
    const pending = owner.call('settings', update)
    await probe.pin(a, 'ShareLock', true)
    const stale = source.request({ action: 'create', scope })
    await probe.pin(a, 'ExclusiveLock', false)
    await pg.query('COMMIT')
    await ok(await pending)
    await expectProblem(await stale, 409)
  } catch (e) {
    await pg.query('ROLLBACK')
    throw e
  }
  const proof = await claimed(destination, (await source.create()).code)
  assert.equal(proof.scope.inventory.pageLimit, 20)
  await pg.query('BEGIN')
  try {
    await pg.query('SELECT FROM billing.wallet WHERE organization_id=$1 FOR UPDATE', [foreignOrg])
    const confirmed = source.request(proof)
    await probe.pin(a, 'ExclusiveLock', true)
    const late = owner.call('settings', { ...update, revision: 1, pageLimit: 10 })
    await probe.pin(a, 'ShareLock', false)
    await ok(await owner.call('settings', update, b))
    await pg.query('COMMIT')
    await ok(await confirmed)
    await expectProblem(await late, 403)
  } catch (e) {
    await pg.query('ROLLBACK')
    throw e
  }
  const receipt = (await destination.dashboard()).sites.find((s) => s.domain === proof.scope.domain)
  assert.equal(receipt?.pageLimit, 20)
  assert.equal(receipt?.displayName, 'Wiese')
})

await test('open invitations stay with the former organization and never open the new website', async () => {
  await using t = await local({ worker: false })
  await using probe = await inspect(t)
  const { a, b } = t.fixture
  const source = await account(t, 'owner'),
    target = await account(t, 'other')
  const change = async (command: unknown) =>
    OrganizationResult.parse(await ok(await (await source.current()).request(command, '/change')))
  const team = async (party: typeof source) =>
    TeamView.parse(
      await ok(
        await fetch(party.path.replace('/site-handovers', '/team'), {
          headers: (await party.current()).headers,
        }),
      ),
    )
  const invite = async (email: string, targets: string[]) =>
    change({
      action: 'invite',
      email,
      permission: { role: 'member', scope: 'site', level: 'read', billing: false, targets },
    })
  const { invitation } = await invite('mixed@example.test', [a, b])
  assert.ok(invitation)
  await invite('only@example.test', [a])
  await invite('second@example.test', [b])
  const { site } = await move(source, target)
  assert.notEqual(site, a)
  assert.deepEqual((await team(source)).invitations.map((i) => i.email).sort(), [
    'mixed@example.test',
    'second@example.test',
  ])
  assert.deepEqual((await team(target)).invitations, [])
  const { rows } = await probe.pg.query<{ targets: string[] }>(
    "SELECT permission->'targets' AS targets FROM app.invitation",
  )
  assert.equal(rows.length, 2)
  assert.ok(rows.every(({ targets }) => !targets.includes(site)))
  for (const row of rows) assert.deepEqual(row.targets, [b])
  // The former organization cannot arrange anything on the website any more.
  const group = await change({ action: 'addCustomer', name: 'Gärtnerei' })
  await expectProblem(
    await (
      await source.current()
    ).request({ action: 'assign', workspaceId: site, customerId: group.customerId }, '/change'),
    404,
  )

  // The original link still works after restoration, only for the other website.
  await ok(
    await (await source.current()).request({ action: 'restore', kind: 'site', target: a }, '/closures'),
  )
  const joined = await fetch(t.origin + '/api/v1/invitations/register', {
    method: 'POST',
    headers: { origin: t.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ token: invitation.token, name: 'Greta', password: secret() }),
  })
  assert.deepEqual(await ok(joined), { organizationId: t.fixture.org })
  const cookie = joined.headers
    .getSetCookie()
    .map((entry) => entry.split(';')[0])
    .join('; ')
  const dashboard = Dashboard.parse(
    await ok(await fetch(t.origin + '/api/v1/dashboard', { headers: { cookie } })),
  )
  assert.deepEqual(
    dashboard.sites.map((s) => s.workspaceId),
    [b],
  )
})
