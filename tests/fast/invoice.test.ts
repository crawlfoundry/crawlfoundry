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

await test('Discovery gaps count only unverified local amounts per reference, including sub-cent EUR', () => {
  const local = { ...order, source: 'discovery', usd: null, operator: null }
  const gap = { provider: row.provider, hash: null, usd: null }
  const { orders, matched } = compareInvoice(invoice, {
    wallet: true,
    orders: [
      {
        ...local,
        lines: [
          { ...task, eur: '0.012' },
          { ...gap, eur: '0.0000000001' },
          { ...gap, hash: hash(randomUUID()), eur: '0.0010000002' },
          { ...gap, eur: '0.0000000000' },
          { ...gap, eur: null },
        ],
      },
      { ...local, ref: hash(randomUUID()), lines: [{ ...gap, eur: '0' }] },
      { ...order, ref: hash(randomUUID()), lines: [gap] },
      { ...local, ref: hash(randomUUID()), lines: [{ ...task, hash: hash(randomUUID()) }] },
    ],
  })
  assert.equal(matched, false)
  assert.deepEqual(orders[0]?.discoveryUnverified, {
    withCost: 2,
    zeroCost: 1,
    unknownCost: 1,
    knownEur: '0.0010000003',
  })
  assert.equal(orders[0]?.internalUsd, null)
  assert.equal(orders[0]?.invoicedUsd, null)
  assert.deepEqual(orders[1]?.discoveryUnverified, {
    withCost: 0,
    zeroCost: 1,
    unknownCost: 0,
    knownEur: '0',
  })
  assert.ok(orders.slice(2).every((o) => !('discoveryUnverified' in o)))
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

await test('agent receipts distinguish supplier costs from Cloud, Connect and own-account charges', () => {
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
    if (channel !== 'cloud') continue
    const undelivered = {
      ...run,
      agent: { type: 'instruction', cents: 0 },
      charged: 0,
      captured: 0,
      released: 30,
    }
    assert.deepEqual(issues(bill, [undelivered]), [])
    assert.deepEqual(issues(bill, [{ ...run, agent: undelivered.agent }]), ['wallet'])
    assert.deepEqual(issues(bill, [{ ...undelivered, agent: { type: 'instruction', cents: markup } }]), [
      'wallet',
    ])
    assert.deepEqual(issues(bill, [{ ...undelivered, agent: { type: 'instruction', cents: null } }]), [
      'receipt',
    ])
    const direct = {
      ...undelivered,
      agent: { type: 'direct' },
      reserved: 0,
      released: 0,
      charged: 10,
      lines: [{ ...call, channel: 'selfhost' }],
    }
    assert.deepEqual(issues(bill, [direct]), [])
    assert.deepEqual(
      issues(bill, [{ ...direct, lines: [{ ...call, channel: 'selfhost', maximum: 9 }] }]),
      ['ceiling'],
    )
    assert.deepEqual(
      issues(bill, [{ ...direct, lines: [{ ...call, channel: 'selfhost', hash: null }] }]),
      ['unknown', 'missing_receipt'],
    )
    assert.deepEqual(issues(bill, [{ ...direct, charged: 9 }]), ['conversion'])
    assert.deepEqual(issues(bill, [{ ...direct, reserved: 10, captured: 10 }]), [
      'reservation',
      'wallet',
    ])
    assert.deepEqual(issues(bill, [{ ...direct, lines: null }]), ['unknown', 'missing_receipt'])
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

await test('direct backlink invoices use delivered rows and the accepted price before EUR rounding', () => {
  const page = { index: 481444, received: 99, valid: 98 }
  const terms = { requested: 100, priceVersion: 4, state: 'complete', rowUsd: '0.000036' }
  const check = (amountUsd: string, counts: typeof page | null = page, rowUsd = terms.rowUsd) => {
    const item = { ...row, amountUsd, baseFeeUsd: '0.024' }
    const file = Invoice.parse({ ...invoice, totalUsd: amountUsd, items: [item] })
    const line = {
      ...task,
      usd: amountUsd,
      base: item.baseFeeUsd,
      backlinks: { ...terms, rowUsd, counts },
    }
    const paid = { ...order, source: 'market', operator: 3, exposure: 3, usd: amountUsd, lines: [line] }
    return compareInvoice(file, { wallet: true, orders: [paid] })
  }
  const full = check('0.0276', { ...page, received: 100 })
  assert.equal(full.matched, true)
  assert.deepEqual(full.orders[0]?.backlinkRows, {
    ...terms,
    ...page,
    received: 100,
    discarded: 2,
    expectedUsd: '0.0276',
  })
  assert.equal(check('0.027564').matched, true)
  for (const recordedUsd of ['0.0276', '0.027564000000000001']) {
    const result = check(recordedUsd)
    assert.equal(result.matched, false)
    assert.deepEqual(result.findings, [
      { order: order.ref, issue: 'row_amount', expectedUsd: '0.027564', recordedUsd },
    ])
    assert.partialDeepStrictEqual(result.orders[0], {
      internalUsd: recordedUsd,
      invoicedUsd: recordedUsd,
      operatorCents: 3,
      walletCapturedCents: 0,
      backlinkRows: { ...terms, ...page, discarded: 1, expectedUsd: '0.027564' },
    })
  }
  const empty = { index: 0, received: 0, valid: 0 }
  assert.equal(check('0.024', empty).matched, true)
  assert.equal(check('0.0276', empty).findings[0]?.issue, 'row_amount')
  assert.equal(check('0.02697', page, '0.00003').matched, true)
  assert.equal(check('0.0276', { ...page, received: 101 }).findings[0]?.issue, 'receipt')
  const legacy = check('0.0276', null)
  assert.equal(legacy.matched, true)
  assert.deepEqual(legacy.orders[0]?.backlinkRows, {
    ...terms,
    index: null,
    received: null,
    valid: null,
    discarded: null,
    expectedUsd: null,
  })
})

await test('a link pays delivered answers once, rounded once, and an open answer stays open', () => {
  const grant = randomUUID()
  const second = { ...row, externalId: randomUUID() }
  const file = Invoice.parse({
    ...scope,
    grant,
    currency: 'USD',
    totalUsd: '0.02592',
    items: [row, second],
  })
  const sale = {
    ...order,
    source: 'connect',
    // 0.02592 USD at 0.95 with our margin are 3.45 cents.
    maximum: 5,
    charged: 4,
    usd: '0.02592',
    sold: '0.02592',
    operator: 3,
    exposure: 5,
    reserved: 5,
    captured: 4,
    released: 1,
    lines: [task, { ...task, hash: hash(second.externalId) }],
  }
  const check = (changed: object) =>
    compareInvoice(file, { grant, wallet: true, orders: [{ ...sale, ...changed }] }).findings.map(
      (f) => f.issue,
    )
  assert.deepEqual(check({}), [])
  assert.deepEqual(check({ sold: row.amountUsd }), ['conversion'], 'an answer without a price')
  assert.deepEqual(check({ lines: [task] }), ['order_total', 'missing_receipt'])
  const open = { hash: null, provider: row.provider, usd: null, base: null }
  assert.deepEqual(
    check({ pending: true, usd: null, lines: [task, open] }),
    ['pending', 'unknown', 'unknown', 'missing_receipt'],
    'the invoice line without a match stays visible',
  )
  const connections = [{ grant, label: 'Agentur' }]
  assert.deepEqual(compareInvoice(invoice, { ...snapshot, connections }).connections, connections)
})
