// The limit of a schedule comes from the estimate for one answer. Every question must fit into it when
// the supplier charges exactly that, also for a schedule approved earlier with the same estimate.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { Cents } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { visibilityRunCents } from '@crawlfoundry/contracts/visibility'
import { automationService, storeDocument, visibilityService } from '@crawlfoundry/core'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { listScopes } from '@crawlfoundry/database'
import { priceReply } from '../dataforseo-rates.ts'
import { setup } from '../setup.ts'
import { distantTime } from '../visibility-suppliers.ts'

const signal = new AbortController().signal
const Sent = z.tuple([z.object({ tag: z.string(), resolve_poisoned_results: z.boolean().optional() })])

await test('fifty questions to Google AI Overview fit into the suggested limit', async () => {
  await using t = await setup()
  await using cleanup = new AsyncDisposableStack()
  const { a, org, owner } = t.fixture
  const worker = await t.worker()
  cleanup.defer(() => worker.close())
  await t.admin.query('UPDATE billing.wallet SET balance=5000 WHERE organization_id=$1', [org])
  let purchases = 0
  const supplier = (request: ProviderRequest) => {
    if (request.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
    const [{ tag, resolve_poisoned_results }] = Sent.parse(JSON.parse(request.body ?? ''))
    purchases++
    const task = {
      id: randomUUID(),
      status_code: 20000,
      data: { tag, resolve_poisoned_results },
      // The supplier charges 0.002 more unless the option is switched off by name.
      cost: resolve_poisoned_results === false ? 0.004 : 0.006,
      result: [{ items: [{ type: 'ai_overview', text: 'GartenHaus bietet Hochbeete.' }] }],
    }
    return Promise.resolve(JSON.stringify({ status_code: 20000, tasks: [task] }))
  }
  const ai = visibilityService(t.app, {
    dataforseo: { login: 'test@example.com', password: 'simulation-only', eurPerUsd: '1' },
    transports: { google_ai_overview: supplier, google_ai_mode: supplier },
  })
  for (let n = 1; n <= 50; n++) {
    const text = `Welches Hochbeet ist Nummer ${'I'.repeat(n)}?`
    await storeDocument(t.app, owner, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: text,
      body: { kind: 'prompt', text, brand: 'GartenHaus', market: 'DE', language: 'de', tracked: true },
    })
  }
  const offers = (await ai.schedulePage(owner, a)).offers.filter(
    (offer) => offer.provider === 'google_ai_overview',
  )
  assert.equal(offers.length, 1)
  const cost = visibilityRunCents(offers, 50)
  const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const plans = automationService(t.app, undefined, undefined, undefined, ai.scheduleTerms)
  await plans.createSchedule({ ...owner, expectedAccess: scope.stamp }, a, {
    toolKind: 'visibility',
    name: 'KI-Sichtbarkeit',
    scope: { kind: 'visibility', prompts: 'tracked', providers: ['google_ai_overview'] },
    rhythm: {
      frequency: 'daily',
      timeOfDay: distantTime(),
      timezone: 'Europe/Berlin',
      startDate: day(0),
      endDate: day(60),
    },
    capPerRunCents: Cents.parse(cost.advised),
    capPerMonthCents: Cents.parse(9999),
  })
  await t.admin.query(
    "UPDATE jobs.automation_schedule SET next_run_at=$1 WHERE tool_kind='visibility'",
    [Date.now() - 3_600_000],
  )
  await runAutomationPlannerTick(worker)
  const running = async () =>
    (await t.admin.query("SELECT FROM jobs.visibility_batch WHERE state='running'")).rowCount
  assert.equal(await running(), 1)
  for (let n = 0; n < 40 && (await running()); n++) {
    await ai.runBatches(signal)
    await ai.batchesIdle()
  }
  assert.equal(await running(), 0)
  const run = (await ai.schedulePage(owner, a)).runs[0]
  assert.ok(run)
  assert.partialDeepStrictEqual(run.lines[0], { asked: 50, delivered: 50, missing: 0 })
  assert.equal(run.costCents, cost.estimated)
  assert.equal(purchases, 50)
})
