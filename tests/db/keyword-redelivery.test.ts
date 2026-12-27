import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { test } from 'node:test'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { keywordOrderService } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import {
  processKeywordOrder,
  redeliverBlockedOrder,
  redeliverKeywordOrder,
} from '@crawlfoundry/core/worker'
import { keywordWork } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { RoleEvidence } from '../../deploy/recovery-roles.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { confirmation, exampleRates, orderFixture } from '../keyword-orders.ts'
import { rankings } from '../keyword-supplier.ts'
import { redeliveryOperator } from './area-redelivery-operator.ts'

await test('supplement settled rankings only through their original GET, without settling or purchasing again', async (ctx) => {
  await using f = await orderFixture(exampleRates({ channel: 'selfhost' }))
  const { db, site } = f
  const { owner, a, b, org, customerA } = site.fixture
  const config = productionSupplier.parse({
    provider: 'dataforseo',
    organizationId: org,
    workspaceId: a,
    customerId: customerA,
    grantId: randomUUID(),
    keepCopy: true,
    validUntil: Date.now() + 3600000,
    priceVersion: 1,
    dailyBudgetCents: 100,
    eurPerUsd: '0.95',
    login: 'test@example.org',
    password: randomUUID(),
    keywords: true,
  })
  const mock = rankings()
  const restored: string[] = []
  let mode: 'initial' | 'echo' | 'cheap' | 'free' | 'conflict' | 'group' | 'settled' = 'initial'
  const originalTimes = new Map<string, string>()
  let staleAmount = false
  let silent: string[] = []
  const transport = async (req: ProviderRequest) => {
    if (mode !== 'initial' && mode !== 'group') {
      assert.equal(req.method, 'GET')
      assert.equal(req.body, undefined)
      assert.match(
        req.url,
        /^https:\/\/api\.dataforseo\.com\/v3\/serp\/google\/organic\/task_get\/advanced\/[a-f0-9-]{36}$/,
      )
      restored.push(req.url)
    }
    if (req.url.endsWith('/appendix/user_data')) return priceReply()
    const envelope = JSON.parse(await mock.simulate(req)) as {
      cost: number
      tasks: {
        cost: number
        data: { keyword: string }
        result:
          | {
              datetime: string
              items: { url: string; page: number }[]
              pages_count: number
            }[]
          | null
      }[]
    }
    const key = envelope.tasks[0]?.data.keyword
    if ((mode === 'settled' && key === 'Timeout') || silent.includes(key ?? '')) throw Error('timeout')
    const price =
      mode === 'group'
        ? 0.00465
        : mode === 'settled'
          ? key === 'Kurz' && !staleAmount
            ? 0.0015
            : 0.00465
          : mode === 'free'
            ? 0
            : mode === 'conflict'
              ? 0.001
              : mode === 'cheap'
                ? 0.0003
                : 0.0006
    envelope.cost = price * envelope.tasks.length
    for (const task of envelope.tasks) {
      task.cost = price
      const result = task.result?.[0]
      if (result && mode === 'group') originalTimes.set(task.data.keyword, result.datetime)
      if (result && (mode === 'initial' || (mode === 'group' && key !== 'Bestand')))
        Object.assign(result, { language_code: 'xx' })
      if (result && mode === 'settled') {
        result.datetime = originalTimes.get(task.data.keyword)!
        if (key === 'Kurz') {
          result.pages_count = 3
          result.items = result.items.slice(0, 30)
          for (const [index, row] of result.items.entries()) row.page = 1 + Math.floor(index / 10)
          Object.assign(result, { items_count: result.items.length })
        }
      }
      if (result && mode === 'free') {
        result.pages_count = 1
        for (const row of result.items) row.page = 1
        result.items[4]!.url = 'file:///not-a-search-result'
      }
    }
    return JSON.stringify(envelope)
  }
  const source = keywordSource(config, transport)!
  const worker = await f.worker()
  const service = keywordOrderService(site.db, source.rates)
  const order = async (term: string) => {
    mode = 'initial'
    const q = await service.quote(owner, a, {
      targets: await f.add([term]),
      kind: 'tracking',
      depth: 10,
      fresh: true,
    })
    await service.admit(owner, a, randomUUID(), confirmation(q))
    const job = KeywordDelivery.parse({ v: 1, id: q.id, organizationId: org, workspaceId: a })
    await processKeywordOrder(worker, job, source)
    await db.query('UPDATE jobs.keyword_order SET next_check_at=0 WHERE id=$1', [q.id])
    assert.equal(await processKeywordOrder(worker, job, source), 'failed')
    return job
  }
  const authorize = () => Promise.resolve(true)
  const settled = async (id: string) =>
    (
      await db.query<Record<string, unknown>>(
        `SELECT j.state,j.charged,j.delivered,j.receipt,j.settled_at,
      (SELECT jsonb_agg(b ORDER BY entry) FROM billing.keyword_journal b WHERE order_id=j.id) AS journal,
      (SELECT jsonb_agg(h ORDER BY budget) FROM billing.keyword_hold h WHERE order_id=j.id) AS holds
      FROM jobs.keyword_order j WHERE j.id=$1`,
        [id],
      )
    ).rows
  const job = await order('Blume')
  const inspect = (workspace: string, email = 'owner@demo.example', order: string = job.id) =>
    maintain(site.urls.migrate, site.epoch, {
      action: 'check-redelivery',
      email,
      organization: org,
      workspace,
      order,
    })
  await assert.rejects(inspect(a))
  await db.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  assert.deepEqual(await inspect(a), { eligible: true })
  assert.deepEqual(await inspect(b), { eligible: false })
  await assert.rejects(inspect(a, 'another@example.org'))
  const { cli, ref } = await redeliveryOperator(ctx, site, 'keyword', job.id)
  await assert.rejects(inspect(a, 'another@example.org', ref))
  assert.deepEqual(await inspect(b, undefined, ref), { eligible: false })
  assert.deepEqual(cli(ref.slice(1), false, '--review-all', '--confirm'), [])
  assert.equal(cli('0'.repeat(64), false, '--confirm').length, 1)
  const [preflight, args] = cli(ref, true, '--review-all', '--confirm')
  assert.deepEqual(preflight, {
    action: 'check-redelivery',
    email: 'owner@demo.example',
    organization: org,
    workspace: a,
    order: ref,
  })
  assert.ok(
    Array.isArray(args) &&
      args.includes('CF_ORDER_REF=' + ref) &&
      args.includes('CF_REVIEW_TICKETS=all'),
  )
  assert.ok(!JSON.stringify(args).includes(job.id))
  const targetEpoch = randomUUID()
  const journal = async () => {
    const snapshot = RoleEvidence.parse({
      mode: 'source',
      sourceEpoch: site.epoch,
      roles: await maintain(site.urls.migrate, site.epoch, { action: 'recovery-roles', targetEpoch }),
    })
    assert.equal(snapshot.mode, 'source')
    return snapshot.roles
  }
  const original = await journal()
  const before = await settled(job.id)
  mode = 'free'
  const run = () => redeliverKeywordOrder(worker, job, source, authorize)
  assert.equal(await redeliverKeywordOrder(worker, { ...job, workspaceId: b }, source, authorize), null)
  assert.equal(
    await redeliverKeywordOrder(
      worker,
      job,
      keywordSource({ ...config, grantId: randomUUID() }, transport)!,
      authorize,
    ),
    null,
  )
  assert.equal(await redeliverKeywordOrder(worker, job, source, () => Promise.resolve(false)), null)
  assert.equal(restored.length, 0)
  const raced = await Promise.all([run(), run()])
  assert.deepEqual(raced.filter(Boolean), [{ checked: 1, saved: 1, partial: 0, unavailable: 0 }])
  assert.equal(await run(), null)
  assert.equal(restored.length, 1)
  assert.deepEqual(await settled(job.id), before)
  assert.deepEqual(await journal(), original)
  assert.deepEqual(
    (
      await db.query(
        "SELECT depth,position,value->'unknown' AS unknown FROM data.keyword_reading WHERE order_id=$1",
        [job.id],
      )
    ).rows,
    // The unreadable fifth place keeps its number, the list around it counts.
    [{ depth: 10, position: 3, unknown: [5] }],
  )
  assert.equal(
    (
      await db.query("SELECT FROM app.system_event WHERE target=$1 AND event='keyword_redelivered'", [
        job.id,
      ])
    ).rowCount,
    1,
  )
  const stale = await order('Baum')
  mode = 'conflict'
  assert.equal(await redeliverKeywordOrder(worker, stale, source, authorize), null)
  const old = await db.query<{ generation: number; scope_key: string }>(
    'SELECT generation,scope_key FROM jobs.keyword_order WHERE id=$1',
    [stale.id],
  )
  const lease = keywordWork.redelivery(worker, stale, old.rows[0]!.scope_key, source.rates)
  await db.query('UPDATE jobs.keyword_order SET lease_until=0 WHERE id=$1', [stale.id])
  assert.equal(await lease.save(old.rows[0]!.generation, []), null)
  mode = 'echo'
  let valid = 0
  assert.equal(
    await redeliverKeywordOrder(worker, stale, source, () => Promise.resolve(++valid < 3)),
    null,
  )
  assert.equal(
    (await db.query('SELECT FROM data.keyword_reading WHERE order_id=$1', [stale.id])).rowCount,
    0,
  )
  await db.query('UPDATE jobs.keyword_order SET lease_until=0 WHERE id=$1', [stale.id])
  assert.deepEqual(await redeliverKeywordOrder(worker, stale, source, authorize), {
    checked: 1,
    saved: 1,
    partial: 0,
    unavailable: 0,
  })
  assert.equal(mock.calls.filter((method) => method === 'POST').length, 2)
  // A complete, independently restored observation avoids a new charge.
  const reread = async (id: string) => {
    const { rows } = await db.query<{ id: string; version: number }>(
      "SELECT id,version FROM data.keyword WHERE id IN (SELECT (t->>'id')::uuid FROM jobs.keyword_order o, jsonb_array_elements(o.receipt->'tickets') t WHERE o.id=$1)",
      [id],
    )
    return rows.map(({ id, version }) => ({ id: KeywordId.parse(id), version }))
  }
  const reuse = await service.quote(owner, a, {
    targets: await reread(stale.id),
    kind: 'serp',
    depth: 10,
    fresh: false,
  })
  assert.equal(reuse.items[0]?.unit, null)
  assert.equal(reuse.externalUsd, '0')
  const app = new Client({ connectionString: site.urls.app })
  await app.connect()
  try {
    await assert.rejects(
      app.query("SELECT jobs.claim_redelivery($1,$2,$3,'','{}',true)", [stale.id, a, org]),
      { code: '42501' },
    )
  } finally {
    await app.end()
  }

  mode = 'group'
  const selected = await f.add(['Bestand', 'Erfolg', 'Kurz', 'Timeout'])
  const quote = await service.quote(owner, a, {
    targets: selected,
    kind: 'tracking',
    depth: 100,
    fresh: true,
  })
  await service.admit(owner, a, randomUUID(), confirmation(quote))
  const group = KeywordDelivery.parse({ v: 1, id: quote.id, organizationId: org, workspaceId: a })
  await processKeywordOrder(worker, group, source)
  await db.query('UPDATE jobs.keyword_order SET next_check_at=0 WHERE id=$1', [quote.id])
  assert.equal(await processKeywordOrder(worker, group, source), 'partial')
  assert.equal(
    (await db.query('SELECT FROM data.keyword_reading WHERE order_id=$1', [group.id])).rowCount,
    1,
  )
  const purchased = await settled(quote.id)
  const unadjusted = await journal()
  mode = 'settled'
  const review = () => redeliverKeywordOrder(worker, group, source, authorize, undefined, true)
  const calls = restored.length
  assert.deepEqual(await review(), {
    checked: 3,
    adjusted: 1,
    saved: 2,
    partial: 1,
    unavailable: 1,
    unconfirmed: 1,
  })
  assert.equal(restored.slice(calls).length, 4)
  const adjusted = await journal()
  assert.notEqual(adjusted.keywordJournal, unadjusted.keywordJournal)
  assert.partialDeepStrictEqual(
    await maintain(site.urls.migrate, site.epoch, {
      action: 'retire',
      targetEpoch,
      fingerprint: unadjusted.fingerprint,
    }),
    { retired: false, reason: 'roles_changed' },
  )
  assert.deepEqual(await review(), {
    checked: 3,
    adjusted: 0,
    saved: 0,
    partial: 0,
    unavailable: 1,
    unconfirmed: 1,
  })
  staleAmount = true
  const disagree = await review()
  assert.equal(disagree?.checked, 2)
  assert.equal(disagree?.unconfirmed, 2)
  assert.deepEqual(await settled(quote.id), purchased)
  assert.deepEqual(await journal(), adjusted)
  assert.equal(
    (
      await db.query('SELECT FROM jobs.keyword_adjustment WHERE order_id=$1 AND cost_usd=0.0015', [
        quote.id,
      ])
    ).rowCount,
    1,
  )
  const again = await service.quote(owner, a, {
    targets: await reread(quote.id),
    kind: 'serp',
    depth: 100,
    fresh: false,
  })
  assert.equal(again.items.filter((row) => row.unit === null).length, 2)
  assert.equal(mock.calls.filter((method) => method === 'POST').length, 3)
  await ctx.test('a blocked order is fetched in rounds, each result once, with GET only', async () => {
    mode = 'initial'
    const quote = await service.quote(owner, a, {
      targets: await f.add(['Klee', 'Mohn']),
      kind: 'tracking',
      depth: 10,
      fresh: true,
    })
    await service.admit(owner, a, randomUUID(), confirmation(quote))
    const blocked = KeywordDelivery.parse({ v: 1, id: quote.id, organizationId: org, workspaceId: a })
    assert.equal(await processKeywordOrder(worker, blocked, source), 'waiting')
    await db.query('UPDATE jobs.keyword_order SET next_check_at=0 WHERE id=$1', [quote.id])
    const claim = await keywordWork.claim(worker, blocked, source.rates)
    assert.ok(claim?.receipt)
    assert.equal(
      await keywordWork.save(worker, blocked, claim.generation, {
        action: 'blocked',
        proof: claim.receipt,
        progress: null,
        readings: [],
      }),
      'blocked',
    )
    const [before] = await settled(quote.id)
    const calls = mock.calls.length
    const recover = () => redeliverBlockedOrder(worker, source, authorize)
    const later = () =>
      db.query('UPDATE jobs.keyword_order SET redelivery_at=redelivery_at-21600000 WHERE id=$1', [
        quote.id,
      ])

    // During an outage nothing is lost. The next try waits.
    mode = 'echo'
    silent = ['Klee', 'Mohn']
    assert.equal(await recover(), null)
    assert.equal(await recover(), null)
    assert.equal(mock.calls.length, calls + 2)
    assert.deepEqual(await settled(quote.id), [before])

    // One result arrives, at a lower final cost than its receipt.
    await later()
    mode = 'cheap'
    silent = ['Mohn']
    assert.partialDeepStrictEqual(await recover(), { saved: 1, adjusted: 1, unavailable: 1 })
    assert.deepEqual(await settled(quote.id), [{ ...before, state: 'partial', delivered: 1 }])

    // Two workers fetch the rest once. The charge stays as it was settled.
    await later()
    silent = []
    const both = await Promise.all([recover(), recover()])
    assert.equal(both.filter(Boolean).length, 1)
    assert.deepEqual(await settled(quote.id), [{ ...before, state: 'completed', delivered: 2 }])
    await later()
    assert.equal(await recover(), null)
    assert.deepEqual(mock.calls.slice(calls), Array(5).fill('GET'))
    const { rows } = await db.query(
      `SELECT j.failure,(SELECT count(*)::int FROM data.keyword_reading WHERE order_id=j.id) AS readings,
         (SELECT count(*)::int FROM jobs.keyword_adjustment WHERE order_id=j.id) AS adjustments
       FROM jobs.keyword_order j WHERE j.id=$1`,
      [quote.id],
    )
    assert.deepEqual(rows, [{ failure: null, readings: 2, adjustments: 2 }])
  })
  const withdrawn = await order('Wiese')
  mode = 'echo'
  const member = (active: boolean) =>
    db.query('UPDATE app.membership SET active=$3 WHERE user_id=$1 AND organization_id=$2', [
      owner.subject,
      org,
      active,
    ])
  await member(false)
  const count = restored.length
  assert.equal(await redeliverKeywordOrder(worker, withdrawn, source, authorize), null)
  assert.equal(restored.length, count)
  // Coming back changes the stamps of the rights. The paid result still arrives.
  await member(true)
  await db.query('UPDATE app.workspace SET access_revision=access_revision+1 WHERE id=$1', [a])
  assert.equal((await redeliverKeywordOrder(worker, withdrawn, source, authorize))?.saved, 1)
})
