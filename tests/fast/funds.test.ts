import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Funds } from '@crawlfoundry/contracts/funds'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { financialRows, ledger } from '../../apps/web/src/funds-data.ts'
import { translator } from '../../apps/web/src/messages.ts'

const funds = Funds.parse({
  organizationId: randomUUID(),
  asOf: Date.UTC(2026, 1, 1),
  wallet: { balanceCents: 950, reservedCents: 100 },
  usage: { from: Date.UTC(2026, 0, 3), reservations: 29, captures: 1, releases: 0, chargedCents: 50 },
  bookings: Array.from({ length: 32 }, (_, i) => ({
    reference: randomUUID(),
    entry: i === 0 ? 'capture' : 'reserve',
    at: Date.UTC(2026, 1, 1 - i),
    domain: null,
    priceVersion: 2,
    amountCents: i === 0 ? 50 : 100,
  })),
  limits: [],
  more: false,
})

await test('financial projection rejects impossible balances, invalid dates and extra job details', () => {
  const row = funds.bookings[0]
  assert.ok(row)
  for (const changes of [
    { wallet: { balanceCents: 99, reservedCents: 100 } },
    { wallet: { balanceCents: 0, reservedCents: -1 } },
    { bookings: [{ ...row, amountCents: 0.99 }] },
    { bookings: [{ ...row, at: funds.asOf + 1 }] },
    { bookings: [{ ...row, purpose: 'unknown' }] },
    { bookings: [{ ...row, query: 'private search' }] },
    { bookings: Array(501).fill(row) },
    { usage: { ...funds.usage, from: funds.asOf + 1 } },
  ]) {
    assert.equal(Funds.safeParse({ ...funds, ...changes }).success, false)
  }
})

await test('the filter uses the server UTC cutoff and exports all matching rows across pages', () => {
  const result = ledger(funds, { filter: 'month', status: 'reserve', direction: 'asc', page: 99 })
  assert.equal(result.page, 2)
  assert.equal(result.rows.length, 9)
  assert.equal(result.filtered[0]?.at, funds.usage.from)
  assert.equal(result.filtered.at(-1)?.at, funds.asOf - 86400000)
  const [headers, ...rows] = financialRows(result, translator('de'))
  assert.deepEqual(headers, [
    'Zeitpunkt (UTC)',
    'Buchung',
    'Auftrags-ID',
    'Betrag in EUR-Cent',
    'Preisversion',
  ])
  assert.equal(rows.length, 29)
  assert.deepEqual(rows[0], [
    '2026-01-03T00:00:00.000Z',
    'Reservierung',
    result.filtered[0]?.reference,
    100,
    2,
  ])
  assert.equal(funds.bookings[0]?.at, funds.asOf)
  assert.deepEqual(ledger(funds, { status: 'release' }).rows, [])
})

await test('usage exports omit money and empty website columns, preserving historical charges if present', () => {
  const local = { ...funds, wallet: null }
  assert.equal(ledger(local, {}).paid, true)
  const view = ledger(
    Funds.parse({ ...local, bookings: local.bookings.map((b) => ({ ...b, amountCents: 0 })) }),
    {},
  )
  assert.equal(view.paid, false)
  const [headers, ...rows] = financialRows(view, translator('en'))
  assert.deepEqual(headers, ['Date and time (UTC)', 'Event', 'Job ID'])
  assert.equal(rows[0]?.[1], 'Job settled')
  assert.equal(rows[0]?.length, 3)
})

await test('site filters keep masked bookings out of exports and fail closed on stale choices', () => {
  const first = WorkspaceId.parse(randomUUID())
  const sites = [
    { workspaceId: first, domain: 'garten.example', customerId: null },
    { workspaceId: WorkspaceId.parse(randomUUID()), domain: 'unrelated.example', customerId: null },
  ]
  const scoped = Funds.parse({
    ...funds,
    bookings: funds.bookings.map((row, i) => (i === 0 ? { ...row, domain: 'garten.example' } : row)),
  })
  const filtered = ledger(scoped, { entry: first }, sites)
  assert.equal(filtered.choices.length, 1)
  assert.equal(filtered.filtered.length, 1)
  assert.equal(financialRows(filtered, translator('de'))[1]?.[2], 'garten.example')
  assert.deepEqual(ledger(scoped, { entry: randomUUID() }, sites).filtered, [])
  assert.deepEqual(ledger(funds, {}, sites).choices, [])
})

await test('mixed measurements and audits identify the tool in both paid and unpaid exports', () => {
  const view = ledger(
    Funds.parse({
      ...funds,
      bookings: funds.bookings.map((row, i) => ({
        ...row,
        domain: i === 2 ? null : 'garten.example',
        ...(i === 0 ? { purpose: 'keywords' } : {}),
      })),
    }),
    {},
  )
  const [headers, first, second] = financialRows(view, translator('de'))
  assert.equal(headers?.[4], 'Werkzeug')
  assert.equal(first?.[4], 'Keyword-Messung')
  assert.equal(second?.[4], 'Site Audit')
  assert.equal(financialRows(view, translator('de'))[3]?.[4], null)
  const rows = financialRows({ ...view, paid: false }, translator('en'))
  assert.equal(rows[1]?.[4], 'Keyword measurement')
})

await test('market bookings include the tool even without keyword transactions', () => {
  const bookings = [{ ...funds.bookings[0], domain: 'garten.example', purpose: 'market' }]
  const view = ledger(Funds.parse({ ...funds, bookings }), {})
  assert.equal(financialRows(view, translator('de'))[1]?.[4], 'Marktdaten')
  assert.equal(financialRows(view, translator('en'))[1]?.[4], 'Market data')
})
