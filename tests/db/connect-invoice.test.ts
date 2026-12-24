import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { policy } from '@crawlfoundry/core'
import { compareInvoice, Invoice } from '@crawlfoundry/core/invoice'
import { connect } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { checkInvoice } from '../../deploy/invoice.ts'
import { secret } from '../../tools/postgres.ts'
import { connectDeposit, installation } from '../connect-installation.ts'

await test('one relay grant checks the payer ledger and supplier receipt even after customer release', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, sql, epoch, fixture, call, urls } = await installation(
    resources,
    'connect-cloud',
    secret(),
  )
  const { owner, org, a: workspace, foreignOrg } = fixture
  const actor = owner.subject
  await sql.query('UPDATE app.installation SET operator_id=$1', [actor])
  await sql.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
    epoch,
    policy,
  ])
  const scope = {
    org,
    epoch,
    actor,
    agreement: randomUUID(),
    accountHash: secret(),
    at: Date.now() - 10,
  }
  async function send(first = false) {
    const deposit = await connectDeposit(sql, scope)
    if (first) await deposit.credit(secret())
    const id = await deposit.reserve()
    const { grant } = deposit
    const supplierTag = secret()
    assert.equal(
      await db.entry((tx) => connect.mark(tx, id, grant, supplierTag, secret(), [0, 200, 400])),
      true,
    )
    const supplierTask = randomUUID()
    const invoice = { supplierTag, supplierTask, actualCents: 2, costUsd: '0.01428' }
    return { id, grant, invoice }
  }

  const sold = await send(true)
  await db.entry((tx) =>
    connect.finish(tx, sold.id, {
      ...sold.invoice,
      chargedCents: 200,
      delivered: 1,
      values: [
        {
          observedAt: scope.at,
          volume: 40,
          difficulty: 25,
          competition: 0.2,
          cpc: {},
          intent: 'commercial',
          trend: [1],
        },
        null,
      ],
    }),
  )
  const released = await send()
  const { grant } = released
  const ownerArgs = { email: 'owner@demo.example', organization: org, workspace }
  const period = { fromMs: scope.at + 10, untilMs: scope.at + 11 }
  const cmd = { action: 'check-invoice', ...ownerArgs, ...period, grant } as const
  const statement = (sale: typeof sold) =>
    Invoice.parse({
      organization: org,
      workspace,
      grant: sale.grant,
      ...period,
      currency: 'USD',
      totalUsd: '0.01428',
      items: [{ provider: 'dataforseo', externalId: sale.invoice.supplierTask, amountUsd: '0.01428' }],
    })
  const file = statement(released)
  const pending = compareInvoice(file, await call(cmd))
  assert.ok(pending.findings.some((f) => f.issue === 'pending'))
  assert.equal(pending.orders[0]?.walletOpenCents, 400)
  await db.entry((tx) => connect.finish(tx, released.id, null))
  const missing = compareInvoice(file, await call(cmd))
  assert.ok(missing.findings.some((f) => f.issue === 'unknown'))
  assert.equal(missing.orders[0]?.internalUsd, null)
  assert.equal(missing.orders[0]?.walletReleasedCents, 400)
  await db.entry((tx) =>
    connect.finish(tx, released.id, { ...released.invoice, chargedCents: 0, delivered: 0 }),
  )
  await sql.query('UPDATE billing.connect_grant SET revoked_at=$2 WHERE id=$1', [grant, Date.now()])
  const evidence = await call(cmd)
  const folder = mkdtempSync(join(tmpdir(), 'relay-invoice-'))
  resources.defer(() => rmSync(folder, { recursive: true }))
  const path = join(folder, 'invoice.json')
  writeFileSync(path, JSON.stringify(file))
  const args = { ...ownerArgs, receipt: [path] }
  const report = checkInvoice({ ...args, grant }, (query) => {
    assert.deepEqual({ action: 'check-invoice', ...query }, cmd)
    return evidence
  })
  assert.equal(report.matched, true)
  assert.equal(report.grant, grant)
  assert.equal(report.orders.length, 1)
  assert.partialDeepStrictEqual(report.orders[0], {
    source: 'connect',
    walletReservedCents: 400,
    walletCapturedCents: 0,
    walletReleasedCents: 400,
    internalUsd: '0.01428',
    operatorCents: null,
    operatorMaximumCents: null,
    baseFeeUsd: null,
  })
  for (const id of [
    released.id,
    released.invoice.supplierTask,
    released.invoice.supplierTag,
    scope.accountHash,
  ])
    assert.equal(JSON.stringify([evidence, report]).includes(id), false)
  assert.deepEqual(await call(cmd), evidence)
  await sql.query('UPDATE billing.connect_sale SET result=NULL WHERE id=$1', [sold.id])
  const paidCmd = { ...cmd, grant: sold.grant }
  const paid = compareInvoice(statement(sold), await call(paidCmd))
  assert.equal(paid.matched, true)
  assert.equal(paid.orders.length, 1)
  assert.equal(paid.orders[0]?.walletCapturedCents, 200)
  assert.equal(paid.orders[0]?.walletReleasedCents, 200)
  const stopped = await connectDeposit(sql, scope)
  const id = await stopped.reserve()
  await db.entry((tx) => connect.finish(tx, id, { costUsd: '0', delivered: 0 }))
  assert.partialDeepStrictEqual(await call({ ...cmd, grant: stopped.grant }), { orders: [] })
  const workspaceOnly = await call({ action: 'check-invoice', ...ownerArgs, ...period })
  assert.partialDeepStrictEqual(workspaceOnly, { orders: [] })
  assert.throws(() => compareInvoice(file, workspaceOnly), /scope mismatch/)
  assert.throws(() => checkInvoice(args, () => assert.fail()), /scope mismatch/)
  assert.throws(
    () => checkInvoice({ ...args, grant: sold.grant }, () => assert.fail()),
    /scope mismatch/,
  )
  writeFileSync(path, JSON.stringify({ ...file, grant: undefined }))
  assert.throws(() => checkInvoice({ ...args, grant }, () => assert.fail()), /scope mismatch/)
  const [item] = file.items
  assert.ok(item)
  item.baseFeeUsd = '0.012'
  assert.ok(compareInvoice(file, evidence).findings.some((f) => f.issue === 'unknown'))
  item.amountUsd = '0.01428001'
  assert.ok(compareInvoice(file, evidence).findings.some((f) => f.issue === 'amount'))

  await assert.rejects(call({ ...cmd, email: 'other@demo.example' }), /installation owner/)
  await assert.rejects(call({ ...cmd, workspace: randomUUID() }), /installation owner/)
  await assert.rejects(call({ ...cmd, organization: foreignOrg }), /Organization mismatch/)
  await assert.rejects(maintain(urls.migrate, randomUUID(), cmd), /scope mismatch/)
  await assert.rejects(call({ ...cmd, grant: randomUUID() }), /scope mismatch/)
  await sql.query("UPDATE billing.connect_sale SET charges='[0,199,400]' WHERE id=$1", [sold.id])
  const drift = compareInvoice(statement(sold), await call(paidCmd))
  assert.ok(drift.findings.some((f) => f.issue === 'receipt'))
  await sql.query('UPDATE billing.connect_grant SET organization_id=$2 WHERE id=$1', [grant, foreignOrg])
  await assert.rejects(call(cmd), /scope mismatch/)
})
