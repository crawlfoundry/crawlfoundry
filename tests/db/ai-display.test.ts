import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { personalExtract } from '@crawlfoundry/core'
import { chats } from '@crawlfoundry/core/chats'
import { startTask } from '@crawlfoundry/core/tasks'
import { listScopes, type Principal } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { directTaskFixture } from './agent-direct-fixture.ts'
import { enable } from './chat-access-fixture.ts'
import { briefSystem, click, dearer, usage, written } from './company-brief-fixture.ts'
import { checkFunctionAccess } from './migration-catalog.ts'

const forbidden = { code: 'forbidden' }

await test('who hides AI orders no answer and no text, everybody else goes on', async (suite) => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { app, admin } = t
  const { a, owner, editor, reader, grant } = t.fixture
  const worker = await t.worker()
  stack.defer(() => worker.close())
  const hidden = (who: Principal) =>
    app.read(who, async (tx) => (await tx.execute(sql`SELECT app.ai_hidden() AS v`)).rows[0]?.v)
  const choose = (who: Principal, show: boolean | null) =>
    app.write(who, (tx) => tx.execute(sql`SELECT app.choose_ai_display(${show})`))

  await suite.test('the choice belongs to one person and never to a program', async () => {
    await checkFunctionAccess(admin)
    const access = await admin.query(`SELECT signature,rolname FROM pg_roles CROSS JOIN (VALUES
        ('app.ai_hidden()'),('app.choose_ai_display(boolean)')) f(signature)
      WHERE rolname ~ '^cf_' AND has_function_privilege(oid,signature::regprocedure,'EXECUTE')
        IS DISTINCT FROM (rolname IN ('cf_migrate','cf_app'))`)
    assert.deepEqual(access.rows, [])
    await assert.rejects(app.read(owner, (tx) => tx.execute(sql`SELECT FROM app.ai_opt_out`)))
    assert.equal(await hidden(owner), null)
    await choose(owner, false)
    await choose(owner, false)
    assert.deepEqual(
      [await hidden(owner), await hidden(editor), await hidden(grant.identity)],
      [true, null, null],
    )
    await assert.rejects(choose(owner, null))
    await assert.rejects(choose(grant.identity, false))
    assert.equal((await personalExtract(app, owner)).account.aiHidden, true)
    assert.equal((await personalExtract(app, editor)).account.aiHidden, undefined)
    await choose(owner, true)
    assert.equal(await hidden(owner), null)
  })

  await suite.test('the chat of this person takes no question and stays readable', async () => {
    await enable(t)
    const talks = async (who: Principal) => {
      const [scope] = await app.read(who, (tx) => listScopes(tx, a))
      assert.ok(scope && who.kind === 'session')
      return chats(app, { ...who, expectedAccess: scope.stamp }, a)
    }
    const input = { title: 'Rosen', area: 'audit', tier: 'fast' } as const
    const mine = await talks(owner)
    const first = await mine.create(input)
    assert.ok(first.ok)
    const { id } = first.chat
    assert.equal((await mine.quote(id)).ok, true)
    await choose(owner, false)
    await assert.rejects(mine.create(input), forbidden)
    assert.deepEqual(await mine.quote(id), { ok: false, reason: 'forbidden' })
    assert.deepEqual(
      (await mine.list()).chats.map((chat) => chat.id),
      [id],
    )
    assert.ok((await (await talks(editor)).create(input)).ok)
    await choose(owner, true)
    assert.equal((await mine.quote(id)).ok, true)
    await choose(owner, false)
    assert.deepEqual(await mine.remove(id), { ok: true })
    await choose(owner, true)
  })

  await suite.test('no text is offered or written, and nothing is paid', async () => {
    const { briefs, sent } = await briefSystem({ app, admin, worker, owner })
    const offer = async (who: Principal) => (await briefs.read(who, a, { selection: dearer })).offer
    assert.ok(await offer(owner))
    await choose(owner, false)
    assert.equal(await offer(owner), null)
    assert.ok(await offer(editor))
    await assert.rejects(briefs.write(owner, a, click(3)), forbidden)
    assert.deepEqual([sent.length, await usage(admin)], [0, []])
    assert.partialDeepStrictEqual(await briefs.write(editor, a, click(3)), {
      status: 'ready',
      text: written,
    })
    await choose(owner, true)
    assert.partialDeepStrictEqual(await briefs.write(owner, a, click(3)), { status: 'ready' })
  })

  await suite.test('losing access ends the choice, deleting the person removes it', async () => {
    await choose(reader, false)
    assert.equal((await admin.query('SELECT FROM app.ai_opt_out')).rowCount, 1)
    await admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [reader.subject])
    await assert.rejects(choose(reader, true))
    const { rows } = await admin.query(`SELECT c.confdeltype,r.mode FROM pg_constraint c
      JOIN app.erasure_rule r ON r.relation='app.ai_opt_out'
      WHERE c.conrelid='app.ai_opt_out'::regclass AND c.contype='f'`)
    assert.deepEqual(rows, [{ confdeltype: 'c', mode: 'erase' }])
  })
})

await test('who hides AI starts no agent', async () => {
  await using stack = new AsyncDisposableStack()
  const { app, owner, a, packageId, lead, start } = await directTaskFixture(stack)
  const choose = (show: boolean) =>
    app.write(owner, (tx) => tx.execute(sql`SELECT app.choose_ai_display(${show})`))
  await choose(false)
  await assert.rejects(startTask(app, owner, a, packageId, { quote: true }), forbidden)
  await choose(true)
  assert.ok(await start(lead))
})
