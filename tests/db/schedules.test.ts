// One service for everything that repeats: a binding preview, limits per run, month and in total,
// versions, a deletion that keeps the runs, single alerts, and local grids and domain data next to
// the plans of the shared calendar. No paid provider is called.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { CreateScheduleInput, ScheduleId } from '@crawlfoundry/contracts/automation'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { SaveSchedule } from '@crawlfoundry/contracts/schedules'
import {
  areaScheduleService,
  automationService,
  importKeywords,
  marketSeriesService,
  scheduleService,
  trashService,
} from '@crawlfoundry/core'
import { processAutomationDelivery, reconcileAutomationCompletions } from '@crawlfoundry/core/worker'
import { bind, listScopes, type Principal } from '@crawlfoundry/database'
import { sql } from 'drizzle-orm'
import { exampleRates } from '../keyword-orders.ts'
import { setup, type TestSystem } from '../setup.ts'
import { config, selfhost } from './area-run-fixture.ts'
import { code } from './keyword-discovery-fixture.ts'
import { market, marketSupplier } from './market-channel-fixture.ts'

type Session = Extract<Principal, { kind: 'session' }>
const day = 86_400_000
const ymd = (at: number) => new Date(at).toISOString().slice(0, 10)

async function start(t: TestSystem) {
  const { a, owner, org } = t.fixture
  await t.admin.query('UPDATE billing.wallet SET balance=100000 WHERE organization_id=$1', [org])
  const as = async (who: Session, site: WorkspaceId) => {
    const [scope] = await t.app.read(who, (tx) => listScopes(tx, site))
    assert.ok(scope)
    return { ...who, expectedAccess: scope.stamp }
  }
  let rates = exampleRates({ validUntil: Date.now() + 90 * day })
  const getRates = () => rates
  const base = automationService(t.app, getRates)
  const service = scheduleService(t.app, {
    automation: base,
    areas: areaScheduleService(t.app, getRates),
    series: marketSeriesService(t.app),
    getRates,
  })
  const manager = await as(owner, a)
  const add = async (phrases: string[]) =>
    (
      await importKeywords(t.app, manager, a, {
        market: 'DE',
        language: 'de',
        engine: 'google',
        source: 'manual',
        list: null,
        device: 'desktop',
        location: null,
        tracked: true,
        maximumCents: 0,
        entries: phrases.map((phrase) => ({ phrase, topic: null })),
      })
    ).ids
  return {
    as,
    manager,
    base,
    service,
    add,
    setRates: (next: typeof rates) => {
      rates = next
    },
    getRates,
  }
}

await test('a paid schedule is saved exactly as its preview showed it', async (suite) => {
  await using t = await setup()
  const { a, b, owner, reader, editor, other, c } = t.fixture
  const { as, manager, service, base, add, setRates, getRates } = await start(t)
  await t.admin.query("UPDATE app.membership SET level='manage' WHERE user_id=$1", [editor.subject])
  const ids = await add(['rosen kaufen', 'tulpen kaufen', 'nelken kaufen'])
  const scope = {
    kind: 'tracking' as const,
    depth: 100 as const,
    filter: 'selected' as const,
    keywordIds: ids,
    fresh: true,
    protect: true as const,
  }

  await suite.test('a new one needs a preview and gets an end and all limits', async () => {
    const shown = await service.preview(manager, a, { tool: 'tracking', scope })
    assert.ok(shown.previewId && shown.expiresAt)
    assert.ok(shown.expiresAt <= Date.now() + 300_000)
    const { perRunCents, perMonthCents, totalCents } = shown.limits
    assert.ok(shown.expected.perRunCents > 0 && perRunCents && perMonthCents && totalCents)
    assert.ok(perRunCents >= shown.expected.perRunCents && totalCents >= perMonthCents)
    assert.ok(shown.rhythm?.endDate)
    assert.deepEqual([shown.paidFrom, shown.problems, shown.expected.items], ['wallet', [], 3])
    assert.deepEqual(shown.chosen.toSorted(), [
      ...['alerts', 'end', 'name', 'perMonth', 'perRun', 'rhythm', 'total'],
    ])
    assert.equal((await service.list(manager, a)).items.length, 0, 'a preview saves nothing')

    const saved = await service.save(manager, a, { previewId: shown.previewId })
    assert.deepEqual(
      [saved.limits, saved.rhythm, saved.scope, saved.name, saved.state],
      [shown.limits, shown.rhythm, shown.scope, shown.name, 'active'],
    )
    assert.equal(saved.spent.totalLeftCents, totalCents)
    // Sending it again answers with the same schedule.
    const again = await service.save(manager, a, { previewId: shown.previewId })
    assert.equal(again.id, saved.id)
    assert.equal((await service.list(manager, a)).items.length, 1)
    await service.remove(manager, a, saved.id)
  })

  await suite.test('nobody else, no other website and no late answer can use a preview', async () => {
    const shown = await service.preview(manager, a, { tool: 'tracking', scope })
    const previewId = shown.previewId!
    const refused = (who: Session, site: WorkspaceId) =>
      code(() => service.save(who, site, { previewId }))
    assert.equal(await refused(await as(editor, a), a), 'conflict')
    assert.equal(await refused(await as(owner, b), b), 'conflict')
    assert.equal(await refused(await as(other, c), c), 'conflict')
    assert.equal(await refused(await as(reader, a), a), 'forbidden')
    assert.equal(
      await code(async () => service.preview(await as(reader, a), a, { tool: 'tracking', scope })),
      'forbidden',
    )
    await t.admin.query('UPDATE jobs.schedule_offer SET created_at=1,expires_at=2 WHERE id=$1', [
      previewId,
    ])
    assert.equal(await refused(manager, a), 'conflict')
    assert.equal((await service.list(manager, a)).items.length, 0)
  })

  await suite.test('a preview covers every date of the month and can be asked for often', async () => {
    const rhythm = { frequency: 'daily', timezone: 'UTC', timeOfDay: '23:59' } as const
    const now = new Date()
    const lastDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate()
    const { expected, limits } = await service.preview(manager, a, { tool: 'tracking', scope, rhythm })
    const left = lastDay - now.getUTCDate() + 1
    assert.ok([left, left - 1].includes(expected.runsThisMonth), String(expected.runsThisMonth))
    assert.equal(expected.thisMonthCents, expected.runsThisMonth * expected.perRunCents)
    assert.equal(limits.perMonthCents, 31 * limits.perRunCents!)
    // A dialog asks after every change. Only the last thirty stay open.
    let previewId: string | null = null
    for (let n = 0; n < 32; n++)
      ({ previewId } = await service.preview(manager, a, { tool: 'tracking', scope }))
    const open = await t.admin.query('SELECT FROM jobs.schedule_offer WHERE schedule_id IS NULL')
    assert.equal(open.rowCount, 30)
    const saved = await service.save(manager, a, { previewId: previewId! })
    await service.remove(manager, a, saved.id)
    const ended = { endDate: ymd(Date.now() - day), startDate: ymd(Date.now()) }
    assert.equal(
      await code(() => service.preview(manager, a, { tool: 'tracking', scope, rhythm: ended })),
      'invalid_request',
    )
  })

  await suite.test('who may no longer buy cannot save a preview from before', async () => {
    const who = await as(editor, a)
    const { previewId } = await service.preview(who, a, { tool: 'tracking', scope })
    const level = (value: string) =>
      t.admin.query('UPDATE app.membership SET level=$2 WHERE user_id=$1', [editor.subject, value])
    await level('edit')
    assert.equal(
      await code(async () => service.save(await as(editor, a), a, { previewId: previewId! })),
      'forbidden',
    )
    await level('manage')
    assert.equal((await service.list(manager, a)).items.length, 0)
  })

  await suite.test('another price asks again, and nothing is paid without a preview', async () => {
    const before = getRates()
    const shown = await service.preview(manager, a, { tool: 'tracking', scope })
    setRates({ ...before, priceVersion: before.priceVersion + 1 })
    assert.equal(await code(() => service.save(manager, a, { previewId: shown.previewId! })), 'conflict')
    setRates(before)
    assert.equal(SaveSchedule.safeParse({ tool: 'tracking', scope }).success, false)
  })

  await suite.test('kinds that never ran cannot be created any more', async () => {
    const rhythm = {
      frequency: 'weekly',
      timezone: 'UTC',
      timeOfDay: '06:00',
      startDate: ymd(Date.now()),
    }
    for (const toolKind of ['market', 'competitors']) {
      const input = { toolKind, name: 'Nie', scope: { kind: toolKind }, rhythm }
      assert.equal(CreateScheduleInput.safeParse(input).success, false)
      // PostgreSQL refuses it as well.
      await assert.rejects(
        t.app.write(manager, async (tx) => {
          const [site] = await listScopes(tx, a)
          await bind(tx, site!, 'start')
          await tx.execute(sql`SELECT jobs.create_automation_schedule(${a},${JSON.stringify(input)}::jsonb,
            NULL,1,'{}'::jsonb,0,${Date.now()})`)
        }),
        (error: { cause?: { code?: string } }) => error.cause?.code === '23514',
      )
    }
  })

  const make = async (more: object = {}) => {
    const shown = await service.preview(manager, a, { tool: 'tracking', scope, ...more })
    assert.ok(shown.previewId, shown.problems.join())
    const saved = await service.save(manager, a, { previewId: shown.previewId })
    return { ...saved, id: saved.id }
  }

  await suite.test(
    'smaller is saved at once, more needs a preview, old versions are refused',
    async () => {
      const plan = await make({ limits: { perRunCents: 50, perMonthCents: 200, totalCents: 1000 } })
      assert.deepEqual(plan.limits, {
        ...{ perRunCents: 50, perMonthCents: 200, totalCents: 1000 },
        maximumRuns: null,
      })
      const version = plan.version!
      const change = (more: object, at = version) =>
        service.save(manager, a, { scheduleId: plan.id, version: at, ...more })
      for (const more of [
        { limits: { totalCents: 1001 } },
        { limits: { perRunCents: 51 } },
        { limits: { perMonthCents: 201 } },
        { rhythm: { frequency: 'daily' } },
        { rhythm: { endDate: ymd(Date.now() + 900 * day) } },
      ])
        assert.equal(await code(() => change(more)), 'invalid_request')
      const smaller = await change({ name: 'Rosen', limits: { totalCents: 900 } })
      assert.deepEqual(
        [smaller.name, smaller.limits.totalCents, smaller.limits.perRunCents],
        ['Rosen', 900, 50],
      )
      assert.ok(smaller.version! > version)
      assert.equal(await code(() => change({ name: 'Zu spät' })), 'conflict')
      const shown = await service.preview(manager, a, {
        scheduleId: plan.id,
        limits: { totalCents: 2000 },
      })
      assert.deepEqual([shown.limits.totalCents, shown.limits.perRunCents], [2000, 50])
      // Somebody changed it in the meantime.
      await change({ name: 'Neu' }, smaller.version!)
      assert.equal(
        await code(() => service.save(manager, a, { previewId: shown.previewId! })),
        'conflict',
      )
      await service.remove(manager, a, plan.id)
    },
  )

  await suite.test('the total stops the next run and a new preview continues', async () => {
    const worker = await t.worker()
    await using end = new AsyncDisposableStack()
    end.defer(() => worker.close())
    // Messages come in the language of the person.
    await t.admin.query(
      `INSERT INTO app.appearance(user_id,locale,theme) VALUES ($1,'en','light')
       ON CONFLICT(user_id) DO UPDATE SET locale='en',theme='light'`,
      [owner.subject],
    )
    const plan = await make({ limits: { perRunCents: 50, perMonthCents: 200, totalCents: 200 } })
    const cost = plan.estimatedRunCents
    const total = cost + 1
    await service.save(manager, a, {
      scheduleId: plan.id,
      version: plan.version!,
      limits: { perRunCents: cost, totalCents: total },
    })
    const slot = async () => {
      const at = Date.now() - 1000
      await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [
        plan.id,
        at,
      ])
      const { estimatedRunCents } = await base.getSchedule(manager, a, plan.id)
      const job = {
        v: 1,
        scheduleId: plan.id,
        slotAt: at,
        toolKind: 'tracking',
        estimatedRunCents,
      } as const
      await processAutomationDelivery(worker, job, getRates)
      const { items } = await service.runs(manager, a, { scheduleId: plan.id })
      return items[0]!
    }
    const first = await slot()
    assert.deepEqual([first.status, first.costCents], ['started', cost])
    await t.admin.query("UPDATE jobs.automation_run SET status='completed',finished_at=1 WHERE id=$1", [
      first.id,
    ])
    const second = await slot()
    assert.deepEqual([second.status, second.reason], ['blocked_budget', 'total_cap_exceeded'])
    const messages = await t.admin.query(
      'SELECT title FROM app.automation_notification WHERE schedule_id=$1',
      [plan.id],
    )
    assert.deepEqual(messages.rows, [{ title: 'Rankings: Spending limit or balance reached' }])
    const blocked = await service.get(manager, a, plan.id)
    assert.deepEqual([blocked.needsConfirmation, blocked.spent.totalLeftCents], ['total_limit', 1])

    const { items, nextCursor } = await service.runs(manager, a, { scheduleId: plan.id, limit: 1 })
    assert.deepEqual([items.length, items[0]?.id], [1, second.id])
    const rest = await service.runs(manager, a, { scheduleId: plan.id, limit: 1, cursor: nextCursor! })
    assert.deepEqual([rest.items[0]?.id, rest.nextCursor], [first.id, null])
    const only = await service.runs(manager, a, { scheduleId: plan.id, statuses: ['completed'] })
    assert.deepEqual(
      only.items.map((run) => run.id),
      [first.id],
    )
    assert.equal(
      await code(async () => service.runs(await as(other, c), c, { scheduleId: plan.id })),
      'not_found',
    )

    const shown = await service.preview(manager, a, { scheduleId: plan.id, limits: { totalCents: 500 } })
    const agreed = await service.save(manager, a, { previewId: shown.previewId! })
    assert.deepEqual([agreed.needsConfirmation, agreed.spent.totalLeftCents], [null, 500])

    // Deleting keeps the runs, and it comes back from the trash paused with the same limits.
    const removed = await service.remove(manager, a, plan.id)
    assert.deepEqual([removed.schedule.id, removed.trash?.kind], [plan.id, 'automation.schedule'])
    assert.equal(await code(() => service.get(manager, a, plan.id)), 'not_found')
    assert.equal((await service.runs(manager, a, { scheduleId: plan.id })).items.length, 2)
    await reconcileAutomationCompletions(worker)
    const bin = trashService(t.app)
    const { items: deleted } = await bin.list(manager, a)
    const entry = deleted.find((item) => item.item === String(plan.id))
    assert.equal(entry?.kind, 'automation.schedule')
    await bin.restore(manager, a, { ids: [entry.id] })
    const back = await service.get(manager, a, plan.id)
    assert.deepEqual([back.state, back.limits], ['paused', agreed.limits])
    assert.equal((await service.resume(manager, a, plan.id)).state, 'active')
    assert.equal((await service.pause(manager, a, plan.id)).state, 'paused')
    await service.remove(manager, a, plan.id)
  })

  await suite.test('a schedule from before keeps its limits and gets no total', async () => {
    const old = await base.createSchedule(manager, a, {
      toolKind: 'tracking',
      name: 'Alt',
      scope,
      rhythm: { frequency: 'weekly', timezone: 'UTC', timeOfDay: '06:00', startDate: ymd(Date.now()) },
      capPerRunCents: 60 as never,
      capPerMonthCents: 600 as never,
    })
    const read = await service.get(manager, a, old.id)
    assert.deepEqual(read.limits, {
      ...{ perRunCents: 60, perMonthCents: 600, totalCents: null },
      maximumRuns: null,
    })
    assert.deepEqual([read.needsConfirmation, read.spent.totalLeftCents], [null, null])
    const renamed = await base.updateSchedule(manager, a, old.id, { name: 'Alt 2' })
    assert.deepEqual(
      [renamed.capPerRunCents, renamed.capPerMonthCents, renamed.capTotalCents],
      [60, 600, null],
    )
    await service.remove(manager, a, old.id)
  })

  await suite.test('one alert is added, changed and deleted on its own', async () => {
    const plan = await make({ alerts: [{ event: 'failed' }] })
    const [first] = plan.alerts
    assert.ok(first)
    const added = await service.saveAlert(manager, a, {
      scheduleId: plan.id,
      alert: { event: 'threshold_reached', threshold: { metric: 'rank_drop', value: 5 } },
    })
    const changed = await service.saveAlert(manager, a, {
      scheduleId: plan.id,
      alertId: added.id,
      alert: {
        event: 'threshold_reached',
        threshold: { metric: 'rank_drop', value: 3 },
        enabled: false,
      },
    })
    assert.deepEqual([changed.id, changed.enabled, changed.threshold?.value], [added.id, false, 3])
    await service.removeAlert(manager, a, plan.id, added.id)
    assert.equal(await code(() => service.removeAlert(manager, a, plan.id, added.id)), 'not_found')
    const now = await service.get(manager, a, plan.id)
    assert.deepEqual(
      now.alerts.map((alert) => alert.id),
      [first.id],
    )
    assert.ok(now.version! > plan.version!)
    const viewer = await as(reader, a)
    const alert = { event: 'finished' as const }
    assert.equal(
      await code(() => service.saveAlert(viewer, a, { scheduleId: plan.id, alert })),
      'forbidden',
    )
    await service.remove(manager, a, plan.id)
  })

  await suite.test('advice names the price of a month and the budget adds up', async () => {
    const advice = await service.recommendations(manager, a, 1)
    assert.deepEqual(
      advice.items.map((item) => item.tool),
      ['audit', 'tracking'],
    )
    const [crawl, rankings] = advice.items
    assert.deepEqual([crawl?.perMonthCents, crawl?.withinBudget], [0, true])
    assert.equal(advice.perMonthCents, rankings?.perMonthCents)
    assert.deepEqual([rankings?.withinBudget, advice.withinBudgetCents], [false, 0])

    const crawls = await service.save(manager, a, { tool: 'audit' })
    assert.deepEqual([crawls.state, crawls.limits.perRunCents], ['active', null])
    await make({ limits: { perRunCents: 50, perMonthCents: 200, totalCents: 1000 } })
    assert.deepEqual((await service.recommendations(manager, a)).items, [])
    const organization = t.fixture.org
    const month = ymd(Date.now()).slice(0, 7)
    const budget = await service.organization.budget(manager, organization, month)
    assert.deepEqual(
      [budget.items.map((item) => [item.workspaceId, item.tool]), budget.total.limitCents],
      [[[a, 'tracking']], 200],
    )
    assert.ok(budget.crawls.limit > 0)
    const everywhere = await service.organization.list(manager, organization, { limit: 1 })
    assert.equal(everywhere.items.length, 1)
    const page = await service.organization.list(manager, organization, {
      cursor: everywhere.nextCursor!,
    })
    assert.equal(page.items.length, 1)
    assert.equal(
      await code(async () => service.organization.list(await as(other, c), organization)),
      'not_found',
    )

    const all = (await service.list(manager, a)).items.map((item) => item.id)
    const paused = await service.organization.bulk(manager, organization, {
      action: 'pause',
      ids: [...all, ScheduleId.parse(randomUUID())],
    })
    assert.deepEqual([paused.done.length, paused.failed.map((item) => item.error)], [2, ['not_found']])
    assert.deepEqual((await service.list(manager, a, { states: ['active'] })).items, [])
  })
})

await test('a local grid is operated from the shared list', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const { a, owner } = t
  const getRates = () => t.source.rates
  const service = scheduleService(t.app, {
    automation: automationService(t.app, getRates),
    areas: t.service,
    series: marketSeriesService(t.app),
    getRates,
  })

  await suite.test(
    'a grid is called by its place, pauses, continues after a preview and ends',
    async () => {
      const id = ScheduleId.parse(await t.start(config))
      const [grid] = (await service.list(owner, a, { tools: ['local'] })).items
      assert.ok(grid)
      assert.deepEqual(
        [grid.id, grid.tool, grid.name, grid.state, grid.limits.maximumRuns],
        [id, 'local', 'garden · Berlin Mitte', 'active', 2],
      )
      assert.equal(grid.next.length, 2)
      assert.equal((await service.pause(owner, a, id)).state, 'paused')
      assert.equal(await code(() => service.resume(owner, a, id)), 'invalid_request')
      assert.equal(await code(() => service.run(owner, a, id)), 'invalid_request')
      assert.equal(
        await code(() => service.preview(owner, a, { scheduleId: id, name: 'Neu' })),
        'invalid_request',
      )
      const shown = await service.preview(owner, a, { scheduleId: id })
      assert.ok(shown.previewId)
      assert.deepEqual(
        [shown.tool, shown.paidFrom, shown.runs, shown.problems],
        ['local', 'supplier', 2, []],
      )
      const resumed = await service.save(owner, a, { previewId: shown.previewId })
      assert.equal(resumed.state, 'active')
      assert.equal((await service.save(owner, a, { previewId: shown.previewId })).id, id)
      // It ends and waits in the trash of its area.
      assert.equal((await service.remove(owner, a, id)).trash?.kind, 'local.grid')
      assert.deepEqual((await service.list(owner, a, { tools: ['local'] })).items, [])
      assert.deepEqual((await t.service.list(owner, a, 1)).items, [])
    },
  )
})

await test('domain data continues within what was agreed and only after a preview', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const supplier = { ...marketSupplier(t, a), validUntil: Date.now() + 70 * day }
  const series = marketSeriesService(t.app, supplier)
  const service = scheduleService(t.app, {
    automation: automationService(t.app),
    areas: areaScheduleService(t.app, () => undefined),
    series,
  })
  const today = ymd(Date.now())
  const quote = await series.preview(owner, a, {
    cadence: 'weekly',
    maximumRuns: 2,
    firstAt: null,
    selection: MarketSelection.parse({
      kind: 'domainSnapshot',
      domain: 'garden.example',
      from: today,
      to: today,
      page: 1,
      market,
    }),
  })
  const { id, version, totalCents, totalExternalUsd } = quote
  const agreed = { id, version, totalCents, totalExternalUsd, confirmed: true as const }
  await series.change(owner, a, { action: 'start', ...agreed })

  const read = await service.get(owner, a, id)
  const perRunCents = quote.maximumCents
  assert.deepEqual(
    [read.tool, read.state, read.limits, read.next.length],
    ['domain', 'active', { perRunCents, perMonthCents: null, totalCents, maximumRuns: 2 }, 2],
  )
  assert.equal(read.spent.totalLeftCents, totalCents)
  assert.equal((await service.pause(owner, a, id)).state, 'paused')
  assert.equal(await code(() => service.resume(owner, a, id)), 'invalid_request')
  const shown = await service.preview(owner, a, { scheduleId: id })
  assert.ok(shown.previewId)
  assert.deepEqual([shown.limits.totalCents, shown.runs, shown.problems], [totalCents, 2, []])
  assert.equal((await service.save(owner, a, { previewId: shown.previewId })).state, 'active')
  assert.equal((await service.remove(owner, a, id)).trash, null)
  assert.equal(await code(() => service.get(owner, a, id)), 'not_found')
  assert.equal((await series.list(owner, a, 1)).items[0]?.state, 'ended')
})
