// Keyword research and local checks in the spending report and the activity: paid from the balance of
// the Cloud or by the supplier account of a self-hosted installation.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Client } from 'pg'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { ActivityDaysRequest, ActivityOverviewRequest } from '@crawlfoundry/contracts/activity'
import { SpendingJobsRequest } from '@crawlfoundry/contracts/spending-report'
import {
  readActivityDays,
  readActivityOverview,
  readSpending,
  readSpendingJobs,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { installation } from '../connect-installation.ts'
import { setup } from '../setup.ts'
import { history, past } from './spending-fixture.ts'

const zone = 'Europe/Berlin'
const hour = 3_600_000
const denied = { code: 'forbidden' }
const report = (db: Database, who: Principal, org: OrganizationId) =>
  db.read(who, (tx) => readSpending(tx, org, { zone }))
const jobs = (db: Database, who: Principal, org: OrganizationId, asOf: number, input: object = {}) =>
  db.read(who, (tx) =>
    readSpendingJobs(
      tx,
      org,
      SpendingJobsRequest.parse({
        ...{ zone, asOf, sort: 'time', descending: true, page: 1, size: 500 },
        ...input,
      }),
    ),
  )
const overview = (db: Database, who: Principal, org: OrganizationId, input: object = {}) =>
  db.read(who, (tx) =>
    readActivityOverview(tx, org, ActivityOverviewRequest.parse({ zone, period: 30, ...input })),
  )
const days = (db: Database, who: Principal, org: OrganizationId) =>
  db.read(who, (tx) => readActivityDays(tx, org, ActivityDaysRequest.parse({ zone, period: 30 })))
// What the balance really paid, straight from the ledger.
const captured = async (admin: Client, org: string) =>
  (
    await admin.query<{ cents: number }>(
      `SELECT coalesce(sum(cents),0)::int AS cents FROM billing.ledger_event WHERE organization_id=$1 AND kind='capture'`,
      [org],
    )
  ).rows[0]!.cents

await test('the Cloud names website and state of research and local checks from the reservation on', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, sql: admin, fixture, epoch } = await installation(resources, 'cloud')
  const { a, b, c, org, foreignOrg, customerA, customerB, customerC, owner, other, reader } = fixture
  const write = (workspace: string, customer: string, organization: string = org, actor = owner) =>
    history(admin, { organization, workspace, customer, epoch, actor: actor.subject })
  const [garden, bikes] = [write(a, customerA), write(b, customerB)]
  const now = Date.now()
  const [start, end] = [now - 5 * hour, now - 4 * hour]
  const made = await past(admin, async () => ({
    waiting: (await garden.discovery({ start, state: 'queued', maximum: 30 })).id,
    found: (await garden.discovery({ start, end, state: 'completed', maximum: 30, cents: 2 })).id,
    part: (await bikes.discovery({ start, end, state: 'partial', maximum: 30, cents: 4 })).id,
    stopped: (await garden.discovery({ start, end, state: 'cancelled', maximum: 30 })).id,
    unclear: (await garden.discovery({ start, end, state: 'unresolved', maximum: 30, held: true })).id,
    removed: await garden.discovery({ start, end, state: 'completed', maximum: 30, cents: 8 }),
    measuring: await garden.area({ start, state: 'running', maximum: 9 }),
    grid: await bikes.area({ start, end, state: 'ready', maximum: 9, cents: 5 }),
    failed: await garden.area({ start, end, state: 'failed', maximum: 9 }),
    lost: await garden.area({ start, end, state: 'unresolved', maximum: 9, cents: 3 }),
    maps: await garden.area({ start, end, state: 'partial', maximum: 9, cents: 1, point: true }),
    foreign: (
      await write(c, customerC, foreignOrg, other).discovery({
        ...{ start, end, state: 'completed', maximum: 30, cents: 6 },
      })
    ).id,
    // The free collection of ideas is no purchase.
    free: (await garden.discovery({ start, end, state: 'completed', kind: 'collect' })).id,
  }))
  await admin.query('DELETE FROM data.discovery_run WHERE id=$1', [made.removed.run])
  // A booking that names the job of another organization stays without its website.
  await past(admin, () => garden.book('discovery', made.foreign, start, 7, end))

  const view = await report(db, owner, org)
  const { rows, total } = await jobs(db, owner, org, view.asOf)
  const line = (id: string) => {
    const row = rows.find((item) => item.operationId === id)
    return row && [row.tool, row.workspaceId, row.result, row.cents, row.heldCents]
  }
  assert.deepEqual(
    {
      waiting: line(made.waiting),
      found: line(made.found),
      part: line(made.part),
      stopped: line(made.stopped),
      unclear: line(made.unclear),
      removed: line(made.removed.id),
      measuring: line(made.measuring),
      grid: line(made.grid),
      failed: line(made.failed),
      lost: line(made.lost),
      maps: line(made.maps),
      foreign: line(made.foreign),
      free: line(made.free),
    },
    {
      waiting: ['discovery', a, 'running', null, 30],
      found: ['discovery', a, 'delivered', 2, null],
      part: ['discovery', b, 'partial', 4, null],
      stopped: ['discovery', a, 'cancelled', 0, null],
      unclear: ['discovery', a, 'unclear', null, 30],
      removed: ['discovery', a, 'delivered', 8, null],
      measuring: ['area', a, 'running', null, 9],
      grid: ['area', b, 'delivered', 5, null],
      failed: ['area', a, 'none', 0, null],
      lost: ['area', a, 'unclear', 3, null],
      maps: ['area', a, 'partial', 1, null],
      foreign: ['discovery', null, 'delivered', 7, null],
      free: undefined,
    },
  )
  // Every job once, and the sum is exactly what the balance paid.
  assert.equal(new Set(rows.map((row) => row.operationId)).size, rows.length)
  const cents = 2 + 4 + 8 + 5 + 3 + 1 + 7
  assert.deepEqual([view.totals.cents, total.cents, await captured(admin, org)], [cents, cents, cents])
  assert.equal(view.totals.jobs, 12)
  assert.deepEqual(
    view.sites.map((part) => [part.site, part.cents]).sort(),
    [
      [a, 14],
      [b, 9],
      ['none', 7],
    ].sort(),
  )
  // The buyer sees the price of the balance and never what the supplier took.
  assert.deepEqual([view.supplier, view.totals.usd], [false, '0'])
  assert.ok(rows.every((row) => row.usd === null && row.undeliveredUsd === null))
  const started = (id: string) => rows.find((row) => row.operationId === id)?.trigger
  assert.deepEqual(started(made.found), { by: 'person', name: 'Robin Keller' })
  assert.deepEqual(started(made.maps), { by: 'person', name: 'Robin Keller' })
  assert.deepEqual(started(made.grid), { by: 'schedule', name: 'Robin Keller' })
  assert.equal(started(made.removed.id), null)
  // Before the settlement both were running.
  const earlier = await jobs(db, owner, org, end - 1)
  assert.equal(earlier.total.cents, 0)
  for (const id of [made.found, made.grid, made.lost])
    assert.partialDeepStrictEqual(
      earlier.rows.find((row) => row.operationId === id),
      { result: 'running', cents: null, endedAt: null },
    )

  const activity = await overview(db, owner, org)
  assert.deepEqual(activity.kinds, { discovery: 5, area: 5 })
  assert.deepEqual((await overview(db, owner, org, { workspaceId: b })).kinds, { discovery: 1, area: 1 })
  const groups = (await days(db, owner, org)).days.flatMap((day) => day.jobs)
  const states = (kind: string) => groups.find((group) => group.kind === kind)?.states
  assert.deepEqual(states('discovery'), {
    ...{ queued: 1, completed: 1, partial: 1, cancelled: 1, unresolved: 1 },
  })
  assert.deepEqual(states('area'), { running: 1, completed: 1, failed: 1, unresolved: 1, partial: 1 })
  assert.doesNotMatch(JSON.stringify([activity, groups]), /Kaffee|cents|receipt|usd/i)

  // Without the right to see the costs a member sees neither balance nor jobs.
  await assert.rejects(report(db, reader, org), denied)
  await assert.rejects(jobs(db, reader, org, now), denied)
  await assert.rejects(overview(db, reader, org), denied)
  // With it, the website of another client stays without a name.
  await admin.query('UPDATE app.membership SET billing=true WHERE organization_id=$1 AND user_id=$2', [
    org,
    reader.subject,
  ])
  const mine = await report(db, reader, org)
  assert.deepEqual([mine.totals.jobs, mine.totals.cents], [12, cents])
  assert.deepEqual(
    mine.sites.map((part) => [part.site, part.cents]).sort(),
    [
      [a, 14],
      ['none', 16],
    ].sort(),
  )
  assert.doesNotMatch(JSON.stringify(await jobs(db, reader, org, mine.asOf)), new RegExp(b))
  // The other organization sees its own purchase only.
  const theirs = await report(db, other, foreignOrg)
  assert.deepEqual(
    [theirs.totals.jobs, theirs.totals.cents, theirs.sites.map((part) => part.site)],
    [1, 6, [c]],
  )
  assert.deepEqual((await overview(db, other, foreignOrg)).kinds, { discovery: 1 })
  await assert.rejects(report(db, other, org), denied)
  await assert.rejects(overview(db, other, org), denied)
  for (const call of [
    `SELECT billing.spending_research('${org}',0,${now})`,
    `SELECT app.activity_research('${org}',NULL,0)`,
  ])
    await assert.rejects(
      db.read(owner, (tx) => tx.execute(call)),
      denied,
    )
})

await test('a self-hosted installation keeps its amounts and lists both in the activity', async () => {
  await using t = await setup()
  const { a, org, customerA, owner } = t.fixture
  const add = history(t.admin, {
    ...{ organization: org, workspace: a, customer: customerA, epoch: t.epoch, actor: owner.subject },
  })
  const now = Date.now()
  const [start, end] = [now - 5 * hour, now - 4 * hour]
  const made = await past(t.admin, async () => ({
    waiting: (await add.discovery({ start, state: 'running' })).id,
    found: (await add.discovery({ start, end, state: 'completed', usd: '0.0125' })).id,
    stopped: (await add.discovery({ start, end, state: 'cancelled' })).id,
    measuring: await add.area({ start, state: 'running' }),
    grid: await add.area({ start, end, state: 'ready', usd: '0.05' }),
  }))
  const view = await report(t.app, owner, org)
  assert.deepEqual([view.totals.jobs, view.totals.cents, view.totals.usd], [4, 0, '0.0625'])
  assert.deepEqual(
    view.sites.map((part) => part.site),
    [a],
  )
  const { rows } = await jobs(t.app, owner, org, view.asOf)
  const line = (id: string) => {
    const row = rows.find((item) => item.operationId === id)
    return row && [row.tool, row.result, row.cents, row.usd]
  }
  assert.deepEqual(line(made.waiting), ['discovery', 'running', null, null])
  assert.deepEqual(line(made.found), ['discovery', 'delivered', null, '0.0125'])
  assert.deepEqual(line(made.measuring), ['area', 'running', null, null])
  assert.deepEqual(line(made.grid), ['area', 'delivered', null, '0.05'])
  // Stopped before anything was sent, so it cost nothing.
  assert.equal(line(made.stopped), undefined)

  assert.deepEqual((await overview(t.app, owner, org)).kinds, { discovery: 3, area: 2 })
  // Unfinished work from before a restore does not run any more.
  await t.admin.query('UPDATE jobs.area_run SET epoch=$1 WHERE id=ANY($2)', [
    randomUUID(),
    [made.measuring, made.grid],
  ])
  assert.deepEqual((await overview(t.app, owner, org)).kinds, { discovery: 3, area: 1 })
  // A disabled area takes its jobs along.
  await t.admin.query(
    "UPDATE app.organization SET disabled_modules='{keywords}',modules_version=modules_version+1 WHERE id=$1",
    [org],
  )
  assert.deepEqual((await overview(t.app, owner, org)).kinds, {})
})
