// The Cloud can close the sale of one supplier at any time. A closed supplier is not offered, a purchase
// of it is refused before money is reserved, and a schedule measures the others until it opens again.
// Only a closing during a run keeps the money, for at most six hours.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { Cents } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { SpendingJobsRequest } from '@crawlfoundry/contracts/spending-report'
import { VisibilityAction, visibilityRunCents } from '@crawlfoundry/contracts/visibility'
import { automationService, storeDocument, visibilityService } from '@crawlfoundry/core'
import { installationMeter } from '@crawlfoundry/core/provider-settings'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { listScopes, readSpendingJobs } from '@crawlfoundry/database'
import { setPurchaseChannel } from '../../packages/database/src/purchase-channel.ts'
import { fingerprint } from '../cloud-metrics.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { installation } from '../connect-installation.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { distantTime } from '../visibility-suppliers.ts'
import { history, past } from './spending-fixture.ts'

const signal = new AbortController().signal
const refused = { code: 'conflict', details: { reason: 'sale_closed' } }
const wording = { brand: 'GartenHaus', market: 'DE', language: 'de' } as const
const Task = z.tuple([z.object({ tag: z.string() })])
const Model = z.object({ model: z.string() })

// A Cloud that sells Google answers and Claude, each from its own supplier. Both only exist in memory.
async function shop(resources: AsyncDisposableStack, funded = true) {
  const cloud = await agreedCloud(resources, funded)
  if (!funded) await cloud.gift(500)
  const { app, cash, owner, a, agree, sell } = cloud
  const calls = { dataforseo: 0, openrouter: 0 }
  let missing = false
  const grantId = randomUUID()
  await cash.query(
    `INSERT INTO app.provider_setting(kind,settings,sealed,grant_id,version,updated_at)
     VALUES('openrouter','{"monthlyLimitCents":5000}','simulated',$1,1,1)`,
    [grantId],
  )
  const ai = visibilityService(app, {
    dataforseo: { login: 'test@example.com', password: 'fake-password', eurPerUsd: '1' },
    transports: {
      google_ai_overview: (request: ProviderRequest) => {
        if (request.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
        calls.dataforseo++
        const [data] = Task.parse(JSON.parse(request.body ?? ''))
        const items = [{ type: 'ai_overview', text: 'GartenHaus bietet Hochbeete.' }]
        const task = {
          id: randomUUID(),
          status_code: 20000,
          data,
          cost: 0.004,
          result: [{ items }],
        }
        return Promise.resolve(JSON.stringify({ status_code: 20000, tasks: [task] }))
      },
      openrouter: (request: ProviderRequest) => {
        calls.openrouter++
        if (missing) return Promise.resolve('{}')
        const { model } = Model.parse(JSON.parse(request.body ?? ''))
        return Promise.resolve(
          JSON.stringify({
            id: `gen-${randomUUID()}`,
            model,
            choices: [{ finish_reason: 'stop', message: { content: 'GartenHaus baut Hochbeete.' } }],
            usage: { prompt_tokens: 900, completion_tokens: 60, is_byok: false, cost: 0.012 },
          }),
        )
      },
    },
  })
  ai.configure(
    {
      openrouter: {
        apiKey: 'simulated-key-for-test',
        eurPerUsd: '1',
        binding: { grantId, version: 1, priceVersion: 1, validUntil: null, tariffAt: 0 },
      },
    },
    installationMeter(app),
  )
  const claude = (open: boolean) =>
    setPurchaseChannel(cash, { channel: 'cloud', supplier: 'openrouter', open, by: 'operator' })
  await agree({ products: ['visibility'] })
  await agree({
    supplier: 'openrouter',
    accountHash: fingerprint('openrouter-account'),
    products: ['visibility'],
  })
  await sell(true)
  await claude(true)

  const call = (input: unknown) => ai.change(owner, a, VisibilityAction.parse(input), signal)
  const wallet = async () => {
    const state = await cloud.wallet()
    assert.ok(state)
    return state
  }
  const ask = (text: string) =>
    storeDocument(app, owner, a, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      maximumCents: 0,
      title: text,
      body: { kind: 'prompt', text, ...wording, tracked: true },
    })
  const tick = async (times: number) => {
    for (let n = 0; n < times; n++) {
      await ai.runBatches(signal)
      await ai.batchesIdle()
    }
  }
  const running = async () =>
    (await cash.query("SELECT FROM jobs.visibility_batch WHERE state='running'")).rowCount
  async function finish() {
    for (let n = 0; n < 40 && (await running()); n++) await tick(1)
    assert.equal(await running(), 0)
  }
  const reservations = async () =>
    (await cash.query("SELECT FROM billing.ledger_event WHERE kind='reserve'")).rowCount
  const offered = async () =>
    (await call({ action: 'explorer-status' }))?.offers.map((o) => o.provider).sort()
  // Nothing was reserved, charged or sent.
  async function untouched(action: () => Promise<unknown>) {
    const before = [await wallet(), await reservations(), { ...calls }]
    await action()
    assert.deepEqual([await wallet(), await reservations(), { ...calls }], before)
  }
  return {
    ...cloud,
    loseReply: () => {
      missing = true
    },
    ai,
    calls,
    claude,
    call,
    wallet,
    ask,
    tick,
    finish,
    reservations,
    offered,
    untouched,
  }
}
type Shop = Awaited<ReturnType<typeof shop>>
const everything = ['anthropic', 'google_ai_mode', 'google_ai_overview', 'openrouter', 'perplexity']

// The three ways to buy an answer by hand: the preview and the consent that follows from it.
async function purchase(s: Shop, form: 'run' | 'run-batch' | 'explorer-run', text: string) {
  if (form === 'explorer-run') {
    const order = { text, ...wording, providers: ['anthropic'] }
    const quote = (await s.call({ action: 'explorer-quote', ...order }))?.explorationQuote
    assert.ok(quote?.affordable)
    return {
      cents: quote.totalMaximumCents,
      consent: {
        action: form,
        ...order,
        request: quote.approval.request,
        approval: quote.approval,
        profiles: quote.lines.map((l) => l.profile),
        maximumCents: quote.totalMaximumCents,
        priceVersion: quote.priceVersion,
        confirmed: true,
      },
    }
  }
  const doc = await s.ask(text)
  const question = { prompt: doc.id, version: doc.version }
  const target =
    form === 'run'
      ? { action: form, ...question, provider: 'anthropic' }
      : { action: form, prompts: [question], providers: ['anthropic'] }
  const quote = (await s.call({ action: 'quote', target }))?.quote
  assert.ok(quote?.affordable)
  const profiles = quote.lines.map((l) => l.profile)
  return {
    cents: quote.totalMaximumCents,
    consent: {
      ...target,
      request: quote.approval.request,
      approval: quote.approval,
      ...(form === 'run' ? { profile: profiles[0] } : { profiles }),
      maximumCents: quote.totalMaximumCents,
      priceVersion: quote.priceVersion,
      confirmed: true,
    },
  }
}

await test('a closed supplier sells nothing by hand', { timeout: 240_000 }, async (suite) => {
  await using resources = new AsyncDisposableStack()
  const s = await shop(resources)
  const doc = await s.ask('Wer baut Hochbeete?')
  const batch = (...providers: string[]) => ({
    action: 'quote',
    target: { action: 'run-batch', prompts: [{ prompt: doc.id, version: doc.version }], providers },
  })
  const single = (provider: string) => ({
    action: 'quote',
    target: { action: 'run', prompt: doc.id, version: doc.version, provider },
  })
  const explorer = (...providers: string[]) => ({
    action: 'explorer-quote',
    text: 'Wer baut Hochbeete?',
    ...wording,
    providers,
  })

  await suite.test('one closed supplier is not offered, the other one still sells', async () => {
    assert.deepEqual(await s.offered(), everything)
    await s.claude(false)
    await s.untouched(async () => {
      assert.deepEqual(
        (await s.offered())?.filter((p) => !p.startsWith('google')),
        [],
      )
      const state = await s.call({ action: 'status', prompt: doc.id })
      assert.ok(state?.offers.every((o) => o.provider.startsWith('google')))
      for (const input of [
        batch('anthropic'),
        batch('google_ai_overview', 'anthropic'),
        single('anthropic'),
        explorer('google_ai_overview', 'anthropic'),
      ])
        await assert.rejects(s.call(input), refused)
      assert.ok((await s.call(batch('google_ai_overview')))?.quote?.affordable)
      assert.ok((await s.call(single('google_ai_overview')))?.quote?.affordable)
      assert.ok((await s.call(explorer('google_ai_overview')))?.explorationQuote?.affordable)
    })
  })

  await suite.test('with all suppliers closed nothing is offered', async () => {
    await s.sell(false)
    await s.untouched(async () => {
      assert.deepEqual(await s.offered(), [])
      for (const provider of ['google_ai_overview', 'anthropic'])
        for (const input of [batch(provider), single(provider), explorer(provider)])
          await assert.rejects(s.call(input), refused)
    })
    await s.sell(true)
    await s.claude(true)
    assert.deepEqual(await s.offered(), everything)
  })

  for (const form of ['run', 'run-batch', 'explorer-run'] as const)
    await suite.test(`${form}: a closing between preview and consent refuses the purchase`, async () => {
      const { consent, cents } = await purchase(s, form, `Welche Hochbeete halten lange, ${form}?`)
      assert.ok(cents > 0)
      await s.claude(false)
      await s.untouched(() => assert.rejects(s.call(consent), refused))

      // The same consent counts again as soon as the sale is open.
      await s.claude(true)
      const before = await s.wallet()
      const sold = await s.reservations()
      const asked = s.calls.openrouter
      assert.equal((await s.call(consent))?.issue, undefined)
      await s.finish()
      assert.equal(s.calls.openrouter, asked + 1)
      assert.equal(await s.reservations(), (sold ?? 0) + 1)
      const after = await s.wallet()
      assert.equal(after.reserved, 0)
      const cost = before.balance - after.balance
      assert.ok(cost > 0 && cost <= cents)
      const meter = await s.cash.query(
        "SELECT count(*)::int AS n,sum(cost_cents)::int AS cost FROM app.provider_usage WHERE kind='openrouter'",
      )
      assert.deepEqual(meter.rows, [{ n: asked + 1, cost: 2 * (asked + 1) }])

      // A purchase that is done is answered as before, also after a closing.
      await s.claude(false)
      await s.untouched(() => s.call(consent))
      await s.claude(true)
    })
})

await test('gift answers and explorations cannot spend the paid share of the account', async () => {
  await using resources = new AsyncDisposableStack()
  const s = await shop(resources, false)
  await s.cash.query(
    `UPDATE app.provider_setting SET settings='{"monthlyLimitCents":100}' WHERE kind='openrouter'`,
  )
  await s.cash.query(
    `WITH spent AS (INSERT INTO app.provider_usage(id,kind,maximum_cents,cost_cents,created_at,settled_at)
       VALUES(gen_random_uuid(),'openrouter',10,10,$1,$1) RETURNING id)
     INSERT INTO app.system_event(at,event,target) SELECT $1,'openrouter_trial',id FROM spent`,
    [Date.now()],
  )
  const before = await s.wallet()
  for (const form of ['run', 'explorer-run'] as const) {
    const next = await purchase(s, form, 'Gift order ' + form)
    await s.call(next.consent)
    assert.deepEqual(await s.wallet(), before)
    assert.equal(s.calls.openrouter, 0)
  }
})

await test('wallet answers keep the missing receipt and stop before a second send', async () => {
  await using resources = new AsyncDisposableStack()
  const s = await shop(resources)
  const first = await purchase(s, 'run', 'One missing receipt')
  s.loseReply()
  await s.call(first.consent)
  const usage = await s.cash.query<{ maximum_cents: number; cost_cents: number | null }>(
    "SELECT maximum_cents,cost_cents FROM app.provider_usage WHERE kind='openrouter'",
  )
  assert.equal(usage.rowCount, 1)
  const hold = usage.rows[0]!
  assert.ok(hold.maximum_cents > 0 && hold.maximum_cents <= first.cents)
  assert.equal(hold.cost_cents, null)
  await s.cash.query(
    "UPDATE app.provider_setting SET settings=jsonb_build_object('monthlyLimitCents',$1::int) WHERE kind='openrouter'",
    [hold.maximum_cents],
  )
  const before = await s.wallet()
  const next = await purchase(s, 'explorer-run', 'Another question')
  await s.call(next.consent)
  assert.deepEqual(await s.wallet(), before)
  assert.equal(s.calls.openrouter, 1)
  const refused = await s.cash.query(
    `SELECT results#>>'{0,refusal}' AS reason,charged_cents,
      app.provider_spent('openrouter',0)::int AS spent FROM data.visibility_exploration`,
  )
  assert.deepEqual(refused.rows, [
    { reason: 'provider_limit', charged_cents: 0, spent: hold.maximum_cents },
  ])
  assert.equal(
    (await s.cash.query("SELECT FROM app.system_event WHERE event='openrouter_limit'")).rowCount,
    1,
  )
})

await test(
  'a closed supplier pauses only its part of a schedule',
  { timeout: 240_000 },
  async (suite) => {
    await using resources = new AsyncDisposableStack()
    const s = await shop(resources)
    const { app, cash, owner, a, ai, worker } = s
    const plans = automationService(app, undefined, undefined, undefined, ai.scheduleTerms)
    const questions = [await s.ask('Wer baut Hochbeete?'), await s.ask('Was kostet ein Hochbeet?')]
    const [scope] = await app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const page = () => ai.schedulePage(owner, a)
    const offers = (await page()).offers.filter((o) =>
      ['google_ai_overview', 'anthropic'].includes(o.provider),
    )
    const { advised } = visibilityRunCents(offers, questions.length)
    const isoDay = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
    const saved = await plans.createSchedule({ ...owner, expectedAccess: scope.stamp }, a, {
      toolKind: 'visibility',
      name: 'KI-Sichtbarkeit',
      scope: {
        kind: 'visibility',
        prompts: 'selected',
        promptIds: questions.map((q) => q.id),
        providers: ['google_ai_overview', 'anthropic'],
      },
      rhythm: {
        frequency: 'daily',
        timeOfDay: distantTime(),
        timezone: 'Europe/Berlin',
        startDate: isoDay(0),
        endDate: isoDay(60),
      },
      capPerRunCents: Cents.parse(advised),
      capPerMonthCents: Cents.parse(9999),
    })
    assert.ok(saved.scope.kind === 'visibility' && saved.scope.agreed)
    const { agreed } = saved.scope
    const top = (provider: string) =>
      agreed.lines.find((l) => l.provider === provider)?.maximumMicros ?? 0
    async function due() {
      await cash.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [
        saved.id,
        Date.now() - 3_600_000,
      ])
      await runAutomationPlannerTick(worker)
    }
    const lastRun = async () => {
      const { rows } = await cash.query<{ status: string; reason: string | null; cost: number | null }>(
        `SELECT status,reason,cost_cents::int AS cost FROM jobs.automation_run
       WHERE schedule_id=$1 ORDER BY created_at DESC,id LIMIT 1`,
        [saved.id],
      )
      return rows[0]
    }
    // The schedule goes on with the terms of the one approval.
    async function unchanged() {
      const { schedule } = await page()
      assert.ok(schedule?.scope.kind === 'visibility')
      assert.deepEqual(schedule.scope.agreed, agreed)
      assert.equal(schedule.estimatedRunCents, saved.estimatedRunCents)
      assert.equal(schedule.state, 'active')
      assert.ok(schedule.nextRunAt && schedule.nextRunAt > Date.now())
    }
    const asks = async () =>
      (
        await cash.query<{ provider: string; state: string; reason: string | null; n: number }>(
          `SELECT provider,state,reason,count(*)::int AS n FROM jobs.visibility_ask
         WHERE run_id=(SELECT id FROM jobs.visibility_batch ORDER BY measured_at DESC,id LIMIT 1)
         GROUP BY provider,state,reason ORDER BY provider`,
        )
      ).rows

    await suite.test('the open supplier is measured and only its price is reserved', async () => {
      await s.claude(false)
      const before = await s.wallet()
      await due()
      // Known at once, before any question is sent.
      assert.deepEqual(await asks(), [
        { provider: 'anthropic', state: 'not_asked', reason: 'sale_closed', n: 2 },
        { provider: 'google_ai_overview', state: 'waiting', reason: null, n: 2 },
      ])
      const maximum = Math.min(advised, Math.ceil((top('google_ai_overview') * 2) / 10_000))
      assert.ok(maximum > 0)
      assert.deepEqual(await s.wallet(), { ...before, reserved: maximum })
      await s.finish()
      await reconcileAutomationCompletions(worker)
      const run = (await page()).runs[0]
      assert.ok(run?.costCents)
      assert.equal(run.status, 'partial')
      assert.partialDeepStrictEqual(run.lines, [
        { provider: 'anthropic', asked: 2, delivered: 0, missing: 2, reason: 'sale_closed' },
        { provider: 'google_ai_overview', asked: 2, delivered: 2, missing: 0, reason: null },
      ])
      assert.deepEqual(await s.wallet(), { balance: before.balance - run.costCents, reserved: 0 })
      assert.deepEqual(s.calls, { dataforseo: 2, openrouter: 0 })
      assert.equal((await lastRun())?.status, 'completed')
      await unchanged()
    })

    await suite.test('with all suppliers closed no run starts and the reason is named', async () => {
      await s.sell(false)
      await s.untouched(due)
      assert.partialDeepStrictEqual(await lastRun(), { status: 'failed', reason: 'sale_closed' })
      assert.equal((await page()).runs.length, 1)
      await unchanged()
    })

    await suite.test('after the opening everything is measured without a new approval', async () => {
      await s.sell(true)
      await s.claude(true)
      const before = await s.wallet()
      await due()
      assert.deepEqual(
        (await asks()).map((x) => [x.provider, x.state, x.n]),
        [
          ['anthropic', 'waiting', 2],
          ['google_ai_overview', 'waiting', 2],
        ],
      )
      const held = await s.wallet()
      assert.equal(held.balance, before.balance)
      assert.ok(held.reserved > 0 && held.reserved <= advised)
      await s.finish()
      await reconcileAutomationCompletions(worker)
      const run = (await page()).runs[0]
      assert.ok(run?.costCents)
      assert.equal(run.status, 'completed')
      assert.deepEqual(await s.wallet(), { balance: before.balance - run.costCents, reserved: 0 })
      assert.deepEqual(s.calls, { dataforseo: 4, openrouter: 2 })
      await unchanged()
    })

    // The counterpart for an own supplier account is in visibility-schedules.test.ts.
    await suite.test('the Cloud reports the cents of a run, never its dollars', async () => {
      const { runs } = await page()
      const { rows: known } = await cash.query<{ paid: boolean }>(
        "SELECT sum(actual_usd::numeric)>0 AS paid FROM data.visibility_run WHERE provider='google_ai_overview'",
      )
      assert.deepEqual(known, [{ paid: true }])
      const end = Date.now() - 3_600_000
      const { ownRun } = history(cash, {
        organization: s.org,
        workspace: a,
        customer: s.scope.customer,
        epoch: s.epoch,
        actor: owner.subject,
      })
      await past(cash, () => ownRun(end - 60_000, end))
      const request = SpendingJobsRequest.parse({
        zone: 'Europe/Berlin',
        asOf: Date.now(),
        sort: 'time',
        descending: true,
        page: 1,
        size: 500,
        tool: 'visibility',
      })
      const { rows } = await app.read(owner, (tx) => readSpendingJobs(tx, s.org, request))
      assert.equal(runs.length, 2)
      assert.equal(rows.length, 2)
      assert.deepEqual(
        new Map(rows.map((row) => [row.operationId as string, [row.cents, row.usd]])),
        new Map(runs.map((run) => [run.id, [run.costCents, null]])),
      )
    })
  },
)

await test('a closing during a run keeps the money for at most six hours', async () => {
  await using resources = new AsyncDisposableStack()
  const s = await shop(resources)
  const before = await s.wallet()
  const { consent, cents } = await purchase(s, 'run-batch', 'Wer baut Hochbeete?')
  await s.call(consent)
  await s.claude(false)
  const run = async () => {
    const { rows } = await s.cash.query<{
      id: string
      state: string
      cost: number | null
      held: number | null
      asks: string
    }>(
      `SELECT b.id,b.state,b.cost_cents AS cost,b.rest_cents AS held,
         (SELECT string_agg(a.state,',') FROM jobs.visibility_ask a WHERE a.run_id=b.id) AS asks
       FROM jobs.visibility_batch b`,
    )
    assert.equal(rows.length, 1)
    return rows[0]!
  }
  await s.tick(3)
  const open = await run()
  assert.equal(open.state, 'running')
  assert.equal(open.asks, 'waiting')
  assert.deepEqual(await s.wallet(), { ...before, reserved: cents })

  // The channel can open again within six hours. After that the run ends.
  await s.cash.query('UPDATE jobs.visibility_batch SET measured_at=measured_at-$1::bigint', [
    6 * 3_600_000 + 60_000,
  ])
  await s.tick(2)
  const ended = await run()
  assert.deepEqual([ended.state, ended.asks, ended.cost, ended.held], ['settled', 'not_asked', 0, null])
  assert.deepEqual(await s.wallet(), before)
  assert.equal(s.calls.openrouter, 0)
  assert.equal((await s.cash.query('SELECT FROM data.visibility_run')).rowCount, 0)
  const { rows: bookings } = await s.cash.query<{ kind: string; ref: string; cents: number }>(
    `SELECT e.kind,r.source_id AS ref,e.cents::int AS cents FROM billing.ledger_event r
     JOIN billing.ledger_event e ON e.id=r.id OR e.link=r.id
     WHERE r.kind='reserve' AND r.organization_id=$1 ORDER BY e.kind`,
    [s.org],
  )
  // One reservation, given back completely. Nothing is held under rest_id.
  assert.deepEqual(bookings, [
    { kind: 'reserve', ref: ended.id, cents },
    { kind: 'return', ref: ended.id, cents },
  ])
})

await test('an installation that pays its supplier itself has nothing to close', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, fixture } = await installation(resources, 'connect-local')
  const ai = visibilityService(db, { openrouter: { apiKey: 'simulated-key-for-test' } })
  const state = await ai.change(fixture.owner, fixture.a, { action: 'explorer-status' }, signal)
  assert.ok(state?.offers.some((o) => o.provider === 'anthropic'))
})
