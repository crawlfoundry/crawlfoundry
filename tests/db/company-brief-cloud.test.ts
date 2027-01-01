import { answerLab } from '@crawlfoundry/core/answer-lab'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { OrderQuery } from '@crawlfoundry/contracts/orders'
import { dashboard, Fault, ordersPage } from '@crawlfoundry/core'
import { company, readSpending } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { setPurchaseChannel } from '../../packages/database/src/purchase-channel.ts'
import { labId, labRows } from '../capabilities/ai-visibility.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { answer, briefSystem, click, dearer, usage, useful, written } from './company-brief-fixture.ts'

await test('in the Cloud a click pays from the balance, and only for a usable text', async () => {
  await using resources = new AsyncDisposableStack()
  const cloud = await agreedCloud(resources)
  const { app, worker, cash, owner, reader, other, a, org, foreignOrg, wallet, agree } = cloud
  const { briefs, play, sent } = await briefSystem({ app, worker, admin: cash, owner })
  const sell = (open: boolean) =>
    setPurchaseChannel(cash, { channel: 'cloud', supplier: 'openrouter', open, by: 'operator' })
  const offer = async () => (await briefs.read(owner, a, { selection: dearer })).offer
  const buy = (extra: Parameters<typeof click>[1] = {}) => click(4, extra)
  const books = async () => {
    const { rows } = await cash.query<{ charged: number | null; settled: boolean }>(
      `SELECT charged_cents AS charged,settled_at IS NOT NULL AS settled FROM jobs.company_brief
       ORDER BY created_at`,
    )
    return rows.map((row) => (row.settled ? row.charged : 'open'))
  }

  // Not sold before the operator opened it and has an agreement for this account.
  assert.equal(await offer(), null)
  await sell(true)
  assert.equal(await offer(), null)
  await assert.rejects(briefs.write(owner, a, buy()), { code: 'unavailable' })
  assert.deepEqual([await books(), await usage(cash)], [[], []])
  const { rows } = await cash.query<{ hash: string }>('SELECT billing.model_account() AS hash')
  await agree({ supplier: 'openrouter', products: ['agent'], accountHash: rows[0]!.hash })
  assert.deepEqual(await offer(), {
    ...{
      way: 'wallet',
      maximumCents: 4,
      stored: false,
      automatic: false,
      balance: 'enough',
      address: false,
    },
  })

  // Nothing starts by itself, whatever the browser asks for.
  const itself = buy({ automatic: true, source: { kind: 'stored' } })
  await assert.rejects(briefs.write(owner, a, itself), { code: 'forbidden' })
  await assert.rejects(briefs.write(owner, a, buy({ maximumCents: 3 })), { code: 'conflict' })
  await assert.rejects(briefs.write(reader, a, buy()), { code: 'forbidden' })
  await assert.rejects(briefs.write(other, a, buy()))
  assert.deepEqual([sent.length, await usage(cash)], [0, []])
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })

  // The highest price is held, the actual purchase with the markup is charged.
  let during: unknown
  play.reply = async () => {
    during = await wallet()
    return answer(useful, '0.0101')
  }
  const first = buy()
  const ready = { status: 'ready', text: written, paid: { cents: 2, exact: true } }
  const both = await Promise.all([briefs.write(owner, a, first), briefs.write(owner, a, first)])
  assert.deepEqual(both, [ready, ready])
  assert.deepEqual(during, { balance: 1000, reserved: 4 })
  assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })
  // The same click after a lost answer shows the stored text and is not another call.
  assert.deepEqual(await briefs.write(owner, a, first), ready)
  assert.equal(sent.length, 1)
  assert.deepEqual(await usage(cash), [{ maximum: 3, cost: 2 }])

  // Neither an unusable nor a lost answer costs the customer anything.
  play.reply = () => Promise.resolve(answer({ enough: false }, '0.0101'))
  assert.equal((await briefs.write(owner, a, buy())).status, 'little')
  play.reply = () => Promise.reject(new Error('Lost'))
  assert.equal((await briefs.write(owner, a, buy())).status, 'failed')
  assert.deepEqual([await books(), await wallet()], [[2, 0, 0], { balance: 998, reserved: 0 }])

  // The server stopped during a call. The worker returns the money, and an
  // answer that arrives later takes nothing.
  let arrive: (reply: string) => void = () => undefined
  play.reply = () => new Promise((resolve) => (arrive = resolve))
  const late = briefs.write(owner, a, buy())
  while (sent.length < 4) await delay(10)
  const [open] = (
    await cash.query<{ id: string }>('SELECT id FROM jobs.company_brief WHERE settled_at IS NULL')
  ).rows
  assert.equal(await company.briefCurrent(app, open!.id), true)
  // Closing the sale stops a request that was not sent yet.
  await sell(false)
  assert.equal(await company.briefCurrent(app, open!.id), false)
  await cash.query('UPDATE jobs.company_brief SET created_at=created_at-600001 WHERE id=$1', [open!.id])
  await company.closeBriefs(worker)
  assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })
  arrive(answer(useful, '0.0101'))
  assert.equal((await late).status, 'ready')
  assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })
  assert.equal(await offer(), null)
  await assert.rejects(briefs.write(owner, a, buy()), { code: 'unavailable' })
  await sell(true)

  // The price stays visible when the balance is too small, and nothing is sent.
  const blocker = randomUUID()
  await cash.query("SELECT billing.purchase_reserve($1,'audit',$2,$3,995,2,$4)", [
    ...[org, blocker, owner.subject, Date.now()],
  ])
  assert.partialDeepStrictEqual(await offer(), { maximumCents: 4, balance: 'short' })
  const traces = async () => [
    await books(),
    await usage(cash),
    await wallet(),
    (await cash.query('SELECT budget,"window",reserved,consumed FROM billing.counter ORDER BY 1,2'))
      .rows,
  ]
  const before = await traces()
  await assert.rejects(briefs.write(owner, a, buy()), { code: 'limit_reached' })
  // The refused call is in no book, although it was stored before the balance was asked.
  assert.deepEqual(await traces(), before)
  await cash.query("SELECT billing.purchase_settle($1,'audit',$2,0,$3)", [org, blocker, Date.now()])
  assert.equal(sent.length, 4)

  // Calls without a text cost the operator, so a day has only so many.
  await cash.query(
    `WITH u AS (INSERT INTO app.provider_usage(id,kind,maximum_cents,cost_cents,created_at,settled_at)
       SELECT gen_random_uuid(),'openrouter',3,1,$1,$1 FROM generate_series(1,20) RETURNING id)
     INSERT INTO jobs.company_brief(id,workspace_id,organization_id,customer_id,actor,automatic,source,result,created_at,
       maximum_cents,charged_cents,settled_at,price_version)
     SELECT u.id,b.workspace_id,b.organization_id,b.customer_id,b.actor,false,'address','little',$1,4,0,$1,1
     FROM jobs.company_brief b,u WHERE b.charged_cents=2`,
    [Date.now()],
  )
  await assert.rejects(briefs.write(owner, a, buy()), { code: 'rate_limited' })
  assert.deepEqual([sent.length, await wallet()], [4, { balance: 998, reserved: 0 }])
  await cash.query("DELETE FROM jobs.company_brief WHERE source='address'")

  // Report, jobs list and balance name the same cents. Our own price stays out.
  const view = await app.read(owner, (tx) => readSpending(tx, org, { zone: 'Europe/Berlin' }))
  const brief = view.tools.find((part) => part.tool === 'companyBrief')
  assert.deepEqual([view.totals.cents, brief?.cents, brief?.usd], [2, 2, '0'])
  const { view: mine } = await dashboard(app, owner)
  const list = await ordersPage(app, owner, OrderQuery.parse({ view: mine, kind: 'companyBrief' }))
  assert.deepEqual(
    list.rows.map(({ status, detail }) => [status, detail.maximumCents, detail.chargedCents]).sort(),
    [
      ['completed', 4, 0],
      ['completed', 4, 2],
      ['failed', 4, 0],
      ['failed', 4, 0],
    ],
  )
  assert.ok(!JSON.stringify([view, list]).includes('0.0101'))
  assert.deepEqual(await wallet(foreignOrg), { balance: 0, reserved: 0 })
})

async function modelShop(resources: AsyncDisposableStack, funded: boolean) {
  const cloud = await agreedCloud(resources, funded)
  const { app, worker, cash, owner, agree, epoch, urls } = cloud
  const sales = await briefSystem({ app, worker, admin: cash, owner })
  const { rows } = await cash.query<{ hash: string }>('SELECT billing.model_account() AS hash')
  const accountHash = rows[0]!.hash
  assert.match(accountHash, /^[a-f0-9]{64}$/)
  assert.deepEqual(await maintain(urls.migrate, epoch, { action: 'model-account' }), { accountHash })
  await agree({ supplier: 'openrouter', products: ['agent'], accountHash })
  await setPurchaseChannel(cash, {
    channel: 'cloud',
    supplier: 'openrouter',
    open: true,
    by: 'operator',
  })
  if (!funded) await cloud.gift(500)
  sales.play.reply = () => Promise.resolve(answer({ enough: false }, '0.0101'))
  return { ...cloud, ...sales, buy: () => sales.briefs.write(owner, cloud.a, click(4)) }
}

await test('two gift purchases share the last three supplier cents until a real top-up', async () => {
  await using resources = new AsyncDisposableStack()
  const s = await modelShop(resources, false)
  await s.cash.query(
    `UPDATE app.provider_setting SET settings=settings||'{"monthlyLimitCents":30}' WHERE kind='openrouter'`,
  )
  const attempts = await Promise.allSettled([s.buy(), s.buy()])
  assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1)
  const refusal = attempts.find((a) => a.status === 'rejected')
  assert.ok(refusal?.reason instanceof Fault)
  assert.deepEqual(
    [refusal.reason.code, refusal.reason.details],
    ['limit_reached', { reason: 'ai_month' }],
  )
  assert.equal(s.sent.length, 1)
  assert.deepEqual(await usage(s.cash), [{ maximum: 3, cost: 2 }])
  assert.deepEqual(await s.wallet(), { balance: 500, reserved: 0 })
  await s.bank.credit()
  assert.equal((await s.buy()).status, 'little')
  assert.equal(s.sent.length, 2)
  assert.deepEqual(await s.wallet(), { balance: 1500, reserved: 0 })
  // The earlier gift still consumes its share. A different team cannot use our payment.
  const check = await s.cash.query(
    `SELECT billing.trial_ai_spent(billing.now_ms())::int AS used,
       billing.reserve_trial_ai($1,gen_random_uuid(),3,billing.now_ms()) AS allowed`,
    [s.foreignOrg],
  )
  assert.deepEqual(check.rows, [{ used: 2, allowed: false }])
  await assert.rejects(s.briefs.write(s.other, s.a, click(4)))
  assert.equal(s.sent.length, 2)
})

await test('an unresolved trial hold follows the UTC month boundary, a receipt does not', async () => {
  await using resources = new AsyncDisposableStack()
  const { cash } = await agreedCloud(resources)
  const boundary = Date.UTC(2028, 0, 1)
  await cash.query(
    `WITH held AS (
       INSERT INTO app.provider_usage(id,kind,maximum_cents,cost_cents,created_at,settled_at)
       VALUES(gen_random_uuid(),'openrouter',8,5,$1::bigint-1,$1::bigint-1),
             (gen_random_uuid(),'openrouter',7,NULL,$1::bigint-1,NULL) RETURNING id)
     INSERT INTO app.system_event(at,event,target) SELECT $1::bigint-1,'openrouter_trial',id FROM held`,
    [boundary],
  )
  const totals = await cash.query(
    `SELECT billing.trial_ai_spent($1::bigint-1)::int AS december,
       billing.trial_ai_spent($1)::int AS january`,
    [boundary],
  )
  assert.deepEqual(totals.rows, [{ december: 12, january: 7 }])
})

await test('pending unusable texts count against the same rolling euro for a paying team', async () => {
  await using resources = new AsyncDisposableStack()
  const s = await modelShop(resources, true)
  const held = randomUUID()
  await s.cash.query(
    `WITH u AS (INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at)
       VALUES($1,'openrouter',97,$2) RETURNING id)
     INSERT INTO jobs.company_brief(id,workspace_id,organization_id,customer_id,actor,automatic,source,
       created_at,maximum_cents,price_version)
     SELECT u.id,w.id,w.organization_id,w.customer_id,$3,false,'document',$2,146,2
     FROM app.workspace w,u WHERE w.id=$4`,
    [held, Date.now(), s.owner.subject, s.a],
  )
  const attempts = await Promise.allSettled([s.buy(), s.buy()])
  assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1)
  const refusal = attempts.find((a) => a.status === 'rejected')
  assert.ok(refusal?.reason instanceof Fault)
  assert.deepEqual(
    [refusal.reason.code, refusal.reason.details],
    ['limit_reached', { reason: 'ai_day' }],
  )
  assert.equal(s.sent.length, 1)
  assert.deepEqual(await s.wallet(), { balance: 1000, reserved: 0 })
  const room = await s.cash.query<{ foreign_room: boolean }>(
    'SELECT billing.cloud_text_fits($1,billing.now_ms(),100) AS foreign_room',
    [s.foreignOrg],
  )
  assert.equal(room.rows[0]?.foreign_room, true)
})

await test('the last check before a reservation knows the call and its agreement', async () => {
  await using resources = new AsyncDisposableStack()
  const cloud = await agreedCloud(resources)
  const { app, worker, cash, owner, a, org, foreignOrg, agree } = cloud
  await briefSystem({ app, worker, admin: cash, owner })
  await setPurchaseChannel(cash, {
    channel: 'cloud',
    supplier: 'openrouter',
    open: true,
    by: 'operator',
  })
  const { rows } = await cash.query<{ hash: string }>('SELECT billing.model_account() AS hash')
  const id = randomUUID()
  await cash.query(
    `WITH u AS (INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at)
       VALUES($1,'openrouter',3,$3) RETURNING id)
     INSERT INTO jobs.company_brief(id,workspace_id,organization_id,customer_id,actor,automatic,source,created_at,
       maximum_cents,price_version)
     SELECT u.id,w.id,w.organization_id,w.customer_id,$4,false,'document',$3,4,2 FROM app.workspace w,u WHERE w.id=$2`,
    [id, a, Date.now(), owner.subject],
  )
  // Every attempt is undone. Only the answer of the guard counts.
  const reserve = async (team: string, ref: string) => {
    await cash.query('BEGIN')
    try {
      await cash.query(
        `INSERT INTO billing.ledger_event(id,organization_id,kind,source,source_id,cents,at,price_version,beneficiary)
         VALUES($1,$2,'reserve','brief',$3,4,$4,2,$5)`,
        [randomUUID(), team, ref, Date.now(), owner.subject],
      )
      return true
    } catch (error) {
      assert.equal((error as { code?: string }).code, '42501')
      return false
    } finally {
      await cash.query('ROLLBACK')
    }
  }
  assert.equal(await reserve(org, id), false, 'no agreement')
  await agree({ supplier: 'openrouter', products: ['agent'], accountHash: 'b'.repeat(64) })
  assert.equal(await reserve(org, id), false, 'agreement for another account')
  await agree({ supplier: 'openrouter', products: ['agent'], accountHash: rows[0]!.hash })
  assert.equal(await reserve(org, id), true)
  assert.equal(await reserve(foreignOrg, id), false, 'call of another organization')
  assert.equal(await reserve(org, randomUUID()), false, 'missing call')
})

await test('answer lab has no Cloud sale even when the ordinary model channel is open', async () => {
  await using resources = new AsyncDisposableStack()
  const { app, worker, cash, owner, a, org, fixture, wallet } = await agreedCloud(resources)
  const { sent, options } = await briefSystem({ app, worker, admin: cash, owner })
  await labRows({ app, admin: cash, owner, site: a, org, customer: fixture.customerA })
  await setPurchaseChannel(cash, {
    channel: 'cloud',
    supplier: 'openrouter',
    open: true,
    by: 'operator',
  })
  const lab = answerLab(app, options)
  const before = await wallet()
  for (const purpose of ['answers', 'rewrite'] as const) {
    const offer = await lab(owner, a, 'preview', {
      purpose,
      count: purpose === 'answers' ? 5 : 1,
      revision: 1,
      id: labId,
    })
    assert.equal(offer.unavailable, 'closed')
    assert.equal(offer.previewId, null)
    assert.deepEqual(offer.items, [])
  }
  assert.deepEqual(await wallet(), before)
  assert.deepEqual(sent, [])
})
