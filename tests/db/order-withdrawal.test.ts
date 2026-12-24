// What stops an approved purchase that waits for its turn (order_reliability.sql):
// a blocked account, a withdrawn allowance, a new password or ended sessions.
// Nothing is sent and the money comes back. Signing out stops nothing.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { AccountChange } from '@crawlfoundry/contracts/account'
import { changeAccount } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { operatorUserService } from '@crawlfoundry/core/operator-users'
import type { Transport } from '@crawlfoundry/core/providers'
import { resumeKeywordOrders } from '@crawlfoundry/core/worker'
import type { Principal } from '@crawlfoundry/database'
import { metrics } from '../keyword-supplier.ts'
import { setup } from '../setup.ts'
import { marketSupplier } from './market-channel-fixture.ts'
import { order, orderKeyword, retry, run, supplier } from './market-dispatch-fixture.ts'

type Person = Extract<Principal, { kind: 'session' }>
const passwords = {
  verifyPassword: () => Promise.resolve(true),
  hashPassword: () => Promise.resolve('c'.repeat(100)),
}

// One report and one keyword of a colleague wait, ordered in a second session.
// The edit level is enough to order and to be delivered.
async function waiting() {
  const t = await setup({ passwordHash: 'a'.repeat(100) })
  const { a, org, owner, editor } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const allow = (cents: number) =>
    t.admin.query('SELECT billing.member_limit($1,$2,$3)', [org, editor.subject, cents])
  await allow(2147483647)
  const sessionId = randomUUID()
  await t.admin.query(
    `INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt")
     VALUES($1,$2,$3,now()+interval '2 hours',now(),now())`,
    [sessionId, randomUUID(), editor.subject],
  )
  const buyer = { ...editor, sessionId }
  const base = marketSupplier(t, a)
  assert.ok(base.dataforseo)
  const config = {
    ...base,
    dataforseo: { ...base.dataforseo, keywords: true },
    dailyBudgetCents: 5000,
  }
  const { send, bought } = supplier()
  const transport: Transport = (request) => {
    if (!request.url.includes('keyword_overview')) return send(request)
    bought.push('keyword')
    return Promise.resolve(metrics(request, { cost: 0.01212 }))
  }
  const source = keywordSource(config, transport)
  assert.ok(source)
  const as = { admin: t.admin, app: t.app, fixture: { ...t.fixture, owner: buyer } }
  await order(as, config, 'shop.example')
  await orderKeyword(as, config, 'rosen')
  const worker = await t.worker()
  const market = run(worker, config, transport)
  const reserved = async () =>
    (
      await t.admin.query<{ n: number }>(
        `SELECT coalesce(sum(c.reserved),0)::int AS n FROM billing.counter c
         JOIN billing.budget b ON b.id=c.budget WHERE b.unit='cents'`,
      )
    ).rows[0]?.n
  assert.notEqual(await reserved(), 0)
  return {
    buyer,
    allow,
    change: (who: Person, input: AccountChange) => changeAccount(t.app, who, input, false, passwords),
    async operate(change: { action: 'block'; reason: string } | { action: 'endSessions' }) {
      const service = operatorUserService(t.app, 'https://seo.example')
      const { revision } = await service.user(owner, editor.subject)
      await service.change(owner, editor.subject, { revision, change })
    },
    signOut: () => t.admin.query('DELETE FROM auth.session WHERE id=$1', [sessionId]),
    editor,
    async outcome() {
      await retry(t)
      await market.tick()
      await resumeKeywordOrders(worker, source)
      const { rows } = await t.admin.query<{ sent: boolean; charged: number }>(
        `SELECT sent_at IS NOT NULL AS sent,charged FROM jobs.market_order WHERE settled_at IS NOT NULL
         UNION ALL SELECT sent_at IS NOT NULL,charged FROM jobs.keyword_order WHERE settled_at IS NOT NULL`,
      )
      return { bought: bought.toSorted(), orders: rows, reserved: await reserved() }
    },
    async [Symbol.asyncDispose]() {
      await worker.close()
      await t[Symbol.asyncDispose]()
    },
  }
}
const stopped = {
  bought: [],
  orders: [
    { sent: false, charged: 0 },
    { sent: false, charged: 0 },
  ],
  reserved: 0,
}

await test('a blocked account sends nothing any more and the money comes back', async () => {
  await using s = await waiting()
  await s.operate({ action: 'block', reason: 'Konto übernommen' })
  assert.deepEqual(await s.outcome(), stopped)
})

await test('without the allowance to spend nothing is sent any more', async () => {
  await using s = await waiting()
  await s.allow(0)
  assert.deepEqual(await s.outcome(), stopped)
})

await test('a new password and ended sessions stop what waits, signing out does not', async (suite) => {
  const ways: Record<string, (s: Awaited<ReturnType<typeof waiting>>) => Promise<unknown>> = {
    password: (s) =>
      s.change(s.editor, {
        action: 'password',
        current: 'altes Passwort',
        password: 'neues Passwort 1',
      }),
    revoke: (s) => s.change(s.editor, { action: 'revoke' }),
    operator: (s) => s.operate({ action: 'endSessions' }),
  }
  for (const [name, end] of Object.entries(ways))
    await suite.test(name, async () => {
      await using s = await waiting()
      await end(s)
      assert.deepEqual(await s.outcome(), stopped)
    })
  await suite.test('signing out', async () => {
    await using s = await waiting()
    await s.signOut()
    const { bought, orders, reserved } = await s.outcome()
    assert.deepEqual(bought, ['keyword', 'shop.example'])
    assert.deepEqual(
      orders.map((o) => o.sent),
      [true, true],
    )
    assert.equal(reserved, 0)
  })
})
