// Two independent buyers and a barrier in the disposable database. All suppliers are simulated.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import { AreaGridConfig } from '@crawlfoundry/contracts/documents'
import { Fault, policy } from '@crawlfoundry/core'
import { changeModule } from '../../packages/core/src/modules.ts'
import { limitConnect, setPurchaseChannel } from '../../packages/database/src/purchase-channel.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { activate, hosted, single } from './area-run-fixture.ts'
import { access, hash, key, role, value, type Run } from './connect-link-fixture.ts'
import { analysing } from './knowledge-analysis-fixture.ts'

type Cloud = Awaited<ReturnType<typeof agreedCloud>>
type Action<T> = () => Promise<T>
const walletLock = 'SELECT FROM billing.wallet WHERE organization_id=$1 FOR UPDATE'
const grantLock = 'SELECT FROM billing.connect_grant WHERE id=$1 FOR UPDATE'

// Stop just before commit so the same open order can face a first limit again.
async function beforeCommit(stack: AsyncDisposableStack, t: Cloud) {
  const db = new Client({ connectionString: t.urls.app })
  await db.connect()
  stack.defer(() => db.end())
  return async <T>(actor: unknown, call: string, args: unknown[]) => {
    await db.query('BEGIN')
    try {
      await db.query("SET LOCAL statement_timeout='5s'")
      await db.query(
        `SELECT set_config('cf.epoch',$1,true),set_config('cf.policy',$2,true),
          set_config('cf.credential',$3,true)`,
        [t.epoch, policy, actor ? JSON.stringify(actor) : ''],
      )
      const { rows } = await db.query<{ result: T }>('SELECT ' + call + ' AS result', args)
      return rows[0]!.result
    } finally {
      await db.query('ROLLBACK')
    }
  }
}

// A tuple queue may put the second buyer behind the first one instead of behind us.
async function blocked(db: Client, count: number) {
  const end = Date.now() + 5000
  do {
    const { rows } = await db.query<{ n: number }>(
      `WITH RECURSIVE waiting(pid) AS (
         SELECT pg_backend_pid()
         UNION
         SELECT l.pid FROM pg_locks l JOIN waiting w ON w.pid=ANY(pg_blocking_pids(l.pid))
         WHERE NOT l.granted
       ) SELECT count(*)::int-1 AS n FROM waiting`,
    )
    if (rows[0]!.n >= count) return
    await delay(5)
  } while (Date.now() < end)
  assert.fail('The buyers did not reach the lock')
}

// Never retry a deadlock. Finish both clients even when a check fails.
async function barrier<T>(
  db: Client,
  lock: string,
  id: string,
  count: number,
  start: Action<T>,
  beforeRelease?: Action<unknown>,
) {
  await db.query('BEGIN')
  let pending: Promise<T> | undefined
  try {
    await db.query(lock, [id])
    pending = start()
    // Keep an early rejection until we have released both connections.
    void pending.catch(() => undefined)
    await blocked(db, count)
    await beforeRelease?.()
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK')
    await pending
    throw error
  }
  assert.ok(pending)
  return pending
}

function races(t: Cloud, seed: number) {
  function jitter() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed >>> 29
  }
  return async <A, B>(
    round: number,
    first: Action<A>,
    second: Action<B>,
    lock = walletLock,
    id: string = t.org,
  ) => {
    const start = async () => {
      const [a, b] = await Promise.allSettled([
        delay(round ? jitter() : 0).then(first),
        delay(round ? jitter() : 0).then(second),
      ])
      for (const result of [a, b])
        if (result.status === 'rejected')
          assert.notEqual((result.reason as { code?: string } | undefined)?.code, '40P01')
      if (a.status === 'rejected') throw a.reason
      if (b.status === 'rejected') throw b.reason
      return [a.value, b.value] as const
    }
    return round === 0 ? barrier(t.cash, lock, id, 2, start) : start()
  }
}

async function accounting(t: Cloud) {
  const { cash, org } = t
  const initial = await t.wallet()
  assert.ok(initial)
  assert.equal(initial.reserved, 0)
  const deadlocks = () =>
    value<string>(cash, 'deadlocks FROM pg_stat_database WHERE datname=current_database()')
  const baseline = await deadlocks()
  const captured = () =>
    value<number>(
      cash,
      "coalesce(sum(cents),0)::int FROM billing.ledger_event WHERE organization_id=$1 AND kind='capture'",
      [org],
    )
  const prior = await captured()
  return async () => {
    assert.equal(await deadlocks(), baseline)
    const paid = (await captured()) - prior
    assert.deepEqual(await t.wallet(), { balance: initial.balance - paid, reserved: 0 })
    const { rows } = await cash.query(
      `WITH orders AS (
         SELECT 'brief' AS source,id,charged_cents AS cost,settled_at FROM jobs.company_brief
           WHERE organization_id=$1
         UNION ALL SELECT 'area',id,cost_cents,settled_at FROM jobs.area_run WHERE organization_id=$1
         UNION ALL SELECT 'connect',s.id,s.charged,s.settled_at FROM billing.connect_sale s
           JOIN billing.connect_grant g ON g.id=s.grant_id WHERE g.organization_id=$1
       ), entries AS (
         SELECT source,source_id,count(*) FILTER(WHERE kind='reserve') AS holds,
           count(*) FILTER(WHERE kind='capture') AS captures,count(*) FILTER(WHERE kind='return') AS releases,
           sum(CASE WHEN kind='reserve' THEN cents ELSE -cents END) AS outstanding,
           coalesce(sum(cents) FILTER(WHERE kind='capture'),0) AS paid
         FROM billing.ledger_event WHERE organization_id=$1 AND source IN ('brief','area','connect')
           AND kind IN ('reserve','capture','return') GROUP BY source,source_id
       ) SELECT o.id,e.source_id FROM entries e FULL JOIN orders o ON o.id=e.source_id AND o.source=e.source
         WHERE o.settled_at IS NULL OR e.holds IS DISTINCT FROM 1 OR e.captures>1 OR e.releases>1
           OR e.outstanding<>0 OR e.paid IS DISTINCT FROM o.cost`,
      [org],
    )
    assert.deepEqual(rows, [])
    const limits = await cash.query(
      `SELECT b.id FROM billing.counter c JOIN billing.budget b ON b.id=c.budget
       WHERE b.unit='cents' AND (c.reserved<>0 OR c.consumed<0 OR c.consumed>b.maximum)`,
    )
    assert.deepEqual(limits.rows, [])
    return paid
  }
}

async function limits(t: Cloud, run: Run) {
  const { org, owner, cash, fixture } = t
  await cash.query('UPDATE app.customer SET name=$1 WHERE id=$2 AND organization_id=$3', [
    'Garden',
    fixture.customerA,
    org,
  ])
  const budget = async (cents: number, daily = false) => {
    const me = await access(cash, org, owner.subject)
    const result = await run(
      owner,
      daily ? 'billing.daily_limit($1,$2,$3,$4)' : "billing.client_budget($1,$2,$3,'customer',$4,$5)",
      daily ? [...me, cents] : [...me, fixture.customerA, cents],
    )
    assert.deepEqual(result, { organizationId: org })
  }
  const check = async (held: number, spent: number) => {
    const { rows } = await cash.query(
      `SELECT c.reserved::int AS held,c.consumed::int AS spent,
         c.reserved::bigint+c.consumed<=b.maximum AS fits FROM billing.counter c
       JOIN billing.budget b ON b.id=c.budget WHERE b.kind='customer' AND b.subject=$1
       AND b.unit='cents' AND b.period='monthly' AND c."window"='monthly'`,
      [fixture.customerA],
    )
    assert.deepEqual(rows, [{ held, spent, fits: true }])
  }
  return { budget, check }
}

async function inlineHolds(stack: AsyncDisposableStack, t: Cloud) {
  const tryLimit = await beforeCommit(stack, t)
  return async (kind: 'area_run' | 'company_brief', id: string, first: boolean) => {
    const me = await access(t.cash, t.org, t.owner.subject)
    const site = () =>
      tryLimit(t.owner, "billing.client_budget($1,$2,$3,'workspace',$4,200)", [...me, t.a])
    const day = () => tryLimit(t.owner, 'billing.daily_limit($1,$2,$3,500)', me)
    await t.cash.query('BEGIN')
    try {
      const held = await t.cash.query(
        `SELECT FROM jobs.${kind} WHERE id=$1 AND organization_id=$2 AND settled_at IS NULL FOR NO KEY UPDATE`,
        [id, t.org],
      )
      assert.equal(held.rowCount, 1)
      assert.deepEqual(await site(), { error: 'conflict' })
      if (first) assert.deepEqual(await day(), { error: 'conflict' })
    } finally {
      await t.cash.query('ROLLBACK')
    }
    assert.deepEqual(await site(), { organizationId: t.org })
    assert.deepEqual(
      await tryLimit(t.owner, "billing.client_budget($1,$2,$3,'customer',$4,0)", [
        ...me,
        t.fixture.customerA,
      ]),
      { error: 'conflict', reason: 'budget_held' },
    )
    if (first) assert.deepEqual(await day(), { organizationId: t.org })
  }
}

async function analysis(stack: AsyncDisposableStack) {
  const t = await agreedCloud(stack)
  const { cash, owner, a, app, worker } = t
  const site = await analysing({ app, worker, admin: cash, owner, a })
  await site.pages(['/'])
  await setPurchaseChannel(cash, {
    channel: 'cloud',
    supplier: 'openrouter',
    open: true,
    by: 'operator',
  })
  const accountHash = await value<string>(cash, 'billing.model_account()')
  await t.agree({ supplier: 'openrouter', products: ['agent'], accountHash })
  const preview = async (round: number) => {
    site.html.set('/', `<p>Wir verkaufen Gartenmöbel der Serie ${round}.</p>`)
    const { previewId, maximumCents } = await site.quote()
    return () => site.service.start(owner, a, { previewId, maximumCents, confirmed: true })
  }
  return { ...t, site, preview }
}

async function relay(t: Cloud, run: Run) {
  const { cash, owner, org } = t
  const accountHash = hash('account')
  await t.agree({
    channel: 'connect',
    accountHash,
    products: ['organic'],
    uses: ['wallet', 'connect', 'app', 'export'],
  })
  await setPurchaseChannel(cash, {
    channel: 'connect',
    supplier: 'dataforseo',
    open: true,
    by: 'operator',
  })
  await limitConnect(cash, 1000, 'test')
  return async () => {
    const id = randomUUID()
    const installation = randomUUID()
    const challenge = hash('v-' + id)
    await run(undefined, 'billing.connect_pair_open($1)', [
      { id, installation, epoch: randomUUID(), ...key(id), challenge, origin: 'https://a.example' },
    ])
    const me = await access(cash, org, owner.subject)
    assert.equal(
      await run(owner, "billing.connect_pair_decide($1,$2,$3,$4,true,1000,NULL,'Garden')", [...me, id]),
      'approved',
    )
    const { id: gid } = await run<{ id: string }>(undefined, 'billing.connect_pair_collect($1,$2,$3)', [
      id,
      challenge,
      hash(id),
    ])
    const caller = [gid, installation, hash(id)]
    const preview = () =>
      run<{ stopped: string | null }>(undefined, "billing.connect_link_status($1,$2,$3,'[]')", caller)
    const buy = (op: string) =>
      run<{ state: string; saleId: string; reason?: string }>(
        undefined,
        `billing.connect_sale_open($1,$2,$3,$4,$5,'organic','dataforseo',$6,$7,3,2)`,
        [...caller, op, hash(op), accountHash, { externalUsd: '0.02' }],
      )
    const change = async (other: Run, action: 'end' | 'pause' | 'resume') =>
      other(owner, 'billing.connect_link_change($1,$2,$3,$4,$5)', [
        ...(await access(cash, org, owner.subject)),
        gid,
        action,
      ])
    const send = (op: string) =>
      run<{ state: string }>(
        undefined,
        "billing.connect_part_open($1,$2,$3,$4,1,$5,'serp/google/organic/live/advanced','{}',0.02)",
        [...caller, op, hash(op)],
      )
    const deliver = async (op: string, sale: string) => {
      assert.equal((await send(op)).state, 'send')
      assert.equal(await run(undefined, 'billing.connect_sale_ready($1)', [sale]), true)
      assert.equal(
        await run(undefined, "billing.connect_part_close($1,1,'answered',0.01,$2,$3)", [
          sale,
          JSON.stringify([{ id: op, usd: '0.01' }]),
          JSON.stringify({ result: [] }),
        ]),
        true,
      )
      const read = await run<{ state: string }>(undefined, 'billing.connect_part_read($1,$2,$3,$4,1)', [
        ...caller,
        op,
      ])
      assert.equal(read.state, 'answered')
    }
    return { gid, preview, buy, change, send, deliver }
  }
}

const close = (run: Run, sale: string, paid: boolean) =>
  run<boolean>(undefined, 'billing.connect_sale_close($1,$2,$3,$4,$5,false,$6)', [
    sale,
    paid ? 'completed' : 'failed',
    paid ? 2 : 0,
    paid ? 1 : 0,
    paid ? '0.01' : '0',
    { state: paid ? 'completed' : 'failed' },
  ])

await test('Connect and website analysis share a wallet, daily and monthly limits', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await analysis(stack)
  const run = await role(stack, t.urls.app, t.epoch)
  const other = await role(stack, t.urls.app, t.epoch)
  const connect = await relay(t, run)
  const link = await connect()
  const { budget } = await limits(t, other)
  await budget(500, true)
  const audit = await accounting(t)
  const pair = races(t, 25101)
  let charged = 0
  for (let i = 0; i <= 50; i++) {
    const start = await t.preview(i)
    const op = randomUUID()
    const [sale, result] = await pair(i, () => link.buy(op), start)
    assert.equal(sale.state, 'open')
    assert.ok(result.run)
    assert.equal((await t.wallet())!.reserved, 3 + (result.run.maximumCents ?? NaN))
    assert.equal((await link.buy(op)).state, 'repeat')
    await link.deliver(op, sale.saleId)
    const settled = await pair(
      i,
      () => close(run, sale.saleId, true),
      () => close(other, sale.saleId, true),
    )
    assert.deepEqual([...settled].sort(), [false, true])
    await t.site.group()
    const end = await t.site.status(result.run.id)
    assert.equal(end.state, 'completed')
    assert.ok(end.chargedCents)
    charged += 2 + end.chargedCents
    assert.equal(await audit(), charged)
  }
})

await test('funding approval and operator credit wait for the payer before team changes', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await agreedCloud(stack)
  await t.cash.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [t.owner.subject])
  const run = await role(stack, t.urls.app, t.epoch)
  const draft = await beforeCommit(stack, t)
  const { budget } = await limits(t, run)
  const audit = await accounting(t)
  const pair = races(t, 25107)
  const credit = () =>
    draft<{ availableCents: number }>(t.owner, "app.operator_credit($1,$2,1,'Adjustment')", [
      t.org,
      randomUUID(),
    ])
  const initial = await t.wallet()
  assert.ok(initial)
  for (let i = 0; i <= 50; i++) {
    const [result] = await pair(i, credit, () => budget(500 - i))
    assert.equal(result.availableCents, initial.balance + 1)
    await pair(
      i,
      () => t.bank.approve(),
      () => budget(600 - i, true),
    )
    assert.equal(await audit(), 0)
  }
})

await test('customer budget at admission and daily limit at settlement of a website analysis', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await analysis(stack)
  const run = await role(stack, t.urls.app, t.epoch)
  const { budget, check } = await limits(t, run)
  const audit = await accounting(t)
  const pair = races(t, 25102)
  const holds = await inlineHolds(stack, t)
  let spent = 0
  for (let i = 0; i <= 50; i++) {
    const start = await t.preview(i)
    const [result] = await pair(i, start, () => budget(400 - i))
    assert.ok(result.run)
    await check(result.run.maximumCents ?? NaN, spent)
    await holds('company_brief', result.run.id, i === 0)
    await pair(
      i,
      () => t.site.group(),
      () => budget(500 - i, true),
    )
    const end = await t.site.status(result.run.id)
    assert.equal(end.state, 'completed')
    assert.ok(end.chargedCents)
    spent += end.chargedCents
    await check(0, spent)
    assert.equal(await audit(), spent)
  }
})

await test('customer budget and a local measurement bind and release the same amount once', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await hosted(stack)
  // Use the area fixture's noon for the first day of the budget as well.
  const definition = await value<string>(
    t.cash,
    "pg_get_functiondef('billing.daily_limit_direct(uuid,text,integer,integer)'::regprocedure)",
  )
  assert.match(definition, /clock_timestamp\(\)/)
  await t.cash.query(definition.replaceAll('clock_timestamp()', 'jobs.test_clock()'))
  const run = await role(stack, t.urls.app, t.epoch)
  const { budget, check } = await limits(t, run)
  const audit = await accounting(t)
  const pair = races(t, 25103)
  const holds = await inlineHolds(stack, t)
  let spent = 0
  for (let i = 0; i <= 50; i++) {
    const id = await activate(t.service, t.owner, t.a, AreaGridConfig.parse(single), { maximumRuns: 1 })
    t.supplier.ready = false
    await pair(
      i,
      () => t.tick(),
      () => budget(500 - i * 2),
    )
    const [open] = await t.run(id)
    assert.ok(open)
    assert.equal(open.state, 'running')
    await check(open.maximum, spent)
    await holds('area_run', id, true)
    t.supplier.ready = true
    await pair(
      i,
      () => t.tick(5),
      () => budget(499 - i * 2),
    )
    const [closed] = await t.run(id)
    assert.ok(closed)
    assert.equal(closed.state, 'ready')
    assert.ok(closed.cost)
    spent += closed.cost
    await check(0, spent)
    assert.equal(await audit(), spent)
  }
})

await test('archiving a payer and admitting a sale take wallet and grant in the same order', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await agreedCloud(stack)
  const run = await role(stack, t.urls.app, t.epoch)
  const owner = await role(stack, t.urls.app, t.epoch)
  const connect = await relay(t, run)
  const link = await connect()
  const audit = await accounting(t)
  const pair = races(t, 25105)
  const change = async (action: 'archive' | 'restore') => {
    const result = await owner<{ action: string }>(t.owner, 'app.closure_change($1,$2,$3,$4,NULL)', [
      ...(await access(t.cash, t.org, t.owner.subject)),
      { kind: 'organization', target: t.org, action },
    ])
    assert.equal(result.action, action)
  }
  for (let i = 0; i <= 50; i++) {
    const op = randomUUID()
    const [sale] = await pair(
      i,
      () => link.buy(op),
      () => change('archive'),
    )
    assert.deepEqual(await link.buy(randomUUID()), { state: 'refused', reason: 'link' })
    if (sale.state === 'open') {
      assert.equal((await link.send(op)).state, 'refused')
      assert.equal(await close(run, sale.saleId, false), true)
      assert.equal(await close(run, sale.saleId, false), false)
    } else assert.deepEqual(sale, { state: 'refused', reason: 'link' })
    await change('restore')
    assert.equal(await audit(), 0)
  }
})

await test('pausing or disconnecting a link orders admission, dispatch and replay', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await agreedCloud(stack)
  const run = await role(stack, t.urls.app, t.epoch)
  const other = await role(stack, t.urls.app, t.epoch)
  const connect = await relay(t, run)
  const pair = races(t, 25104)
  const audit = await accounting(t)
  const link = await connect()
  const refused = { state: 'refused', reason: 'link' }
  // An admission waiting for the payer must not hold the grant against a pause.
  const waiting = await barrier(
    t.cash,
    walletLock,
    t.org,
    1,
    () => link.buy(randomUUID()),
    async () => {
      await t.cash.query(grantLock + ' NOWAIT', [link.gid])
      await t.cash.query(
        "UPDATE billing.connect_grant SET held='paused',held_at=billing.now_ms() WHERE id=$1",
        [link.gid],
      )
    },
  )
  assert.deepEqual(waiting, refused)
  assert.equal(await link.change(other, 'resume'), 'changed')
  for (let i = 0; i <= 50; i++) {
    const l = await connect()
    assert.equal((await l.preview()).stopped, null)
    const op = randomUUID()
    const [sale, paused] = await pair(
      i,
      () => l.buy(op),
      () => l.change(other, 'pause'),
      grantLock,
      l.gid,
    )
    assert.equal(paused, 'changed')
    assert.deepEqual(await l.buy(randomUUID()), refused)
    if (sale.state === 'open') {
      assert.equal((await l.send(op)).state, 'refused')
      assert.equal(await close(run, sale.saleId, false), true)
      assert.equal(await close(run, sale.saleId, false), false)
    } else assert.deepEqual(sale, refused)
    assert.equal(await l.change(other, 'resume'), 'changed')
    const next = randomUUID()
    const accepted = await l.buy(next)
    assert.equal(accepted.state, 'open')
    const [part, ended] = await pair(
      i,
      () => l.send(next),
      () => l.change(other, 'end'),
      grantLock,
      l.gid,
    )
    assert.equal(ended, 'changed')
    assert.deepEqual(await l.buy(randomUUID()), refused)
    assert.equal(await run(undefined, 'billing.connect_sale_ready($1)', [accepted.saleId]), false)
    if (part.state === 'send') {
      assert.equal((await l.send(next)).state, 'repeat')
      assert.equal(
        await run(undefined, "billing.connect_part_close($1,1,'failed',0,'[]',NULL)", [accepted.saleId]),
        true,
      )
    } else assert.equal(part.state, 'refused')
    assert.equal(await close(run, accepted.saleId, false), true)
    assert.equal(await close(run, accepted.saleId, false), false)
    assert.equal(await audit(), 0)
  }
})

await test('cancelling while the paid website answer arrives takes the site before the job', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await analysis(stack)
  const audit = await accounting(t)
  const pair = races(t, 25108)
  let spent = 0
  for (let i = 0; i <= 50; i++) {
    const start = await t.preview(i)
    const { run } = await start()
    assert.ok(run)
    const sent = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<string>()
    t.site.play.reply = () => {
      sent.resolve()
      return answer.promise
    }
    const done = t.site.group()
    assert.equal(await Promise.race([sent.promise.then(() => true), done.then(() => false)]), true)
    const finish = async () => {
      answer.resolve(await t.site.answers())
      await done
    }
    const cancel = async () => {
      try {
        await t.site.service.cancel(t.owner, t.a, { id: run.id })
        return 'cancelled'
      } catch (error) {
        assert.ok(error instanceof Fault)
        assert.equal(error.code, 'not_found')
        return 'completed'
      }
    }
    const [, state] = await pair(
      i,
      finish,
      cancel,
      'SELECT FROM app.workspace WHERE id=$1 FOR UPDATE',
      t.a,
    )
    const result = await t.site.status(run.id)
    assert.equal(result.state, state)
    assert.ok(result.chargedCents)
    spent += result.chargedCents
    assert.equal(await audit(), spent)
  }
})

await test('a zero customer budget stops a confirmed preview before admission', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await analysis(stack)
  const run = await role(stack, t.urls.app, t.epoch)
  const { budget, check } = await limits(t, run)
  const audit = await accounting(t)
  const start = await t.preview(0)
  let seed = 25109
  for (let i = 0; i <= 50; i++) {
    if (i) await budget(200)
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    // Queue the pause first, then confirm the still valid preview while both wait.
    await barrier(t.cash, walletLock, t.org, 2, async () => {
      const confirm = async () => {
        await blocked(t.cash, 1)
        if (i) await delay(seed >>> 29)
        await assert.rejects(start, { code: 'limit_reached' })
      }
      await Promise.all([budget(0), confirm()])
    })
    await check(0, 0)
    assert.equal(await audit(), 0)
  }
  assert.equal(t.site.sent.length, 0)
})

await test('loss of buying rights before admission and while the dispatch waits', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await analysis(stack)
  const { cash, owner, org, a } = t
  const run = await role(stack, t.urls.app, t.epoch)
  const worker = await role(stack, t.urls.worker, t.epoch)
  const audit = await accounting(t)
  const allowance = async (cents: number) => {
    const result = await run(owner, 'app.set_spending($1,$2,$3,$4,$5)', [
      ...(await access(cash, org, owner.subject)),
      t.editor.subject,
      cents,
    ])
    assert.deepEqual(result, { organizationId: org })
  }
  await allowance(200)
  const start = await t.preview(0)
  const { id } = await t.site.start(t.editor)
  const job = await run<{ id: string; generation: string }>(undefined, 'jobs.next_knowledge()')
  assert.equal(job.id, id)
  const fetched = await worker<{ id: string }>(undefined, 'jobs.fetch_knowledge()')
  assert.equal(fetched.id, id)
  const args = [id, job.generation, a, org]
  const check = 'jobs.check_knowledge($1,$2,$3,$4,true)'
  const dispatch = await beforeCommit(stack, t)
  const pair = races(t, 25106)
  // A pre-commit dispatch never leaves the server. Keep the same generation for each interleaving.
  const probe = () => dispatch<boolean>(undefined, check, args)
  const toggle = async (enabled: boolean) =>
    changeModule(t.app, owner, a, {
      feature: 'knowledge',
      level: 'organization',
      enabled,
      version: await value<number>(cash, 'modules_version::int FROM app.organization WHERE id=$1', [
        org,
      ]),
    })
  const modules = "SELECT pg_advisory_xact_lock(hashtext('cf.modules'),hashtext($1))"
  for (let i = 0; i <= 50; i++) {
    assert.equal(await probe(), true)
    await pair(i, probe, () => toggle(false), modules)
    assert.equal(await probe(), false)
    await toggle(true)
    assert.equal(await probe(), true)
    await pair(i, probe, () => allowance(0))
    assert.equal(await probe(), false)
    await allowance(200)
  }
  const allowed = await barrier(
    cash,
    "UPDATE app.membership SET role='member',level='read' WHERE organization_id=$1",
    org,
    1,
    () => run(undefined, check, args),
  )
  assert.equal(allowed, false)
  await assert.rejects(start, { code: 'forbidden' })
  const finish = () =>
    run(undefined, 'jobs.finish_knowledge($1,$2,$3,$4,$5)', [
      ...args,
      { reason: 'no_access', items: [], fingerprints: {} },
    ])
  await finish()
  await finish()
  assert.equal(t.site.sent.length, 0)
  assert.equal(
    await value<number>(cash, 'count(*)::int FROM jobs.company_brief WHERE actor=$1', [
      t.editor.subject,
    ]),
    1,
  )
  assert.equal(await audit(), 0)
})
