// The service behind the schedule dialog for the kinds next to rankings: backlinks, AI questions,
// reports and the Google index. The total stops a run of every paid kind. No supplier is reached.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import type { CreateScheduleInput } from '@crawlfoundry/contracts/automation'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { visibilityRunCents } from '@crawlfoundry/contracts/visibility'
import { visibilityTotal } from '@crawlfoundry/contracts/visibility-schedule'
import { automationService, scheduleService, storeDocument, visibilityService } from '@crawlfoundry/core'
import { MarketSupplier, type SupplierScope } from '@crawlfoundry/core/market-supplier'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { listScopes, type Principal } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { distantTime, simulatedSuppliers } from '../visibility-suppliers.ts'
import { code } from './keyword-discovery-fixture.ts'

const day = 86_400_000
const ymd = (at: number) => new Date(at).toISOString().slice(0, 10)
const price = 7

await test('every kind of the dialog is priced, saved and stopped by one service', async (suite) => {
  await using t = await setup()
  const { a, org, customerA, owner, editor } = t.fixture
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const stamped = async (who: Extract<Principal, { kind: 'session' }>, site: WorkspaceId) => {
    const [scope] = await t.app.read(who, (tx) => listScopes(tx, site))
    assert.ok(scope)
    return { ...who, expectedAccess: scope.stamp }
  }
  await t.admin.query('UPDATE billing.wallet SET balance=100000 WHERE organization_id=$1', [org])
  const supplier = MarketSupplier.parse({
    organizationId: org,
    workspaceId: a,
    customerId: customerA,
    grantId: randomUUID(),
    keepCopy: true,
    priceVersion: 1,
    origin: 'https://supplier.example',
    bearer: 'simulated-only-'.repeat(4),
    simulated: true,
    validUntil: Date.now() + 90 * day,
    dailyBudgetCents: 100_000,
    marketLinks: { maximumCents: price, rows: 1000 },
  })
  const getMarket = (s: SupplierScope) => (s.site === a ? supplier : undefined)
  const suppliers = simulatedSuppliers()
  const ai = visibilityService(t.app, suppliers.config)
  const getVisibility = ai.scheduleTerms
  const base = automationService(t.app, undefined, undefined, getMarket, getVisibility)
  const service = scheduleService(t.app, { automation: base, getMarket, getVisibility })
  const manager = await stamped(owner, a)
  const store = (title: string, body: object) =>
    storeDocument(t.app, owner, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title,
      body,
    } as never)
  // AI questions start spread over the first minutes after their date.
  let slot = Date.now() - 3_600_000
  const due = async (id: string) => {
    await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [
      id,
      (slot += 1000),
    ])
    for (let n = 0; n < 2; n++) await runAutomationPlannerTick(worker, undefined, Date.now, getMarket)
  }

  const end = async (id: string) => {
    await t.admin.query('ALTER TABLE jobs.automation_schedule DISABLE TRIGGER USER')
    await t.admin.query(
      `UPDATE jobs.automation_schedule SET rhythm=rhythm||jsonb_build_object('startDate',$2::text,'endDate',$3::text)
       WHERE id=$1`,
      [id, ymd(Date.now() - 30 * day), ymd(Date.now() - 2 * day)],
    )
    await t.admin.query('ALTER TABLE jobs.automation_schedule ENABLE TRIGGER USER')
  }

  await suite.test('reports and the index watch cost nothing and need no preview', async () => {
    const report = await store('Monatsbericht', {
      kind: 'report',
      language: 'de',
      layout: 'ledger',
      period: { from: '2026-01-01', to: '2026-01-31' },
      intro: 'Ergebnisse.',
      sections: [{ heading: 'Suche', date: '2026-02-01', source: 'Manuell', text: 'Text' }],
    })
    // Editing is enough. Nothing is bought.
    const member = await stamped(editor, a)
    for (const draft of [
      { tool: 'reports', scope: { kind: 'reports', reportId: report.id } },
      { tool: 'index' },
    ] as const) {
      const shown = await service.preview(member, a, draft)
      assert.deepEqual(
        [shown.previewId, shown.paidFrom, shown.expected.perRunCents, shown.problems],
        [null, null, 0, []],
      )
      assert.deepEqual(Object.values(shown.limits), [null, null, null, null])
      assert.ok(shown.next.length)
      const saved = await service.save(member, a, { ...draft, name: 'Regelmäßig' })
      assert.deepEqual([saved.tool, saved.state, saved.name], [draft.tool, 'active', 'Regelmäßig'])
      const change = { scheduleId: saved.id, version: saved.version! }
      assert.equal(
        await code(() => service.save(member, a, { ...change, limits: { totalCents: 1 } })),
        'invalid_request',
      )
      const ends = ymd(Date.now() + 90 * day)
      const { rhythm } = await service.save(member, a, { ...change, rhythm: { endDate: ends } })
      assert.equal(rhythm?.endDate, ends)
      assert.equal(await code(() => service.save(member, a, { ...change, name: 'Alt' })), 'conflict')

      // Once it ended, new dates start without the old end.
      await end(saved.id)
      const over = await service.get(member, a, saved.id)
      assert.equal(over.state, 'ended')
      const revived = await service.save(member, a, {
        scheduleId: saved.id,
        version: over.version!,
        rhythm: { timeOfDay: '05:00' },
      })
      assert.deepEqual([revived.state, revived.rhythm?.endDate], ['active', null])
    }
  })

  await suite.test('backlinks follow the price and stop at the total', async () => {
    const shown = await service.preview(manager, a, { tool: 'backlinks' })
    const { perRunCents: run, perMonthCents: month, totalCents } = shown.limits
    assert.deepEqual([shown.expected.perRunCents, run, month], [price, 9, 45])
    assert.equal(totalCents, visibilityTotal(shown.rhythm!, 9, 45, Date.now())?.cents)
    assert.ok(shown.runs! >= 51 && shown.rhythm?.endDate)

    const limits = { perRunCents: price, perMonthCents: 5 * price, totalCents: price + 3 }
    // Keep the regular weekly slot outside the hour containing our two simulated runs.
    const rhythm = { timeOfDay: distantTime() }
    const { previewId } = await service.preview(manager, a, { tool: 'backlinks', limits, rhythm })
    const plan = await service.save(manager, a, { previewId: previewId! })
    assert.partialDeepStrictEqual(plan.limits, limits)
    await due(plan.id)
    assert.equal((await service.get(manager, a, plan.id)).last?.status, 'started')
    // The answer of the supplier is not part of this test. The whole price stays reserved.
    await t.admin.query(
      "UPDATE jobs.automation_run SET status='completed',finished_at=1 WHERE schedule_id=$1",
      [plan.id],
    )
    await due(plan.id)
    const stopped = await service.get(manager, a, plan.id)
    assert.partialDeepStrictEqual(stopped, {
      state: 'paused',
      last: { status: 'blocked_budget', reason: 'total_cap_exceeded' },
      needsConfirmation: 'total_limit',
      spent: { totalLeftCents: 3 },
    })
    assert.deepEqual(stopped.next, [])
    const notices = await t.admin.query(
      `SELECT detail->>'reason' AS reason FROM app.automation_notification
       WHERE schedule_id=$1 AND recipient_user_id=$2 AND event='budget_low'`,
      [plan.id, owner.subject],
    )
    assert.deepEqual(notices.rows, [{ reason: 'total_cap_exceeded' }])
    const orders = await t.admin.query('SELECT FROM jobs.market_order WHERE workspace_id=$1', [a])
    assert.equal(orders.rowCount, 1)

    await end(plan.id)
    const again = await service.preview(manager, a, { scheduleId: plan.id })
    assert.ok(again.previewId && again.chosen.includes('end') && again.next.length)
    const agreed = await service.save(manager, a, { previewId: again.previewId })
    assert.deepEqual([agreed.state, agreed.rhythm?.endDate], ['active', again.rhythm?.endDate])
    assert.equal(agreed.spent.totalLeftCents, agreed.limits.totalCents)
    await service.remove(manager, a, plan.id)
  })

  await suite.test('a schedule without a total keeps running until somebody wants more', async () => {
    const old = await base.createSchedule(manager, a, {
      toolKind: 'links',
      name: 'Alt',
      scope: { kind: 'links' },
      rhythm: {
        frequency: 'weekly',
        weekdays: [1],
        timezone: 'UTC',
        timeOfDay: '06:00',
        startDate: ymd(Date.now()),
      },
      capPerRunCents: Cents.parse(50),
      capPerMonthCents: Cents.parse(1000),
    } satisfies CreateScheduleInput)
    // The dialog sends the whole draft, also what nobody touched.
    const draft = {
      name: 'Neuer Name',
      scope: { kind: 'links' as const, domain: 'garten.example' },
      rhythm: { frequency: 'weekly' as const, weekdays: [3 as const], timeOfDay: '07:00' },
    }
    const target = { scheduleId: old.id, version: old.version }
    const same = await service.preview(manager, a, { ...target, ...draft })
    assert.deepEqual([same.previewId, same.problems, same.chosen], [null, [], []])
    assert.deepEqual(
      [same.limits.perRunCents, same.limits.perMonthCents, same.limits.totalCents],
      [50, 1000, null],
    )
    assert.equal(same.rhythm?.endDate, undefined)
    const saved = await service.save(manager, a, { ...target, ...draft })
    assert.deepEqual([saved.name, saved.limits.totalCents], ['Neuer Name', null])
    assert.equal(saved.spent.totalLeftCents, null)

    // Somebody else changed it since the dialog opened.
    assert.equal(await code(() => service.preview(manager, a, { ...target, ...draft })), 'conflict')
    const more = await service.preview(manager, a, {
      scheduleId: old.id,
      version: saved.version!,
      limits: { perRunCents: 60 },
    })
    assert.ok(more.previewId && more.limits.totalCents && more.rhythm?.endDate)
    assert.deepEqual(more.chosen, ['end', 'total'])
    await service.remove(manager, a, old.id)
  })

  await suite.test('questions to AI providers stop at the total', async () => {
    for (const text of ['Wer baut Hochbeete?', 'Was kostet ein Hochbeet?'])
      await store(text, {
        ...{ kind: 'prompt', text, brand: 'GartenHaus', market: 'DE', language: 'de' },
        tracked: true,
      })
    const rhythm = { frequency: 'daily' as const, timeOfDay: distantTime() }
    const shown = await service.preview(manager, a, { tool: 'visibility', rhythm })
    assert.ok(shown.previewId && shown.scope?.kind === 'visibility')
    assert.deepEqual(shown.scope.providers.toSorted(), ['gemini', 'openai'])
    const { offers } = await ai.schedulePage(owner, a)
    const cost = visibilityRunCents(offers, 2)
    assert.deepEqual(
      [shown.expected.perRunCents, shown.expected.items, shown.limits.perRunCents],
      [cost.estimated, 4, cost.advised],
    )
    const low = { perRunCents: cost.need, totalCents: cost.need }
    const { previewId, limits } = await service.preview(manager, a, {
      tool: 'visibility',
      rhythm,
      limits: low,
    })
    assert.partialDeepStrictEqual(limits, low)
    const plan = await service.save(manager, a, { previewId: previewId! })
    assert.partialDeepStrictEqual(plan.limits, low)
    await due(plan.id)
    const signal = new AbortController().signal
    for (let n = 0; n < 40; n++) {
      await ai.runBatches(signal)
      await ai.batchesIdle()
      const open = await t.admin.query("SELECT FROM jobs.visibility_batch WHERE state='running'")
      if (!open.rowCount) break
    }
    await reconcileAutomationCompletions(worker)
    const first = await service.get(manager, a, plan.id)
    assert.equal(first.last?.status, 'completed')
    assert.ok(first.spent.totalLeftCents! < cost.need)

    suppliers.calls.length = 0
    await due(plan.id)
    const stopped = await service.get(manager, a, plan.id)
    assert.partialDeepStrictEqual(stopped, {
      last: { status: 'blocked_budget', reason: 'total_cap_exceeded' },
      needsConfirmation: 'total_limit',
    })
    assert.equal(suppliers.calls.length, 0)
    // A new consent counts from now on.
    const again = await service.preview(manager, a, {
      scheduleId: plan.id,
      limits: { totalCents: 3 * cost.need },
    })
    const agreed = await service.save(manager, a, { previewId: again.previewId! })
    assert.deepEqual([agreed.needsConfirmation, agreed.spent.totalLeftCents], [null, 3 * cost.need])
  })
})
