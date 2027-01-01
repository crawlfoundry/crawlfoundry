import { operatorBoardService } from '@crawlfoundry/core/operator-board'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { reviewDiscoveryReceipt } from '@crawlfoundry/core/worker'
import { compareInvoice, Invoice } from '@crawlfoundry/core/invoice'
import { keywordDiscovery as store } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { setup } from '../setup.ts'
import { redeliveryOperator } from './area-redelivery-operator.ts'
import {
  daily,
  listing,
  interrupted,
  confirmedReceipt,
  openReceipt,
  world,
  type Live,
} from './keyword-discovery-fixture.ts'

await test('one late receipt settles the existing reservation once and supplies no missing observations', async (ctx) => {
  await using t = await setup()
  await using w = await interrupted(t)
  const { a, b, owner, foreignOrg, org } = t.fixture
  const { job, command, reads, review, current } = w
  const initial = await current()
  assert.equal(initial?.state, 'unresolved')
  assert.equal(initial.heldCents, w.quote.maximumCents)
  assert.equal(initial.chargedCents, 0)
  const preflight = (changes: object = {}) =>
    maintain(t.urls.migrate, t.epoch, { ...command, ...changes })
  assert.deepEqual(await preflight(), { eligible: true })
  const { cli, ref } = await redeliveryOperator(ctx, t, 'discovery', job.id)
  assert.deepEqual(cli(ref, false, '--review-all', '--confirm'), [])
  assert.deepEqual(cli(ref, false, '--area', '--confirm'), [])
  assert.deepEqual(cli(ref, false), [])
  const [operator, args] = cli(ref, true, '--confirm')
  assert.deepEqual(operator, { ...command, order: ref })
  assert.ok(
    Array.isArray(args) &&
      args.includes('CF_ORDER_REF=' + ref) &&
      args.includes('CF_REVIEW_TICKETS=discovery'),
  )
  assert.ok(!JSON.stringify(args).includes(job.id))
  assert.deepEqual(await preflight({ order: ref }), { eligible: true, order: job.id })
  assert.deepEqual(await preflight({ workspace: b, order: ref }), { eligible: false })
  assert.deepEqual(await preflight({ workspace: b }), { eligible: false })
  await assert.rejects(preflight({ organization: foreignOrg }))
  await assert.rejects(preflight({ email: 'nobody@demo.example' }))
  await assert.rejects(preflight({ area: true }))
  assert.equal(await review({ ...job, workspaceId: b }), null)
  assert.equal(await review({ ...job, organizationId: foreignOrg }), null)
  assert.equal(await review(KeywordDelivery.parse({ ...job, id: randomUUID() })), null)
  assert.equal(reads.length, 0)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const one = review(job, () => {
    started.resolve()
    return release.promise
  })
  try {
    await Promise.race([
      started.promise,
      one.then(() => {
        throw Error('Missing receipt read')
      }),
    ])
    assert.equal(await review(), null)
    assert.equal(
      await w.worker.process((tx) => store.reviewReceipt(tx, job, randomUUID(), 'read')),
      false,
    )
    assert.deepEqual(await preflight(), { eligible: false })
    assert.equal((await current())?.state, 'unresolved')
  } finally {
    release.resolve()
  }
  assert.deepEqual(await one, confirmedReceipt)
  assert.equal(await review(), null)
  assert.equal(reads.length, 1)
  assert.equal(reads[0]?.method, 'POST')
  assert.ok(reads[0]?.url.endsWith('/dataforseo_labs/id_list'))
  assert.ok(!reads[0]?.body?.includes('Kaffee'))
  assert.equal(w.posts(), 2)
  assert.equal(await w.runner.step(job.id), false)
  const closed = await current()
  assert.deepEqual([closed?.state, closed?.chargedCents, closed?.heldCents], ['failed', 2, 0])
  assert.equal((await w.discovery.get(owner, a, 1)).measured, 0)
  assert.equal(daily(await w.discovery.budget(owner, a))?.usedCents, 2)
  const scope = {
    organization: org,
    workspace: a,
    fromMs: Date.now() - 60000,
    untilMs: Date.now() + 3600000,
  }
  const bill = Invoice.parse({
    ...scope,
    currency: 'USD',
    totalUsd: '0.0125',
    items: [{ provider: 'dataforseo', externalId: w.item.id, amountUsd: '0.0125' }],
  })
  const reconcile = async () =>
    compareInvoice(
      bill,
      await maintain(t.urls.migrate, t.epoch, {
        action: 'check-invoice',
        email: command.email,
        ...scope,
      }),
    )
  const invoice = await reconcile()
  assert.deepEqual(invoice.findings, [])
  assert.equal(invoice.orders[0]?.operatorCents, 2)
  assert.equal(invoice.orders[0]?.walletCapturedCents, 0)
  await w.discovery.remove(owner, a, 1)
  assert.deepEqual(await reconcile(), invoice)
  assert.equal(await review(), null)
})

await test('after expiry only the installation meter is corrected, never the customer', async () => {
  await using t = await setup()
  await using w = await interrupted(t)
  const { job, item } = w
  await t.admin.query('UPDATE data.discovery_task SET held_until=1 WHERE id=$1', [job.id])
  assert.equal((await w.runner.sweep()).released, 1)
  const bill = listing({ ...item, cost: 0.01 }, item.id!)
  assert.deepEqual(await w.review(job, undefined, bill), confirmedReceipt)
  const done = await w.current()
  assert.deepEqual([done?.state, done?.chargedCents, done?.heldCents], ['failed', 0, 0])
  const meter = await t.admin.query(
    `SELECT u.cost_cents,s.operator_only,s.receipt->>'usd' AS usd FROM app.provider_usage u
   JOIN data.discovery_send s ON s.task_id=u.id WHERE u.id=$1`,
    [job.id],
  )
  assert.deepEqual(meter.rows, [{ cost_cents: 1, operator_only: true, usd: '0.01' }])
  assert.equal(daily(await w.discovery.budget(t.fixture.owner, t.fixture.a))?.usedCents, 0)
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [t.fixture.owner.subject])
  const report = await operatorBoardService(t.app).figures(t.fixture.owner, {
    from: Date.now() - 86400000,
    until: Date.now() + 86400000,
  })
  assert.partialDeepStrictEqual(report.total, { supplierCents: 1, lostCents: 1, marginCents: -1 })
  // A delivered free result has no operator-only receipt.
  await t.admin.query(
    `WITH saved AS (
      INSERT INTO billing.discovery_archive(id,organization_id,workspace_id,customer_id,kind,
        accepted_at,finished_at,state,maximum_cents,charged_cents,confirmed)
      SELECT gen_random_uuid(),organization_id,id,customer_id,'fanout',1000,1010,'completed',5,0,0.02
      FROM app.workspace WHERE id=$1 RETURNING id
    )
    INSERT INTO billing.discovery_archive_line(task_id,step,part,cost_eur,operator_only,provider,rate,receipt)
    SELECT id,0,0,0.02,false,'openrouter','1',
      jsonb_build_object('provider','openrouter','hash',repeat('a',64),'usd','0.02') FROM saved`,
    [t.fixture.a],
  )
  const free = await operatorBoardService(t.app).figures(t.fixture.owner, { from: 1000, until: 1020 })
  assert.partialDeepStrictEqual(free.total, { supplierCents: 2, lostCents: 0, marginCents: -2 })
  assert.equal(await w.review(), null)
  assert.equal(w.reads.length, 1)
})

await test('no grant, no matching dispatch or conflicting metadata cannot settle an interrupted order', async () => {
  await using t = await setup()
  await using w = await interrupted(t)
  const { job, item, review } = w
  const change = async (sql: string) => {
    await t.admin.query(sql)
    assert.equal(await review(), null)
  }
  await change("UPDATE app.provider_setting SET version=version+1 WHERE kind='dataforseo'")
  await t.admin.query("UPDATE app.provider_setting SET version=version-1 WHERE kind='dataforseo'")
  const login = await t.admin.query<{ login: string }>(
    "SELECT settings->>'login' AS login FROM app.provider_setting WHERE kind='dataforseo'",
  )
  await change(
    `UPDATE app.provider_setting SET settings=jsonb_set(settings,'{login}','"different@studio.example"') WHERE kind='dataforseo'`,
  )
  await t.admin.query(
    "UPDATE app.provider_setting SET settings=jsonb_set(settings,'{login}',to_jsonb($1::text)) WHERE kind='dataforseo'",
    [login.rows[0]!.login],
  )
  await change("UPDATE app.installation SET disabled_modules=ARRAY['keywords']")
  await t.admin.query("UPDATE app.installation SET disabled_modules='{}'")
  const plan = await t.admin.query<{ plan: unknown }>(
    'SELECT plan FROM data.discovery_task WHERE id=$1',
    [job.id],
  )
  await t.admin.query(
    `UPDATE data.discovery_task SET plan=jsonb_set(plan,'{requests,0,keywords,0}','"other"') WHERE id=$1`,
    [job.id],
  )
  assert.equal(await review(), null)
  await t.admin.query('UPDATE data.discovery_task SET plan=$2 WHERE id=$1', [job.id, plan.rows[0]!.plan])
  assert.equal(w.reads.length, 0)
  const token = randomUUID()
  const receipt = { provider: 'dataforseo' as const, hash: 'a'.repeat(64), usd: '0.0125' }
  const opened = await w.worker.process((tx) => store.reviewReceipt(tx, job, token, 'start'))
  assert.ok(opened && !('sender' in opened) && !('lease' in opened))
  const confirm = (costEur: string) =>
    w.worker.process((tx) => store.reviewReceipt(tx, job, token, { costEur, proof: receipt }))
  assert.equal(await confirm('0.01125'), false)
  const check = () => w.worker.process((tx) => store.reviewReceipt(tx, job, token, 'read'))
  assert.equal(await check(), true)
  assert.equal(await check(), false)
  assert.equal(await confirm('0.001'), false)
  await t.admin.query('UPDATE data.discovery_send SET review_at=1 WHERE task_id=$1', [job.id])
  assert.equal(await confirm('0.01125'), false)
  const conflict = listing({ ...item, data: { ...item.data, keywords: ['other'] } }, item.id!)
  assert.deepEqual(await review(job, undefined, conflict), openReceipt)
  await t.admin.query('UPDATE data.discovery_send SET review_at=1 WHERE task_id=$1', [job.id])
  assert.equal(await review(), null)
  assert.equal(w.reads.length, 1)
  assert.equal((await w.current())?.state, 'unresolved')
})

await test('a grant change while the free read is in flight leaves the original hold and evidence untouched', async () => {
  await using t = await setup()
  await using w = await interrupted(t)
  const previous = await w.current()
  const changed = async () => {
    await t.admin.query(
      "UPDATE app.provider_setting SET grant_id=gen_random_uuid() WHERE kind='dataforseo'",
    )
  }
  assert.deepEqual(await w.review(w.job, changed), openReceipt)
  assert.deepEqual(await w.current(), previous)
  assert.equal(await w.review(), null)
  assert.equal(w.reads.length, 1)
  assert.equal(w.posts(), 2)
})

await test('the receipt of the first request cannot pay for another part of the same order', async () => {
  await using t = await setup()
  let live = 0
  let first = ''
  let duplicate = ''
  await using w = await world(t, {
    dataforseo: (request, reply) => {
      if (request.url.endsWith('/id_list')) return Promise.reject(Error('list unavailable'))
      const raw = reply()
      const task = (JSON.parse(raw) as Live).tasks[0]
      if (++live === 1) {
        first = task.id!
        return Promise.resolve(raw)
      }
      duplicate = listing(task, first)
      return Promise.reject(Error('second response lost'))
    },
  })
  const { owner, a, org } = t.fixture
  await w.start()
  const quote = await w.discovery.quote(owner, a, 1, {
    kind: 'related',
    modes: ['related', 'ideas', 'suggestions'],
    limit: 10,
  })
  const { id } = await w.confirm(owner, a, 1, quote)
  await w.drain()
  const job = KeywordDelivery.parse({ id, workspaceId: a, organizationId: org, v: 1 })
  let reads = 0
  const review = () =>
    reviewDiscoveryReceipt(w.worker, w.workerHub, job, () => {
      reads++
      return Promise.resolve(duplicate)
    })
  assert.deepEqual(await review(), openReceipt)
  const sends = await t.admin.query(
    'SELECT step,state FROM data.discovery_send WHERE task_id=$1 ORDER BY step',
    [id],
  )
  assert.deepEqual(sends.rows, [
    { step: 0, state: 'answered' },
    { step: 1, state: 'sent' },
  ])
  await t.admin.query('UPDATE data.discovery_send SET review_at=1 WHERE task_id=$1 AND step=1', [id])
  assert.equal(await review(), null)
  assert.equal(await w.runner.step(id), false)
  assert.equal(reads, 1)
  assert.equal(live, 2)
})
