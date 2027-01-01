// Schedules of a program: whose money is short, what other schedules need of the same budget and
// how the purchase of a schedule ends that a person took over.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PreviewedSchedule } from '@crawlfoundry/contracts/agent/automation'
import { endingNotes } from '@crawlfoundry/contracts/agent/purchases'
import { automationService, scheduleService } from '@crawlfoundry/core'
import { runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import type { Program } from '../agent.ts'
import { buying, sampled } from '../purchases.ts'

const rhythm = { frequency: 'daily', timeOfDay: '06:00' }
const minute = 60_000

async function garden(resources: AsyncDisposableStack) {
  const installation = await sampled(resources)
  const t = await buying(resources, installation)
  const rates = installation.options.providers?.keywordRates
  const getRates = () => rates
  const { owner, a: site } = t.fixture
  const plans = scheduleService(t.app, { automation: automationService(t.app, getRates), getRates })
  const keywordIds = await t.add(['blumen', 'rosen'])
  const preview = async (program: Program, more: object = {}) => {
    await t.admin.query('DELETE FROM data.discovery_usage')
    const reply = await t.server.call(program, 'schedules_preview', {
      kind: 'rankings',
      rhythm,
      ...more,
    })
    return t.data(PreviewedSchedule, reply)
  }
  async function start(program: Program, more: object = {}) {
    const { plan, previewId } = await preview(program, more)
    const { scheduleId } = await t.confirm(program, previewId)
    return { plan, previewId, id: scheduleId ?? assert.fail() }
  }
  // One date of the schedule, and what came of it.
  async function due(id: string) {
    const now = Date.now()
    await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [
      id,
      now - minute,
    ])
    await runAutomationPlannerTick(t.worker, getRates, () => now)
    const { rows } = await t.admin.query<{ status: string; reason: string | null }>(
      'SELECT status,reason FROM jobs.automation_run WHERE schedule_id=$1 ORDER BY created_at DESC,id LIMIT 1',
      [id],
    )
    return rows[0] ?? assert.fail()
  }
  return { t, owner, site, plans, keywordIds, preview, start, due, getRates }
}

await test('a date without enough balance names the balance', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, start, due } = await garden(resources)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const { id } = await start(program)
  const { balance = 0, reserved = 0 } = (await t.wallet()) ?? {}
  await t.admin.query(
    `SELECT billing.wallet_reserve($1,'market',gen_random_uuid(),'tester',$2::int,$2::int,1,
       (extract(epoch FROM clock_timestamp())*1000)::bigint)`,
    [t.fixture.org, balance - reserved - 1],
  )
  assert.deepEqual(await due(id), { status: 'blocked_budget', reason: 'insufficient_balance' })
  assert.equal((await t.wallet())?.reserved, balance - 1)
})

await test('a client budget set after confirmation blocks one due date without a retry', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, start, due, getRates } = await garden(resources)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const { id } = await start(program)
  const before = await t.wallet()
  await t.admin.query(
    `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
     VALUES(gen_random_uuid(),'customer',$1,'cents','monthly',0)`,
    [t.fixture.customerA],
  )
  assert.deepEqual(await due(id), { status: 'blocked_budget', reason: 'denied' })
  await runAutomationPlannerTick(t.worker, getRates, Date.now)
  const runs = await t.admin.query('SELECT status FROM jobs.automation_run WHERE schedule_id=$1', [id])
  assert.deepEqual(runs.rows, [{ status: 'blocked_budget' }])
  assert.deepEqual(await t.wallet(), before)
})

await test('a date beyond the budget of the connection names the budget', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, keywordIds, start, due } = await garden(resources)
  const program = await t.server.connect('mcp')
  await t.agree(program, { perPurchaseCents: 10, perPeriodCents: 10, totalCents: 100 })
  const { id } = await start(program, {
    scope: { keywords: 'selected', keywordIds },
    limits: { perRunCents: 10, perMonthCents: 10, totalCents: 50 },
  })
  // The connection spends the rest of the period on something else.
  for (const phrase of ['tulpen', 'lilien', 'nelken', 'astern', 'veilchen', 'dahlien']) {
    const offer = await t.preview(program, { keywordIds: await t.add([phrase]) })
    if (offer.state === 'ready') await t.confirm(program, offer.previewId)
  }
  assert.deepEqual(await due(id), { status: 'blocked_budget', reason: 'agent_budget' })
  // The balance was never the problem.
  const { balance = 0, reserved = 0 } = (await t.wallet()) ?? {}
  assert.ok(balance - reserved > 100)
})

await test('the purchase of a schedule that a person took over ends', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, owner, site, plans, start } = await garden(resources)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const { previewId, id } = await start(program)
  assert.partialDeepStrictEqual(await t.confirm(program, previewId), {
    state: 'accepted',
    scheduleId: id,
  })
  await plans.pause(owner, site, id)
  await plans.resume(owner, site, id)
  assert.partialDeepStrictEqual(await t.confirm(program, previewId), {
    ...{ state: 'incomplete', afterSeconds: null, scheduleId: null, runs: [] },
    ...{ chargedCents: 0, note: endingNotes.replaced },
  })
})

await test('a preview leaves the other schedules their part of the budget', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, preview, start } = await garden(resources)
  const program = await t.server.connect('mcp')
  await t.agree(program, { perPurchaseCents: 100, perPeriodCents: 100, totalCents: 6000 })
  const limits = { perRunCents: 10, perMonthCents: 100, totalCents: 900 }
  const first = await start(program, { limits, name: 'eins' })
  const each = first.plan.expectedRunCents
  const fits = Math.min(31, Math.floor(100 / each))
  assert.deepEqual(first.plan.runsPerMonth, { planned: 31, covered: fits })
  const { plan } = await preview(program, { limits, name: 'zwei' })
  const rest = Math.floor((100 - Math.min(100, each * 31)) / each)
  assert.ok(rest < fits)
  assert.deepEqual(plan.runsPerMonth, { planned: 31, covered: rest })
  assert.match(plan.note ?? '', new RegExp(`covers only ${rest} of 31 runs a month`))
  // The schedule itself is no other one, and a paused one needs nothing.
  const same = await preview(program, {
    ...{ kind: undefined, rhythm: undefined, scheduleId: first.id },
    limits: { ...limits, totalCents: 1000 },
  })
  assert.deepEqual(same.plan.runsPerMonth, { planned: 31, covered: fits })
  const paused = await t.server.call(program, 'schedules_save', {
    ...{ action: 'set_state', scheduleIds: [first.id], state: 'paused' },
  })
  assert.equal(paused.status, 200, paused.text)
  assert.equal((await preview(program, { limits, name: 'zwei' })).plan.runsPerMonth.covered, fits)
})
