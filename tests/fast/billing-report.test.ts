import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { BillingReport, BillingRequest } from '@crawlfoundry/contracts/billing-report'
import { CustomerMonth } from '@crawlfoundry/contracts/agent/team'
import { Funds } from '@crawlfoundry/contracts/funds'
import { dailyLimit, hundredths, statementRows } from '../../apps/web/src/billing-report-data.ts'
import { csvCell } from '../../apps/web/src/delimited.ts'
import { translator } from '../../apps/web/src/messages.ts'

await test('daily and markup edits accept two decimal places without floating point rounding or scientific notation', () => {
  for (const [raw, cents] of [
    ['1,25', 125],
    ['0.5', 50],
    [' 0 ', 0],
    ['0.29', 29],
    ['21474836,47', 2147483647],
  ] as const)
    assert.equal(hundredths(raw), cents)
  for (const raw of [
    '',
    ' ',
    '-1',
    '+1',
    'e2',
    '1e2',
    '0,001',
    '3.',
    '21474836.48',
    '100000000',
    '1,00.1',
    '0x10',
  ])
    assert.equal(hundredths(raw), null)
})

await test('warning includes open reservations and distinguishes the hard stop from the 80 percent threshold', () => {
  const funds = Funds.parse({
    organizationId: randomUUID(),
    asOf: 1,
    wallet: null,
    usage: { from: 1, reservations: 0, captures: 0, releases: 0, chargedCents: 0 },
    bookings: [],
    more: false,
    limits: [],
  })
  assert.equal(dailyLimit(funds), null)
  const limit = (reserved: number, maximum = 100, consumed = 60) =>
    dailyLimit({
      ...funds,
      limits: [
        { domain: 'demo.example', period: 'daily', unit: 'cents', maximum: 0, consumed: 0, reserved: 0 },
        { domain: null, period: 'daily', unit: 'cents', maximum, consumed, reserved },
      ],
    })
  assert.equal(limit(19)?.warn, false)
  assert.equal(limit(20)?.warn, true)
  assert.equal(limit(20)?.remaining, 20)
  assert.equal(limit(40)?.remaining, 0)
  assert.equal(limit(0, 0, 0)?.warn, true)
})

await test('customer CSV preserves decimal receipts, excludes incomplete positions and prevents formulas in either language', () => {
  const customer = { id: randomUUID(), name: '=SUM(A1,A2)' }
  const line = {
    date: '2024-02-29',
    service: 'metrics',
    basis: 'direct',
    count: 3,
    priceVersion: 1,
    costEur: '0.012345678901234567890123456789012345',
  }
  const report = BillingReport.parse({
    organizationId: randomUUID(),
    customer,
    month: '2024-02',
    markupBps: 1000,
    baseCents: 2,
    totalCents: 2,
    undeliveredCents: 0,
    lines: [line, { ...line, basis: 'unpriced', costEur: null }],
  })
  const request = { customerId: customer.id, month: '2024-02', markupBps: 0 }
  assert.ok(BillingRequest.safeParse(request).success)
  assert.equal(BillingRequest.safeParse({ ...request, price: 8 }).success, false)
  const { organizationId, lines, ...summary } = report
  const first = { ...summary, items: lines.slice(0, 1) }
  assert.deepEqual(CustomerMonth.parse(first), first)
  assert.equal(CustomerMonth.safeParse({ ...first, organizationId }).success, false)
  assert.equal(
    CustomerMonth.safeParse({ ...first, items: [{ ...line, actor: 'private' }] }).success,
    false,
  )
  for (const invalid of [
    { ...line, actor: 'secret' },
    { ...line, costEur: null },
    { ...line, basis: 'unpriced' },
    { ...line, date: '2024-03-01' },
  ])
    assert.equal(BillingReport.safeParse({ ...report, lines: [invalid] }).success, false)
  const market = BillingReport.parse({
    ...report,
    lines: [{ ...line, service: 'market', costEur: '0.02' }],
  })
  for (const locale of ['de', 'en'] as const) {
    const t = translator(locale)
    const rows = statementRows(report, t)
    const comparison = statementRows(
      { ...market, lines: [{ ...market.lines[0]!, service: 'comparison' }] },
      t,
    )
    assert.equal(comparison[1]?.[4], locale === 'de' ? 'Content-Vergleich' : 'Content comparison')
    assert.deepEqual(comparison[1]?.slice(5), statementRows(market, t)[1]?.slice(5))
    assert.equal(statementRows(market, t)[1]?.[4], locale === 'de' ? 'Marktdaten' : 'Market data')
    assert.equal(rows.length, 4)
    assert.ok(rows.every((row) => row.length === 11))
    assert.ok(rows[1]?.includes(line.costEur))
    assert.equal(rows[2]?.[8], null)
    assert.deepEqual(rows[3]?.slice(-2), [10, 2])
    assert.ok(rows[1]?.map(csvCell).join(',').includes(`"'=SUM(A1,A2)"`))
    assert.equal(
      t('brSummary', { month: report.month, count: 1, base: '0.02' }).includes(
        locale === 'de' ? '1 Auftrag' : '1 job',
      ),
      true,
    )
  }
})
