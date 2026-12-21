import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { compareInvoice, Invoice } from '@crawlfoundry/core/invoice'
import { checkInvoice } from '../../deploy/invoice.ts'

const scope = { organization: randomUUID(), workspace: randomUUID(), fromMs: 1, untilMs: 2 }
const row = {
  provider: 'dataforseo',
  externalId: randomUUID(),
  amountUsd: '0.01296',
  baseFeeUsd: '0.012',
}
const invoice = Invoice.parse({ ...scope, currency: 'USD', totalUsd: '0.0129600', items: [row] })
const hash = (id: string) => createHash('sha256').update(id).digest('hex')
const task = {
  hash: hash(row.externalId),
  provider: row.provider,
  usd: row.amountUsd,
  base: row.baseFeeUsd,
}
const order = {
  ref: hash(randomUUID()),
  source: 'keyword',
  maximum: 0,
  charged: 0,
  pending: false,
  budgetOpen: false,
  usd: row.amountUsd,
  operator: 2,
  exposure: 2,
  rate: '0.95',
  valid: true,
  reserved: 0,
  captured: 0,
  released: 0,
  lines: [task],
}
const snapshot = { wallet: true, orders: [order] }
const issues = (file: unknown, orders: unknown[] = [order]) =>
  compareInvoice(Invoice.parse(file), { wallet: true, orders }).findings.map((f) => f.issue)

await test('exact USD, separate fixed fee and once-rounded commercial authorization', () => {
  assert.deepEqual(issues(invoice), [])
  assert.deepEqual(issues({ ...invoice, totalUsd: '0.012960000000000001' }), ['invoice_total'])
  assert.deepEqual(issues({ ...invoice, items: [{ ...row, baseFeeUsd: '0.011' }] }), ['fee'])
  const changed = { ...row, amountUsd: '0.012960000000000001' }
  assert.deepEqual(issues({ ...invoice, totalUsd: changed.amountUsd, items: [changed] }), [
    'amount',
    'order_total',
  ])
  assert.deepEqual(issues(invoice, [{ ...order, operator: 3 }]), ['ceiling', 'conversion'])
  assert.deepEqual(issues(invoice, [{ ...order, operator: null }]), ['unknown'])
  assert.deepEqual(issues(invoice, [{ ...order, valid: false }]), ['receipt'])
  assert.deepEqual(issues(invoice, [{ ...order, budgetOpen: true }]), ['reservation'])
  assert.deepEqual(issues(invoice, [{ ...order, captured: 2 }]), ['reservation', 'wallet'])
  assert.equal(compareInvoice(invoice, { ...snapshot, wallet: false }).matched, false)
})

await test('never net missing or duplicate references, including the same ID at a different provider', () => {
  assert.deepEqual(issues({ ...invoice, items: [row, row], totalUsd: '0.02592' }), ['duplicate_invoice'])
  assert.deepEqual(issues(invoice, [order, { ...order, ref: hash(randomUUID()) }]), [
    'duplicate_receipt',
  ])
  assert.deepEqual(issues({ ...invoice, items: [], totalUsd: '0' }), ['missing_invoice'])
  assert.deepEqual(issues(invoice, []), ['missing_receipt'])
  assert.deepEqual(issues({ ...invoice, items: [{ ...row, provider: 'openai' }] }), [
    'missing_invoice',
    'missing_receipt',
  ])
  assert.deepEqual(issues(invoice, [{ ...order, lines: [{ ...task, hash: null }] }]), [
    'unknown',
    'missing_receipt',
  ])
})

await test('an external ID alone cannot turn the held maximum or a token estimate into reported USD', () => {
  const file = Invoice.parse({ ...invoice, items: [{ ...row, provider: 'openrouter' }] })
  for (const source of ['agent', 'explorer', 'visibility', 'discovery']) {
    const result = compareInvoice(file, {
      wallet: true,
      orders: [{ ...order, source, usd: null, lines: [{ ...task, provider: 'openrouter', usd: null }] }],
    })
    assert.equal(result.orders[0]?.internalUsd, null)
    assert.equal(result.orders[0]?.invoicedUsd, row.amountUsd)
    assert.ok(result.findings.some((f) => f.issue === 'unknown'))
    assert.ok(!result.findings.some((f) => f.issue === 'amount' || f.issue === 'order_total'))
  }
})

await test('a settled local batch is checked at its settled total, never at the POST ticket list price', () => {
  const second = { provider: row.provider, externalId: randomUUID(), amountUsd: '0.00105' }
  const first = { ...second, externalId: row.externalId, amountUsd: '0.00465' }
  const area = {
    ...order,
    source: 'area',
    usd: '0.00570',
    operator: 1,
    lines: [first, second].map((i) => ({
      provider: i.provider,
      hash: hash(i.externalId),
      usd: null,
      batch: 0,
      batchUsd: '0.0057',
    })),
  }
  const bill = { ...invoice, totalUsd: '0.0057', items: [first, second] }
  assert.deepEqual(issues(bill, [area]), ['batch_only'])
  assert.deepEqual(
    issues({ ...bill, totalUsd: '0.0093', items: [first, { ...second, amountUsd: '0.00465' }] }, [area]),
    ['amount', 'order_total', 'batch_only'],
  )
})

await test('agent receipts check per-call operator cents plus the original cloud or Connect charge and return', () => {
  const item = { provider: 'openrouter', externalId: 'provider-call', amountUsd: '0.1' }
  const bill = { ...invoice, totalUsd: item.amountUsd, items: [item] }
  for (const [channel, markup] of [
    ['cloud', 15],
    ['connect', 14],
  ] as const) {
    const call = {
      provider: item.provider,
      hash: hash(item.externalId),
      usd: item.amountUsd,
      operator: 10,
      exposure: 20,
      rate: '1',
      channel,
      prior: 0,
      maximum: 30,
      version: 1,
    }
    const run = {
      ...order,
      source: 'agent',
      usd: null,
      operator: null,
      exposure: null,
      rate: null,
      maximum: 30,
      reserved: 30,
      charged: markup,
      captured: markup,
      released: 30 - markup,
      lines: [call],
    }
    assert.deepEqual(issues(bill, [run]), [])
    assert.deepEqual(issues(bill, [{ ...run, charged: 9, captured: 9, released: 21 }]), ['wallet'])
    assert.deepEqual(issues(bill, [{ ...run, released: 0 }]), ['reservation'])
    assert.deepEqual(issues(bill, [{ ...run, lines: [{ ...call, operator: 11 }] }]), ['conversion'])
  }
})

await test('operator reads one bounded original locally and sends only the selected account and time range', () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), 'cf-invoice-'))
  const file = join(folder.path, 'invoice.json')
  const raw = JSON.stringify(invoice)
  writeFileSync(file, raw)
  const args = {
    email: 'owner@demo.example',
    organization: scope.organization,
    workspace: scope.workspace,
    receipt: [file],
  }
  let reads = 0
  const read = (query: Record<string, unknown>) => {
    reads++
    assert.deepEqual(query, { ...scope, email: args.email })
    return snapshot
  }
  const result = checkInvoice(args, read)
  assert.equal(result.matched, true)
  assert.equal(result.evidenceSha256, hash(raw))
  assert.deepEqual(checkInvoice(args, read), result)
  assert.ok(!JSON.stringify(result).includes(row.externalId))
  assert.throws(() => checkInvoice({ ...args, workspace: randomUUID() }, read))
  assert.throws(() => checkInvoice({ ...args, receipt: [file, file] }, read))
  for (const invalid of [
    raw.replace('"amountUsd":', '"amountUsd":"4","amountUsd":'),
    raw.replace('"USD"', '"EUR"'),
    raw.replace('"0.01296"', '0.01296'),
    raw.replace('"0.01296"', '"-0.01296"'),
    JSON.stringify({ ...invoice, untilMs: 32 * 86400000 }),
    JSON.stringify({ ...invoice, privateNote: 'secret' }),
  ]) {
    writeFileSync(file, invalid)
    assert.throws(() => checkInvoice(args, read))
  }
  assert.equal(reads, 2)
})
