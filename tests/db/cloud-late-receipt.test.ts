import { compareInvoice } from '@crawlfoundry/core/invoice'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareBankCommand } from '../../deploy/bank.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { policy, importKeywords, keyword, keywordOrderService } from '@crawlfoundry/core'
import type { Transport } from '@crawlfoundry/core/providers'
import { cloudKeywordSource } from '@crawlfoundry/core/dataforseo'
import {
  processKeywordOrder,
  reconcileKeywordReceipt,
  resumeKeywordOrders,
} from '@crawlfoundry/core/worker'
import { openDatabase, keywordWork } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { RoleEvidence } from '../../deploy/recovery-roles.ts'
import { keywordWorker } from '../../apps/worker/src/keyword-orders.ts'
import { batch } from '../../packages/core/src/keyword-quote.ts'
import { revokeSupplierContract } from '../../packages/database/src/supplier-contract.ts'
import { cloudFixture, fingerprint } from '../cloud-metrics.ts'
import { confirmation } from '../keyword-orders.ts'

async function releasedCloudOrder(resources: AsyncDisposableStack) {
  const fixture = await cloudFixture(resources, randomUUID())
  const { app, worker, owner, a, org, rates, issue, secret, origin, epoch, cash } = fixture
  await issue('wallet')
  const grant = await issue('app')
  const orders = keywordOrderService(app, rates)
  const phrases = ['flieder', 'rosen']
  const { ids } = await importKeywords(orders.db, owner, a, {
    market: 'DE',
    language: 'de',
    device: 'mobile',
    engine: 'google',
    location: null,
    source: 'manual',
    list: null,
    maximumCents: 0,
    tracked: true,
    entries: phrases.map((phrase) => ({ phrase, topic: null })),
  })
  const quote = await orders.quote(owner, a, {
    kind: 'metrics',
    depth: null,
    targets: ids.map((id) => ({ id, version: 0 })),
    fresh: true,
  })
  assert.equal(quote.maximumCents, 2)
  assert.equal(quote.externalUsd, null)
  const key = randomUUID()
  const replay = () => orders.admit(owner, a, key, confirmation(quote))
  await replay()
  const job = { v: 1 as const, id: quote.id, workspaceId: a, organizationId: org }
  const wallet = async (client = cash) =>
    (
      await client.query<{ balance: number; reserved: number }>(
        'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
        [org],
      )
    ).rows[0]
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 2 })

  // Stop directly after committing the dispatch. The first worker never records a result.
  const first = await keywordWork.claim(worker, job, rates)
  assert.ok(first?.allowed)
  const { tags } = batch(first.plan, first.targets)
  assert.ok(await keywordWork.dispatch(worker, job, first.generation, rates, tags))
  const shifted = await cash.query<{ sent_at: string }>(
    "UPDATE jobs.keyword_order SET sent_at=sent_at-86400001,lease_until=NULL,next_check_at=1 WHERE id=$1 AND state='acceptance_unknown' RETURNING sent_at",
    [job.id],
  )
  const sent = Number(shifted.rows[0]?.sent_at)
  assert.ok(sent)
  const ledger = async (client = cash) =>
    (
      await client.query<{ kind: string; cents: number; at: string }>(
        "SELECT kind,cents,at FROM billing.ledger_event WHERE source='keyword' AND source_id=$1 ORDER BY kind",
        [job.id],
      )
    ).rows
  const read = async (client = cash) =>
    (
      await client.query(
        'SELECT state,charged,delivered,settled_at,receipt,alerted FROM jobs.keyword_order WHERE id=$1',
        [job.id],
      )
    ).rows[0] as {
      state: string
      charged: number
      delivered: number
      settled_at: string
      receipt: unknown
      alerted: boolean
    }
  const taskId = randomUUID()
  const row = {
    id: taskId,
    url: 'v3/dataforseo_labs/google/keyword_overview/live',
    status: '20000',
    cost: 0.01224,
    datetime_posted: new Date(sent).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00',
    metadata: {
      api: 'dataforseo_labs',
      function: 'keyword_overview',
      se_type: 'google',
      tag: tags[0]!.tag,
      keywords: phrases,
      location_code: 2276,
      language_code: 'de',
      include_clickstream_data: false,
    },
  }
  let rows = [row]
  const calls: string[] = []
  const transport: Transport = (request) => {
    const path = new URL(request.url).pathname
    calls.push(path)
    assert.equal(path, '/v3/dataforseo_labs/id_list')
    const ok = { status_code: 20000, cost: 0 }
    return Promise.resolve(
      JSON.stringify({
        ...ok,
        tasks_count: 1,
        tasks_error: 0,
        tasks: [{ ...ok, path: path.slice(1).split('/'), result_count: rows.length, result: rows }],
      }),
    )
  }
  const source = cloudKeywordSource(secret, origin, epoch, transport)
  assert.equal(await reconcileKeywordReceipt(worker, source), false)
  await resumeKeywordOrders(worker, source)
  const released = await read()
  assert.equal(released.state, 'unresolved')
  assert.equal(released.charged, 0)
  assert.equal(released.delivered, 0)
  assert.ok(released.settled_at)
  assert.equal(released.alerted, true)
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
  return {
    fixture,
    row,
    calls,
    transport,
    job,
    source,
    grant,
    ledger,
    wallet,
    read,
    released,
    tags,
    taskId,
    orders,
    ids,
    replay,
    setRows: (value: typeof rows) => {
      rows = value
    },
  }
}

await test('Cloud: a late invoice after a lost worker closes only the supplier risk', async () => {
  await using resources = new AsyncDisposableStack()
  const {
    fixture,
    row,
    calls,
    transport,
    job,
    source,
    grant,
    ledger,
    wallet,
    read,
    released,
    tags,
    taskId,
    orders,
    ids,
    replay,
    setRows,
  } = await releasedCloudOrder(resources)
  const { app, worker, owner, a, issue, secret, origin, epoch, cash, profile, urls } = fixture
  const targetEpoch = randomUUID()
  const snapshot = async () => {
    const current = RoleEvidence.parse({
      mode: 'source',
      sourceEpoch: epoch,
      roles: await maintain(urls.migrate, epoch, { action: 'recovery-roles', targetEpoch }),
    })
    assert.equal(current.mode, 'source')
    return current.roles
  }
  const prior = await snapshot()
  assert.ok(prior.keywordJournal)
  const entries = await ledger()
  assert.deepEqual(
    entries.map(({ kind, cents }) => [kind, cents]),
    [
      ['reserve', 2],
      ['return', 2],
    ],
  )
  assert.equal(await processKeywordOrder(worker, job, source), null)
  assert.equal((await replay()).chargedCents, 0)
  assert.deepEqual(calls, [])
  assert.equal(await revokeSupplierContract(cash, epoch, grant), true)
  const login = 'different@example.org'
  const other = cloudKeywordSource(
    {
      card: { ...secret.card, approvedLoginHash: fingerprint(login) },
      account: { ...secret.account, login },
    },
    origin,
    epoch,
    transport,
  )
  const otherEpoch = randomUUID()
  const restored = cloudKeywordSource(
    { ...secret, card: { ...secret.card, epoch: otherEpoch } },
    origin,
    otherEpoch,
    transport,
  )
  for (const wrong of [other, restored, { ...source }]) {
    assert.equal(await reconcileKeywordReceipt(worker, wrong), false)
  }
  assert.equal(await reconcileKeywordReceipt(worker, source, AbortSignal.abort()), false)
  assert.deepEqual(calls, [])
  setRows([{ ...row, metadata: { ...row.metadata, keywords: ['falsch', 'rosen'] } }])
  // The account remains the same. Reconcile under the frozen price and FX.
  const current = cloudKeywordSource(
    { ...secret, card: { ...secret.card, priceVersion: 3, eurPerUsd: '2' } },
    origin,
    epoch,
    transport,
  )
  const tick = await keywordWorker(worker, new AbortController().signal, current)
  assert.deepEqual(calls, ['/v3/dataforseo_labs/id_list'])
  assert.deepEqual(await read(), released)
  await tick()
  assert.equal(calls.length, 1)
  const review = keywordWork.cloudReceiptReview(worker, profile)
  await assert.rejects(keywordWork.cloudReceiptReview(app, profile).next())
  const expire = () =>
    cash.query("UPDATE jobs.keyword_order SET lease_until=1 WHERE id=$1 AND state='unresolved'", [
      job.id,
    ])
  await expire()
  const leases = await Promise.all([review.next(), review.next()])
  const active = leases.find(Boolean)
  assert.ok(active)
  assert.equal(leases.filter(Boolean).length, 1)
  assert.equal(await review.allowed(active), true)
  const ticket = { taskId, tag: tags[0]!.tag, costUsd: '0.01224' }
  assert.equal(
    await keywordWork.cloudReceiptReview(worker, fingerprint(login)).apply(active, ticket),
    false,
  )
  assert.equal(await review.apply(active, { ...ticket, tag: fingerprint(login) }), false)
  assert.equal(await review.apply(active, { ...ticket, costUsd: '0.01225' }), false)
  await expire()
  const replacement = await review.next()
  assert.ok(replacement && replacement.generation > active.generation)
  assert.equal(await review.allowed(active), false)
  assert.equal(await review.apply(active, ticket), false)
  await expire()

  for (const wrong of [
    [{ ...row, metadata: { ...row.metadata, tag: fingerprint(login) } }],
    [row, { ...row, id: randomUUID() }],
    [{ ...row, status: '20100' }],
    [{ ...row, cost: 0.01225 }],
  ]) {
    setRows(wrong)
    const before: number = calls.length
    assert.equal(await reconcileKeywordReceipt(worker, source), false)
    assert.equal(await reconcileKeywordReceipt(worker, source), false)
    assert.equal(calls.length, before + 1)
    assert.deepEqual(await read(), released)
    await expire()
  }
  assert.deepEqual(await snapshot(), prior)
  setRows([row])
  const before = calls.length
  await tick()
  assert.equal(calls.length, before + 1)
  assert.deepEqual([...new Set(calls)], ['/v3/dataforseo_labs/id_list'])
  const final = await read()
  assert.equal(final.state, 'failed')
  assert.equal(final.alerted, false)
  assert.equal(final.charged, 0)
  assert.equal(final.delivered, 0)
  assert.equal(final.settled_at, released.settled_at)
  assert.deepEqual(final.receipt, {
    costCents: 2,
    costUsd: '0.01224',
    tickets: tags.map(({ id }) => ({ ...ticket, id })),
    statuses: tags.map(({ id }) => ({ id, state: 'failed' })),
  })
  await tick()
  assert.equal(await reconcileKeywordReceipt(worker, source), false)
  assert.equal(await processKeywordOrder(worker, job, source), null)
  assert.equal(calls.length, before + 1)
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
  assert.deepEqual(await ledger(), entries)
  const latest = await snapshot()
  assert.notEqual(latest.keywordJournal, prior.keywordJournal)
  assert.notEqual(latest.fingerprint, prior.fingerprint)
  assert.partialDeepStrictEqual(
    await maintain(urls.migrate, epoch, {
      action: 'retire',
      targetEpoch,
      fingerprint: prior.fingerprint,
    }),
    { retired: false },
  )
  await issue('app')
  assert.equal((await replay()).chargedCents, 0)
  assert.deepEqual(await read(), final)
  assert.equal(await keywordWork.redelivery(worker, job, profile, current.rates).claim(), null)
  for (const id of ids) assert.equal((await keyword(orders.db, owner, a, id)).entry.metrics, null)
})

await test('Cloud: only a confirmed historical invoice can close a restored, released order', async () => {
  await using resources = new AsyncDisposableStack()
  const { fixture, job, row, read, ledger, wallet, released, transport, calls, tags } =
    await releasedCloudOrder(resources)
  const { epoch, org, a, rates, worker, profile, origin, secret, foreignOrg, cash } = fixture
  const email = 'owner@demo.example'
  const entries = await ledger()
  const check = keywordWork.cloudReceiptReview(worker, profile)
  const prior = await check.next()
  assert.ok(prior)
  assert.equal(await check.allowed(prior), true)
  // Remove only the test lease to isolate the epoch change.
  await cash.query('UPDATE jobs.keyword_order SET lease_until=NULL WHERE id=$1', [job.id])
  const dir = resources.use(mkdtempDisposableSync(join(tmpdir(), 'cf-cloud-invoice-')))
  const file = join(dir.path, 'original.json')
  const item = { ...row, cost: String(row.cost) }
  const document = {
    organization: org,
    workspace: a,
    epoch,
    order: job.id,
    accountId: rates.accountId,
    priceVersion: rates.priceVersion,
    eurPerUsd: rates.eurPerUsd,
    currency: 'USD',
    item,
  }
  const prepare = (change: object = {}, confirm = true) => {
    writeFileSync(file, JSON.stringify({ ...document, ...change }), { mode: 0o600 })
    const { command } = prepareBankCommand('reconcile-cloud', {
      email,
      organization: org,
      workspace: a,
      receipt: [file],
      confirm,
    })
    assert.equal(command.action, 'reconcile-cloud')
    assert.ok(!JSON.stringify(command).includes('flieder'))
    return command
  }
  assert.throws(() => prepare({}, false), /confirm/)
  assert.throws(() => prepare({ item: { ...item, status: '20100' } }))
  assert.throws(() => prepare({ organization: foreignOrg }))
  const invoice = prepare()
  await assert.rejects(fixture.call(invoice), /restored Cloud order/)
  const fromMs = Date.now() - 86400000
  const restored = await fixture.copy()
  const { epoch: target, urls, sql, call } = restored
  assert.notEqual(epoch, target)
  const submit = (cmd = invoice) => call(cmd)
  await assert.rejects(submit(), /paused/)
  const { resume, retire } = await restored.prepare(randomUUID())
  assert.partialDeepStrictEqual(await fixture.call(retire), { retired: true })
  await call(resume)
  const status = () => call({ action: 'status' })
  assert.partialDeepStrictEqual(await status(), {
    paused: false,
    reserved: '0',
    keywordAlerts: [{ reference: job.id, state: 'unresolved' }],
  })
  const current = await openDatabase({
    url: urls.worker,
    role: 'worker',
    policy,
    epoch: target,
    serviceMode: 'cloud',
  })
  resources.defer(() => current.close())
  const after = cloudKeywordSource(
    { ...secret, card: { ...secret.card, epoch: target } },
    origin,
    target,
    transport,
  )
  assert.equal(await keywordWork.cloudReceiptReview(current, profile).next(), null)
  assert.equal(await reconcileKeywordReceipt(current, after), false)
  assert.equal(await processKeywordOrder(current, job, after), null)
  const header = (metadata: object) =>
    prepare({ item: { ...item, metadata: { ...item.metadata, ...metadata } } })
  for (const wrong of [
    { ...invoice, email: 'other@demo.example' },
    { ...invoice, organization: foreignOrg },
    { ...invoice, workspace: randomUUID() },
    prepare({ epoch: target }),
    prepare({ epoch: randomUUID() }),
    prepare({ order: randomUUID() }),
    prepare({ priceVersion: 3 }),
    prepare({ accountId: randomUUID() }),
    prepare({ eurPerUsd: '1.01' }),
    prepare({ item: { ...item, cost: '0.01225' } }),
    prepare({ item: { ...item, datetime_posted: '2020-01-01 00:00:00 +00:00' } }),
    header({ tag: fingerprint('wrong') }),
    header({ keywords: ['falsch', 'rosen'] }),
    header({ location_code: 2040 }),
    { ...invoice, actualCents: 1 },
  ])
    await assert.rejects(submit(wrong), /restored Cloud (order|invoice)|installation owner/)
  assert.deepEqual(await read(sql), released)
  const evidenceSha256 = invoice.evidenceHash
  const outcomes = await Promise.all([submit(), submit()])
  assert.deepEqual(outcomes.map((x) => x && 'status' in x && x.status).sort(), ['reconciled', 'same'])

  assert.deepEqual(await submit(), { status: 'same', evidenceSha256 })
  await assert.rejects(submit(prepare({ item: { ...item, id: randomUUID() } })))
  await assert.rejects(submit(prepare({ item: { ...item, cost: '0.010' } })))
  const ticket = { taskId: item.id, tag: item.metadata.tag, costUsd: item.cost }
  assert.deepEqual(await read(sql), {
    ...released,
    state: 'failed',
    alerted: false,
    receipt: {
      costCents: 2,
      costUsd: item.cost,
      tickets: tags.map(({ id }) => ({ ...ticket, id })),
      statuses: tags.map(({ id }) => ({ id, state: 'failed' })),
    },
  })
  assert.equal(Object.hasOwn(await status(), 'keywordAlerts'), false)
  const period = { organization: org, workspace: a, fromMs, untilMs: Date.now() + 1 }
  const book = compareInvoice(
    {
      ...period,
      currency: 'USD',
      totalUsd: item.cost,
      items: [{ provider: 'dataforseo', externalId: item.id, amountUsd: item.cost }],
    },
    await call({ action: 'check-invoice', email, ...period }),
  )
  assert.equal(book.matched, true)
  assert.partialDeepStrictEqual(book.orders, [
    { walletReservedCents: 2, walletCapturedCents: 0, walletReleasedCents: 2, internalUsd: item.cost },
  ])
  assert.equal(
    (
      await sql.query(
        "SELECT FROM app.system_event WHERE event='cloud_invoice_reconciled' AND target=$1",
        [job.id],
      )
    ).rowCount,
    1,
  )
  assert.equal(await processKeywordOrder(current, job, after), null)
  assert.equal(await reconcileKeywordReceipt(current, after), false)
  assert.deepEqual(calls, [])
  assert.deepEqual(await wallet(sql), { balance: 1000, reserved: 0 })
  assert.deepEqual(await ledger(sql), entries)
})
