import assert from 'node:assert/strict'
import { recoveryReview } from '../recovery-review.ts'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client } from 'pg'
import { BankCommand, ContinueConnectBook, StatementCommand } from '@crawlfoundry/contracts/bank'
import { policy } from '@crawlfoundry/core'
import { migrate } from '@crawlfoundry/database/migrate'
import { maintain } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { hashPassword } from '@crawlfoundry/server/auth'
import { prepareBankCommand } from '../../deploy/bank.ts'
import { recoveryProofs, RoleEvidence } from '../../deploy/recovery-roles.ts'
import { disposablePostgres, secret } from '../../tools/postgres.ts'
import { connectDeposit } from '../connect-installation.ts'

const email = 'owner@demo.example'
const hash = (v: string) => createHash('sha256').update(v).digest('hex')

await test('only an unbroken, retired Connect book with all bank movements can continue after restore', async () => {
  // Synthetic receipts, independent temporary cluster, no payment or service calls.
  await using pg = await disposablePostgres()
  const urls = await pg.developer(true)
  const url = urls.migrate
  const serviceMode = 'connect-cloud'
  let epoch: string = randomUUID()
  await migrate(url, epoch, policy, { serviceMode })
  const { owner, org, a, foreignOrg } = await seed(url, epoch, {
    passwordHash: await hashPassword(secret()),
  })
  await using resources = new AsyncDisposableStack()
  const db = new Client({ connectionString: url })
  await db.connect()
  resources.defer(() => db.end())
  await db.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const folder = mkdtempSync(join(tmpdir(), 'cf-book-'))
  resources.defer(() => rmSync(folder, { recursive: true }))
  const file = join(folder, 'statement.json')
  const call = (cmd: Parameters<typeof maintain>[2]) => maintain(url, epoch, cmd)
  const useEpoch = () =>
    db.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [epoch, policy])
  await useEpoch()
  const accountHash = hash('demo-payer')
  const scope = {
    organization: org,
    workspace: a,
    accountHash,
    channel: 'connect',
    currency: 'EUR',
    mode: 'live',
  } as const
  const at = Date.now() - 1000
  const payer = { org, actor: owner.subject, accountHash }
  const original = await connectDeposit(db, { ...payer, epoch, at })
  const { agreement, paymentId } = original
  const pair = (extra: object = {}) =>
    connectDeposit(db, { ...payer, epoch, agreement, at: Date.now(), ...extra })
  const movement = { paymentId, taxVersion: 'manual-1' }
  const deposit = {
    ...movement,
    kind: 'payment',
    id: paymentId,
    reference: randomUUID(),
    evidenceHash: hash(paymentId),
    grossCents: 1190,
    netCents: 1000,
    taxCents: 190,
    feeCents: 23,
    bookedAtMs: at,
  }
  await original.credit(hash(deposit.reference))
  const half = { ...movement, grossCents: 595, netCents: 500, taxCents: 95, feeCents: 0 }
  const refund = {
    ...half,
    kind: 'refund',
    id: randomUUID(),
    reference: randomUUID(),
    evidenceHash: hash(randomUUID()),
    bookedAtMs: at + 1,
  }
  const correct = ({ reference, ...entry }: typeof refund, detail: object = {}) =>
    call(
      BankCommand.parse({
        action: 'record-payment',
        email,
        confirmed: true,
        entry: {
          ...scope,
          epoch,
          basis: 'mandatory',
          linked: null,
          cumulativeGrossCents: 595,
          ...entry,
          ...detail,
          bankReference: hash(reference),
        },
      }),
    )
  const app = new Client({ connectionString: urls.app })
  await app.connect()
  resources.defer(() => app.end())
  const available = async ({ grant, installation }: typeof original) => {
    await app.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
      epoch,
      policy,
    ])
    const result = await app.query<{ status: { availableCents: number | null } }>(
      'SELECT billing.connect_balance_status($1,$2,$3,$4,2,$5,$6) AS status',
      [grant, installation, hash(grant), org, agreement, accountHash],
    )
    return result.rows[0]?.status.availableCents
  }
  await correct(refund)
  const sale = await original.reserve()
  await db.query(
    "SELECT billing.connect_close(s,'completed',$2,$3) FROM billing.connect_sale s WHERE id=$1",
    [
      sale,
      Date.now(),
      {
        chargedCents: 300,
        actualCents: 250,
        delivered: 1,
        costUsd: '2.40',
        supplierTask: randomUUID(),
        values: [],
      },
    ],
  )
  // Re-pairing a local installation needs no wallet migration or second payment.
  assert.equal(await available(await pair()), 200)
  const changeEpoch = async (manual = false) => {
    const sourceEpoch = epoch
    const targetEpoch = randomUUID()
    const evidence = RoleEvidence.parse({
      mode: 'source',
      sourceEpoch,
      roles: await call({ action: 'recovery-roles', targetEpoch }),
    })
    const backupAt = Date.now()
    await migrate(url, targetEpoch, policy, { serviceMode, restore: true })
    epoch = targetEpoch
    await useEpoch()
    const resume = {
      action: 'resume',
      email,
      hash: await hashPassword(secret()),
      reconciled: true,
      backupAt,
      ...(manual
        ? recoveryProofs(
            { mode: 'manual', review: recoveryReview(epoch, backupAt, owner.subject, org) },
            org,
            owner.subject,
            org + ':' + owner.subject,
          )
        : recoveryProofs(evidence, org)),
    } as const
    // The two-database retirement path is covered separately. Here the
    // locally simulated retirement receipt must match this exact target.
    const retiredConnect = { sourceEpoch, targetEpoch, id: randomUUID() }
    if (manual) await call(resume)
    else {
      await assert.rejects(
        call({ ...resume, retiredConnect: { ...retiredConnect, targetEpoch: randomUUID() } }),
        /retirement required/,
      )
      await call({ ...resume, retiredConnect })
    }
    return sourceEpoch
  }
  const sourceEpoch = await changeEpoch()
  const fresh = await pair()
  const { grant } = fresh
  await assert.rejects(available(original), { code: '42501' })
  assert.equal(await available(fresh), null)
  const statement = {
    ...scope,
    sourceEpoch,
    epoch,
    agreement,
    fromMs: at,
    untilMs: Date.now(),
    openingCents: 0,
    closingCents: 572,
    entries: [refund, deposit],
  }
  const prepare = (book: object = statement, options: object = {}) => {
    writeFileSync(file, JSON.stringify(book), { mode: 0o600 })
    return ContinueConnectBook.parse(
      prepareBankCommand('continue-connect-book', {
        email,
        organization: org,
        workspace: a,
        receipt: [file],
        grant,
        confirm: true,
        ...options,
      }).command,
    )
  }
  assert.throws(() => prepare(statement, { confirm: false }), /confirm/)
  assert.throws(() => prepare({ ...statement, closingCents: 571 }), /closing balance/)
  const command = prepare()
  assert.equal(JSON.stringify(command).includes(deposit.reference), false)
  const missing = prepare({ ...statement, entries: [deposit], closingCents: 1167 })
  await assert.rejects(call(missing), { reason: 'statement', message: /Incomplete Connect statement/ })
  await assert.rejects(call(prepare({ ...statement, agreement: randomUUID() })), {
    reason: 'pairing',
  })
  await assert.rejects(call(prepare({ ...statement, accountHash: hash('other account') })), {
    reason: 'pairing',
  })
  await assert.rejects(
    call(prepare({ ...statement, entries: [refund, { ...deposit, netCents: 999 }] })),
    { reason: 'statement' },
  )
  const changed = prepare({
    ...statement,
    entries: [deposit, { ...refund, evidenceHash: hash(randomUUID()) }],
  })
  await assert.rejects(call(changed), /Incomplete Connect statement/)
  await assert.rejects(call({ ...command, organization: foreignOrg }), /scope mismatch/)
  await assert.rejects(call({ ...command, grant: original.grant }), /fresh Connect pairing/)
  await assert.rejects(call({ ...command, sourceEpoch: randomUUID() }), /fresh Connect pairing/)
  await assert.rejects(call({ ...command, untilMs: at + 2 }), /fresh Connect pairing/)
  const other = { agreement: randomUUID() }
  await assert.rejects(
    call({ ...prepare({ ...statement, ...other }), grant: (await pair(other)).grant }),
    /original Connect book/,
  )
  const stranger = { accountHash: hash('another payer') }
  await assert.rejects(
    call({ ...prepare({ ...statement, ...stranger }), grant: (await pair(stranger)).grant }),
    /Unmatched Connect posting/,
  )
  assert.equal(await available(fresh), null)
  const approvals = await Promise.all([call(command), call(command)])
  assert.deepEqual(approvals.map((v) => 'status' in v && v.status).sort(), ['continued', 'same'])
  assert.equal(await available(fresh), 200)
  const licensed = await db.query<{ allowed: boolean }>(
    'SELECT billing.connect_licensed(g) AS allowed FROM billing.connect_grant g WHERE g.id=$1',
    [grant],
  )
  assert.equal(licensed.rows[0]?.allowed, false)
  await assert.rejects(call(changed), { reason: 'review', message: /fresh Connect pairing/ })
  const check = () =>
    call(
      StatementCommand.parse({
        action: 'check-statement',
        email,
        ...scope,
        epoch,
        fromMs: at,
        untilMs: Date.now() + 1000,
      }),
    )
  const history = await check()
  assert.ok('entries' in history && history.entries.length === 2)
  await assert.rejects(db.query('DELETE FROM billing.connect_continuation'), { code: '55000' })
  await assert.rejects(db.query('DELETE FROM billing.connect_handoff'), { code: '55000' })
  const chargeback = {
    ...half,
    kind: 'chargeback',
    id: randomUUID(),
    reference: randomUUID(),
    evidenceHash: hash(randomUUID()),
    bookedAtMs: Date.now(),
  }
  const dispute = { basis: 'dispute', cumulativeGrossCents: 1190 }
  await correct(chargeback, dispute)
  await correct(chargeback, dispute)
  await assert.rejects(correct({ ...chargeback, id: randomUUID(), reference: randomUUID() }, dispute), {
    code: '23514',
  })
  assert.equal(await available(fresh), null)
  const overdue = await check()
  assert.ok('debtCents' in overdue && overdue.debtCents === '300')
  const reinstated = {
    ...half,
    kind: 'reinstate',
    id: randomUUID(),
    reference: randomUUID(),
    evidenceHash: hash(randomUUID()),
    bookedAtMs: Date.now(),
  }
  await correct(reinstated, { basis: 'dispute', linked: chargeback.id, cumulativeGrossCents: undefined })
  assert.equal(await available(fresh), 200)
  assert.deepEqual(await call(command), { status: 'same', evidenceSha256: command.evidenceHash })
  const paid = await db.query('SELECT FROM billing.connect_payment WHERE epoch=$1', [sourceEpoch])
  assert.equal(paid.rowCount, 1)
  assert.equal((await db.query("SELECT FROM billing.ledger_event WHERE kind='paid'")).rowCount, 1)
  const subsequent = await check()
  assert.ok('entries' in subsequent && subsequent.entries.length === 4)
  // Carry the settled returns into the next handoff without paying again.
  const continueAgain = async () => {
    const sourceEpoch = await changeEpoch()
    const binding = await pair()
    const command = prepare(
      {
        ...statement,
        sourceEpoch,
        epoch,
        untilMs: Date.now(),
        entries: [refund, deposit, chargeback, reinstated],
      },
      { grant: binding.grant },
    )
    return { binding, command }
  }
  const next = await continueAgain()
  await call(next.command)
  assert.equal(await available(next.binding), 200)
  assert.equal((await db.query('SELECT FROM billing.connect_continuation')).rowCount, 2)
  // A later orderly handoff cannot bridge a missing or manual one.
  await changeEpoch(true)
  const last = await continueAgain()
  await assert.rejects(call(last.command), /Unmatched Connect posting/)
  assert.equal(await available(last.binding), null)
})
