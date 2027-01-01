import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { starterCommand } from '@crawlfoundry/contracts/computer'
import { changeAccount, digest, personalSessions } from '@crawlfoundry/core'
import { operatorUserService } from '@crawlfoundry/core/operator-users'
import { starterService } from '@crawlfoundry/core/starter'
import { computers } from '@crawlfoundry/database'
import { paired } from '../../apps/external-agent/src/starter/messages.ts'
import { setup } from '../setup.ts'

const origin = 'https://garden.example'
const hashed = () => Promise.resolve('c'.repeat(100))

await test('both commands use only the permitted installation address', async () => {
  await using t = await setup()
  const { editor } = t.fixture
  const long = `https://${'a'.repeat(58)}.${'b'.repeat(58)}.${'c'.repeat(58)}.${'d'.repeat(48)}.example`
  for (const address of [origin, 'http://127.0.0.1:3100', long]) {
    const starter = starterService(t.app, address)
    const reopen = starterCommand(address)
    assert.equal((await starter.view(editor)).reopenCommand, reopen)
    const { command } = await starter.code(editor)
    const code = command.split(' ').at(-1)!
    assert.match(code, /^[A-Z2-9]{4}(?:-[A-Z2-9]{4}){3}$/)
    assert.equal(command, `${reopen} ${address} ${code}`)
  }
  for (const address of [
    'http://garden.example',
    origin + '/other',
    origin + ':99999',
    origin + ' && echo',
  ]) {
    const starter = starterService(t.app, address)
    assert.equal((await starter.view(editor)).reopenCommand, null)
    await assert.rejects(starter.code(editor), { code: 'not_configured' })
  }
  const disabled = starterService(t.app, origin, false)
  assert.equal((await disabled.view(editor)).reopenCommand, null)
  await assert.rejects(disabled.code(editor), { code: 'unavailable' })
})

// Somebody with a short hold on the editor's session pairs their own device.
// An API grant of the same person serves as the comparison.
async function takenOver(displayName?: string) {
  const t = await setup({ passwordHash: 'a'.repeat(100) })
  const { owner, editor, a, org } = t.fixture
  if (displayName)
    await t.admin.query('UPDATE auth."user" SET name=$2 WHERE id=$1', [editor.subject, displayName])
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await t.admin.query(
    `INSERT INTO app.access_grant(id,user_id,workspace_id,organization_id,kind,client,resource,scope,token_hash,epoch,expires_at,revoked,maximum_cents)
     VALUES($1,$2,$3,$4,'api','test','https://seo.example/api/v1','audit:read',$5,$6,now()+interval '1 day',false,0)`,
    [randomUUID(), editor.subject, a, org, 'a'.repeat(64), t.epoch],
  )
  const starter = starterService(t.app, origin)
  const key = digest(randomUUID())
  const { command } = await starter.code(editor)
  const link = await starter.pair(
    new Request(origin, { headers: { authorization: 'Pair ' + command.split(' ').at(-1) } }),
    { platform: 'linux', release: 1, keyHash: key },
  )
  const people = operatorUserService(t.app, origin, randomBytes(32))
  const operate = async (change: { action: 'block' | 'unblock'; reason: string }) => {
    const { revision } = await people.user(owner, editor.subject)
    await people.change(owner, editor.subject, { revision, change })
  }
  return {
    link,
    editor,
    view: () => starter.view(editor),
    devices: async () =>
      (await t.admin.query('SELECT FROM app.person_device WHERE owner=$1', [editor.subject])).rowCount,
    // What the device gets when it asks for work. Null means it is locked out.
    asks: async () =>
      (await t.app.entry((tx) => computers.starter.message(tx, key, { op: 'wait', problem: null })))
        ?.op ?? null,
    grants: async () =>
      (
        await t.admin.query('SELECT FROM app.access_grant WHERE user_id=$1 AND NOT revoked', [
          editor.subject,
        ])
      ).rowCount,
    sessions: async () =>
      (await t.admin.query('SELECT FROM auth.session WHERE "userId"=$1', [editor.subject])).rowCount,
    block: () => operate({ action: 'block', reason: 'Konto übernommen' }),
    unblock: () => operate({ action: 'unblock', reason: 'Geklärt' }),
    async endOtherSession() {
      const id = randomUUID()
      await t.admin.query(
        `INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt")
         VALUES($1,$2,$3,now()+interval '2 hours',now(),now())`,
        [id, randomUUID(), editor.subject],
      )
      const other = (await personalSessions(t.app, editor)).sessions.find((s) => !s.current)
      assert.ok(other)
      const result = await changeAccount(t.app, editor, { action: 'endSession', id: other.id }, false, {
        verifyPassword: () => Promise.resolve(true),
        hashPassword: hashed,
      })
      assert.ok(result.ok)
      const orders = await t.admin.query(
        'SELECT jobs.buyer_signed_off($1,$2,1) AS ended, jobs.buyer_signed_off($1,$3,1) AS current',
        [editor.subject, digest(id), digest(editor.sessionId)],
      )
      assert.deepEqual(orders.rows, [{ ended: true, current: false }])
    },
    async reset() {
      const token = randomBytes(32).toString('base64url')
      await t.admin.query(
        `INSERT INTO app.password_reset(user_id,token_hash,epoch,created_at,expires_at)
         VALUES($1,encode(sha256($2::bytea),'hex'),$3,1,9999999999999)`,
        [editor.subject, token, t.epoch],
      )
      await people.reset({ token, password: 'ein neues Passwort' }, hashed)
    },
    async password() {
      const result = await changeAccount(
        t.app,
        editor,
        { action: 'password', current: 'altes Passwort', password: 'neues Passwort 1' },
        false,
        { verifyPassword: () => Promise.resolve(true), hashPassword: hashed },
      )
      assert.ok(result.ok)
    },
    async remove() {
      const { device } = await starter.view(editor)
      assert.ok(device)
      assert.equal((await starter.control(editor, { action: 'remove', id: device.id })).removed, true)
    },
    [Symbol.asyncDispose]: () => t[Symbol.asyncDispose](),
  }
}

await test('ending access removes the paired personal device', async (suite) => {
  await suite.test('password reset', async () => {
    await using s = await takenOver()
    await s.reset()
    assert.equal(await s.asks(), null)
    assert.equal(await s.devices(), 0)
  })
  await suite.test('block and unblock', async () => {
    await using s = await takenOver()
    await s.block()
    assert.equal(await s.devices(), 0)
    await s.unblock()
    assert.equal(await s.asks(), null)
  })
  await suite.test('own password change', async () => {
    await using s = await takenOver()
    await s.password()
    assert.equal(await s.asks(), null)
    assert.equal(await s.devices(), 0)
    assert.equal((await s.view()).device, null)
  })
})

await test('the device works, a reset ends every other access', async () => {
  await using s = await takenOver()
  assert.equal(await s.asks(), 'wait')
  assert.equal(await s.sessions(), 1)
  // The fixture grants this person more than the one added here. All of them have to go.
  assert.ok(Number(await s.grants()) >= 1)
  await s.reset()
  assert.deepEqual([await s.sessions(), await s.grants()], [0, 0])
})

await test('a block and a removal lock out the device', async () => {
  await using blocked = await takenOver()
  await blocked.block()
  assert.equal(await blocked.asks(), null)
  await using removed = await takenOver()
  await removed.remove()
  assert.equal(await removed.asks(), null)
})

await test('ending another session withdraws its orders and keeps the device', async () => {
  await using s = await takenOver()
  const { device } = await s.view()
  assert.ok(device)
  await s.endOtherSession()
  assert.equal(await s.sessions(), 1)
  assert.equal(await s.asks(), 'wait')
  assert.equal((await s.view()).device?.id, device.id)
})

await test('the starter identifies the app and account without printing an email or terminal controls', async () => {
  await using s = await takenOver()
  const { displayName } = s.link
  assert.equal(displayName, s.editor.name)
  assert.equal(paired(origin, displayName, 'de'), `App: ${origin} · Konto: ${s.editor.name}`)
  assert.equal(paired(origin, displayName, 'en'), `App: ${origin} · Account: ${s.editor.name}`)
  assert.equal(paired(origin, 'A\nB\u202eC', 'de'), `App: ${origin} · Konto: ABC`)
  await using hidden = await takenOver('private@example.org')
  assert.equal(hidden.link.displayName, null)
  assert.equal(paired(origin, hidden.link.displayName, 'en'), `App: ${origin} · Account: Name hidden`)
})
