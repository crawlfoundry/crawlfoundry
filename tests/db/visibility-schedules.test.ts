// One AI schedule per website (visibility_schedules.sql): one approval, one purchase per run,
// partial results, answers without a receipt and new questions within the confirmed limit.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ScheduleRhythm,
  type AutomationRunId,
  type CreateScheduleInput,
  type UpdateScheduleInput,
} from '@crawlfoundry/contracts/automation'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { OrderQuery } from '@crawlfoundry/contracts/orders'
import { SpendingJobsRequest } from '@crawlfoundry/contracts/spending-report'
import { questionsWithin, visibilityRunCents } from '@crawlfoundry/contracts/visibility'
import { visibilityTotal } from '@crawlfoundry/contracts/visibility-schedule'
import {
  automationService,
  countAnswers,
  dashboard,
  ordersPage,
  readVisibilityRun,
  storeDocument,
  visibilityService,
} from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import {
  listScopes,
  measurementAlerts,
  readSpending,
  readSpendingJobs,
  type Principal,
} from '@crawlfoundry/database'
import { compareInvoice, Invoice } from '../../packages/core/src/invoice.ts'
import { measurementMeasures } from '../../packages/core/src/measurement-alerts.ts'
import { ProviderResponse } from '../../packages/core/src/providers/provider-http.ts'
import { invoiceEvidence } from '../../packages/database/src/maintenance-invoice.ts'
import { setup } from '../setup.ts'
import { chatGpt, distantTime, gemini, simulatedSuppliers } from '../visibility-suppliers.ts'
import { history, past } from './spending-fixture.ts'

const signal = new AbortController().signal

await test('one AI schedule covers all questions and providers of a website', async (suite) => {
  await using t = await setup()
  const { a, b, c, org, owner, editor, reader, other } = t.fixture
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const stamped = async (who: Extract<Principal, { kind: 'session' }>, site: WorkspaceId) => {
    const [scope] = await t.app.read(who, (tx) => listScopes(tx, site))
    assert.ok(scope)
    return { ...who, expectedAccess: scope.stamp }
  }
  await t.admin.query('UPDATE billing.wallet SET balance=5000 WHERE organization_id=$1', [org])
  const suppliers = simulatedSuppliers()
  const ai = visibilityService(t.app, suppliers.config)
  const plans = automationService(t.app, undefined, undefined, undefined, ai.scheduleTerms)
  const wallet = async () =>
    (
      await t.admin.query<{ balance: number; reserved: number }>(
        'SELECT balance::int,reserved::int FROM billing.wallet WHERE organization_id=$1',
        [org],
      )
    ).rows[0]!
  const ask = (text: string) =>
    storeDocument(t.app, owner, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: text,
      body: { kind: 'prompt', text, brand: 'GartenHaus', market: 'DE', language: 'de', tracked: true },
    })
  const page = () => ai.schedulePage(owner, a)
  // Sends, answers and settles everything that is open.
  async function finish() {
    for (let n = 0; n < 40; n++) {
      await ai.runBatches(signal)
      await ai.batchesIdle()
      const open = await t.admin.query("SELECT FROM jobs.visibility_batch WHERE state='running'")
      if (!open.rowCount) return
    }
    assert.fail('the run did not end')
  }
  const due = async () => {
    await t.admin.query(
      "UPDATE jobs.automation_schedule SET next_run_at=(extract(epoch FROM clock_timestamp())*1000)::bigint-3600000 WHERE tool_kind='visibility'",
    )
    await runAutomationPlannerTick(worker)
  }
  const first = await ask('Wer baut Hochbeete?')
  await ask('Welche Hochbeete halten lange?')
  await ask('Was kostet ein Hochbeet?')
  const isoDay = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
  const rhythm = {
    frequency: 'daily',
    timeOfDay: distantTime(),
    timezone: 'Europe/Berlin',
    startDate: isoDay(0),
  } as const
  const endDate = isoDay(364)
  const input = (capPerRunCents: number, capPerMonthCents: number): CreateScheduleInput => ({
    toolKind: 'visibility',
    name: 'KI-Sichtbarkeit',
    scope: { kind: 'visibility', prompts: 'tracked', providers: ['openai', 'gemini'] },
    rhythm: { ...rhythm, endDate },
    capPerRunCents: Cents.parse(capPerRunCents),
    capPerMonthCents: Cents.parse(capPerMonthCents),
  })
  const target = { prompt: first.id, version: first.version, provider: 'openai' } as const
  async function singlePlan() {
    const plan = { action: 'schedule', ...target, previous: null, days: 7, runs: 4 } as const
    const { quote } = await ai.change(owner, a, { action: 'quote', target: plan }, signal)
    assert.ok(quote)
    return ai.change(
      owner,
      a,
      {
        ...plan,
        profile: quote.lines[0]!.profile,
        maximumCents: quote.lines[0]!.maximumCents,
        priceVersion: quote.priceVersion,
        approval: quote.approval,
        confirmed: true,
      },
      signal,
    )
  }
  let limit = 0

  await suite.test('one approval replaces the single plans, the server sets the prices', async () => {
    await singlePlan()
    const before = await page()
    assert.ok(before)
    assert.equal(before.questions.length, 3)
    assert.equal(before.payer, 'wallet')
    assert.equal(before.schedule, null)
    assert.equal(before.plans.length, 1)
    assert.deepEqual(before.offers.map((o) => o.provider).sort(), ['gemini', 'openai'])
    const cost = visibilityRunCents(before.offers, 3)
    limit = cost.advised

    await assert.rejects(plans.createSchedule(await stamped(owner, a), a, input(cost.need - 1, 9999)), {
      code: 'invalid_request',
    })
    // Nobody can agree to a paid schedule without an end or without a run before it.
    const never = ((new Date(isoDay(3)).getUTCDay() + 6) % 7) + 1
    for (const change of [
      {},
      { endDate: null },
      { frequency: 'weekly', weekdays: [never as 1], endDate: isoDay(1) },
    ] as const)
      await assert.rejects(
        plans.createSchedule(await stamped(owner, a), a, {
          ...input(limit, 9999),
          rhythm: ScheduleRhythm.parse({ ...rhythm, ...change }),
        }),
        { code: 'invalid_request' },
      )
    for (const who of [editor, reader])
      await assert.rejects(plans.createSchedule(await stamped(who, a), a, input(limit, 9999)), {
        code: 'forbidden',
      })
    await assert.rejects(ai.schedulePage(other, a))
    assert.equal((await page())?.plans.length, 1)

    const cheap = {
      payer: 'operator' as const,
      priceVersion: 1,
      markup: 1,
      lines: [{ provider: 'openai' as const, model: 'x', estimatedMicros: 1, maximumMicros: 1 }],
      agreedAt: 1,
      totalCents: 999_999,
    }
    const forged = input(limit, 9999)
    assert.ok(forged.scope.kind === 'visibility')
    const saved = await plans.createSchedule(await stamped(owner, a), a, {
      ...forged,
      scope: { ...forged.scope, agreed: cheap },
    })
    assert.ok(saved.scope.kind === 'visibility')
    assert.equal(saved.scope.agreed?.payer, 'wallet')
    assert.equal(saved.scope.agreed?.lines.length, 2)
    assert.equal(saved.estimatedRunCents, cost.estimated)
    // The server stores the most all runs can cost until the end date.
    assert.equal(
      saved.scope.agreed?.totalCents,
      visibilityTotal(saved.rhythm, limit, 9999, saved.scope.agreed.agreedAt)?.cents,
    )
    await assert.rejects(plans.createSchedule(await stamped(owner, a), a, input(limit, 9999)), {
      code: 'conflict',
    })
    assert.equal((await page())?.plans.length, 0)
    await assert.rejects(singlePlan(), { code: 'conflict' })
    assert.equal((await ai.schedulePage(owner, b))?.schedule, null)
  })

  await suite.test('a run is one purchase and charges what was delivered, once', async () => {
    const start = await wallet()
    await due()
    const held = await wallet()
    assert.equal(held.balance, start.balance)
    assert.ok(held.reserved > 0 && held.reserved <= limit)
    // Two servers tick at the same time.
    const second = visibilityService(t.app, suppliers.config)
    await Promise.all([ai.runBatches(signal), second.runBatches(signal)])
    await Promise.all([ai.batchesIdle(), second.batchesIdle()])
    await finish()
    assert.deepEqual([...suppliers.calls].sort(), [
      'gemini',
      'gemini',
      'gemini',
      'openai',
      'openai',
      'openai',
    ])
    const run = (await page()).runs[0]!
    assert.equal(run.status, 'completed')
    assert.equal(run.source, 'schedule')
    assert.ok(run.costCents)
    assert.deepEqual(await wallet(), { balance: start.balance - run.costCents, reserved: 0 })
    await reconcileAutomationCompletions(worker)
    assert.equal((await page()).schedule?.monthSpentCents, run.costCents)
    const answers = await t.admin.query(
      "SELECT FROM data.document WHERE workspace_id=$1 AND kind='answer'",
      [a],
    )
    assert.equal(answers.rowCount, 6)
    // A viewer without the right to see costs gets the answers, not the amounts.
    const seen = (await ai.schedulePage(reader, a))?.runs[0]
    assert.equal(seen?.lines[0]?.delivered, 3)
  })

  await suite.test(
    'the confirmed total binds every run, a longer schedule is a new approval',
    async () => {
      const current = async () => {
        const { schedule } = await page()
        assert.ok(schedule?.scope.kind === 'visibility' && schedule.scope.agreed?.totalCents)
        return { ...schedule, agreed: schedule.scope.agreed, total: schedule.scope.agreed.totalCents }
      }
      const { id, scope: agreedScope, rhythm: before, agreed, total } = await current()
      const change = async (input: UpdateScheduleInput) =>
        plans.updateSchedule(await stamped(owner, a), a, id, input)
      await change({ name: 'KI-Antworten', rhythm: before, capPerRunCents: Cents.parse(limit) })
      assert.deepEqual((await current()).agreed, agreed)
      const longer = { ...before, endDate: isoDay(400) }
      for (const input of [
        { rhythm: longer },
        { capPerRunCents: Cents.parse(limit + 1) },
        { capPerMonthCents: Cents.parse(99_999) },
        { rhythm: { ...before, endDate: null }, scope: agreedScope },
      ])
        await assert.rejects(change(input), { code: 'invalid_request' })
      assert.deepEqual((await current()).agreed, agreed)
      await assert.rejects(
        t.admin.query(`UPDATE jobs.automation_schedule SET rhythm=rhythm-'endDate' WHERE id=$1`, [id]),
        { code: '23514' },
      )

      // One more run fits into the total. A person starts it between two dates and it counts.
      const spent = (await page()).runs[0]!.costCents!
      const { need } = visibilityRunCents(agreed.lines, 3)
      await t.admin.query(
        `UPDATE jobs.automation_schedule SET scope=jsonb_set(scope,'{agreed,totalCents}',to_jsonb($2::int)) WHERE id=$1`,
        [id, spent + need],
      )
      const planned = (await current()).nextRunAt
      const start = await wallet()
      const receipt = await plans.runNow(await stamped(owner, a), a, id)
      assert.equal(receipt.status, 'started')
      assert.equal((await wallet()).reserved, need)
      await finish()
      const extra = (await page()).runs[0]!
      assert.equal(extra.status, 'completed')
      assert.ok(extra.costCents && extra.costCents <= need)
      const left = { balance: start.balance - extra.costCents, reserved: 0 }
      assert.deepEqual(await wallet(), left)
      assert.equal((await current()).nextRunAt, planned)
      await reconcileAutomationCompletions(worker)

      // Less is left than one run needs. The next date starts nothing and reserves nothing.
      const runs = (await page()).runs.length
      suppliers.calls.length = 0
      await due()
      await finish()
      assert.equal(suppliers.calls.length, 0)
      assert.deepEqual(await wallet(), left)
      assert.equal((await page()).runs.length, runs)
      assert.equal((await page()).schedule?.lastResult?.reason, 'total_cap_exceeded')

      // Another approval counts from now on and covers the longer schedule.
      await change({ scope: agreedScope, rhythm: longer })
      const renewed = await current()
      assert.ok(renewed.agreed.agreedAt > agreed.agreedAt)
      assert.ok(renewed.total > total)
      assert.equal(renewed.rhythm.endDate, longer.endDate)
    },
  )

  await suite.test('a failed provider leaves a partial run that a person can complete', async () => {
    suppliers.calls.length = 0
    suppliers.reply.gemini = () => Promise.reject(new ProviderResponse(400))
    const start = await wallet()
    await due()
    await finish()
    const partial = await page()
    const run = partial.runs[0]!
    assert.equal(run.status, 'partial')
    assert.equal(run.lines.find((l) => l.provider === 'gemini')?.missing, 3)
    assert.equal(run.lines.find((l) => l.provider === 'gemini')?.costMicros, 0)
    assert.deepEqual(await wallet(), { balance: start.balance - run.costCents!, reserved: 0 })
    assert.equal(partial.missing.length, 3)
    await reconcileAutomationCompletions(worker)

    suppliers.reply.gemini = gemini
    suppliers.calls.length = 0
    await t.admin.query('UPDATE jobs.supplier_lane SET paused_until=NULL,strikes=0')
    const target = {
      action: 'run-batch' as const,
      prompts: partial.missing.map(({ prompt, version }) => ({ prompt, version })),
      providers: ['gemini' as const],
    }
    const quote = (await ai.change(owner, a, { action: 'quote', target }, signal))?.quote
    assert.ok(quote)
    const confirm = {
      ...target,
      approval: quote.approval,
      profiles: quote.lines.map((line) => line.profile),
      maximumCents: quote.totalMaximumCents,
      priceVersion: quote.priceVersion,
      confirmed: true as const,
      request: quote.approval.request,
    }
    await ai.change(owner, a, confirm, signal)
    // The same click arrives twice.
    await ai.change(owner, a, confirm, signal)
    await finish()
    assert.deepEqual(suppliers.calls, ['gemini', 'gemini', 'gemini'])
    const after = await page()
    assert.equal(after.runs[0]?.source, 'manual')
    assert.equal(after.runs[0]?.status, 'completed')
    assert.equal(after.missing.length, 0)
    // The earlier run still names what it lacks, for this website and its readers only.
    const earlier = await readVisibilityRun(t.app, reader, a, run.id)
    assert.deepEqual(earlier.run, {
      ...run,
      maximumCents: null,
      costCents: null,
      restCents: null,
      lines: earlier.run.lines,
    })
    assert.deepEqual(
      earlier.missing.map(({ provider, prompt, version }) => ({ provider, prompt, version })),
      partial.missing,
    )
    assert.ok(earlier.missing.every((row) => row.text && row.reason === 'request'))
    await assert.rejects(readVisibilityRun(t.app, owner, b, run.id), { code: 'not_found' })
    await assert.rejects(readVisibilityRun(t.app, other, a, run.id))
  })

  await suite.test('an answer without a receipt stays reserved for a day at most', async () => {
    suppliers.reply.openai = () => Promise.reject(new Error('simulated dropped response'))
    const start = await wallet()
    await due()
    await finish()
    const run = (await page()).runs[0]!
    assert.equal(run.status, 'partial')
    assert.ok(run.lines.find((l) => l.provider === 'openai')!.unresolved > 0)
    assert.ok(run.restCents)
    assert.deepEqual(await wallet(), {
      balance: start.balance - run.costCents!,
      reserved: run.restCents,
    })
    await t.admin.query('UPDATE jobs.visibility_batch SET rest_until=1 WHERE id=$1', [run.id])
    await ai.runBatches(signal)
    await ai.batchesIdle()
    assert.deepEqual(await wallet(), { balance: start.balance - run.costCents!, reserved: 0 })
    assert.equal((await page()).runs[0]?.restCents, null)
    await reconcileAutomationCompletions(worker)
    suppliers.reply.openai = chatGpt
    await t.admin.query('UPDATE jobs.supplier_lane SET paused_until=NULL,strikes=0')
    await t.admin.query('UPDATE data.visibility_run SET started_at=1 WHERE failure=$1', ['unresolved'])
  })

  await suite.test('new questions join only within the confirmed limit', async () => {
    const { schedule } = await page()
    assert.ok(schedule && schedule.scope.kind === 'visibility')
    const within = questionsWithin(schedule.scope.agreed!.lines, limit)
    assert.ok(within >= 3)
    for (let n = 3; n < within + 2; n++) await ask(`Neue Frage ${n} über Hochbeete?`)
    suppliers.calls.length = 0
    await due()
    await finish()
    const run = (await page()).runs[0]!
    // The two questions beyond the limit are named, but neither asked nor charged.
    for (const line of run.lines)
      assert.partialDeepStrictEqual(line, {
        asked: within + 2,
        delivered: within,
        missing: 2,
        reason: 'limit',
      })
    assert.equal(suppliers.calls.length, within * 2)
    assert.ok(run.costCents !== null && run.costCents <= limit)
    await reconcileAutomationCompletions(worker)

    // The price version of the balance changed since the approval. Nothing is bought.
    const paid = suppliers.calls.length
    await t.admin.query(
      'UPDATE billing.wallet SET price_version=price_version+1 WHERE organization_id=$1',
      [org],
    )
    await due()
    await finish()
    assert.equal(suppliers.calls.length, paid)
    assert.equal((await page()).schedule?.lastResult?.reason, 'price_changed')
  })

  await suite.test('the order list shows a run once, other organizations see nothing', async () => {
    const { view } = await dashboard(t.app, owner)
    const list = await ordersPage(t.app, owner, OrderQuery.parse({ view, kind: 'visibility' }))
    const runs = list.rows.filter((o) => o.kind === 'visibility' && o.detail.channel === 'visibilityRun')
    assert.equal(runs.length, (await page()).runs.length)
    assert.equal(list.rows.length, runs.length)
    // A scheduled run names its schedule, so its runs can be listed.
    const plans = list.rows.flatMap(({ origin, detail }) =>
      origin === 'schedule' && 'lines' in detail ? [detail.scheduleId] : [],
    )
    assert.deepEqual([...new Set(plans)], [(await page()).schedule?.id])
    await assert.rejects(ai.schedulePage(owner, c))
  })

  await suite.test(
    'the spending report counts a run as one job and explains the whole month',
    async () => {
      const zone = 'Europe/Berlin'
      const { spending, list } = await t.app.read(owner, async (tx) => {
        const spending = await readSpending(tx, org, { zone })
        const request = { zone, asOf: spending.asOf, sort: 'time', descending: true, page: 1, size: 500 }
        return {
          spending,
          list: await readSpendingJobs(
            tx,
            org,
            SpendingJobsRequest.parse({ ...request, tool: 'visibility' }),
          ),
        }
      })
      const { runs } = await page()
      assert.deepEqual(
        new Map(list.rows.map((row) => [row.operationId as string, row.cents])),
        new Map(runs.filter((run) => run.costCents).map((run) => [run.id, run.costCents])),
      )
      // Without every booking the course of the month would be left out.
      assert.ok(spending.month?.days.length)
      assert.equal(spending.month.days.at(-1)?.cents, spending.month.consumedCents)
      assert.ok(spending.month.consumedCents > 0)
    },
  )

  await suite.test('two runs are compared for the limits', async () => {
    await countAnswers(t.app, signal)
    const { rows } = await t.admin.query<{ id: AutomationRunId; batch: string }>(
      `SELECT r.id,b.id AS batch FROM jobs.automation_run r JOIN jobs.visibility_batch b ON b.automation_run_id=r.id
       WHERE r.status='completed' AND EXISTS(SELECT FROM data.visibility_answer a WHERE a.run=b.id)
       ORDER BY r.slot_at DESC LIMIT 2`,
    )
    const [now, before] = rows
    assert.ok(now && before)
    const facts = () => worker.process((tx) => measurementAlerts.visibility(tx, now.id))
    const stored = await facts()
    assert.ok(stored)
    assert.equal(stored.waiting, 0)
    const both = stored.pairs.filter((pair) => pair.answers && pair.answers_before)
    assert.ok(both.length)
    const set = (batch: string, mentioned: boolean) =>
      t.admin.query('UPDATE data.visibility_answer SET mentioned=$2 WHERE run=$1', [batch, mentioned])
    await set(before.batch, true)
    await set(now.batch, false)
    // Only what both runs asked counts.
    const drop = await facts()
    assert.ok(drop)
    assert.ok(drop.pairs.every((pair) => pair.mentioned === 0))
    const same = { ...drop, pairs: drop.pairs.filter((pair) => pair.answers && pair.answers_before) }
    assert.partialDeepStrictEqual(measurementMeasures.mentions_drop(same, 100), { before: 100, now: 0 })
    await t.admin.query(
      'UPDATE data.visibility_answer SET mentioned=NULL,cited=NULL,counted_at=NULL,rule=0 WHERE run=$1',
      [now.batch],
    )
    const open = await facts()
    assert.ok(open?.waiting)
    assert.equal(measurementMeasures.mentions_drop(open, 1), null)
  })

  await suite.test('the invoice check finds every booking of a run', async () => {
    const period = { organization: org, workspace: a, fromMs: Date.now() - 86_400_000 }
    const evidence = await invoiceEvidence(t.admin, {
      action: 'check-invoice',
      email: 'owner@demo.example',
      ...period,
      untilMs: Date.now() + 1000,
    })
    const report = compareInvoice(
      Invoice.parse({
        ...period,
        untilMs: Date.now() + 1000,
        currency: 'USD',
        totalUsd: '0',
        items: [],
      }),
      evidence,
    )
    const bookings = report.orders.filter((o) => o.source === 'visibilityRun')
    // One of the runs held an amount for a day after it had ended.
    assert.equal(bookings.length, (await page()).runs.length + 1)
    const refs = new Set(bookings.map((o) => o.ref))
    assert.deepEqual(
      report.findings.filter((f) => f.order && refs.has(f.order)),
      [],
    )
    const spent = await t.admin.query<{ cents: number }>(
      "SELECT sum(cents)::int AS cents FROM billing.ledger_event WHERE organization_id=$1 AND kind='capture'",
      [org],
    )
    assert.equal(
      bookings.reduce((sum, o) => sum + o.walletCapturedCents, 0),
      spent.rows[0]!.cents,
    )
  })

  await suite.test('a run on the own supplier account appears once with its dollars', async () => {
    const end = Date.now() - 3_600_000
    const { ownRun } = history(t.admin, {
      organization: org,
      workspace: a,
      customer: t.fixture.customerA,
      epoch: t.epoch,
      actor: owner.subject,
    })
    const id = await past(t.admin, () => ownRun(end - 60_000, end))
    const request = SpendingJobsRequest.parse({
      zone: 'Europe/Berlin',
      asOf: Date.now(),
      sort: 'time',
      descending: true,
      page: 1,
      size: 500,
      tool: 'visibility',
    })
    const { rows } = await t.app.read(owner, (tx) => readSpendingJobs(tx, org, request))
    const dollars = rows.filter((row) => row.usd !== null)
    assert.equal(dollars.length, 1)
    assert.partialDeepStrictEqual(dollars[0], {
      operationId: id,
      workspaceId: a,
      result: 'partial',
      trigger: { by: 'schedule' },
      cents: null,
      usd: '0.006',
      undeliveredUsd: '0.002',
    })
  })
})
