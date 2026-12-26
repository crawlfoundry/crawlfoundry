// What the tools for paid schedules answer: prices that agree with each other, the rule of the
// budget, and refusals that name their reason and the next step.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { z } from 'zod'
import {
  PreviewedSchedule,
  ScheduleAdvice,
  ScheduleDetail,
} from '@crawlfoundry/contracts/agent/automation'
import { Purchase } from '@crawlfoundry/contracts/agent/purchases'
import { ApprovalList } from '@crawlfoundry/contracts/agent/updates'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { addReading } from '@crawlfoundry/core'
import type { Program, Reply } from '../agent.ts'
import { buying, sampled } from '../purchases.ts'

const wish = { kind: 'rankings', rhythm: { frequency: 'weekly' } }

await test('paid schedules of a program', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await buying(resources, await sampled(resources))
  const { owner, a } = t.fixture
  const ids = (await t.add(['blumen', 'rosen'])).map((id) => KeywordId.parse(id))
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const call = (name: string, input: object, who: Program = program) =>
    t.server.call(who, name, { site: a, ...input })
  const read = <S extends z.ZodType>(schema: S, reply: Reply) =>
    t.data<z.output<S>>(schema as never, reply)
  const preview = async (input: object, who = program) =>
    read(PreviewedSchedule, await call('schedules_preview', input, who))
  const one = async (scheduleId: string | null) =>
    read(ScheduleDetail, await call('schedules_list', { view: 'one', scheduleId }))
  const buy = async (input: object) => {
    const { previewId } = await preview(input)
    const reply = await call('purchases_confirm', { previewId })
    return read(Purchase, reply).scheduleId ?? assert.fail(reply.text)
  }
  const refused = ({ status, body, text }: Reply) => {
    assert.notEqual(status, 200, text)
    return [body.error, body.reason]
  }
  const set = async (scheduleId: string, state: string) => {
    const reply = await call('schedules_save', { action: 'set_state', scheduleIds: [scheduleId], state })
    return (reply.body.data as { items: object[] }).items[0]
  }

  // Keywords with a place can need a second measurement, which a run holds back.
  const place = async (chosen: KeywordId[], position: number) => {
    for (const id of chosen)
      await addReading(t.app, owner, a, {
        id,
        reading: {
          ...{ kind: 'serp', source: 'manual', costCents: 0 },
          observedAt: Date.now() - 86_400_000 + position,
          value: {
            depth: 10,
            results: Array.from({ length: 10 }, (_, i) => ({
              ...{ organic: i + 1, absolute: i + 1, title: null },
              url: `https://${i + 1 === position ? 'garten' : 'other'}.example/${String(i)}`,
            })),
          },
        },
      })
  }

  await suite.test('a measurement in between changes neither the price nor the consent', async () => {
    const { previewId, plan } = await preview(wish)
    await place(ids, 3)
    const again = await preview(wish)
    assert.equal(again.plan.expectedRunCents, plan.expectedRunCents)
    const bought = read(Purchase, await call('purchases_confirm', { previewId }))
    assert.equal(bought.state, 'accepted')
    await call('items_delete', { kind: 'automation.schedule', ids: [bought.scheduleId] })
  })

  await suite.test('the expected price leaves out what is only held back', async () => {
    const before = (await preview(wish)).plan.expectedRunCents
    const { plan, purchase } = await preview(wish)
    assert.equal(plan.expectedRunCents, before)
    assert.equal(purchase?.items[0]?.unitPrice, (before / 100).toFixed(2))
    const id = await buy(wish)
    assert.equal((await one(id)).expectedRunCents, before)
    const stored = await t.admin.query<{ most: number }>(
      'SELECT estimated_run_cents::int AS most FROM jobs.automation_schedule WHERE id=$1',
      [id],
    )
    assert.ok((stored.rows[0]?.most ?? 0) > before, 'the app still counts the second measurement')
    await call('items_delete', { kind: 'automation.schedule', ids: [id] })
  })

  await suite.test('it names schedules that measure the same keywords on the same days', async () => {
    const note = async (input: object) => (await preview(input)).plan.note ?? assert.fail()
    assert.match(await note(wish), /^Every run, also one by hand, measures and costs again/)
    assert.doesNotMatch(await note(wish), /Already measured/)
    const id = await buy({ ...wish, name: 'Erster' })
    assert.match(await note(wish), /Already measured .*"Erster" \(2 of the same keywords\)/)
    // It does not name itself, and nothing is said once it is gone.
    assert.doesNotMatch(await note({ scheduleId: id, limits: { perMonthCents: 400 } }), /Already/)
    await call('items_delete', { kind: 'automation.schedule', ids: [id] })
    assert.doesNotMatch(await note(wish), /Already measured/)
  })

  await suite.test('it says how many runs the monthly limit pays for', async () => {
    const all = await preview(wish)
    // A weekly plan reaches four or five dates in its fullest month, whatever day the test runs on.
    const { planned, covered } = all.plan.runsPerMonth
    assert.ok(planned === 4 || planned === 5)
    assert.equal(covered, planned)
    const each = all.plan.expectedRunCents
    const limits = { perRunCents: 2 * each, perMonthCents: 2 * each }
    const { plan } = await preview({ ...wish, limits })
    assert.deepEqual(plan.runsPerMonth, { planned, covered: 2 })
    assert.ok(plan.expectedThisMonthCents <= limits.perMonthCents)
  })

  await suite.test('it names the rule of the budget and what the balance lacks', async () => {
    const { purchase } = await preview(wish)
    assert.equal(purchase?.missingCents, null)
    assert.match(purchase.items[0]?.note ?? '', /every run counts like one purchase/)
    // The next run is paid for, so it can start. All of them are not.
    const limits = { perRunCents: 100, perMonthCents: 500, totalCents: 1500 }
    assert.partialDeepStrictEqual((await preview({ ...wish, limits })).purchase, {
      ...{ state: 'ready', maximumCents: 1500, availableCents: 1000, missingCents: 500 },
    })
  })

  await suite.test('suggestions end with the budget like the preview', async () => {
    const reply = await call('schedules_list', { view: 'recommendations' })
    const advised = read(ScheduleAdvice, reply).items.find(({ kind }) => kind === 'rankings')
    const { plan } = await preview({ kind: 'rankings' })
    assert.deepEqual(
      [advised?.perRunCents, advised?.perMonthCents, advised?.totalCents],
      [plan.expectedRunCents, plan.limits.perMonthCents, plan.limits.totalCents],
    )
  })

  await suite.test('a refusal says why and what to do next', async () => {
    const old = await preview(wish)
    await t.admin.query('UPDATE jobs.agent_offer SET expires_at=created_at+1 WHERE id=$1', [
      old.previewId,
    ])
    const expired = await call('purchases_confirm', { previewId: old.previewId })
    assert.deepEqual(refused(expired), ['detail_expired', 'preview_expired'])
    assert.match(expired.text, /expired. Nothing was charged. Call the same preview tool again/)

    // A measurement of more keywords could need a second one, which only the limits hold back.
    const same = await preview(wish)
    await place(ids.slice(1), 5)
    const kept = await call('purchases_confirm', { previewId: same.previewId })
    const { scheduleId } = read(Purchase, kept)
    await call('items_delete', { kind: 'automation.schedule', ids: [scheduleId] })

    const cheap = await preview(wish)
    await t.add(['tulpen'])
    const outdated = await call('purchases_confirm', { previewId: cheap.previewId })
    assert.deepEqual(refused(outdated), ['conflict', 'preview_outdated'])
    assert.match(outdated.text, /Nothing was charged/)

    const id = await buy(wish)
    assert.equal((await call('schedules_run', { scheduleId: id })).status, 200)
    const twice = await call('schedules_run', { scheduleId: id })
    assert.deepEqual(refused(twice), ['conflict', 'already_running'])
    await set(id, 'paused')
    const paused = await call('schedules_run', { scheduleId: id })
    assert.deepEqual(refused(paused), ['conflict', 'paused'])
    assert.match(paused.text, /schedules_save, action set_state/)
    const { version } = await one(id)
    const change = { action: 'change', scheduleId: id, version, name: 'Alt' }
    assert.equal((await call('schedules_save', { ...change, name: 'Neu' })).status, 200)
    const late = await call('schedules_save', change)
    assert.deepEqual(refused(late), ['conflict', 'changed_since'])
    assert.match(late.text, /nothing was saved/)
    const wide = await call('schedules_save', {
      ...{ action: 'change', scheduleId: id, rhythm: { frequency: 'daily' } },
    })
    assert.deepEqual(wide.body.fields, [{ path: 'rhythm', issue: 'use_schedules_preview' }])
    await call('items_delete', { kind: 'automation.schedule', ids: [id] })
  })

  await suite.test('what was bought meanwhile is not bought again', async () => {
    const keywordIds = await t.add(['dahlien'])
    const [first, second] = [
      await t.preview(program, { keywordIds }),
      await t.preview(program, { filter: { search: 'dahlien' } }),
    ]
    assert.equal((await t.confirm(program, first.previewId)).state, 'accepted')
    const late = await call('purchases_confirm', { previewId: second.previewId })
    assert.deepEqual(refused(late), ['conflict', 'already_bought'])
    assert.match(late.text, /Nothing was charged/)
  })

  await suite.test('a deleted schedule comes back paused and needs a new consent', async () => {
    const id = await buy(wish)
    await call('items_delete', { kind: 'automation.schedule', ids: [id] })
    const back = { action: 'restore', kind: 'automation.schedule', ids: [id] }
    const restored = async () =>
      ((await call('items_restore', back)).body.data as { items: object[] }).items[0]
    assert.partialDeepStrictEqual(await restored(), { result: 'restored' })
    assert.partialDeepStrictEqual(await restored(), { result: 'failed', error: 'not_in_trash' })
    assert.partialDeepStrictEqual(await one(id), { state: 'paused', nextAt: null })
    assert.partialDeepStrictEqual(await set(id, 'active'), {
      ...{ result: 'failed', error: 'use_schedules_preview' },
    })
    assert.equal((await one(id)).state, 'paused')
    assert.equal(await buy({ scheduleId: id, resume: true }), id)
    assert.equal((await one(id)).state, 'active')
  })

  await suite.test('a question to a person says what it is about', async () => {
    const asking = await t.server.connect('mcp')
    const { previewId, plan } = await preview({ ...wish, name: 'Zweiter' }, asking)
    const asked = read(Purchase, await call('purchases_confirm', { previewId }, asking))
    assert.equal(asked.state, 'waiting_approval')
    const { items } = read(
      ApprovalList,
      await t.server.call(asking, 'updates_list', { view: 'approvals' }),
    )
    assert.partialDeepStrictEqual(items, [
      {
        id: previewId,
        title: `automation.schedule: ${String(plan.runs)} x scheduled_run`,
        reason: 'no_budget',
      },
    ])
  })
})
