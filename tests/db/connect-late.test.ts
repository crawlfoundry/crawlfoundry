import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { policy } from '@crawlfoundry/core'
import { connect } from '@crawlfoundry/database'
import { requireKeywordIdle } from '../../packages/database/src/maintenance-status.ts'
import { backupBlocker } from '../../deploy/backup-counts.ts'
import { recoveryProofs } from '../../deploy/recovery-roles.ts'
import { prepareBankCommand } from '../../deploy/bank.ts'
import { secret } from '../../tools/postgres.ts'
import { connectDeposit, installation } from '../connect-installation.ts'

await test('late Connect supplier evidence never delivers or debits a released order', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, sql, epoch, fixture, call, copy } = await installation(
    resources,
    'connect-cloud',
    secret(),
  )
  const { owner, org, a: workspace } = fixture
  const actor = owner.subject
  const accountHash = secret()
  const agreement = randomUUID()
  const email = 'other@demo.example'
  const eurPerUsd = '1'
  await sql.query('UPDATE app.installation SET operator_id=$1', [actor])
  await sql.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
    epoch,
    policy,
  ])
  const scope = [org, agreement, accountHash, 2] as const
  const wallet = async () =>
    (
      await sql.query<{ balance: number; reserved: number }>(
        'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
        [org],
      )
    ).rows[0]!
  const read = async (id: string) =>
    (
      await sql.query<{
        state: string
        charged: number
        task: string | null
        cost: string | null
        settled_at: string
        result: unknown
      }>(
        `SELECT state,charged,receipt->>'supplierTask' AS task,receipt->>'costUsd' AS cost,settled_at,result
     FROM billing.connect_sale WHERE id=$1`,
        [id],
      )
    ).rows[0]!
  const metadata = {
    keywords: ['interne Suchanfrage'],
    location_code: 2276,
    language_code: 'de',
    include_clickstream_data: false,
  }
  const request = createHash('sha256')
    .update(JSON.stringify([eurPerUsd, metadata]))
    .digest('hex')
  const expire = async (id: string, grant: string, sentAt: number) => {
    await sql.query(
      'UPDATE billing.connect_grant SET issued_at=$2,redeemed_at=$2,expires_at=$3,agreement_until=$3 WHERE id=$1',
      [grant, sentAt - 1000, sentAt + 86_399_000],
    )
    await sql.query('UPDATE billing.connect_sale SET sent_at=$2,next_review_at=1 WHERE id=$1', [
      id,
      sentAt,
    ])
  }
  const create = async (first = false) => {
    const deposit = await connectDeposit(sql, {
      org,
      epoch,
      actor,
      accountHash,
      agreement,
      at: Date.now() - 1_000,
    })
    if (first) await deposit.credit(secret())
    const id = await deposit.reserve()
    const tag = secret()
    assert.equal(
      await db.entry((tx) => connect.mark(tx, id, deposit.grant, tag, request, [0, 400])),
      true,
    )
    const sentAt = Date.now() - 86_465_000
    const invoice = {
      supplierTag: tag,
      supplierTask: randomUUID(),
      actualCents: 2,
      chargedCents: 400,
      delivered: 1,
      costUsd: '0.01428',
      values: [
        {
          observedAt: sentAt,
          volume: 40,
          difficulty: 25,
          competition: 0.2,
          cpc: {},
          intent: 'commercial',
          trend: [1],
        },
      ],
    }
    return { id, grant: deposit.grant, invoice, sentAt }
  }
  const finish = (id: string, invoice: unknown) => db.entry((tx) => connect.finish(tx, id, invoice))
  const checkCost = async (id: string, task: string) => {
    assert.partialDeepStrictEqual(await read(id), {
      state: 'failed',
      task,
      cost: '0.01428',
      charged: 0,
      result: null,
    })
    assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
    await requireKeywordIdle(sql)
  }
  const book = async () =>
    (await sql.query<{ digest: string }>('SELECT billing.connect_book_hash($1) AS digest', [org]))
      .rows[0]!.digest
  const before = await create(true)
  assert.equal(await backupBlocker(sql), 'connect_sent')
  await expire(before.id, before.grant, before.sentAt)
  assert.equal(await db.entry((tx) => connect.reviewAllowed(tx, before.id, ...scope)), false)
  assert.equal((await wallet()).reserved, 400)
  await finish(before.id, before.invoice)
  await checkCost(before.id, before.invoice.supplierTask)
  const after = await create()
  await expire(after.id, after.grant, after.sentAt)
  await db.entry(connect.cleanup)
  const released = await read(after.id)
  assert.equal(released.state, 'unresolved')
  assert.equal(await backupBlocker(sql), 'connect')
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
  const releasedBook = await book()
  assert.ok(releasedBook)
  await assert.rejects(
    call({ action: 'recovery-roles', targetEpoch: randomUUID() }),
    /pending Connect sales/,
  )
  await assert.rejects(finish(after.id, { ...after.invoice, supplierTag: secret() }))
  await assert.rejects(finish(after.id, { ...after.invoice, chargedCents: 1 }))
  assert.deepEqual(await read(after.id), released)
  await finish(after.id, after.invoice)
  await finish(after.id, after.invoice)
  await checkCost(after.id, after.invoice.supplierTask)
  assert.equal(await backupBlocker(sql), null)
  assert.notEqual(await book(), releasedBook)
  assert.equal((await read(after.id)).settled_at, released.settled_at)

  const { id, grant, sentAt, invoice } = await create()
  await sql.query('UPDATE billing.connect_sale SET next_review_at=1 WHERE id=$1', [id])
  await assert.rejects(requireKeywordIdle(sql), /pending Connect sales/)
  assert.equal(await db.entry((tx) => connect.review(tx, org, randomUUID(), accountHash, 2)), null)
  assert.equal(await db.entry((tx) => connect.review(tx, org, agreement, secret(), 2)), null)
  const legacy = await db.entry((tx) => connect.review(tx, ...scope))
  assert.equal(legacy?.sale, id)
  assert.equal(legacy.eurPerUsd, null)
  const allowed = () => db.entry((tx) => connect.reviewAllowed(tx, id, ...scope))
  assert.equal(await allowed(), true)
  for (const active of [false, true])
    await sql.query('UPDATE app.membership SET active=$3 WHERE user_id=$1 AND organization_id=$2', [
      actor,
      org,
      active,
    ])
  assert.equal(await allowed(), false)
  await expire(id, grant, sentAt)
  await db.entry(connect.cleanup)
  assert.equal(await db.entry((tx) => connect.review(tx, ...scope)), null)

  // A new operator must own this payer to attest to an independent original.
  const root = mkdtempSync(join(tmpdir(), 'cf-connect-invoice-'))
  resources.defer(() => rmSync(root, { recursive: true }))
  const file = join(root, 'receipt.json')
  const item = {
    id: invoice.supplierTask,
    cost: invoice.costUsd,
    status: '20000',
    url: 'v3/dataforseo_labs/google/keyword_overview/live',
    datetime_posted: new Date(sentAt).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00',
    metadata: {
      ...metadata,
      tag: invoice.supplierTag,
      api: 'dataforseo_labs',
      function: 'keyword_overview',
      se_type: 'google',
    },
  }
  const prepare = (change: object = {}, confirm = true) => {
    const original = {
      organization: org,
      workspace,
      epoch,
      accountHash,
      agreement,
      priceVersion: 2,
      eurPerUsd,
      currency: 'USD',
      item,
      ...change,
    }
    writeFileSync(file, JSON.stringify(original), { mode: 0o600 })
    const { command } = prepareBankCommand('reconcile-connect', {
      organization: org,
      workspace,
      email,
      grant,
      receipt: [file],
      confirm,
    })
    assert.equal(command.action, 'reconcile-connect')
    assert.ok(!JSON.stringify(command).includes(metadata.keywords[0]!))
    return command
  }
  assert.throws(() => prepare({}, false))
  assert.throws(() => prepare({ item: { ...item, status: '20100' } }))
  const exact = prepare()
  await assert.rejects(call(exact), /Active installation owner/)
  const replacement = fixture.other.subject
  await sql.query('UPDATE app.installation SET operator_id=$1', [replacement])
  await assert.rejects(call(exact), /Active installation owner/)
  await sql.query(
    "INSERT INTO app.membership(user_id,organization_id,role,scope,level) VALUES($1,$2,'owner','all','edit')",
    [replacement, org],
  )
  await assert.rejects(call({ ...exact, email: 'owner@demo.example' }), /Active installation owner/)
  await assert.rejects(call({ ...exact, grant: randomUUID() }), /No matching pending/)
  for (const change of [
    { agreement: randomUUID() },
    { accountHash: secret() },
    { priceVersion: 3 },
    { eurPerUsd: '2' },
    { item: { ...item, id: before.invoice.supplierTask } },
    { item: { ...item, datetime_posted: '2020-01-01 00:00:00 +00:00' } },
    { item: { ...item, metadata: { ...item.metadata, keywords: ['fremd'] } } },
  ])
    await assert.rejects(call(prepare(change)), /No matching pending/)
  const unresolvedBook = await book()
  await assert.rejects(
    call({ action: 'recovery-roles', targetEpoch: randomUUID() }),
    /pending Connect sales/,
  )
  const pending = await read(id)
  assert.equal(pending.state, 'unresolved')
  assert.deepEqual(await call(exact), { status: 'reconciled', evidenceSha256: exact.evidenceHash })
  assert.deepEqual(await call(exact), { status: 'same', evidenceSha256: exact.evidenceHash })
  await assert.rejects(call(prepare({ item: { ...item, cost: '0.02' } })), /Conflicting Connect invoice/)
  await checkCost(id, invoice.supplierTask)
  assert.notEqual(await book(), unresolvedBook)
  assert.equal((await read(id)).settled_at, pending.settled_at)
  assert.equal(
    (
      await sql.query(
        "SELECT FROM app.system_event WHERE target=$1 AND actor=$2 AND event='connect_invoice_reconciled'",
        [id, replacement],
      )
    ).rowCount,
    1,
  )
  assert.equal((await sql.query("SELECT FROM billing.ledger_event WHERE kind='capture'")).rowCount, 0)
  const finalBook = await book()
  await sql.query('UPDATE app.installation SET operator_id=$1', [actor])
  const copyOfBook = await copy()
  const current = await copyOfBook.roles()
  const terms = recoveryProofs(current)
  await copyOfBook.call({ action: 'preflight', email: 'owner@demo.example', ...terms })
  assert.equal(
    (
      await copyOfBook.sql.query<{ digest: string }>('SELECT billing.connect_book_hash($1) AS digest', [
        org,
      ])
    ).rows[0]?.digest,
    finalBook,
  )
  assert.equal(
    (await copyOfBook.sql.query("SELECT FROM billing.ledger_event WHERE kind='capture'")).rowCount,
    0,
  )
})
