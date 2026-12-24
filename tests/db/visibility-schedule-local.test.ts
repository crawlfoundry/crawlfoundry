// The free model of the installation in the shared schedule: one question, every day, no balance,
// no end date and no charge.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { automationService, storeDocument, visibilityService } from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { listScopes } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { visibilityModel } from '../visibility-model.ts'
import { distantTime } from '../visibility-suppliers.ts'

const signal = new AbortController().signal

await test('one question is measured every day by the free model without a balance', async () => {
  await using model = await visibilityModel()
  await using t = await setup()
  const { a, org, owner } = t.fixture
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  await t.admin.query('UPDATE billing.wallet SET balance=0 WHERE organization_id=$1', [org])
  const ai = visibilityService(t.app, model.providers.visibility)
  const plans = automationService(t.app, undefined, undefined, undefined, ai.scheduleTerms)
  const ask = (text: string) =>
    storeDocument(t.app, owner, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: text,
      body: { kind: 'prompt', text, brand: 'Foundry', market: 'DE', language: 'de', tracked: true },
    })
  const question = await ask('Welches Werkzeug vergleicht Seiten?')
  await ask('Welches Werkzeug misst Rankings?')
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)

  const schedule = await plans.createSchedule({ ...owner, expectedAccess: scope.stamp }, a, {
    toolKind: 'visibility',
    name: 'KI-Sichtbarkeit',
    scope: {
      kind: 'visibility',
      prompts: 'selected',
      promptIds: [question.id],
      providers: ['local'],
    },
    rhythm: {
      frequency: 'daily',
      timeOfDay: distantTime(),
      timezone: 'Europe/Berlin',
      startDate: new Date().toISOString().slice(0, 10),
      endDate: null,
    },
    capPerRunCents: Cents.parse(0),
    capPerMonthCents: Cents.parse(0),
  })
  assert.ok(schedule.scope.kind === 'visibility')
  assert.equal(schedule.scope.agreed?.totalCents, null)

  for (let run = 1; run <= 2; run++) {
    await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [
      schedule.id,
      Date.now() - 3_600_000,
    ])
    await runAutomationPlannerTick(worker)
    for (let n = 0; n < 40; n++) {
      await ai.runBatches(signal)
      await ai.batchesIdle()
      const open = await t.admin.query("SELECT FROM jobs.visibility_batch WHERE state='running'")
      if (!open.rowCount) break
    }
    const { runs } = await ai.schedulePage(owner, a)
    assert.equal(runs.length, run)
    assert.partialDeepStrictEqual(runs[0], { status: 'completed', costCents: 0, maximumCents: 0 })
    assert.partialDeepStrictEqual(runs[0]?.lines, [{ provider: 'local', asked: 1, delivered: 1 }])
    assert.equal(model.calls.length, run)
    // The worker closes the finished run in the same tick. An open one skips the next date.
    await reconcileAutomationCompletions(worker)
  }
  const { rows } = await t.admin.query(
    'SELECT balance::int,reserved::int FROM billing.wallet WHERE organization_id=$1',
    [org],
  )
  assert.deepEqual(rows, [{ balance: 0, reserved: 0 }])
})
