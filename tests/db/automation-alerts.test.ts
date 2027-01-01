// Alerts of shared schedules: every selectable metric compares with the previous comparable
// run, fires once and never on a missing, incomplete or different measurement.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import type {
  AutomationRunId,
  CreateScheduleInput,
  NotificationRuleInput,
} from '@crawlfoundry/contracts/automation'
import { OrderId } from '@crawlfoundry/contracts/keyword-orders'
import {
  automationService,
  Fault,
  getAuditPreferences,
  importKeywords,
  saveAuditPreferences,
} from '@crawlfoundry/core'
import {
  processKeywordOrder,
  reconcileAutomationCompletions,
  runAutomationPlannerTick,
} from '@crawlfoundry/core/worker'
import { automation, listScopes, measurementAlerts, type Principal } from '@crawlfoundry/database'
import { sql } from 'drizzle-orm'
import type { Transport } from '@crawlfoundry/core/providers'
import { measurementMeasures } from '../../packages/core/src/measurement-alerts.ts'
import { exampleRates } from '../keyword-orders.ts'
import { rankings } from '../keyword-supplier.ts'
import { setup } from '../setup.ts'

const day = 86_400_000
type Metric = NonNullable<NotificationRuleInput['threshold']>['metric']

await test('schedule alerts', async (suite) => {
  await using t = await setup()
  const { a, c, org, owner, editor, other } = t.fixture
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const stamped = async (who: Extract<Principal, { kind: 'session' }>, site: WorkspaceId) => {
    const [scope] = await t.app.read(who, (tx) => listScopes(tx, site))
    assert.ok(scope)
    return { ...who, expectedAccess: scope.stamp }
  }
  const manager = await stamped(owner, a)
  const rates = exampleRates({ validUntil: Date.now() + 30 * day })
  const svc = automationService(t.app, () => rates)
  await t.admin.query('UPDATE billing.wallet SET balance=100000 WHERE organization_id=$1', [org])

  const rule = (metric: Metric, value: number): NotificationRuleInput => ({
    event: 'threshold_reached',
    enabled: true,
    threshold: { metric, value },
    channels: ['in_app'],
    recipients: [editor.subject],
    bundling: 'immediate',
  })
  type Detail = { metric?: string; before: number; now: number; low?: string[] }
  const alerts = async (id: string, event = 'threshold_reached') =>
    (
      await t.admin.query<{ recipient_user_id: string; workspace_id: string; detail: Detail }>(
        `SELECT recipient_user_id,workspace_id,detail FROM app.automation_notification
         WHERE schedule_id=$1 AND event=$2 ORDER BY created_at,id`,
        [id, event],
      )
    ).rows
  let slot = Date.now() - 60_000
  const start = async (id: string) => {
    slot += 1000
    await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [id, slot])
    await runAutomationPlannerTick(
      worker,
      () => rates,
      () => slot,
    )
    return slot
  }

  // Positions the simulated supplier returns for the own website, by phrase.
  const places = new Map<string, number | null>()
  let landing = 'seite'
  let second = -58_000
  const measure = async (
    id: string,
    positions: Record<string, number | null>,
    between?: () => Promise<void>,
  ) => {
    const at = await start(id)
    for (const [phrase, position] of Object.entries(positions)) places.set(phrase, position)
    second += 1500
    const base = rankings(second)
    const simulate: Transport = async (request) => {
      const text = await base.simulate(request)
      if (request.method === 'POST') return text
      const body = JSON.parse(text) as {
        tasks: [{ result: [{ keyword: string; items: { rank_group: number; url: string }[] }] }]
      }
      const result = body.tasks[0].result[0]
      const place = places.get(result.keyword) ?? null
      for (const item of result.items)
        item.url =
          item.rank_group === place
            ? `https://garten.example/${landing}`
            : `https://other.example/${item.rank_group}`
      return JSON.stringify(body)
    }
    const { rows } = await t.admin.query<{ id: string }>(
      'SELECT id FROM jobs.keyword_order WHERE automation_schedule_id=$1 AND scheduled_at=$2',
      [id, at],
    )
    const run = await t.admin.query<{ status: string; reason: string | null }>(
      'SELECT status,reason FROM jobs.automation_run WHERE schedule_id=$1 AND slot_at=$2',
      [id, at],
    )
    assert.deepEqual(run.rows, [{ status: 'started', reason: null }])
    assert.ok(rows.length > 0)
    // A position that vanishes is measured once more. The second answer repeats the
    // first one here, so the loss counts and belongs to the same run.
    for (const row of rows) {
      const job = { v: 1 as const, id: OrderId.parse(row.id), workspaceId: a, organizationId: org }
      assert.equal(await processKeywordOrder(worker, job, { rates, simulate }), 'waiting')
      await t.admin.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [row.id])
      assert.equal(await processKeywordOrder(worker, job, { rates, simulate }), 'completed')
      const again = await t.admin.query<{ id: string }>(
        'SELECT id FROM jobs.keyword_order WHERE verifies=$1',
        [row.id],
      )
      if (again.rows.length) await between?.()
      rows.push(...again.rows)
    }
    return at
  }
  const settle = () => reconcileAutomationCompletions(worker)

  const add = async (phrases: string[], device: 'desktop' | 'mobile' = 'desktop') =>
    (
      await importKeywords(t.app, manager, a, {
        market: 'DE',
        language: 'de',
        engine: 'google',
        source: 'manual',
        list: null,
        device,
        location: null,
        tracked: true,
        maximumCents: 0,
        entries: phrases.map((phrase) => ({ phrase, topic: null })),
      })
    ).ids
  const tracking = (keywordIds: string[], rules: NotificationRuleInput[]): CreateScheduleInput => ({
    toolKind: 'tracking',
    name: 'Rankings',
    scope: { kind: 'tracking', depth: 10, filter: 'selected', keywordIds, fresh: true, protect: true },
    rhythm: {
      frequency: 'daily',
      timeOfDay: '07:00',
      timezone: 'Europe/Berlin',
      startDate: new Date().toISOString().slice(0, 10),
    },
    capPerRunCents: Cents.parse(1000),
    capPerMonthCents: Cents.parse(100000),
    rules,
  })

  await suite.test(
    'rank_drop fires once for the lost places, not on a first run or a gain',
    async () => {
      const ids = await add(['rosen kaufen', 'tulpen kaufen'])
      const plan = await svc.createSchedule(manager, a, tracking(ids, [rule('rank_drop', 5)]))
      await measure(plan.id, { 'rosen kaufen': 2, 'tulpen kaufen': 4 })
      await settle()
      assert.equal((await alerts(plan.id)).length, 0, 'a first run has nothing to compare with')
      await measure(plan.id, { 'rosen kaufen': 6, 'tulpen kaufen': 1 })
      await settle()
      assert.equal((await alerts(plan.id)).length, 0, 'four places stay below the limit')
      await measure(plan.id, { 'rosen kaufen': 6, 'tulpen kaufen': 7 })
      await settle()
      await settle()
      const fired = await alerts(plan.id)
      assert.equal(fired.length, 1, 'one event, one message')
      assert.equal(fired[0]?.recipient_user_id, editor.subject)
      assert.equal(fired[0]?.workspace_id, a)
      assert.partialDeepStrictEqual(fired[0]?.detail, {
        metric: 'rank_drop',
        threshold: 5,
        count: 1,
        keywords: [{ phrase: 'tulpen kaufen', before: 1, now: 7 }],
      })
      await measure(plan.id, { 'rosen kaufen': 6, 'tulpen kaufen': 7 })
      await settle()
      assert.equal((await alerts(plan.id)).length, 1, 'an unchanged position is no new event')
    },
  )

  await suite.test('another page than the chosen one is found when it appears', async () => {
    const ids = await add(['dahlien kaufen', 'nelken kaufen'])
    const rules = [rule('target_changed', 1), rule('top10_lost', 1)]
    const plan = await svc.createSchedule(manager, a, tracking(ids, rules))
    await t.admin.query('UPDATE data.keyword SET target_page=$2 WHERE id=$1', [
      ids[0],
      'https://www.garten.example/seite/',
    ])
    const found = async () => {
      const { rows } = await t.admin.query<{ id: AutomationRunId }>(
        'SELECT id FROM jobs.automation_run WHERE schedule_id=$1 ORDER BY slot_at DESC LIMIT 1',
        [plan.id],
      )
      return worker.process((tx) => measurementAlerts.targets(tx, rows[0]!.id))
    }
    const run = async () => {
      await measure(plan.id, { 'dahlien kaufen': 3, 'nelken kaufen': 3 })
      await settle()
    }
    await run()
    assert.equal(await found(), null)
    landing = 'andere'
    await run()
    const facts = await found()
    const hit = measurementMeasures.target_changed(facts, 1)
    assert.deepEqual(hit?.keywords, [
      {
        phrase: 'dahlien kaufen',
        target: 'https://www.garten.example/seite/',
        page: 'https://garten.example/andere',
      },
    ])
    assert.equal(measurementMeasures.target_changed(facts, 2), null)
    // It is reported when it happens, not with every run.
    await run()
    assert.equal(await found(), null)
    assert.deepEqual(
      (await alerts(plan.id)).map(({ detail }) => detail.metric),
      ['target_changed'],
    )
    // Of the first ten, the loss of one keyword is enough here.
    await measure(plan.id, { 'dahlien kaufen': 3, 'nelken kaufen': null })
    await settle()
    const [, left] = await alerts(plan.id)
    assert.partialDeepStrictEqual(left?.detail, {
      ...{
        metric: 'top10_lost',
        count: 1,
        keywords: [{ phrase: 'nelken kaufen', before: 3, now: null }],
      },
    })
    landing = 'seite'
    await assert.rejects(t.app.read(owner, (tx) => measurementAlerts.targets(tx, plan.id)))
  })

  await suite.test('rank_drop ignores another depth and a run that did not complete', async () => {
    const ids = await add(['nelken kaufen'])
    const plan = await svc.createSchedule(manager, a, tracking(ids, [rule('rank_drop', 3)]))
    const first = await measure(plan.id, { 'nelken kaufen': 1 })
    await settle()
    // A deeper earlier check is a different scope.
    await t.admin.query(
      `UPDATE data.keyword_reading r SET depth=9 FROM jobs.keyword_order o
       WHERE o.id=r.order_id AND o.automation_schedule_id=$1 AND o.scheduled_at=$2`,
      [plan.id, first],
    )
    const second = await measure(plan.id, { 'nelken kaufen': 9 })
    await settle()
    assert.equal((await alerts(plan.id)).length, 0)
    // The failed run is no base, so the next run still compares with nothing.
    await t.admin.query(
      `UPDATE jobs.automation_run SET status='failed' WHERE schedule_id=$1 AND slot_at=$2`,
      [plan.id, second],
    )
    await measure(plan.id, { 'nelken kaufen': null })
    await settle()
    assert.equal((await alerts(plan.id)).length, 0)
    await measure(plan.id, { 'nelken kaufen': 2 })
    await settle()
    await measure(plan.id, { 'nelken kaufen': null })
    await settle()
    assert.partialDeepStrictEqual((await alerts(plan.id))[0]?.detail, {
      metric: 'rank_drop',
      depth: 10,
      keywords: [{ phrase: 'nelken kaufen', before: 2, now: null }],
    })
  })

  await suite.test('a run waits for its second measurement and reports a loss once', async () => {
    const ids = await add(['phlox kaufen', 'salbei kaufen'])
    const plan = await svc.createSchedule(manager, a, tracking(ids, [rule('rank_drop', 3)]))
    const state = async (at: number) =>
      (
        await t.admin.query<{ status: string; cost_cents: number }>(
          'SELECT status,cost_cents FROM jobs.automation_run WHERE schedule_id=$1 AND slot_at=$2',
          [plan.id, at],
        )
      ).rows[0]
    const charged = async (at: number) =>
      (
        await t.admin.query<{ orders: number; cents: number }>(
          `SELECT count(*)::int AS orders,sum(charged)::int AS cents FROM jobs.keyword_order
           WHERE automation_schedule_id=$1 AND scheduled_at=$2`,
          [plan.id, at],
        )
      ).rows[0]
    await measure(plan.id, { 'phlox kaufen': 2, 'salbei kaufen': 4 })
    await settle()
    // The first answer loses both, the second one finds one of them again.
    const at = await measure(plan.id, { 'phlox kaufen': null, 'salbei kaufen': null }, async () => {
      await settle()
      const { rows } = await t.admin.query<{ status: string }>(
        `SELECT status FROM jobs.automation_run WHERE schedule_id=$1 ORDER BY slot_at DESC LIMIT 1`,
        [plan.id],
      )
      assert.equal(rows[0]?.status, 'started')
      assert.equal((await alerts(plan.id)).length, 0)
      places.set('salbei kaufen', 4)
    })
    await settle()
    await settle()
    const costs = await charged(at)
    assert.equal(costs?.orders, 2)
    assert.deepEqual(await state(at), { status: 'completed', cost_cents: costs.cents })
    const fired = await alerts(plan.id)
    assert.equal(fired.length, 1)
    assert.partialDeepStrictEqual(fired[0]?.detail, {
      metric: 'rank_drop',
      count: 1,
      keywords: [{ phrase: 'phlox kaufen', before: 2, now: null }],
    })
  })

  await suite.test('visibility_drop fires for the same keywords only', async () => {
    const ids = await add(['astern kaufen', 'dahlien kaufen'], 'mobile')
    const plan = await svc.createSchedule(manager, a, tracking(ids, [rule('visibility_drop', 20)]))
    await measure(plan.id, { 'astern kaufen': 1, 'dahlien kaufen': 1 })
    await settle()
    // A new keyword without a position lowers the average but nothing was lost.
    const [extra] = await add(['lilien kaufen'], 'mobile')
    assert.ok(extra)
    await svc.updateSchedule(manager, a, plan.id, {
      scope: {
        kind: 'tracking',
        depth: 10,
        filter: 'selected',
        keywordIds: [...ids, extra],
        fresh: true,
        protect: true,
      },
    })
    await measure(plan.id, { 'astern kaufen': 1, 'dahlien kaufen': 1, 'lilien kaufen': null })
    await settle()
    assert.equal((await alerts(plan.id)).length, 0)
    await measure(plan.id, { 'astern kaufen': 1, 'dahlien kaufen': null, 'lilien kaufen': null })
    await settle()
    await settle()
    const fired = await alerts(plan.id)
    assert.equal(fired.length, 1)
    assert.partialDeepStrictEqual(fired[0]?.detail, { metric: 'visibility_drop', threshold: 20 })
    assert.ok(fired[0] && fired[0].detail.before - fired[0].detail.now >= 20)
    await measure(plan.id, { 'astern kaufen': 1, 'dahlien kaufen': null, 'lilien kaufen': null })
    await settle()
    assert.equal((await alerts(plan.id)).length, 1, 'an unchanged visibility is no new event')
  })

  await suite.test('visibility_drop stays silent while a run is incomplete', async () => {
    const ids = await add(['mohn kaufen', 'klee kaufen'], 'mobile')
    const plan = await svc.createSchedule(manager, a, tracking(ids, [rule('visibility_drop', 20)]))
    await measure(plan.id, { 'mohn kaufen': 1, 'klee kaufen': 1 })
    await settle()
    // The supplier delivered only a part of this order.
    const cut = await measure(plan.id, { 'mohn kaufen': null, 'klee kaufen': null })
    const partial = await t.admin.query(
      `UPDATE jobs.keyword_order SET state='partial'
       WHERE verifies IS NULL AND automation_schedule_id=$1 AND scheduled_at=$2`,
      [plan.id, cut],
    )
    assert.equal(partial.rowCount, 1)
    await settle()
    assert.equal((await alerts(plan.id)).length, 0, 'a part of the keywords is no visibility')
    // The next complete run compares with the last complete one, not with the part.
    await measure(plan.id, { 'mohn kaufen': null, 'klee kaufen': null })
    await settle()
    assert.partialDeepStrictEqual(
      (await alerts(plan.id)).map(({ detail }) => detail),
      [{ metric: 'visibility_drop', before: 100, now: 0 }],
    )
  })

  await suite.test('ranking rules from before the update report only new changes', async () => {
    const ids = await add(['enzian kaufen'])
    const rules = [rule('rank_drop', 5), rule('visibility_drop', 20)]
    const plan = await svc.createSchedule(manager, a, tracking(ids, rules))
    for (const position of [1, 8]) {
      await measure(plan.id, { 'enzian kaufen': position })
      await settle()
    }
    // As the previous release left them: finished runs without a state and without messages.
    await t.admin.query('DELETE FROM app.automation_notification WHERE schedule_id=$1', [plan.id])
    await t.admin.query(
      'UPDATE jobs.automation_run SET alert_state=NULL,alert_low=NULL WHERE schedule_id=$1',
      [plan.id],
    )
    await settle()
    assert.equal((await alerts(plan.id)).length, 0, 'an old drop is not reported again')
    await measure(plan.id, { 'enzian kaufen': 8 })
    await settle()
    assert.equal((await alerts(plan.id)).length, 0, 'the old state is known')
    await measure(plan.id, { 'enzian kaufen': 1 })
    await settle()
    await measure(plan.id, { 'enzian kaufen': 8 })
    await settle()
    assert.deepEqual((await alerts(plan.id)).map(({ detail }) => detail.metric).sort(), [
      'rank_drop',
      'visibility_drop',
    ])
  })

  // Runs of the same crawl with chosen counts. The crawl itself is covered elsewhere.
  type Counts = {
    errors: number
    rules: Record<string, number>
    assets?: boolean
    version?: number
    coverage?: string
    limit?: number
    interrupted?: boolean
  }
  let revision = 1000
  const audited = async (id: string, site: WorkspaceId, counts: Counts, report = true) => {
    const {
      errors,
      rules,
      version = 13,
      coverage = 'complete',
      limit = 50,
      interrupted = false,
    } = counts
    slot += 1000
    const [operation, result] = [randomUUID(), randomUUID()]
    const count = (keys: string[]) =>
      Object.entries(rules).reduce((sum, [key, n]) => sum + (keys.includes(key) ? n : 0), 0)
    const findings = count(Object.keys(rules))
    const notices = count(['title_long'])
    const affected = Math.max(errors, notices)
    // Publication guards expect a leased worker. This disposable database stores the result directly.
    const tables = ['jobs.operation', 'data.audit']
    await t.admin.query('ROLLBACK')
    await t.admin.query('BEGIN')
    for (const table of tables) await t.admin.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    await t.admin.query(
      `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
         result_id,price_version,access_revision,automation_schedule_id,scheduled_at,number)
       SELECT $1,w.organization_id,w.id,w.customer_id,$6,jsonb_build_object('mode','http','pageLimit',$5::int)||$9::jsonb,
         $3,'completed',$7,1,'stamp',$2,$3,$8 FROM app.workspace w WHERE w.id=$4`,
      [
        operation,
        id,
        slot,
        site,
        limit,
        editor.subject,
        result,
        ++revision,
        counts.assets ? { assets: true } : {},
      ],
    )
    await t.admin.query(
      `INSERT INTO data.audit(id,workspace_id,operation_id,domain,revision,checked_at,page_limit,pages_checked,
         finding_count,warning_count,coverage,interrupted,source,next_action,rule_version,stats,number)
       VALUES ($1,$2,$3,'garten.example',$4,$5,$6,10,$7,$8,$9,$10,'crawl','none',$11,$12,$4)`,
      [
        result,
        site,
        operation,
        revision,
        slot,
        limit,
        findings,
        notices,
        coverage,
        interrupted,
        version,
        {
          version: 1,
          checked: 10,
          ...(counts.assets && {
            assets: {
              checked: 2,
              unchecked: 0,
              limit: 0,
              robots: 0,
              throttled: 0,
              unreachable: 0,
              restricted: 0,
            },
          }),
          errors,
          affected,
          rules,
          levels: { error: errors, warning: 0, notice: affected - errors },
        },
      ],
    )
    await t.admin.query(
      `INSERT INTO jobs.automation_run(schedule_id,slot_at,workspace_id,organization_id,status,operation_id,cost_cents,created_at)
       SELECT $1,$2,w.id,w.organization_id,'started',$3,0,$2 FROM app.workspace w WHERE w.id=$4`,
      [id, slot, operation, site],
    )
    for (const table of tables) await t.admin.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    await t.admin.query('COMMIT')
    if (report) await settle()
  }
  const audit = (rules: NotificationRuleInput[]): CreateScheduleInput => ({
    toolKind: 'audit',
    name: 'Site Audit',
    scope: { kind: 'audit', mode: 'standard', maxPages: 50 },
    rhythm: {
      frequency: 'daily',
      timeOfDay: '03:00',
      timezone: 'Europe/Berlin',
      startDate: '2026-01-01',
    },
    rules,
  })

  await suite.test('errors_min counts errors and warnings, never plain notices', async () => {
    const plan = await svc.createSchedule(manager, a, audit([rule('errors_min', 5)]))
    await audited(plan.id, a, { errors: 1, rules: { http_error: 1, title_long: 9 } })
    await audited(plan.id, a, { errors: 1, rules: { http_error: 1, title_long: 10 } })
    assert.equal((await alerts(plan.id)).length, 0, 'eleven findings, but ten are notices')
    await audited(plan.id, a, { errors: 6, rules: { http_error: 6, title_long: 9 } })
    await settle()
    const fired = await alerts(plan.id)
    assert.equal(fired.length, 1)
    assert.partialDeepStrictEqual(fired[0]?.detail, {
      metric: 'errors_min',
      threshold: 5,
      before: 1,
      now: 6,
    })
    await audited(plan.id, a, { errors: 7, rules: { http_error: 7 } })
    assert.equal((await alerts(plan.id)).length, 1, 'the limit was already reached')
  })

  await suite.test('the first file check keeps the earlier audit as the alert baseline', async () => {
    const plan = await svc.createSchedule(manager, a, audit([rule('errors_min', 5)]))
    await audited(plan.id, a, { errors: 1, rules: { http_error: 1 }, version: 13 })
    await audited(plan.id, a, {
      errors: 7,
      rules: { http_error: 5, asset_broken: 2 },
      version: 14,
      assets: true,
    })
    assert.partialDeepStrictEqual((await alerts(plan.id))[0]?.detail, {
      metric: 'errors_min',
      before: 1,
      now: 5,
    })
  })

  await suite.test('score_drop fires for the same scope and rule set only', async () => {
    const plan = await svc.createSchedule(manager, a, audit([rule('score_drop', 10)]))
    await audited(plan.id, a, { errors: 0, rules: {} })
    await audited(plan.id, a, { errors: 9, rules: { http_error: 9 }, version: 12 })
    await audited(plan.id, a, { errors: 0, rules: {}, version: 13 })
    await audited(plan.id, a, { errors: 9, rules: { http_error: 9 }, limit: 5 })
    await audited(plan.id, a, {
      errors: 9,
      rules: { http_error: 9 },
      coverage: 'partial',
      interrupted: true,
    })
    assert.equal((await alerts(plan.id)).length, 0)
    await audited(plan.id, a, { errors: 8, rules: { http_error: 8 } })
    const fired = await alerts(plan.id)
    assert.equal(fired.length, 1)
    assert.partialDeepStrictEqual(fired[0]?.detail, { metric: 'score_drop', threshold: 10, before: 100 })
    await settle()
    await audited(plan.id, a, { errors: 8, rules: { http_error: 8 } })
    assert.equal((await alerts(plan.id)).length, 1, 'an unchanged score is no new event')
  })

  await suite.test('a restart between completion and messages loses and repeats nothing', async () => {
    const plan = await svc.createSchedule(manager, a, audit([rule('errors_min', 5)]))
    await audited(plan.id, a, { errors: 0, rules: {} })
    await audited(plan.id, a, { errors: 6, rules: { http_error: 6 } }, false)
    // The worker stops right after the run was completed.
    assert.equal((await automation.completeRuns(worker, Date.now())).length, 1)
    assert.equal((await alerts(plan.id)).length, 0)
    await Promise.all([settle(), settle()])
    await settle()
    assert.equal((await alerts(plan.id)).length, 1)
  })

  await suite.test(
    'rules and runs from before the update stay silent until something changes',
    async () => {
      const plan = await svc.createSchedule(
        manager,
        a,
        audit([rule('errors_min', 5), rule('score_drop', 5)]),
      )
      await audited(plan.id, a, { errors: 1, rules: { http_error: 1 } })
      await audited(plan.id, a, { errors: 8, rules: { http_error: 8 } })
      // As the previous release left them: no state, and no message for a crossed limit.
      await t.admin.query('DELETE FROM app.automation_notification WHERE schedule_id=$1', [plan.id])
      await t.admin.query(
        'UPDATE jobs.automation_run SET alert_state=NULL,alert_low=NULL WHERE schedule_id=$1',
        [plan.id],
      )
      await settle()
      assert.equal((await alerts(plan.id)).length, 0)
      await audited(plan.id, a, { errors: 8, rules: { http_error: 8 } })
      assert.equal((await alerts(plan.id)).length, 0, 'the old state is known')
      await audited(plan.id, a, { errors: 1, rules: { http_error: 1 } })
      await audited(plan.id, a, { errors: 8, rules: { http_error: 8 } })
      assert.deepEqual((await alerts(plan.id)).map(({ detail }) => detail.metric).sort(), [
        'errors_min',
        'score_drop',
      ])
    },
  )

  await suite.test('a low budget is reported once until it recovers', async () => {
    const ids = await add(['krokus kaufen'])
    const low = { ...rule('rank_drop', 5), event: 'budget_low' as const, threshold: null }
    const plan = await svc.createSchedule(manager, a, tracking(ids, [low]))
    const run = async (monthCents: number) => {
      await svc.updateSchedule(manager, a, plan.id, {
        capPerRunCents: plan.estimatedRunCents,
        capPerMonthCents: Cents.parse(monthCents),
      })
      await measure(plan.id, { 'krokus kaufen': 1 })
      await settle()
      return (await alerts(plan.id, 'budget_low')).map(({ detail }) => detail.low)
    }
    const price = plan.estimatedRunCents
    assert.ok(price > 0)
    assert.deepEqual(await run(price * 10), [])
    assert.deepEqual(await run(price * 2), [['cap']])
    assert.deepEqual(await run(price * 3), [['cap']], 'still low, already reported')
  })

  await suite.test('a run that could not start is reported as failed', async () => {
    const ids = await add(['iris kaufen'])
    const failed = { ...rule('rank_drop', 5), event: 'failed' as const, threshold: null }
    const plan = await svc.createSchedule(manager, a, tracking(ids, [failed]))
    slot += 1000
    await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [
      plan.id,
      slot,
    ])
    const broken = () => {
      throw new Error('no rate card')
    }
    await runAutomationPlannerTick(worker, broken, () => slot)
    await settle()
    await settle()
    assert.equal((await alerts(plan.id, 'failed')).length, 1)
  })

  await suite.test('a limit the tool cannot measure is refused', async () => {
    const ids = await add(['malve kaufen'])
    const invalid = (error: unknown) => error instanceof Fault && error.code === 'invalid_request'
    await assert.rejects(svc.createSchedule(manager, a, tracking(ids, [rule('errors_min', 5)])), invalid)
    await assert.rejects(svc.createSchedule(manager, a, audit([rule('budget_below_pct', 5)])), invalid)
    const plan = await svc.createSchedule(manager, a, audit([rule('errors_min', 5)]))
    await assert.rejects(
      svc.updateSchedule(manager, a, plan.id, { rules: [rule('rank_drop', 5)] }),
      invalid,
    )
    await assert.rejects(svc.saveRules(manager, a, plan.id, [rule('visibility_drop', 5)]), invalid)
    assert.equal((await svc.saveRules(manager, a, plan.id, [rule('score_drop', 5)])).length, 1)
  })

  await suite.test(
    'site audit notices know runs of schedules and dates that never started',
    async () => {
      const off = {
        enabled: false,
        recipients: 'managers',
        triggers: [],
        severity: 'error',
        threshold: 1,
      } as const
      const plan = await svc.createSchedule(manager, a, audit([]))
      await audited(plan.id, a, { errors: 6, rules: { http_error: 6 } })
      // A run and a missed date from before the update stay out of the list.
      await t.admin.query('UPDATE jobs.automation_run SET alert_state=NULL WHERE workspace_id=$1', [a])
      const missed = async (state: string | null) => {
        slot += 1000
        await t.admin.query(
          `INSERT INTO jobs.automation_run(schedule_id,slot_at,workspace_id,organization_id,status,reason,created_at,finished_at,alert_state)
         VALUES ($1,$2,$3,$4,'skipped','missed',$2,$2,$5)`,
          [plan.id, slot, a, org, state],
        )
        return slot
      }
      await missed(null)
      const saved = await saveAuditPreferences(t.app, manager, a, {
        revision: 0,
        profiles: [],
        alerts: { ...off, triggers: ['findings'] },
        seriesAlerts: { ...off, enabled: true, triggers: ['schedule', 'findings'] },
      })
      assert.deepEqual(saved.notices, [])
      const planned = await missed('done')
      await audited(plan.id, a, { errors: 6, rules: { http_error: 6 } })
      const { notices } = await getAuditPreferences(t.app, manager, a)
      assert.deepEqual(notices.map(({ kind, scheduled }) => [kind, scheduled]).sort(), [
        ['findings', true],
        ['schedule', true],
      ])
      assert.partialDeepStrictEqual(
        notices.find((n) => n.kind === 'schedule'),
        {
          state: 'missed',
          plannedAt: planned,
        },
      )
    },
  )

  await suite.test('websites and organizations stay apart', async () => {
    const stranger = await stamped(other, c)
    const mine = await svc.createSchedule(manager, a, audit([rule('errors_min', 5)]))
    const theirs = await svc.createSchedule(stranger, c, {
      ...audit([{ ...rule('errors_min', 5), recipients: [other.subject] }]),
    })
    await audited(mine.id, a, { errors: 0, rules: {} })
    await audited(theirs.id, c, { errors: 0, rules: {} })
    // A row of another organization under this schedule is never the earlier run.
    await audited(mine.id, c, { errors: 9, rules: { http_error: 9 } }, false)
    await t.admin.query(
      "UPDATE jobs.automation_run SET status='completed' WHERE schedule_id=$1 AND workspace_id=$2",
      [mine.id, c],
    )
    await audited(mine.id, a, { errors: 6, rules: { http_error: 6 } })
    await audited(theirs.id, c, { errors: 7, rules: { http_error: 7 } })
    const [own, foreign] = [await alerts(mine.id), await alerts(theirs.id)]
    assert.deepEqual(
      [own, foreign].map((list) =>
        list.map((row) => [row.workspace_id, row.recipient_user_id, row.detail.before]),
      ),
      [[[a, editor.subject, 0]], [[c, other.subject, 0]]],
    )
    const seen = await svc.listNotifications(stranger, c)
    assert.ok(seen.items.length > 0)
    assert.ok(seen.items.every((item) => item.workspaceId === c))
    await assert.rejects(svc.listNotifications(stranger, a), Fault)
    // Only the worker reads the facts of a run.
    for (const call of ['pending_automation_alerts()', 'automation_alert_facts(gen_random_uuid())'])
      await assert.rejects(
        t.app.read(manager, (tx) => tx.execute(sql.raw(`SELECT jobs.${call}`))),
        'the request role may not call ' + call,
      )
  })
})
