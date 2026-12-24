// Changing from single plans to the one schedule of a website: earlier answers stay, an
// answer on its way is finished and paid once, and the old plan never asks again. The edit
// level buys single runs, the schedule itself needs the manage level.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import type { CreateScheduleInput } from '@crawlfoundry/contracts/automation'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { automationService, storeDocument, visibilityService } from '@crawlfoundry/core'
import { runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { automation, listScopes, type Principal, type Scope, type Tx } from '@crawlfoundry/database'
import { workspaceCommand } from '../../packages/core/src/access.ts'
import { setup } from '../setup.ts'
import { chatGpt, distantTime, simulatedSuppliers } from '../visibility-suppliers.ts'

const signal = new AbortController().signal

await test('single plans become one schedule without a lost or doubled answer', async (suite) => {
  await using t = await setup()
  const { a, b, org, owner, editor } = t.fixture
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
  const answers = async () =>
    (
      await t.admin.query<{ id: string }>(
        "SELECT id::text FROM data.document WHERE workspace_id=$1 AND kind='answer' ORDER BY id",
        [a],
      )
    ).rows.map((row) => row.id)
  // What the answers of the single plan cost. An answer of a run holds no money of its own.
  const planCost = async () =>
    (
      await t.admin.query<{ cents: number }>(
        'SELECT coalesce(sum(charged_cents),0)::int AS cents FROM data.visibility_run WHERE workspace_id=$1',
        [a],
      )
    ).rows[0]!.cents
  const page = () => ai.schedulePage(owner, a)
  async function finish() {
    for (let n = 0; n < 40; n++) {
      await ai.runBatches(signal)
      await ai.batchesIdle()
      const open = await t.admin.query("SELECT FROM jobs.visibility_batch WHERE state='running'")
      if (!open.rowCount) return
    }
    assert.fail('the run did not end')
  }
  const ask = (site: WorkspaceId) =>
    storeDocument(t.app, owner, site, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: 'Hochbeete',
      body: {
        kind: 'prompt',
        text: 'Wer baut Hochbeete?',
        brand: 'GartenHaus',
        market: 'DE',
        language: 'de',
        tracked: true,
      },
    })
  const question = await ask(a)
  // Four answers of one question, one a week.
  async function singlePlan(site: WorkspaceId, { id, version }: typeof question) {
    const plan = {
      action: 'schedule',
      prompt: id,
      version,
      provider: 'openai',
      previous: null,
      days: 7,
      runs: 4,
    } as const
    const quote = (await ai.change(owner, site, { action: 'quote', target: plan }, signal))?.quote
    assert.ok(quote)
    await ai.change(
      owner,
      site,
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
  const input: CreateScheduleInput = {
    toolKind: 'visibility',
    name: 'KI-Sichtbarkeit',
    scope: { kind: 'visibility', prompts: 'tracked', providers: ['openai'] },
    rhythm: {
      frequency: 'daily',
      timeOfDay: distantTime(),
      timezone: 'Europe/Berlin',
      startDate: new Date().toISOString().slice(0, 10),
      endDate: new Date(Date.now() + 364 * 86_400_000).toISOString().slice(0, 10),
    },
    capPerRunCents: Cents.parse(100),
    capPerMonthCents: Cents.parse(3100),
  }
  const planDue = () =>
    t.admin.query(
      'UPDATE data.visibility_plan SET next_at=1 WHERE workspace_id=$1 AND prompt=$2 AND remaining>0',
      [a, question.id],
    )

  await suite.test('an answer on its way outlives the change and is paid once', async () => {
    const start = await wallet()
    await singlePlan(a, question)
    await planDue()
    await ai.runDue(signal)
    assert.equal(suppliers.calls.length, 1)
    const earlier = await answers()
    assert.equal(earlier.length, 1)

    // The second answer of the plan is still being written while the member agrees.
    const asked = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    suppliers.reply.openai = async (request) => {
      asked.resolve()
      await release.promise
      return chatGpt(request)
    }
    await planDue()
    const sending = ai.runDue(signal)
    try {
      await Promise.race([asked.promise, sending])
      assert.equal(suppliers.calls.length, 2)
      await plans.createSchedule(await stamped(owner, a), a, input)
      assert.equal((await page()).plans.length, 0)
      assert.deepEqual(await answers(), earlier)

      // The first run is due and waits for the open answer to the same question.
      await t.admin.query(
        "UPDATE jobs.automation_schedule SET next_run_at=(extract(epoch FROM clock_timestamp())*1000)::bigint-3600000 WHERE tool_kind='visibility'",
      )
      await runAutomationPlannerTick(worker)
      await ai.runBatches(signal)
      await ai.batchesIdle()
      assert.equal((await page()).runs[0]?.status, 'running')
      assert.equal(suppliers.calls.length, 2)
    } finally {
      release.resolve()
      await sending
    }
    suppliers.reply.openai = chatGpt
    assert.equal((await answers()).length, 2)

    await finish()
    const run = (await page()).runs[0]!
    assert.equal(run.status, 'completed')
    assert.ok(run.costCents)
    assert.equal(suppliers.calls.length, 3)
    const all = await answers()
    assert.equal(all.length, 3)
    assert.ok(earlier.every((id) => all.includes(id)))
    assert.deepEqual(await wallet(), {
      balance: start.balance - (await planCost()) - run.costCents,
      reserved: 0,
    })

    // The old plan had two answers left. It never asks for them.
    await planDue()
    await ai.runDue(signal)
    assert.equal(suppliers.calls.length, 3)
  })

  await suite.test('the edit level measures once, but changes no schedule', async () => {
    const member = await ai.schedulePage(editor, a)
    assert.equal(member.canBuy, true)
    assert.equal(member.canManage, false)
    assert.ok(member.schedule)
    const { id } = member.schedule
    const access = await stamped(editor, a)
    // The service refuses every change, whatever the page offered.
    for (const change of [
      () => plans.createSchedule(access, a, input),
      () => plans.updateSchedule(access, a, id, { name: 'Neu' }),
      () => plans.updateSchedule(access, a, id, { state: 'paused' }),
      () => plans.updateSchedule(access, a, id, input),
      () => plans.saveRules(access, a, id, []),
      () => plans.pauseSchedule(access, a, id),
      () => plans.resumeSchedule(access, a, id),
      () => plans.runNow(access, a, id),
      () => plans.deleteSchedule(access, a, id),
    ])
      await assert.rejects(change(), { code: 'forbidden' }, change.toString())
    for (const action of ['pause', 'resume', 'run_now', 'delete'] as const) {
      const refused = { affected: 0, started: [], failed: [{ id, reason: 'forbidden' }] }
      assert.deepEqual(await plans.bulkWorkspaceAction(access, a, { action, ids: [id] }), refused)
      assert.deepEqual(await plans.bulkOrganizationAction(editor, org, { action, ids: [id] }), refused)
    }
    // So does SQL, when the service did not ask.
    const [now, month] = [Date.now(), 31 * 86_400_000]
    type Queue = Parameters<typeof automation.claimAndAdmitSlot>[1]
    const writes: ((tx: Tx, s: Scope, queue: Queue) => Promise<unknown>)[] = [
      (tx, s) =>
        automation.createSchedule(tx, s, { ...input, state: 'paused' }, null, 1, [], now, now + month),
      (tx, s) =>
        automation.updateSchedule(tx, s, id, { name: 'Neu' }, now + month, null, now, now + month),
      (tx, s) => automation.setScheduleState(tx, s, id, 'paused', null, now, now + month),
      (tx, s) => automation.setScheduleState(tx, s, id, 'active', now + month, now, now + month),
      (tx, s) => automation.saveRules(tx, s, id, []),
      (tx, s) => automation.deleteSchedule(tx, s, id),
      (tx, _, queue) => automation.claimAndAdmitSlot(tx, queue, id, now),
    ]
    for (const write of writes)
      await assert.rejects(
        workspaceCommand(t.app, editor, a, write),
        { code: 'forbidden' },
        write.toString(),
      )
    assert.deepEqual((await page()).schedule, member.schedule)
    const target = {
      action: 'run-batch' as const,
      prompts: [{ prompt: question.id, version: question.version }],
      providers: ['openai' as const],
    }
    const quote = (await ai.change(editor, a, { action: 'quote', target }, signal))?.quote
    assert.ok(quote)
    await ai.change(
      editor,
      a,
      {
        ...target,
        approval: quote.approval,
        profiles: quote.lines.map((line) => line.profile),
        maximumCents: quote.totalMaximumCents,
        priceVersion: quote.priceVersion,
        confirmed: true,
        request: quote.approval.request,
      },
      signal,
    )
    await finish()
    const run = (await page()).runs[0]
    assert.equal(run?.source, 'manual')
    assert.equal(run?.status, 'completed')
    assert.equal(suppliers.calls.length, 4)
  })
  await suite.test('a plan moved to a later date ends as well and is not asked twice', async () => {
    const moved = await ask(b)
    await singlePlan(b, moved)
    // A date refused for lack of funds moves the plan on. It keeps all of its answers.
    const later = Date.now() + 7 * 86_400_000
    await t.admin.query(
      'UPDATE data.visibility_plan SET next_at=$3 WHERE workspace_id=$1 AND prompt=$2',
      [b, moved.id, later],
    )
    const before = await ai.schedulePage(owner, b)
    assert.partialDeepStrictEqual(before.plans, [{ prompt: moved.id, remaining: 4, nextAt: later }])
    const start = await wallet()
    const calls = suppliers.calls.length

    await plans.createSchedule(await stamped(owner, b), b, input)
    assert.deepEqual((await ai.schedulePage(owner, b)).plans, [])
    const { rows } = await t.admin.query(
      'SELECT remaining,next_at FROM data.visibility_plan WHERE workspace_id=$1',
      [b],
    )
    assert.deepEqual(rows, [{ remaining: 0, next_at: null }])

    await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE workspace_id=$1', [
      b,
      Date.now() - 3_600_000,
    ])
    await runAutomationPlannerTick(worker)
    await ai.runDue(signal)
    await finish()
    const { runs } = await ai.schedulePage(owner, b)
    assert.equal(runs.length, 1)
    assert.equal(runs[0]?.status, 'completed')
    assert.ok(runs[0].costCents)
    assert.equal(suppliers.calls.length, calls + 1)
    assert.deepEqual(await wallet(), { balance: start.balance - runs[0].costCents, reserved: 0 })
  })
})
