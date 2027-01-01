import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Funds } from '@crawlfoundry/contracts/funds'
import { SpendingReport } from '@crawlfoundry/contracts/spending-report'
import {
  axis,
  course,
  jobRows,
  jobsFilter,
  jobTone,
  mark,
  parts,
  readFilter,
  readSort,
  share,
  show,
} from '../../apps/web/src/funds-data.ts'
import { limits } from '../../apps/web/src/spending-limits.ts'
import { translator } from '../../apps/web/src/messages.ts'
import { dayAgo, sampleFunds, sampleSpending, spendingAnswers } from '../browser/funds-fixture.ts'

const org = randomUUID()
const sites = [
  { workspaceId: randomUUID(), domain: 'garten.example' },
  { workspaceId: randomUUID(), domain: 'radhaus.example' },
]
const own = { wallet: false, supplier: true }
const { report, select } = spendingAnswers(org, own, sampleSpending(sites, own))
const list = {
  zone: 'UTC',
  asOf: report.asOf,
  sort: 'time',
  descending: true,
  page: 1,
  size: 50,
} as const

await test('the balance refuses impossible amounts, future dates and extra job details', () => {
  const booking = {
    reference: randomUUID(),
    entry: 'reserve',
    at: 1,
    domain: null,
    priceVersion: 2,
    amountCents: 100,
  }
  const funds = sampleFunds(org) as object
  assert.ok(Funds.safeParse({ ...funds, bookings: [booking] }).success)
  for (const changes of [
    { wallet: { balanceCents: 99, reservedCents: 100 } },
    { wallet: { balanceCents: 0, reservedCents: -1 } },
    { bookings: [{ ...booking, amountCents: 0.99 }] },
    { bookings: [{ ...booking, at: Date.now() * 2 }] },
    { bookings: [{ ...booking, query: 'private search' }] },
    { bookings: Array(501).fill(booking) },
  ])
    assert.equal(Funds.safeParse({ ...funds, ...changes }).success, false)
})

await test('both breakdowns, the bars and the filtered lists add up to the same total', () => {
  const t = translator('de')
  const total = show(report.totals, 'usd', 'de')
  for (const split of ['tool', 'site'] as const) {
    const shown = parts(report, split, t)
    assert.equal(
      shown.reduce((sum, part) => sum + part.jobs, 0),
      report.totals.jobs,
    )
    for (const part of shown) {
      const { total } = select({ ...list, ...jobsFilter({ [split]: part.id }) })
      assert.equal(show(total, 'usd', 'de'), show(part, 'usd', 'de'))
      assert.equal(total.jobs, part.jobs)
    }
  }
  assert.equal(show(select(list).total, 'usd', 'de'), total)
  const open = select({ ...list, ...jobsFilter({ result: 'undelivered' }) }).total
  assert.deepEqual(
    [open.jobs, open.undeliveredUsd],
    [report.totals.undelivered, report.totals.undeliveredUsd],
  )
  // Costs without a visible website keep a row of their own and no colour of a website.
  const hidden = parts(report, 'site', t).find((part) => part.id === 'none')
  assert.equal(hidden?.name, 'Ohne Website')
  assert.equal(hidden.tone, 'other')
  assert.ok(hidden.note)
  const job = select({ ...list, tool: 'none' }).rows[0]!
  assert.equal(jobTone(report, job, 'site'), 'other')
  assert.equal(jobTone(report, job, 'tool'), 'other')
})

await test('the address keeps valid filters and drops everything else', () => {
  const site = sites[0]!.workspaceId
  const filter = readFilter({ filter: '2026-02-03', term: 'audit', entry: site, status: 'undelivered' })
  assert.deepEqual(filter, { day: '2026-02-03', tool: 'audit', site, result: 'undelivered' })
  assert.deepEqual(jobsFilter(filter), { day: '2026-02-03', tool: 'audit', site, undelivered: true })
  const broken = readFilter({ filter: 'month', term: 'x', entry: 'y', status: 'reserve' })
  assert.ok(Object.values(broken).every((value) => value === undefined))
  assert.deepEqual(readSort({}), { sort: 'time', descending: true })
  assert.deepEqual(readSort({ doSort: 'usd' }), { sort: 'usd', descending: false })
  assert.deepEqual(readSort({ doSort: '-site' }), { sort: 'site', descending: true })
  assert.deepEqual(readSort({ doSort: '-volume' }), { sort: 'time', descending: true })
})

await test('the axis ends at a round value above the highest bar', () => {
  for (const peak of [0.001, 0.03, 0.42, 1, 7.31, 128, 99999]) {
    const { top, marks } = axis(peak, 'usd')
    assert.ok(top >= peak)
    assert.ok(marks.every((value) => Number.isInteger(value)))
    assert.equal(marks.at(-1), 0)
    assert.equal(marks[0], Math.round(top * 100))
  }
  assert.equal(axis(3, 'jobs').top, 4)
  assert.match(mark(50, 'cents', 'de').text, /^0,50$/)
  assert.equal(share(1, 1000, 'en'), '< 1%')
  assert.equal(share(0, 0, 'en'), '0%')
})

await test('the course of the month is drawn only from exact daily totals', () => {
  assert.equal(course(report), null)
  const month = {
    start: Date.now() - 1,
    end: Date.now() + 1,
    maximumCents: 1000,
    consumedCents: 500,
    reservedCents: 100,
    days: [2, 1, 0].map((ago, i) => ({ date: dayAgo(ago), cents: [100, 100, 500][i]! })),
  }
  const next = course(SpendingReport.parse({ ...report, month }))
  assert.deepEqual(next, {
    from: 27,
    before: 0,
    totals: [100, 100, 500],
    maximum: 1000,
    reserved: 100,
    taken: 600,
  })
  // A missing day is never filled in.
  const gap = { ...month, days: [month.days[0]!, month.days[2]!] }
  assert.equal(course(SpendingReport.parse({ ...report, month: gap })), null)
})

await test('limits of the organization are told apart from those of a website', () => {
  const row = { domain: null, unit: 'cents', maximum: 10, reserved: 0, consumed: 0 }
  const funds = Funds.parse(
    sampleFunds(org, {
      limits: [
        { ...row, period: 'monthly', domain: 'garten.example' },
        { ...row, period: 'monthly' },
        { ...row, period: 'parallel', unit: 'jobs', domain: 'garten.example' },
      ] as Funds['limits'],
    }),
  )
  const { monthly, daily, parallel, others } = limits(funds)
  assert.equal(monthly?.domain, null)
  assert.equal(daily, undefined)
  assert.equal(parallel.length, 1)
  assert.deepEqual(others, [funds.limits[0]])
})

await test('the CSV holds exact amounts and only the currencies that exist here', () => {
  const { rows: jobs } = select({ ...list, sort: 'usd' })
  const rows = jobs.map((job, i) => (i ? job : { ...job, openUsd: '0.0054' }))
  const [head = [], ...body] = jobRows(rows, report, translator('de'))
  assert.equal(body.length, rows.length)
  assert.deepEqual(head.slice(-5), [
    'Kosten bei Anbietern (EUR)',
    'Kosten bei Anbietern (USD)',
    'Auftragsnummer',
    'Ohne Beleg, höchstens (EUR)',
    'Ohne Beleg, höchstens (USD)',
  ])
  assert.equal(head.filter((name) => /EUR/.test(String(name))).length, 2)
  assert.ok(body.every((row) => row.length === head.length))
  const column = (name: string) => body.map((row) => row[head.indexOf(name)])
  assert.deepEqual(
    column('Kosten bei Anbietern (USD)'),
    rows.map((job) => job.usd),
  )
  assert.deepEqual(
    column('Auftragsnummer'),
    rows.map((job) => job.operationId),
  )
  assert.deepEqual(
    column('Ohne Beleg, höchstens (USD)'),
    rows.map((job) => job.openUsd),
  )
  assert.ok(column('Kosten bei Anbietern (EUR)').every((value) => value === null))
  assert.ok(column('Ohne Beleg, höchstens (EUR)').every((value) => value === null))
  const priced = jobRows(
    [{ ...rows[0]!, usd: '1.021', openUsd: '1.021' }],
    { ...report, eurPerUsd: '0.5' },
    translator('de'),
  )
  assert.deepEqual(priced[0], head)
  assert.deepEqual(priced[1]?.slice(-5), ['0.51', '1.021', rows[0]!.operationId, '0.52', '1.021'])
  assert.equal(show({ ...report.totals, usd: '0.005' }, 'usd', 'en', '0.9'), 'less than €0.01')
  assert.equal(mark(50, 'usd', 'en', '0.9').text, '€0.45')
  const paid = jobRows(
    [{ ...rows[0]!, cents: 5 as never }],
    { wallet: true, supplier: false },
    translator('en'),
  )
  assert.equal(paid[1]?.at(-2), '0.05')
  assert.ok(
    !jobRows(rows, { wallet: false, supplier: false }, translator('en'))[0]!.some((x) =>
      /EUR|USD/.test(String(x)),
    ),
  )
})

await test('a customer cannot supply the monthly limit in the change dialog', () => {
  const customer = {
    customer: randomUUID(),
    name: 'Garden',
    period: 'monthly',
    unit: 'cents',
    maximum: 100,
    consumed: 23,
    reserved: 4,
  }
  const funds = Funds.parse({ ...(sampleFunds(org) as object), limits: [], customerLimits: [customer] })
  assert.equal(limits(funds).monthly, undefined)
  assert.deepEqual(limits(funds).others, [{ ...customer, domain: null }])
  assert.equal(Funds.safeParse({ ...funds, limits: [{ ...customer, domain: null }] }).success, false)
  assert.equal(
    Funds.safeParse({ ...funds, customerLimits: [{ ...customer, setBy: 'private' }] }).success,
    false,
  )
})
