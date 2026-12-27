// Paid schedules of programs: one confirmed preview pays for every run until the end,
// each run counts, and nothing goes on after the connection has ended.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Cents } from '@crawlfoundry/contracts/access'
import type { ScheduleId } from '@crawlfoundry/contracts/automation'
import type { SchedulePreviewInput } from '@crawlfoundry/contracts/schedules'
import { automationService, digest, scheduleService } from '@crawlfoundry/core'
import { runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import type { Principal } from '@crawlfoundry/database'
import { origin, type Program } from '../agent.ts'
import { buying, selfHosted } from '../purchases.ts'

// How a request of this program arrives in the services (packages/core/src/capabilities).
const caller = ({ token, channel, address }: Program, right: 'buy' | 'write' | 'run' = 'buy') =>
  ({
    kind: channel,
    digest: digest(token),
    client: '',
    resource: new URL(address, origin).href,
    area: 'automation',
    right,
  }) as Principal

await test('a program sets up a paid schedule inside its budget', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const installation = await selfHosted(resources)
  const t = await buying(resources, installation)
  const { owner, a } = t.fixture
  const rates = installation.options.providers?.keywordRates ?? assert.fail()
  const getRates = () => rates
  const plans = scheduleService(t.app, { automation: automationService(t.app, getRates), getRates })
  await t.add(['blumen', 'rosen'])
  // The tools of the schedules arrive with their own package. The rules here hold without them.
  await t.admin.query(
    `INSERT INTO app.grant_opening(area,need,feature) SELECT 'automation',n,f
     FROM unnest(ARRAY['read','write','run']) n,unnest(ARRAY['','keywords']) f ON CONFLICT DO NOTHING`,
  )
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const preview = (input: SchedulePreviewInput, who = program) =>
    t.people.preview({ actor: caller(who), site: a }, 'automation.schedule', input)
  const daily = { frequency: 'daily', timeOfDay: '06:00', timezone: 'Europe/Berlin' } as const
  const stored = async (id: ScheduleId) =>
    (
      await t.admin.query<{ state: string; last: { status: string; reason?: string } | null }>(
        'SELECT state,last_result AS last FROM jobs.automation_schedule WHERE id=$1',
        [id],
      )
    ).rows[0]
  // The next date is due and the planner looks once.
  const run = async (id: ScheduleId) => {
    await t.admin.query(
      `UPDATE jobs.automation_run SET status='completed',finished_at=created_at
       WHERE schedule_id=$1 AND status IN ('claimed','started')`,
      [id],
    )
    const at = Date.now()
    await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [
      id,
      at - 60_000,
    ])
    await runAutomationPlannerTick(t.worker, getRates, () => at)
    return stored(id)
  }
  const buy = async (
    who = program,
    input: SchedulePreviewInput = { tool: 'tracking', rhythm: daily },
  ) => {
    const { previewId, state } = await preview(input, who)
    assert.equal(state, 'ready')
    const purchase = await t.confirm(who, previewId)
    assert.equal(purchase.state, 'accepted')
    return { purchase, id: purchase.scheduleId ?? assert.fail() }
  }

  await suite.test('the preview shows every limit and the whole sum is set aside', async () => {
    const offer = await preview({ tool: 'tracking', rhythm: daily })
    assert.partialDeepStrictEqual(offer, {
      state: 'ready',
      kind: 'automation.schedule',
      payer: 'supplier',
    })
    const { schedule, budget } = offer
    assert.ok(schedule && budget)
    // Nobody named an end, so it ends with the budget.
    assert.ok(schedule.endsAt <= budget.endsAt)
    assert.equal(schedule.totalCents, offer.maximumCents)
    assert.deepEqual(
      offer.items.map(({ item }) => item),
      ['scheduled_run'],
    )
    const purchase = await t.confirm(program, offer.previewId)
    assert.partialDeepStrictEqual(purchase, { state: 'accepted', runs: [], chargedCents: 0 })
    const id = purchase.scheduleId ?? assert.fail()
    assert.deepEqual(await t.confirm(program, offer.previewId), purchase)
    assert.equal(purchase.budget?.totalLeftCents, budget.totalLeftCents - offer.maximumCents)
    assert.equal((await stored(id))?.state, 'active')

    // Each run is an order of this purchase.
    await run(id)
    const { runs } = await t.confirm(program, offer.previewId)
    assert.equal(runs.length, 1)
    assert.equal((await t.budget(program)).budget?.total.reservedCents, offer.maximumCents)
    await plans.pause(owner, a, id)
  })

  await suite.test('more than the budget has left waits for a person', async () => {
    const beyond = await preview({
      tool: 'tracking',
      rhythm: daily,
      limits: { perRunCents: 150, perMonthCents: 4000, totalCents: 5900 },
    })
    assert.partialDeepStrictEqual(beyond, { state: 'needs_approval', reason: 'schedule' })
    const late = await preview({ tool: 'tracking', rhythm: { ...daily, endDate: '2027-11-30' } })
    assert.partialDeepStrictEqual(late, { state: 'needs_approval', reason: 'schedule' })
  })

  await suite.test('without a preview it may only become smaller', async () => {
    const { id } = await buy()
    const write = caller(program, 'write')
    const version = async () => (await plans.get(owner, a, id)).version ?? assert.fail()
    const change = async (limits: object, name?: string) =>
      plans.save(write, a, { scheduleId: id, version: await version(), limits, ...(name && { name }) })
    const { limits } = await change({}, 'Täglich')
    const month = limits.perMonthCents ?? assert.fail()
    assert.equal((await change({ perMonthCents: month - 1 })).limits.perMonthCents, month - 1)
    await assert.rejects(change({ perMonthCents: month }), { code: 'invalid_request' })
    // Also past the services: the database asks for the preview.
    const base = automationService(t.app, getRates)
    await assert.rejects(
      base.updateSchedule(write, a, id, {
        version: await version(),
        capPerMonthCents: Cents.parse(month),
      }),
      { code: 'forbidden' },
    )
    await plans.pause(write, a, id)
    assert.equal((await plans.resume(write, a, id)).state, 'active')

    // A person goes on with it. From now on it is theirs and no longer paid from the budget.
    const before = (await t.budget(program)).budget?.total.reservedCents ?? assert.fail()
    await plans.pause(owner, a, id)
    await plans.resume(owner, a, id)
    assert.ok(((await t.budget(program)).budget?.total.reservedCents ?? before) < before)
    await plans.pause(write, a, id)
    await assert.rejects(plans.resume(write, a, id), { code: 'forbidden' })
    await assert.rejects(plans.run(caller(program, 'run'), a, id), { code: 'forbidden' })
  })

  await suite.test('a paused budget skips its dates, an ended connection stops them', async () => {
    const other = await t.server.connect('api')
    await t.agree(other)
    const { id } = await buy(other)
    await t.setBudget(other, 'pause')
    assert.partialDeepStrictEqual(await run(id), {
      state: 'active',
      last: { status: 'blocked_budget', reason: 'agent_budget' },
    })
    await t.setBudget(other, 'resume')
    assert.notEqual((await run(id))?.last?.reason, 'agent_budget')
    // A new budget goes on with the schedules of the old one.
    await t.agree(other)
    assert.notEqual((await run(id))?.last?.reason, 'agent_access')
    assert.equal((await stored(id))?.state, 'active')

    await t.server.end(other)
    assert.partialDeepStrictEqual(await stored(id), {
      state: 'paused',
      last: { status: 'failed', reason: 'agent_access' },
    })
    assert.equal((await plans.get(owner, a, id)).needsConfirmation, 'permission')
  })

  await suite.test('a budget that ran out pauses the schedule with a reason', async () => {
    const other = await t.server.connect('api')
    await t.agree(other)
    const { id } = await buy(other)
    await t.admin.query('UPDATE app.grant_mandate SET ends_at=starts_at+1 WHERE grant_id=$1', [
      other.connection.id,
    ])
    assert.partialDeepStrictEqual(await run(id), {
      state: 'paused',
      last: { status: 'failed', reason: 'agent_access' },
    })
  })
})
