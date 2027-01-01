import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { ActivityOverviewRequest } from '@crawlfoundry/contracts/activity'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import { intervals } from '@crawlfoundry/contracts/periods'
import { SpendingJobsRequest, type SpendingQuery } from '@crawlfoundry/contracts/spending-report'
import { exportService, exportSources, organizationService } from '@crawlfoundry/core'
import { organizations, type Principal } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'
import { at, history, past } from './spending-fixture.ts'

// Spending and activity over a free period of up to 16 months (team_reports.sql).

const zone = 'Europe/Berlin'
const minute = 60_000
const denied = { code: 'forbidden' }
// Noon, so that no clock change moves the day.
const noon = (day: string) => at(day + 'T12:00:00Z')

async function fixed(t: TestSystem, who: Principal) {
  const info = await t.app.read(who, (tx) => organizations.info(tx, t.fixture.org))
  assert.ok(info)
  return { ...who, expectedAccess: info.accessRevision }
}

async function csv(t: TestSystem, who: Principal, kind: string, filter: Record<string, unknown>) {
  const files = exportService(t.app, exportSources(t.app)).organization
  const { id } = await files.create(who, t.fixture.org, { kind, filter })
  const chunks: Uint8Array[] = []
  for await (const chunk of (await files.open(who, t.fixture.org, id)).body) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8').trim().split('\r\n')
}

await test('spending of a free period adds up, compares and splits', async () => {
  await using t = await setup()
  const { a, b, customerA, customerB, org, owner, reader, other } = t.fixture
  const today = new Date().toISOString().slice(0, 10)
  const ago = (days: number) => shiftDay(today, -days)
  const place = { organization: org, epoch: t.epoch, actor: owner.subject }
  const garden = history(t.admin, { ...place, workspace: a, customer: customerA })
  const bikes = history(t.admin, { ...place, workspace: b, customer: customerB })
  await past(t.admin, async () => {
    const audit = (site: typeof garden, day: string, cents: number) =>
      site.audit({ start: noon(day), end: noon(day) + minute, cents })
    await audit(garden, ago(400), 40)
    await audit(garden, ago(200), 20)
    await audit(bikes, ago(200), 5)
    await audit(bikes, ago(100), 7)
    await garden.market({ start: noon(ago(100)), end: noon(ago(100)) + minute, usd: '0.02' })
  })
  const service = organizationService(t.app, randomBytes(32))
  const who = await fixed(t, owner)
  const period = { from: ago(240), to: ago(90) }
  const read = (query: Partial<SpendingQuery> = {}) =>
    service.spendingOverview(who, org, { zone, period, ...query })

  const months = await read({
    compare: { from: ago(480), to: ago(300) },
    interval: 'month',
    group: 'site',
  })
  assert.deepEqual(months.total, { jobs: 4, cents: 32, usd: '0.02', undeliveredUsd: '0' })
  assert.deepEqual(months.previous, { jobs: 1, cents: 40, usd: '0', undeliveredUsd: '0' })
  assert.deepEqual(
    months.groups.map((part) => [part.key, part.jobs, part.cents, part.previous?.cents]),
    [
      [a, 2, 20, 40],
      [b, 2, 12, 0],
    ],
  )
  assert.deepEqual(
    months.course?.map(({ from, to }) => ({ from, to })),
    intervals(period, 'month'),
  )
  assert.equal(
    months.course?.reduce((sum, part) => sum + part.cents, 0),
    32,
  )

  await t.admin.query("UPDATE app.customer SET name='Garden' WHERE id=$1", [customerA])
  const clients = await read({ group: 'customer', compare: { from: ago(480), to: ago(300) }, limit: 1 })
  assert.deepEqual(clients.total, months.total)
  assert.deepEqual(clients.previous, months.previous)
  assert.equal(clients.more, 1)
  assert.partialDeepStrictEqual(clients.groups[0], {
    key: customerA,
    domain: null,
    cents: 20,
    usd: '0.02',
    previous: { cents: 40 },
  })

  const tools = await read({ site: a, limit: 1 })
  assert.deepEqual([tools.groups[0]?.key, tools.more, tools.course], ['audit', 1, null])
  assert.equal(tools.previous, null)
  // The jobs behind the figures, over the same days.
  const jobs = await service.spendingJobs(
    who,
    org,
    SpendingJobsRequest.parse({
      ...{ zone, asOf: tools.asOf, period, site: a },
      ...{ sort: 'time', descending: false, page: 1, size: 500 },
    }),
  )
  assert.deepEqual([jobs.total.jobs, jobs.total.cents, jobs.rows[0]?.date], [2, 20, ago(200)])

  const file = await csv(t, who, 'team.spending', { zone, period, site: a })
  assert.equal(file.length, 3)
  assert.ok(file.at(-1)?.startsWith(`"${ago(200)}","audit","garten.example","delivered","person"`))

  await assert.rejects(read({ period: { from: ago(600), to: ago(90) } }))
  await assert.rejects(read({ zone: 'Europe/Nowhere' }))
  await assert.rejects(service.spendingOverview(await fixed(t, reader), org, { zone, period }), denied)
  await assert.rejects(
    service.spendingOverview({ ...other, expectedAccess: 'x' }, org, { zone, period }),
  )
})

await test('activity covers exact days as well as days back', async () => {
  await using t = await setup()
  const { org, owner, editor } = t.fixture
  const today = new Date().toISOString().slice(0, 10)
  const ago = (days: number) => shiftDay(today, -days)
  const rename = (day: string) =>
    t.admin.query(
      `INSERT INTO app.organization_event(id,organization_id,at,action,actor,before,after)
       VALUES($1,$2,$3,'rename',$4,'Alt','Neu')`,
      [randomUUID(), org, noon(day), owner.subject],
    )
  for (const day of [ago(300), ago(200), ago(199), ago(5)]) await rename(day)
  const service = organizationService(t.app, randomBytes(32))
  const who = await fixed(t, owner)
  const asked = (period: ActivityOverviewRequest['period']) => ({ zone, period }) as const

  const span = asked({ from: ago(200), to: ago(100) })
  const overview = await service.activityOverview(who, org, span)
  assert.equal(overview.days.length, 101)
  assert.deepEqual([overview.days[0]?.date, overview.days.at(-1)?.date], [ago(200), ago(100)])
  assert.equal(overview.actions.rename, 2)
  const { days, remaining } = await service.activityDays(who, org, span)
  assert.deepEqual([days.map((day) => day.date), remaining], [[ago(199), ago(200)], 0])
  const file = await csv(t, who, 'team.activity', { ...span, group: 'changes' })
  assert.equal(file.length, 3)
  assert.ok(file[1]?.startsWith(`"${ago(199)}T12:00:00.000Z","changes","rename",`))
  // A period that is not over yet ends today.
  const open = await service.activityOverview(
    who,
    org,
    asked({ from: ago(10), to: shiftDay(today, 20) }),
  )
  assert.ok((open.days.at(-1)?.date ?? '') <= shiftDay(today, 1))
  assert.equal(open.days[0]?.date, ago(10))
  assert.equal((await service.activityOverview(who, org, asked(14))).days.length, 14)

  await assert.rejects(
    service.activityOverview(who, org, asked({ from: shiftDay(today, 5), to: shiftDay(today, 9) })),
  )
  await assert.rejects(service.activityOverview(who, org, asked({ from: ago(600), to: today })))
  await assert.rejects(service.activityOverview(await fixed(t, editor), org, span), denied)
})
