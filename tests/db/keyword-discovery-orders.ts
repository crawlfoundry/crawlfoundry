import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import { cancelOrder } from '@crawlfoundry/core'
import { keywordDiscovery as store, type Principal } from '@crawlfoundry/database'
import type { DiscoveryQuote } from '@crawlfoundry/contracts/keyword-discovery'
import type { Cancellation } from '@crawlfoundry/contracts/cancellation'
import { setup } from '../setup.ts'
import { opportunity } from '../../packages/core/src/keyword-discovery-text.ts'
import {
  code,
  daily,
  denied,
  fanout,
  monthly,
  organizationLimit,
  world,
} from './keyword-discovery-fixture.ts'

export async function buyMetricsOnce() {
  await using t = await setup()
  await using w = await world(t)
  const { a, b, owner, other } = t.fixture
  const page = await w.discovery.candidates(owner, a, (await w.start()).number, { pageSize: 200 })
  const metrics = await w.discovery.quote(owner, a, 1, { kind: 'metrics' })
  assert.equal(metrics.payer, 'operator')
  assert.equal(metrics.walletCents, 0)
  assert.ok(metrics.maximumCents > 0 && metrics.purchased === page.total)
  // The organization's default monthly limit applies from the start.
  assert.equal(metrics.budget.remainingCents, 5000)
  assert.equal(w.posts(), 0)
  const consent = {
    id: metrics.id,
    maximumCents: metrics.maximumCents,
    priceVersion: metrics.priceVersion,
    confirmed: true as const,
  }
  assert.equal(
    await code(() => w.discovery.confirm(owner, a, 1, randomUUID(), { ...consent, maximumCents: 1 })),
    'conflict',
  )
  await denied('other → confirm a quote of a', () =>
    w.discovery.confirm(other, a, 1, randomUUID(), consent),
  )
  await denied('owner → confirm a quote of a in b', () =>
    w.discovery.confirm(owner, b, 1, randomUUID(), consent),
  )
  assert.equal(
    await code(() =>
      w.discovery.confirm(t.fixture.grant.identity as Principal, a, 1, randomUUID(), consent),
    ),
    'forbidden',
  )
  const idem = randomUUID()
  const order = await w.discovery.confirm(owner, a, 1, idem, consent)
  assert.equal(order.state, 'queued')
  // A free worker must neither consume a paid delivery nor claim it on its next pass.
  for (const wanted of [order.id, null]) {
    const claimed = await w.worker.process((tx) => store.claim(tx, randomUUID(), wanted, true))
    assert.equal(claimed, null)
  }
  // The same key repeats the answer. The same key for another quote is a conflict.
  assert.equal((await w.discovery.confirm(owner, a, 1, idem, consent)).id, order.id)
  const other1 = await w.discovery.quote(owner, a, 1, {
    kind: 'related',
    modes: ['suggestions'],
    limit: 10,
  })
  assert.equal(
    await code(() =>
      w.discovery.confirm(owner, a, 1, idem, {
        id: other1.id,
        maximumCents: other1.maximumCents,
        priceVersion: other1.priceVersion,
        confirmed: true,
      }),
    ),
    'conflict',
  )
  assert.equal(await code(() => w.discovery.confirm(owner, a, 1, randomUUID(), consent)), 'conflict')
  await w.drain()
  const [done] = (await w.discovery.orders(owner, a, 1)).orders.filter((o) => o.id === order.id)
  assert.equal(done?.state, 'completed')
  assert.ok((done?.chargedCents ?? 0) > 0 && (done?.chargedCents ?? 0) <= metrics.maximumCents)
  assert.equal(done?.heldCents, 0)
  assert.equal(w.posts(), 1)
  // The amount is the receipt in EUR rounded up once: 0.0125 USD × 0.9 = 1.125 ct → 2 ct.
  assert.equal(done?.chargedCents, 2)
  const measured = await w.discovery.candidates(owner, a, 1, { sort: 'volume', desc: true, pageSize: 5 })
  assert.ok((measured.rows[0]?.metrics?.volume ?? 0) > 0)
  assert.ok(measured.rows[0]?.opportunity)
  // The score in SQL equals the explained score, and rows without volume come last.
  const all = await w.discovery.candidates(owner, a, 1, { sort: 'volume', desc: false, pageSize: 200 })
  // Quick filters return exactly the rows their count announces.
  const easy = await w.discovery.candidates(owner, a, 1, { tab: 'easy', pageSize: 200 })
  assert.equal(easy.total, all.counts.tabs.easy)
  assert.ok(easy.rows.every((r) => r.metrics?.difficulty != null && r.metrics.difficulty < 30))
  const loud = await w.discovery.candidates(owner, a, 1, { tab: 'volume', pageSize: 200 })
  assert.equal(loud.total, all.counts.tabs.volume)
  assert.ok(loud.rows.every((r) => (r.metrics?.volume ?? 0) >= 100))
  const near = await w.discovery.candidates(owner, a, 1, { tab: 'chances', pageSize: 200 })
  assert.equal(near.total, all.counts.tabs.chances)
  assert.ok(near.rows.every(({ position: p }) => p && p.position >= 4 && p.position <= 20))
  // Rows without own clicks come last in either direction.
  for (const desc of [true, false]) {
    const { rows } = await w.discovery.candidates(owner, a, 1, { sort: 'clicks', desc, pageSize: 200 })
    const clicks = rows.map(
      ({ provenance }) => provenance.find((from) => from.source === 'search_console')?.clicks ?? null,
    )
    const known = clicks.filter((count) => count !== null)
    assert.ok(clicks.slice(known.length).every((count) => count === null))
    assert.deepEqual(
      known,
      known.toSorted((x, y) => (desc ? y - x : x - y)),
    )
  }
  assert.equal(
    Object.values(all.counts.intents).reduce((sum, n) => sum + n, 0),
    all.rows.filter((r) => r.metrics?.intent).length,
  )
  for (const row of all.rows)
    assert.equal(
      row.opportunity,
      opportunity({
        volume: row.metrics?.volume ?? null,
        difficulty: row.metrics?.difficulty ?? null,
        position: row.position?.position ?? null,
      }).score,
      row.key,
    )
  const volumes = all.rows.map((r) => r.metrics?.volume ?? null)
  assert.equal(volumes.at(-1), null)
  assert.deepEqual(
    volumes.filter((v) => v !== null),
    volumes.filter((v) => v !== null).sort((x, y) => x - y),
  )
  const again = await w.discovery.quote(owner, a, 1, { kind: 'metrics' })
  assert.deepEqual([again.purchased, again.maximumCents, again.reused], [0, 0, page.total])
  // An expired quote never buys.
  await t.admin.query('UPDATE data.discovery_task SET expires_at=$2 WHERE id=$1', [
    other1.id,
    Date.now() - 1,
  ])
  assert.equal(await code(() => w.confirm(owner, a, 1, other1)), 'conflict')
}

export async function raceForBudget() {
  await using t = await setup()
  await using w = await world(t)
  const { a, owner } = t.fixture
  await w.start()
  const q1 = await w.discovery.quote(owner, a, 1, fanout)
  const q2 = await w.discovery.quote(owner, a, 1, fanout)
  assert.ok(q1.maximumCents > 0)
  await organizationLimit(t, q1.maximumCents + Math.floor(q1.maximumCents / 2))
  const budget = await w.discovery.budget(owner, a)
  const day = Math.floor(Date.now() / 86400000)
  assert.deepEqual(daily(budget), {
    scope: 'organization',
    period: 'daily',
    maximumCents: q1.maximumCents + Math.floor(q1.maximumCents / 2),
    usedCents: 0,
    canRaise: true,
    resetsAt: (day + 1) * 86400000,
  })
  assert.equal(monthly(budget)?.maximumCents, 5000)
  const race = await Promise.all([q1, q2].map((q) => code(() => w.confirm(owner, a, 1, q))))
  assert.deepEqual(race.sort(), ['limit_reached', 'ok'])
  // A quote above the rest says so before any consent.
  const over = await w.discovery.quote(owner, a, 1, fanout)
  assert.equal(over.blocked, 'budget')
  // The quote names the limit that stops it and whether this person may raise it.
  assert.deepEqual([over.blocking?.period, over.blocking?.canRaise], ['daily', true])
  await w.drain()
  // Settled: the limit counts the charged amount, the reservation is gone.
  const [order] = (await w.discovery.orders(owner, a, 1)).orders.filter((o) => o.state !== 'quoted')
  const after = await w.discovery.budget(owner, a)
  assert.equal(daily(after)?.usedCents, order?.chargedCents)
  assert.equal(monthly(after)?.usedCents, order?.chargedCents)
  // A lowered monthly limit blocks next and says the owner may raise it.
  await t.admin.query(
    "UPDATE billing.budget SET maximum=$2 WHERE kind='organization' AND subject=$1 AND period='monthly'",
    [t.fixture.org, (order?.chargedCents ?? 0) + 1],
  )
  await t.admin.query(
    "UPDATE billing.budget SET maximum=1000000 WHERE kind='organization' AND subject=$1 AND period='daily'",
    [t.fixture.org],
  )
  const capped = await w.discovery.quote(owner, a, 1, fanout)
  assert.equal(capped.blocked, 'budget')
  assert.deepEqual(
    [capped.blocking?.period, capped.blocking?.canRaise, capped.blocking?.usedCents],
    ['monthly', true, order?.chargedCents],
  )
  assert.equal(await code(() => w.confirm(owner, a, 1, capped)), 'limit_reached')
}

export async function requireWallet() {
  await using t = await setup()
  await using w = await world(t, { channel: 'cloud' })
  const { a, owner } = t.fixture
  await w.start()
  assert.equal(await code(() => w.discovery.quote(owner, a, 1, { kind: 'metrics' })), 'not_configured')
  // A quote stored for a cloud channel is refused at confirmation as well.
  await t.admin.query(
    `INSERT INTO data.discovery_task(id,workspace_id,organization_id,customer_id,run_id,kind,state,plan,
       maximum_cents,actor,created_at,expires_at)
     SELECT $1,r.workspace_id,r.organization_id,s.customer_id,r.id,'metrics','quoted',
       '{"meter":"dataforseo","channel":"cloud","priceVersion":1}',5,$2,$3,$4
     FROM data.discovery_run r JOIN app.workspace s ON s.id=r.workspace_id WHERE r.workspace_id=$5`,
    [randomUUID(), owner.subject, Date.now(), Date.now() + 600000, a],
  )
  const [stored] = (await t.admin.query(`SELECT id FROM data.discovery_task WHERE kind='metrics'`))
    .rows as { id: string }[]
  const priceVersion = (
    (await t.admin.query(`SELECT version FROM app.provider_setting WHERE kind='dataforseo'`))
      .rows[0] as {
      version: number
    }
  ).version
  await t.admin.query(
    `UPDATE data.discovery_task SET plan=jsonb_set(plan,'{priceVersion}',to_jsonb($2::int)) WHERE id=$1`,
    [stored?.id, priceVersion],
  )
  assert.equal(
    await code(() =>
      w.discovery.confirm(owner, a, 1, randomUUID(), {
        id: stored!.id as DiscoveryQuote['id'],
        maximumCents: 5,
        priceVersion,
        confirmed: true,
      }),
    ),
    'not_configured',
  )
  assert.equal(w.posts(), 0)
}

export async function recoverSupplierLease(context: TestContext) {
  await context.test(
    'a late receipt keeps the bill but cannot mark a lost delivery complete',
    async () => {
      await using t = await setup()
      let order = ''
      await using w = await world(t, {
        dataforseo: async (_, reply) => {
          await w.expire(order)
          return reply()
        },
      })
      const { a, owner } = t.fixture
      await w.start()
      order = (await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, { kind: 'metrics' })))
        .id
      // First step: the request leaves, the lease is gone before the rows are stored.
      assert.equal(await w.runner.step(), true)
      assert.equal(w.posts(), 1)
      // Second step: the takeover sees the receipt and sends nothing.
      await w.drain()
      assert.equal(w.posts(), 1)
      const [done] = (await w.discovery.orders(owner, a, 1)).orders
      assert.equal(done?.state, 'failed')
      assert.equal((await w.discovery.get(owner, a, 1)).measured, 0)
      assert.equal(done?.chargedCents, 2)
      const sends = await t.admin.query(
        'SELECT state,cost_eur::text AS cost FROM data.discovery_send WHERE task_id=$1',
        [order],
      )
      assert.deepEqual(sends.rows, [{ state: 'answered', cost: '0.0112500000' }])
    },
  )
  await context.test(
    'without a receipt the order ends unresolved and holds its maximum for a day',
    async () => {
      await using t = await setup()
      let order = ''
      await using w = await world(t, {
        dataforseo: async () => {
          await w.expire(order)
          throw new Error('socket hang up')
        },
      })
      const { a, owner } = t.fixture
      await w.start()
      const quote = await w.discovery.quote(owner, a, 1, { kind: 'metrics' })
      await organizationLimit(t, 100000)
      order = (await w.confirm(owner, a, 1, quote)).id
      await w.drain()
      assert.equal(w.posts(), 1)
      const [done] = (await w.discovery.orders(owner, a, 1)).orders
      assert.equal(done?.state, 'unresolved')
      assert.equal(done?.chargedCents, 0)
      assert.ok((done?.heldCents ?? 0) > 0 && (done?.heldCents ?? 0) <= quote.maximumCents)
      assert.ok((done?.heldUntil ?? 0) > Date.now() + 23 * 3600000)
      assert.equal(daily(await w.discovery.budget(owner, a))?.usedCents, quote.maximumCents)
      // A run with an open hold stays.
      assert.equal(await code(() => w.discovery.remove(owner, a, 1)), 'conflict')
      // After the deadline the customer hold ends. Nothing is ever sent again.
      await t.admin.query('UPDATE data.discovery_task SET held_until=1 WHERE id=$1', [order])
      assert.equal((await w.runner.sweep()).released, 1)
      const [released] = (await w.discovery.orders(owner, a, 1)).orders
      assert.deepEqual([released?.state, released?.heldCents], ['unresolved', 0])
      assert.equal(daily(await w.discovery.budget(owner, a))?.usedCents, 0)
      await w.drain()
      assert.equal(w.posts(), 1)
    },
  )
}

export async function recoverAiLease() {
  await using t = await setup()
  let order = ''
  await using w = await world(t, {
    ai: async (_, reply) => {
      await w.expire(order)
      return reply()
    },
  })
  const { a, owner } = t.fixture
  await w.start()
  const quote = await w.discovery.quote(owner, a, 1, fanout)
  order = (await w.confirm(owner, a, 1, quote)).id
  assert.equal(await w.runner.step(), true)
  assert.equal(w.ai.length, 1)
  await w.drain()
  // The late receipt proves the cost, never that a matrix cell was delivered.
  const prompts = quote.purchased
  assert.equal(w.ai.length, prompts)
  const [done] = (await w.discovery.orders(owner, a, 1)).orders
  assert.equal(done?.state, 'failed')
  assert.equal(done?.chargedCents, 2)
  assert.deepEqual((await w.discovery.fanout(owner, a, 1)).cells, [])
  const sends = await t.admin.query(
    `SELECT count(*)::int AS n,count(*) FILTER (WHERE state='answered')::int AS answered
     FROM data.discovery_send WHERE task_id=$1`,
    [order],
  )
  assert.deepEqual(sends.rows[0], { n: prompts, answered: prompts })
}

export async function cancelDuringRun() {
  await using t = await setup()
  const { a, owner, editor, reader, other } = t.fixture
  let order = ''
  let posts = 0
  let stopped: Cancellation | undefined
  const stored = async () =>
    (
      await t.admin.query<{ n: number }>(
        `SELECT (SELECT count(*) FROM data.discovery_candidate)+(SELECT count(*) FROM data.discovery_metric) AS n`,
      )
    ).rows[0]?.n
  let before: number | undefined
  await using w = await world(t, {
    dataforseo: async (_, reply) => {
      if (++posts === 2) {
        before = await stored()
        // Neither another organization, a reader nor an editor who did not start it.
        assert.equal(await code(() => cancelOrder(t.app, other, a, 'discovery', order)), 'not_found')
        assert.equal(await code(() => cancelOrder(t.app, reader, a, 'discovery', order)), 'forbidden')
        assert.equal(await code(() => cancelOrder(t.app, editor, a, 'discovery', order)), 'forbidden')
        stopped = await cancelOrder(t.app, owner, a, 'discovery', order)
      }
      return reply()
    },
  })
  await w.start()
  const quote = await w.discovery.quote(owner, a, 1, {
    kind: 'related',
    modes: ['related', 'suggestions'],
    limit: 10,
  })
  order = (await w.confirm(owner, a, 1, quote)).id
  await w.drain()
  assert.equal(posts, 2)
  // The first answer is charged: 0.0125 USD × 0.9 = 1.125 ct, rounded up once.
  assert.deepEqual(stopped, {
    kind: 'discovery',
    id: order,
    state: 'cancelled',
    cancelled: true,
    chargedCents: 2,
    releasedCents: quote.maximumCents - 2,
    heldCents: 0,
  })
  // Repeating it answers the same settlement.
  assert.deepEqual(await cancelOrder(t.app, owner, a, 'discovery', order), stopped)
  const [done] = (await w.discovery.orders(owner, a, 1)).orders.filter((o) => o.id === order)
  assert.deepEqual(
    [done?.state, done?.chargedCents, done?.heldCents, done?.issue],
    ['cancelled', 2, 0, null],
  )
  // The late answer is recorded for the reconciliation, its rows are not stored.
  assert.equal(await stored(), before)
  assert.deepEqual(
    (
      await t.admin.query('SELECT step,state FROM data.discovery_send WHERE task_id=$1 ORDER BY step', [
        order,
      ])
    ).rows,
    [
      { step: 0, state: 'answered' },
      { step: 1, state: 'answered' },
    ],
  )
  // Nothing stays reserved and nothing is sent again.
  assert.equal(monthly(await w.discovery.budget(owner, a))?.usedCents, 2)
  await w.drain()
  assert.equal(posts, 2)
}
