// The personal switch for everything an AI writes or does, over HTTP.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AccountResult, AccountState } from '@crawlfoundry/contracts/account'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { local, type Local } from '../../tools/local.ts'
import { expectProblem, login } from '../client.ts'

async function person(t: Local, profile: string) {
  const root = t.origin + '/api/v1'
  const cookie = await login(t, profile)
  const latest = async () =>
    Dashboard.parse(await (await fetch(root + '/dashboard', { headers: { cookie } })).json())
  const { identity } = await latest()
  const headers = {
    origin: t.origin,
    cookie,
    'X-Crawl-Session': identity.session,
    'content-type': 'application/json',
  }
  const post = (body: unknown) =>
    fetch(root + '/account', { method: 'POST', headers, body: JSON.stringify(body) })
  const change = async (visible: boolean) => {
    const result = AccountResult.parse(await (await post({ action: 'aiDisplay', visible })).json())
    assert.ok(result.ok)
    return result.account
  }
  const account = async () =>
    AccountState.parse(await (await fetch(root + '/account', { headers })).json())
  const chat = async () => {
    const view = await latest()
    const site = view.sites.find(({ workspaceId }) => workspaceId === t.fixture.a)
    assert.ok(site)
    return fetch(root + '/workspaces/' + t.fixture.a + '/chats', {
      method: 'POST',
      headers: { ...headers, 'X-Crawl-Access': site.accessRevision },
      body: JSON.stringify({ title: 'Rosen', area: 'audit', tier: 'fast' }),
    })
  }
  return { latest, identity, post, change, account, chat }
}

await test('hiding AI belongs to one person and reaches every session', async () => {
  await using t = await local({ worker: false })
  const first = await person(t, 'editor')
  const second = await person(t, 'editor')
  const owner = await person(t, 'owner')
  const before = await second.latest()
  assert.equal(before.aiHidden, undefined)
  assert.equal((await first.change(false)).aiHidden, true)
  const after = await second.latest()
  assert.equal(after.aiHidden, true)
  assert.equal((await second.account()).aiHidden, true)
  // Other tabs notice the new revision. The access stays as it was.
  assert.notEqual(after.orgRevision, before.orgRevision)
  assert.equal(after.orgAccess, before.orgAccess)
  assert.equal((await owner.latest()).aiHidden, undefined)
  await expectProblem(await first.chat(), 403)
  await expectProblem(await first.post({ action: 'aiDisplay', visible: 'no' }), 400)
  await expectProblem(
    await first.post({ action: 'aiDisplay', visible: false, userId: owner.identity.subject }),
    400,
  )
  assert.equal((await first.change(true)).aiHidden, undefined)
  assert.equal((await second.latest()).orgRevision, before.orgRevision)
})
