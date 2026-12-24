// Many websites with an AI schedule for the same hour. Measures how long the queue needs and checks
// that no supplier account gets more requests at the same time than allowed.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Cents } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { automationService, storeDocument, visibilityService } from '@crawlfoundry/core'
import { runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { listScopes } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { chatGpt, distantTime, gemini, simulatedSuppliers } from '../visibility-suppliers.ts'

const sites = 30
const questions = 10
const answerMs = 200

await test('simultaneous AI schedules share the supplier accounts', async (context) => {
  await using t = await setup()
  const { a, org, owner } = t.fixture
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  await t.admin.query('UPDATE billing.wallet SET balance=1000000 WHERE organization_id=$1', [org])
  const suppliers = simulatedSuppliers()
  const active = { openai: 0, gemini: 0 }
  const most = { openai: 0, gemini: 0 }
  for (const [provider, answer] of [
    ['openai', chatGpt],
    ['gemini', gemini],
  ] as const)
    suppliers.reply[provider] = async (request) => {
      most[provider] = Math.max(most[provider], ++active[provider])
      await sleep(answerMs)
      active[provider]--
      return answer(request)
    }
  const ai = visibilityService(t.app, suppliers.config)
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain)
     SELECT gen_random_uuid(),organization_id,customer_id,'load-'||n||'.example'
     FROM app.workspace,generate_series(1,$2::integer) n WHERE id=$1`,
    [a, sites],
  )
  for (let n = 1; n <= questions; n++)
    await storeDocument(t.app, owner, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: `Frage ${n}`,
      body: {
        kind: 'prompt',
        text: `Wer baut Hochbeet ${n}?`,
        brand: 'GartenHaus',
        market: 'DE',
        language: 'de',
        tracked: true,
      },
    })
  await t.admin.query(
    `INSERT INTO data.document SELECT (jsonb_populate_record(d,jsonb_build_object('workspace_id',w.id,'number',NULL))).*
     FROM data.document d,app.workspace w WHERE d.workspace_id=$1 AND d.kind='prompt' AND w.domain LIKE 'load-%'`,
    [a],
  )
  const plans = automationService(t.app, undefined, undefined, undefined, ai.scheduleTerms)
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
  const scopes = await t.app.read(owner, (tx) => listScopes(tx))
  const loaded = scopes.filter((scope) => scope.site !== a && scope.domain.startsWith('load-'))
  assert.equal(loaded.length, sites)
  for (const { site, stamp } of loaded)
    await plans.createSchedule({ ...owner, expectedAccess: stamp }, site, {
      toolKind: 'visibility',
      name: 'KI-Sichtbarkeit',
      scope: { kind: 'visibility', prompts: 'tracked', providers: ['openai', 'gemini'] },
      rhythm: {
        frequency: 'daily',
        timeOfDay: distantTime(),
        timezone: 'Europe/Berlin',
        startDate: day(0),
        endDate: day(364),
      },
      capPerRunCents: Cents.parse(1000),
      capPerMonthCents: Cents.parse(100000),
    })
  await t.admin.query(
    'UPDATE jobs.automation_schedule SET next_run_at=(extract(epoch FROM clock_timestamp())*1000)::bigint-3600000',
  )
  const planned = performance.now()
  while (await runAutomationPlannerTick(worker));
  const started = performance.now()
  const signal = new AbortController().signal
  for (;;) {
    await ai.runBatches(signal)
    await ai.batchesIdle()
    const { rows } = await t.admin.query<{ state: string; count: number }>(
      'SELECT state,count(*)::int FROM jobs.visibility_batch GROUP BY state',
    )
    if (!rows.some((row) => row.state === 'running') || performance.now() - started > 60_000) break
  }
  const seconds = (from: number, to: number) => ((to - from) / 1000).toFixed(1)
  context.diagnostic(
    `${sites} websites, ${suppliers.calls.length} answers: planned in ${seconds(planned, started)} s, answered in ${seconds(started, performance.now())} s, at the same time ${JSON.stringify(most)}`,
  )
  assert.equal(suppliers.calls.length, sites * questions * 2)
  assert.ok(most.openai <= 16 && most.gemini <= 12, JSON.stringify(most))
  const wallet = await t.admin.query<{ spent: number; reserved: number; cost: number }>(
    `SELECT 1000000-w.balance::int AS spent,w.reserved::int,
       (SELECT sum(cost_cents)::int FROM jobs.visibility_batch) AS cost
     FROM billing.wallet w WHERE organization_id=$1`,
    [org],
  )
  assert.equal(wallet.rows[0]?.reserved, 0)
  assert.equal(wallet.rows[0]?.spent, wallet.rows[0]?.cost)
})
