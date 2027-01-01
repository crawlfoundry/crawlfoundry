// The tools for schedules that cost money: one preview, one confirmation, runs until the end.
import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { z } from 'zod'
import { PreviewedSchedule, ScheduleDetail } from '@crawlfoundry/contracts/agent/automation'
import { Purchase } from '@crawlfoundry/contracts/agent/purchases'
import { ScheduleId } from '@crawlfoundry/contracts/automation'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { automationService, scheduleService, storeDocument } from '@crawlfoundry/core'
import { providerHub, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { everyRight, type Program, type Reply } from '../agent.ts'
import { buying, hosted, selfHosted } from '../purchases.ts'

// "Track my rankings every week for at most 5 € a month and tell me when something drops by more
// than five places."
const wish = {
  kind: 'rankings',
  rhythm: { frequency: 'weekly' },
  limits: { perMonthCents: 500 },
  alerts: [{ on: 'rank_drop', value: 6 }],
}

await test('a program sets up schedules that cost money with its tools', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const installation = await selfHosted(resources)
  const t = await buying(resources, installation)
  const { owner, a, b } = t.fixture
  const rates = installation.options.providers?.keywordRates ?? assert.fail()
  const getRates = () => rates
  const plans = scheduleService(t.app, { automation: automationService(t.app, getRates), getRates })
  await t.add(['blumen', 'rosen'])
  const calls: string[] = []
  const call = (who: Program, name: string, input: object, site: string = a) => {
    calls.push(name)
    return t.server.call(who, name, { site, ...input })
  }
  const read = <S extends z.ZodType>(schema: S, reply: Reply) =>
    t.data<z.output<S>>(schema as never, reply)
  const preview = async (who: Program, input: object) =>
    read(PreviewedSchedule, await call(who, 'schedules_preview', input))
  const confirm = async (who: Program, previewId: string | null) =>
    read(Purchase, await call(who, 'purchases_confirm', { previewId }))
  const one = async (who: Program, scheduleId: string | null) =>
    read(ScheduleDetail, await call(who, 'schedules_list', { view: 'one', scheduleId }))
  const set = async (who: Program, scheduleId: string | null, state: string) => {
    const reply = await call(who, 'schedules_save', {
      ...{ action: 'set_state', scheduleIds: [scheduleId], state },
    })
    return (reply.body.data as { items: object[] }).items[0]
  }
  const first = [400, 'invalid_request', [{ path: 'scheduleId', issue: 'use_schedules_preview' }]]
  const refusal = ({ status, body }: Reply) => [status, body.error, body.fields]
  const end = async (id: string | null) => {
    await plans.remove(owner, a, ScheduleId.parse(id))
  }

  await suite.test('with a budget the whole wish takes three calls and no person', async () => {
    const program = await t.server.connect('mcp')
    await t.agree(program)
    calls.length = 0
    const { previewId, step, plan, purchase } = await preview(program, wish)
    assert.equal(step, 'purchases_confirm')
    assert.partialDeepStrictEqual(plan, {
      kind: 'rankings',
      scheduleId: null,
      scope: { keywords: 'all' },
      rhythm: { frequency: 'weekly' },
      items: 2,
      problems: [],
    })
    // The most for one run, one month and in total, and when it ends.
    const { schedule, budget } = purchase ?? assert.fail()
    assert.ok(schedule && budget)
    assert.equal(schedule.perMonthCents, 500)
    assert.ok(schedule.perRunCents > 0 && schedule.perRunCents <= 500)
    assert.equal(schedule.totalCents, purchase?.maximumCents)
    assert.ok(schedule.endsAt <= budget.endsAt)
    assert.equal(purchase?.state, 'ready')

    const bought = await confirm(program, previewId)
    assert.equal(bought.state, 'accepted')
    const saved = await one(program, bought.scheduleId)
    assert.partialDeepStrictEqual(saved, { state: 'active', limits: { perMonthCents: 500 } })
    assert.ok(saved.nextAt)
    assert.partialDeepStrictEqual(
      saved.alerts.find(({ on }) => on === 'rank_drop'),
      { value: 6, enabled: true, recipients: [owner.subject] },
    )
    assert.ok(calls.length <= 4, calls.join())
    await end(bought.scheduleId)
  })

  await suite.test('without a budget a person allows it with one link', async () => {
    const program = await t.server.connect('mcp')
    calls.length = 0
    const { previewId, step, purchase } = await preview(program, wish)
    assert.equal(step, 'purchases_confirm')
    assert.partialDeepStrictEqual(purchase, { state: 'needs_approval', reason: 'no_budget' })
    const asked = await confirm(program, previewId)
    assert.partialDeepStrictEqual(asked, { state: 'waiting_approval', scheduleId: null })
    const { number, url } = asked.approval ?? assert.fail()
    assert.match(url, new RegExp(`/approvals/${String(number)}$`))
    assert.deepEqual((await plans.list(owner, a)).items, [])

    const { offerId, preview: shown } = await t.people.price(owner, a, number)
    assert.equal(shown.schedule?.perMonthCents, 500)
    await t.people.approve(owner, a, number, {
      offerId: offerId ?? assert.fail(),
      maximumCents: shown.maximumCents,
      supplierUsd: shown.supplierUsd,
      confirmed: true,
    })
    const done = await confirm(program, previewId)
    assert.equal(done.state, 'accepted')
    const saved = await one(program, done.scheduleId)
    assert.equal(saved.state, 'active')
    assert.ok(saved.alerts.some(({ on, value }) => on === 'rank_drop' && value === 6))
    assert.ok(calls.length <= 4, calls.join())
    await end(done.scheduleId)
  })

  const program = await t.server.connect('mcp')
  await t.agree(program)
  const buy = async (input: object) => {
    const { previewId, step } = await preview(program, input)
    assert.equal(step, 'purchases_confirm')
    const { scheduleId } = await confirm(program, previewId)
    return scheduleId ?? assert.fail()
  }

  await suite.test('figures of keywords are bought again every month', async () => {
    const wanted = { kind: 'keywords', scope: { olderThanDays: 90 } }
    // It keeps figures current that were bought before. Nothing else decides what it pays for.
    const none = await preview(program, wanted)
    assert.partialDeepStrictEqual(none, { previewId: null, step: 'change_request', purchase: null })
    assert.deepEqual(none.plan.problems, ['nothing_to_measure'])
    const { runs } = await t.buy(program, ['tulpen'])
    await t.deliver(runs[0] ?? assert.fail())
    const shown = await preview(program, wanted)
    assert.partialDeepStrictEqual(shown.plan, {
      kind: 'keywords',
      scope: { olderThanDays: 90 },
      rhythm: { frequency: 'monthly' },
      items: 1,
    })
    // What the server chose by itself, so the program can say it.
    for (const name of ['rhythm', 'end', 'total'] as const) assert.ok(shown.plan.chosen.includes(name))
    assert.equal(shown.step, 'purchases_confirm')
    const { scheduleId } = await confirm(program, shown.previewId)
    assert.partialDeepStrictEqual(await one(program, scheduleId), {
      kind: 'keywords',
      state: 'active',
    })
    const duplicate = await call(program, 'schedules_preview', wanted)
    assert.deepEqual([duplicate.status, duplicate.body.reason], [409, 'already_bought'])
    await end(scheduleId)
  })

  await suite.test('its own schedule goes on, a dearer one needs a new price', async () => {
    const id = await buy(wish)
    assert.partialDeepStrictEqual(await set(program, id, 'paused'), { result: 'done' })
    assert.partialDeepStrictEqual(await set(program, id, 'active'), { result: 'done' })
    const run = await call(program, 'schedules_run', { scheduleId: id })
    assert.equal(run.status, 200, run.text)

    const lower = await preview(program, { scheduleId: id, limits: { perMonthCents: 400 } })
    assert.partialDeepStrictEqual(lower, {
      previewId: null,
      step: 'schedules_save',
      purchase: null,
    })
    const save = (perMonthCents: number) =>
      call(program, 'schedules_save', {
        action: 'change',
        scheduleId: id,
        limits: { perMonthCents },
      })
    assert.equal((await save(400)).status, 200)
    assert.deepEqual(refusal(await save(500)), [
      ...[400, 'invalid_request'],
      [{ path: 'limits', issue: 'use_schedules_preview' }],
    ])
    const more = { scheduleId: id, limits: { perMonthCents: 500 } }
    assert.equal(await buy(more), id)
    assert.equal((await one(program, id)).limits.perMonthCents, 500)

    // A person goes on with it, so it is theirs. The connection takes it back with a price.
    await plans.pause(owner, a, ScheduleId.parse(id))
    await plans.resume(owner, a, ScheduleId.parse(id))
    assert.deepEqual(refusal(await call(program, 'schedules_run', { scheduleId: id })), first)
    await set(program, id, 'paused')
    assert.partialDeepStrictEqual(await set(program, id, 'active'), {
      result: 'failed',
      error: 'use_schedules_preview',
    })
    assert.equal(await buy({ scheduleId: id, resume: true }), id)
    assert.equal((await one(program, id)).state, 'active')
    await end(id)
  })

  await suite.test('a wrong wish says what to change', async () => {
    const wrong = async (input: object) => refusal(await call(program, 'schedules_preview', input))
    const field = (path: string, issue: string, allowed?: string[]) => [
      ...[400, 'invalid_request'],
      [{ path, issue, ...(allowed && { allowed }) }],
    ]
    assert.deepEqual(await wrong({}), field('kind', 'required'))
    assert.deepEqual(
      await wrong({ kind: 'audit' }),
      field('kind', 'invalid_value', ['rankings', 'keywords', 'backlinks', 'ai_visibility']),
    )
    assert.deepEqual(
      await wrong({ kind: 'keywords', scope: { depth: 10 } }),
      field('scope.depth', 'not_supported'),
    )
    const id = await buy(wish)
    const told = { scheduleId: id, alerts: [{ on: 'finished' }] }
    assert.deepEqual(await wrong(told), field('alerts', 'not_supported'))
    assert.equal((await call(program, 'schedules_preview', { scheduleId: id }, b)).status, 404)
    const looking = await t.server.connect('mcp', {
      rights: { ...everyRight, automation: ['read', 'write', 'run'] },
    })
    const refused = await call(looking, 'schedules_preview', { scheduleId: id, resume: true })
    assert.equal(refused.status, 403)
    assert.deepEqual(refusal(await call(looking, 'schedules_run', { scheduleId: id })), first)
    await end(id)
  })
})

// Crawl Foundry Cloud pays from the balance, an installation gets the invoice of its own account.
for (const [kind, on, items, install] of [
  [
    'backlinks',
    'links_lost',
    1000,
    (resources: AsyncDisposableStack) => hosted(resources).then((t) => t.installation),
  ],
  ['ai_visibility', 'mentions_drop', 1, selfHosted],
] as const)
  await test(`${kind} takes the same two calls`, async () => {
    await using resources = new AsyncDisposableStack()
    const installation = await install(resources)
    const { app, admin, fixture, options } = installation
    const { owner, a } = fixture
    // The key exists only here. Nothing is sent.
    const connectionKey = randomBytes(32)
    if (kind === 'ai_visibility') {
      await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
      const hub = providerHub(app, connectionKey)
      const settings = providerSettingsService(app, connectionKey, hub, modelProbe)
      const saved = await settings.save(owner, {
        kind: 'openai',
        version: 0,
        secret: 'local-synthetic-key',
        settings: { models: ['gpt-6-luna'], eurPerUsd: '1', monthlyLimitCents: 10000 },
      })
      assert.ok(saved.ok)
      assert.equal((await settings.test(owner, { kind: 'openai', version: 1 })).outcome, 'ok')
    }
    const t = await buying(resources, {
      ...installation,
      options: { ...options, ...(kind === 'ai_visibility' && { connectionKey }) },
    })
    const text = 'Wer baut Hochbeete?'
    await storeDocument(app, owner, a, {
      id: DocumentId.parse(randomUUID()),
      ...{ version: null, maximumCents: 0, title: text },
      body: {
        ...{ kind: 'prompt', text, brand: 'GartenHaus' },
        ...{ market: 'DE', language: 'de', tracked: true },
      },
    } as never)
    const program = await t.server.connect('mcp')
    await t.agree(program)
    const call = (name: string, input: object) => t.server.call(program, name, { site: a, ...input })
    // Backlinks keep the same distance between two checks. The answer names what is in the way.
    if (kind === 'backlinks')
      for (const [uneven, field] of [
        [
          { frequency: 'daily' },
          { path: 'frequency', issue: 'invalid_value', allowed: ['weekly', 'monthly'] },
        ],
        [
          { frequency: 'weekly', weekdays: [1, 4] },
          { path: 'weekdays', issue: 'too_big' },
        ],
        [
          { frequency: 'monthly', monthDay: 31 },
          { path: 'monthDay', issue: 'too_big' },
        ],
      ] as const) {
        const { status, body } = await call('schedules_preview', { kind, rhythm: uneven })
        const fields = [{ ...field, path: `rhythm.${field.path}` }]
        assert.deepEqual([status, body.error, body.fields], [400, 'invalid_request', fields])
      }
    const rhythm = { frequency: 'monthly' }
    const shown = await call('schedules_preview', {
      kind,
      rhythm,
      alerts: [{ on, value: 5 }, ...(kind === 'backlinks' ? [{ on: 'links_gained', value: 2 }] : [])],
    })
    const { previewId, step, plan, purchase } = t.data(PreviewedSchedule, shown)
    assert.equal(step, 'purchases_confirm', shown.text)
    assert.partialDeepStrictEqual(plan, { kind, items, problems: [] })
    const { perRunCents, perMonthCents, totalCents } = purchase?.schedule ?? assert.fail()
    assert.ok(perRunCents <= perMonthCents && perMonthCents <= totalCents)
    const bought = t.data(Purchase, await call('purchases_confirm', { previewId }))
    assert.equal(bought.state, 'accepted', bought.reason ?? undefined)
    const { scheduleId } = bought
    const one = t.data(ScheduleDetail, await call('schedules_list', { view: 'one', scheduleId }))
    assert.partialDeepStrictEqual(one, { kind, state: 'active', limits: { totalCents } })
    assert.ok(one.alerts.some((alert) => alert.on === on && alert.value === 5))
    if (kind === 'backlinks') {
      assert.ok(one.alerts.some((alert) => alert.on === 'links_gained' && alert.value === 2))
      const duplicate = await call('schedules_preview', { kind, rhythm })
      assert.partialDeepStrictEqual(duplicate.body, {
        error: 'conflict',
        reason: 'schedule_exists',
        retry: 'no',
      })
      const add = await call('schedules_preview', { scheduleId, scope: { lostLinks: true } })
      const extra = t.data(PreviewedSchedule, add)
      assert.equal(extra.step, 'purchases_confirm')
      assert.deepEqual(
        extra.plan.linkLists?.map(({ list }) => list),
        ['referrers', 'lostLinks'],
      )
      const accepted = t.data(Purchase, await call('purchases_confirm', { previewId: extra.previewId }))
      assert.partialDeepStrictEqual(accepted, { scheduleId, state: 'accepted' })
      const saved = t.data(ScheduleDetail, await call('schedules_list', { view: 'one', scheduleId }))
      assert.partialDeepStrictEqual(saved, { scope: { lostLinks: true } })
      assert.equal(saved.limits.perRunCents, extra.purchase?.schedule?.perRunCents)
    }
  })
