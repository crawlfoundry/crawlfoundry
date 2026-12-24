import assert from 'node:assert/strict'
import { recoveryReview } from '../recovery-review.ts'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client } from 'pg'
import { ConnectOverview } from '@crawlfoundry/contracts/connect'
import { policy } from '@crawlfoundry/core'
import { prepareBankCommand } from '../../deploy/bank.ts'
import { recoveryProofs } from '../../deploy/recovery-roles.ts'
import { secret } from '../../tools/postgres.ts'
import { expectProblem } from '../client.ts'
import { connectDeposit, connectPayment, installation, licenseConnect } from '../connect-installation.ts'
import {
  connectApps,
  interruptedOrder,
  login,
  pair,
  recoverOrder,
  type Running,
  type Session,
} from '../release/metrics-recovery.ts'

const email = 'owner@demo.example'

await test('only an exact Connect book from the retired source can be handed off, without a second credit', async () => {
  await using resources = new AsyncDisposableStack()
  const {
    urls,
    epoch: original,
    fixture: { owner, org },
    sql,
    copy,
    call: source,
  } = await installation(resources, 'connect-cloud', secret())
  await sql.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const stale = await copy()
  const before = await stale.roles()
  const cash = new Client({ connectionString: urls.migrate })
  await cash.connect()
  async function deposit() {
    try {
      await cash.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
        original,
        policy,
      ])
      const { credit, paymentId } = await connectDeposit(cash, {
        org,
        epoch: original,
        accountHash: secret(),
        actor: owner.subject,
        at: Date.now() - 1_000,
      })
      await credit(secret())
      return paymentId
    } finally {
      await cash.end()
    }
  }
  const payment = await deposit()
  const denied = await source({
    action: 'retire',
    targetEpoch: stale.epoch,
    fingerprint: before.roles.fingerprint,
  })
  assert.ok('retired' in denied && !denied.retired)
  const current = await stale.roles()
  await assert.rejects(
    stale.call({ action: 'preflight', email, ...recoveryProofs(current, org) }),
    /Purchase journal mismatch/,
  )

  const copyOfBook = await copy()
  const lost = await copy()
  const { resume, retire: command } = await copyOfBook.prepare(secret())
  await assert.rejects(copyOfBook.call(resume), /Connect retirement required/)
  const result = await source(command)
  assert.ok('retiredConnect' in result && result.retiredConnect)
  const { retiredConnect } = result
  assert.equal(retiredConnect.sourceEpoch, original)
  assert.deepEqual(await source(command), result)
  await assert.rejects(source({ ...command, targetEpoch: lost.epoch }), /already retired/)
  assert.equal(retiredConnect.targetEpoch, copyOfBook.epoch)
  await assert.rejects(
    copyOfBook.call({ ...resume, retiredConnect: { ...retiredConnect, targetEpoch: lost.epoch } }),
    /Connect retirement required/,
  )
  await copyOfBook.call({ ...resume, retiredConnect })
  const handoff = await copyOfBook.sql.query(
    `SELECT h.organization_id,h.source_epoch,h.target_epoch,h.retirement_id,
            h.book_hash=billing.connect_book_hash(h.organization_id) AS intact,
            w.balance,w.reserved,e.tranche,p.epoch
       FROM billing.connect_handoff h JOIN billing.wallet w USING(organization_id)
       JOIN billing.connect_payment p USING(organization_id) JOIN billing.ledger_event e ON e.id=p.event_id`,
  )
  assert.deepEqual(handoff.rows, [
    {
      organization_id: org,
      source_epoch: original,
      target_epoch: copyOfBook.epoch,
      retirement_id: retiredConnect.id,
      intact: true,
      balance: 1000,
      reserved: 0,
      tranche: payment,
      epoch: original,
    },
  ])
  assert.equal((await copyOfBook.sql.query('SELECT FROM billing.connect_continuation')).rowCount, 0)
  const manual = {
    action: 'resume',
    email,
    hash: resume.hash,
    reconciled: true,
    backupAt: resume.backupAt,
    ...recoveryProofs(
      { mode: 'manual', review: recoveryReview(lost.epoch, resume.backupAt, owner.subject, org) },
      org,
      owner.subject,
      org + ':' + owner.subject,
    ),
  } as const
  await assert.rejects(lost.call({ ...manual, retiredConnect }), /Manual recovery/)
  await lost.call(manual)
  assert.equal((await lost.sql.query('SELECT FROM billing.connect_handoff')).rowCount, 0)
})

await test('Connect over TLS continues the retired payer book and refreshes the true balance after local restore', async () => {
  await using resources = new AsyncDisposableStack()
  const { site, cloud, requests, relay, payerPassword, remoteApp, localApp, apps } = await connectApps(
    resources,
    false,
  )
  const { org: organization, a: workspace } = cloud.fixture
  const agreement = relay.agreement.reference
  const ledger = async (cash: Client) =>
    (
      await cash.query<{ id: string; kind: string; cents: number }>(
        'SELECT id,kind,cents FROM billing.ledger_event WHERE organization_id=$1 ORDER BY id',
        [organization],
      )
    ).rows
  const balance = async (operator: Session) =>
    ConnectOverview.parse(await operator.manage({ action: 'overview', refreshBalance: true }))
      .cloudBalance?.availableCents
  const charge = async (running: Running, phrase: string, cents: number) => {
    const { order } = await interruptedOrder(running, phrase)
    await recoverOrder(running, site.sql, order.id)
    assert.equal((await order.detail()).metrics?.value.volume, 40)
    assert.equal(await balance(running.operator), cents)
  }
  const directory = mkdtempSync(join(tmpdir(), 'cf-connect-book-'))
  resources.defer(() => rmSync(directory, { recursive: true }))
  const scope = {
    organization,
    workspace,
    channel: 'connect',
    currency: 'EUR',
    mode: 'live',
    accountHash: relay.approvedLoginHash,
  }
  const prepare = (
    action: 'credit-connect-payment' | 'continue-connect-book' | 'record-payment',
    epoch: string,
    body: object,
    grant?: string,
  ) => {
    const file = join(directory, action + '.json')
    const bytes = JSON.stringify({ ...scope, epoch, ...body })
    writeFileSync(file, bytes, { mode: 0o600 })
    const { command } = prepareBankCommand(action, {
      organization,
      workspace,
      email,
      receipt: [file],
      confirm: true,
      grant,
    })
    return { command, evidenceHash: createHash('sha256').update(bytes).digest('hex') }
  }
  const first = await apps()
  const buyer = await login(first.remote.endpoint, cloud.fixture, payerPassword)
  const original = await pair(buyer, first.operator, site.epoch)
  const receipt = connectPayment()
  const transfer = { ...receipt, evidenceHash: undefined, agreement, linked: null, basis: 'payment' }
  const { command, evidenceHash } = prepare('credit-connect-payment', cloud.epoch, transfer, original)
  assert.equal(command.action, 'credit-connect-payment')
  await assert.rejects(
    cloud.call({ ...command, email: 'other@demo.example' }),
    /Active installation owner/,
  )
  await assert.rejects(cloud.call({ ...command, grant: randomUUID() }), /Current Connect pairing/)
  for (const change of [
    { agreement: randomUUID() },
    { accountHash: secret() },
    { organization: randomUUID() },
    { epoch: randomUUID() },
  ]) {
    await assert.rejects(
      cloud.call({ ...command, entry: { ...command.entry, ...change } }),
      /Current Connect pairing|Payment scope mismatch/,
    )
  }
  // The bank settled while the old grant was valid. A replacement cannot
  // accept that original retroactively, even for the same payer and contract.
  const at = Date.now() - 2 * 3600000
  await cloud.sql.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
    cloud.epoch,
    policy,
  ])
  const expired = await connectDeposit(cloud.sql, {
    org: organization,
    epoch: cloud.epoch,
    actor: cloud.fixture.owner.subject,
    accountHash: scope.accountHash,
    agreement,
    at,
  })
  const earlier = {
    ...transfer,
    id: expired.paymentId,
    paymentId: expired.paymentId,
    reference: randomUUID(),
    bookedAtMs: at + 1000,
  }
  for (const id of [expired.grant, original]) {
    const late = prepare('credit-connect-payment', cloud.epoch, earlier, id)
    assert.deepEqual(await cloud.call(late.command), {
      status: 'reconciliation_required',
      evidenceSha256: late.evidenceHash,
    })
  }
  assert.deepEqual(await ledger(cloud.sql), [])
  assert.deepEqual(await cloud.call(command), { status: 'credited', evidenceSha256: evidenceHash })
  assert.deepEqual(await cloud.call(command), { status: 'same', evidenceSha256: evidenceHash })
  await assert.rejects(cloud.call({ ...command, entry: { ...command.entry, evidenceHash: secret() } }), {
    code: '23505',
  })
  const payment = { ...receipt, evidenceHash }
  await licenseConnect(cloud.sql, cloud, original, agreement)
  await charge(first, 'Tulpen', 98)
  const before = await ledger(cloud.sql)
  await first.local.stop()
  await first.remote.stop()

  const target = await cloud.copy()
  const password = secret()
  const { retire, resume } = await target.prepare(password)
  const result = await cloud.call(retire)
  assert.ok('retiredConnect' in result && result.retiredConnect)
  await target.call({ ...resume, retiredConnect: result.retiredConnect })
  const remote = await remoteApp(target)
  const owner = await login(remote.endpoint, target.fixture, password, false)
  const stale = await localApp(remote)
  // The old local session is valid but its Cloud authorization has expired.
  await expectProblem(
    await stale.operator.command({ action: 'overview', refreshBalance: true }),
    503,
    'unavailable',
  )
  await stale.local.stop()

  const current = await localApp(remote, site, undefined, true)
  const grant = await pair(owner, current.operator, site.epoch)
  assert.notEqual(grant, original)
  assert.equal(await balance(current.operator), null)
  const submit = (action: 'continue-connect-book' | 'record-payment', body: object) =>
    target.call(
      prepare(action, target.epoch, body, action === 'continue-connect-book' ? grant : undefined)
        .command,
    )
  const book = {
    sourceEpoch: cloud.epoch,
    agreement,
    fromMs: payment.bookedAtMs,
    untilMs: Date.now(),
    openingCents: 0,
    closingCents: payment.grossCents - payment.feeCents,
    entries: [payment],
  }
  assert.partialDeepStrictEqual(await submit('continue-connect-book', book), { status: 'continued' })
  assert.partialDeepStrictEqual(await submit('continue-connect-book', book), { status: 'same' })
  assert.deepEqual(await ledger(target.sql), before)
  assert.equal(await balance(current.operator), 98)
  assert.partialDeepStrictEqual(await owner.manage({ action: 'overview', id: grant }), {
    blockedBy: 'license',
  })
  await licenseConnect(target.sql, target, grant, agreement)
  await charge(current, 'Rosen', 96)
  assert.partialDeepStrictEqual(await current.operator.manage({ action: 'overview' }), {
    cloudBalance: null,
  })
  await current.local.stop()

  // The local snapshot predates the refund. Only the Cloud can answer the
  // next balance request. Pairing again must leave its journal unchanged.
  const local = await site.copy()
  const refund = {
    id: randomUUID(),
    paymentId: payment.id,
    reference: randomUUID(),
    kind: 'refund',
    basis: 'mandatory',
    linked: null,
    netCents: 10,
    grossCents: 12,
    taxCents: 2,
    feeCents: 0,
    cumulativeGrossCents: 12,
    taxVersion: payment.taxVersion,
    bookedAtMs: Date.now(),
  }
  assert.partialDeepStrictEqual(await submit('record-payment', refund), { status: 'recorded' })
  const finalBook = await ledger(target.sql)
  assert.equal(finalBook.filter((row) => row.kind === 'paid').length, 1)
  assert.equal(finalBook.filter((row) => row.kind === 'capture').length, 2)
  const localPassword = secret()
  const recovery = await local.prepare(localPassword)
  const retired = await site.call(recovery.retire)
  assert.ok('retired' in retired && retired.retired && !('retiredConnect' in retired))
  await local.call(recovery.resume)
  const { operator } = await localApp(remote, local, localPassword, true)
  assert.partialDeepStrictEqual(await operator.manage({ action: 'overview' }), {
    state: 'unpaired',
    cloudBalance: null,
  })
  await expectProblem(await operator.command({ action: 'balance', id: grant }), 403)
  await pair(owner, operator, local.epoch)
  assert.equal(await balance(operator), 86)
  assert.deepEqual(
    (
      await target.sql.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [
        organization,
      ])
    ).rows,
    [{ balance: 86, reserved: 0 }],
  )
  assert.deepEqual(await ledger(target.sql), finalBook)
  assert.equal((await local.sql.query('SELECT FROM billing.connect_receipt')).rowCount, 2)
  assert.equal((await local.sql.query('SELECT FROM billing.ledger_event')).rowCount, 0)
  assert.equal((await local.sql.query('SELECT FROM billing.connect_handoff')).rowCount, 0)
  assert.equal((await target.sql.query('SELECT FROM billing.connect_continuation')).rowCount, 1)
  assert.equal(requests.filter((path) => path.endsWith('/live')).length, 2)
})
