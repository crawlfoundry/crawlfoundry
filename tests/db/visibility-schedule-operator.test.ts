// The operator pays Claude and Perplexity through an own OpenRouter account. The reservation names the
// account that is charged, the answer names the maker. Both must settle together, exactly once.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { Cents } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { VisibilityAction, visibilityRunCents } from '@crawlfoundry/contracts/visibility'
import { automationService, storeDocument, visibilityService } from '@crawlfoundry/core'
import { installationMeter } from '@crawlfoundry/core/provider-settings'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { listScopes, providerSettings, visibilityRuns } from '@crawlfoundry/database'
import { compareInvoice, Invoice } from '../../packages/core/src/invoice.ts'
import { invoiceEvidence } from '../../packages/database/src/maintenance-invoice.ts'
import { setSetupModules, setup } from '../setup.ts'
import { distantTime } from '../visibility-suppliers.ts'

const signal = new AbortController().signal
const makers = ['anthropic', 'perplexity'] as const
type Maker = (typeof makers)[number]
const text = 'GartenHaus baut Hochbeete.'
// What OpenRouter reports per answer, and the same amount in whole cents at 1 EUR per USD.
const routed = {
  'anthropic/claude-haiku-5.5': { maker: 'anthropic', usd: '0.012', cents: 2 },
  'perplexity/sonar': { maker: 'perplexity', usd: '0.008', cents: 1 },
} as const
const Sent = z.object({ model: z.enum(['anthropic/claude-haiku-5.5', 'perplexity/sonar']) })

await test('operator answers from Claude and Perplexity settle once', async (suite) => {
  await using t = await setup()
  const { a, org, owner } = t.fixture
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())

  const items: { provider: 'openrouter'; externalId: string; amountUsd: string }[] = []
  const direct: Maker[] = []
  let beforeReply = () => Promise.resolve()
  const ai = visibilityService(t.app, {
    transports: {
      async openrouter(request: ProviderRequest) {
        const { model } = Sent.parse(JSON.parse(request.body ?? ''))
        const id = `gen-${randomUUID()}`
        items.push({ provider: 'openrouter', externalId: id, amountUsd: routed[model].usd })
        await beforeReply()
        return JSON.stringify({
          id,
          model,
          choices: [{ finish_reason: 'stop', message: { content: text } }],
          usage: {
            prompt_tokens: 900,
            completion_tokens: 60,
            is_byok: false,
            cost: Number(routed[model].usd),
          },
        })
      },
      anthropic() {
        direct.push('anthropic')
        return Promise.resolve(
          JSON.stringify({
            id: `msg_${randomUUID()}`,
            model: 'claude-sonnet-5-6',
            stop_reason: 'end_turn',
            content: [{ type: 'text', text }],
            usage: { input_tokens: 1000, output_tokens: 200 },
          }),
        )
      },
      perplexity() {
        direct.push('perplexity')
        return Promise.resolve(
          JSON.stringify({
            id: `resp_${randomUUID()}`,
            model: 'perplexity/hydra-1-flash',
            status: 'completed',
            output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
            usage: {
              input_tokens: 1000,
              output_tokens: 200,
              cost: { currency: 'USD', total_cost: 0.003 },
            },
          }),
        )
      },
    },
  })
  const plans = automationService(t.app, undefined, ai.schedulePrices, undefined, ai.scheduleTerms)
  // An own account as the operator stores it, with a monthly limit and its price binding.
  async function account(kind: Maker | 'openrouter') {
    const grantId = randomUUID()
    await t.admin.query(
      `INSERT INTO app.provider_setting(kind,settings,sealed,grant_id,version,updated_at)
       VALUES($1,'{"monthlyLimitCents":5000}','simulated',$2,1,1)`,
      [kind, grantId],
    )
    return {
      apiKey: 'simulated-key-for-test',
      eurPerUsd: '1',
      binding: providerSettings.priceBinding({ grantId, version: 1 }),
    }
  }
  const call = (input: unknown) => ai.change(owner, a, VisibilityAction.parse(input), signal)
  const doc = await storeDocument(t.app, owner, a, {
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
  const question = { prompt: doc.id, version: doc.version }
  async function single(provider: Maker) {
    const target = { action: 'run', ...question, provider }
    const quote = (await call({ action: 'quote', target }))?.quote
    assert.ok(quote?.affordable)
    await call({
      ...target,
      request: quote.approval.request,
      approval: quote.approval,
      maximumCents: 0,
      priceVersion: quote.priceVersion,
      profile: quote.lines[0]!.profile,
      confirmed: true,
    })
  }
  async function finish() {
    for (let n = 0; n < 40; n++) {
      await ai.runBatches(signal)
      await ai.batchesIdle()
      const open = await t.admin.query("SELECT FROM jobs.visibility_batch WHERE state='running'")
      if (!open.rowCount) return
    }
    assert.fail('the run did not end')
  }
  const stamped = async () => {
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    return { ...owner, expectedAccess: scope.stamp }
  }
  // What a person agrees to at the prices of the accounts that are configured now.
  async function terms() {
    const { offers } = await ai.schedulePage(owner, a)
    const chosen = offers.filter((offer) => makers.some((maker) => maker === offer.provider))
    const limit = visibilityRunCents(chosen, 1).advised
    return {
      name: 'KI-Sichtbarkeit',
      scope: { kind: 'visibility' as const, prompts: 'tracked' as const, providers: [...makers] },
      rhythm: {
        frequency: 'daily' as const,
        timeOfDay: distantTime(),
        timezone: 'Europe/Berlin',
        startDate: new Date().toISOString().slice(0, 10),
        endDate: new Date(Date.now() + 364 * 86_400_000).toISOString().slice(0, 10),
      },
      capPerRunCents: Cents.parse(limit),
      capPerMonthCents: Cents.parse(limit * 31),
    }
  }
  // The date is reached, the run starts by itself and the worker closes it.
  async function due() {
    await t.admin.query(
      "UPDATE jobs.automation_schedule SET next_run_at=(extract(epoch FROM clock_timestamp())*1000)::bigint-3600000 WHERE tool_kind='visibility'",
    )
    await runAutomationPlannerTick(worker)
    await finish()
    await reconcileAutomationCompletions(worker)
  }
  // Every reservation of an account that no earlier call has returned, with its stored answer.
  const seen = new Set<string>()
  async function booked() {
    const { rows } = await t.admin.query<{
      id: string
      provider: string | null
      account: string
      cents: number | null
      failure: string | null
      stored: boolean
    }>(
      `SELECT u.id,r.provider,u.kind AS account,u.cost_cents AS cents,r.failure,
         EXISTS(SELECT FROM data.document d WHERE d.id=r.id AND d.kind='answer') AS stored
       FROM app.provider_usage u LEFT JOIN data.visibility_run r ON r.id=u.id
       ORDER BY r.provider,u.kind,u.cost_cents`,
    )
    const fresh = rows.filter((row) => !seen.has(row.id))
    for (const row of fresh) seen.add(row.id)
    return fresh.map(({ provider, account, cents, failure, stored }) => ({
      provider,
      account,
      cents,
      failure,
      stored,
    }))
  }
  const answer = (provider: Maker, account: Maker | 'openrouter', cents: number) => ({
    provider,
    account,
    cents,
    failure: null,
    stored: true,
  })
  const viaRouter = [answer('anthropic', 'openrouter', 2), answer('perplexity', 'openrouter', 1)]
  const spent = async (kind: string) => {
    const { rows } = await t.admin.query<{ cents: number }>(
      'SELECT app.provider_spent($1,0)::int AS cents',
      [kind],
    )
    return rows[0]!.cents
  }

  const router = await account('openrouter')
  ai.configure({ openrouter: router }, installationMeter(t.app))
  const start = Date.now() - 1000

  await suite.test('a single question stores the answer and closes the OpenRouter account', async () => {
    for (const provider of makers) await single(provider)
    assert.deepEqual(await booked(), viaRouter)
    assert.equal(items.length, 2)
    assert.equal(await spent('openrouter'), 3)
  })

  await suite.test('an earlier single plan shows what its answers cost the operator', async () => {
    const plan = {
      action: 'schedule',
      ...question,
      provider: 'anthropic',
      previous: null,
      days: 7,
      runs: 4,
    }
    const quote = (await call({ action: 'quote', target: plan }))?.quote
    assert.ok(quote)
    await call({
      ...plan,
      profile: quote.lines[0]!.profile,
      maximumCents: 0,
      priceVersion: quote.priceVersion,
      approval: quote.approval,
      confirmed: true,
    })
    const model = 'anthropic/claude-haiku-5.5'
    const list = (worstInput: string, binding = router.binding) =>
      ai.configure(
        {
          openrouter: {
            ...router,
            binding,
            tariffs: {
              [model]: providerSettings.MeasurementTariff.parse({
                price: {
                  version: 1,
                  model,
                  release: model,
                  route: null,
                  steps: [],
                  inputUsdPer1M: '0.1',
                  outputUsdPer1M: '0.5',
                  cacheReadUsdPer1M: '0.01',
                  cacheWriteUsdPer1M: '0.125',
                },
                endpoint: 'anthropic',
                host: 'Anthropic',
                context: 1000000,
                worstInput,
                worstOutput: '2.5',
                searchUsd: '0.007',
                fetchedAt: Date.now(),
              }),
            },
          },
        },
        installationMeter(t.app),
      )
    await t.admin.query('UPDATE data.visibility_plan SET next_at=1 WHERE prompt=$1', [doc.id])
    list('0.51')
    await ai.runDue(signal)
    assert.equal((await ai.schedulePage(owner, a)).plans[0]?.reason, 'price_changed')
    list('0.4', { ...router.binding, grantId: randomUUID() })
    await ai.runDue(signal)
    assert.equal((await ai.schedulePage(owner, a)).plans[0]?.reason, 'price_changed')
    list('0.4')
    assert.equal((await ai.schedulePage(owner, a)).plans[0]?.reason, undefined)
    await ai.runDue(signal)
    assert.deepEqual(await booked(), viaRouter.slice(0, 1))
    const row = (await plans.listWorkspaceSchedules(owner, a)).items.find(
      (item) => item.source === 'legacy_visibility_plan',
    )
    assert.equal(row?.monthSpentCents, 2)
    ai.configure({ openrouter: router }, installationMeter(t.app))
  })

  await suite.test('a scheduled run stores both answers and counts them once', async () => {
    const page = await ai.schedulePage(owner, a)
    assert.equal(page.payer, 'operator')
    assert.deepEqual(
      page.offers
        .filter((offer) => offer.via === 'openrouter')
        .map((offer) => offer.provider)
        .sort(),
      [...makers],
    )
    await plans.createSchedule(await stamped(), a, { toolKind: 'visibility', ...(await terms()) })
    // A failed look at the prices holds back no due schedule.
    const look = 'EXECUTE ON FUNCTION jobs.stale_measurements(uuid,bigint)'
    await t.admin.query(`REVOKE ${look} FROM cf_worker`)
    await due()
    await t.admin.query(`GRANT ${look} TO cf_worker`)
    const run = (await ai.schedulePage(owner, a)).runs[0]
    assert.equal(run?.source, 'schedule')
    assert.equal(run.status, 'completed')
    // The run rounds 0.020 USD once. The account rounds every answer.
    assert.equal(run.costCents, 2)
    assert.deepEqual(await booked(), viaRouter)
  })

  await suite.test('a schedule cannot spend a higher price from its remaining budget', async () => {
    const sent = items.length
    ai.configure({ openrouter: { ...router, eurPerUsd: '1.01' } }, installationMeter(t.app))
    await due()
    assert.equal(items.length, sent)
    assert.deepEqual(await booked(), [])
    const run = (await ai.schedulePage(owner, a)).runs[0]
    assert.equal(run?.costCents, 0)
    assert.deepEqual(
      run?.lines.map((l) => l.reason),
      ['price_changed', 'price_changed'],
    )
    assert.equal((await ai.schedulePage(owner, a)).schedule?.state, 'paused')
    const { rows } = await t.admin.query<{ title: string; message: string }>(
      'SELECT title,message FROM app.automation_notification ORDER BY created_at DESC,id LIMIT 1',
    )
    assert.equal(rows[0]?.title, 'KI-Sichtbarkeit: Zeitplan pausiert')
    assert.match(rows[0].message, /^Die Preise haben sich geändert/)
    ai.configure({ openrouter: router }, installationMeter(t.app))
  })

  await suite.test('the explorer closes one reservation per maker', async () => {
    const params = {
      text: 'Welche Hochbeete halten lange?',
      brand: 'GartenHaus',
      market: 'DE',
      language: 'de',
      providers: [...makers],
    }
    const quote = (await call({ action: 'explorer-quote', ...params }))?.explorationQuote
    assert.ok(quote?.affordable)
    const result = (
      await call({
        action: 'explorer-run',
        ...params,
        request: quote.approval.request,
        approval: quote.approval,
        maximumCents: 0,
        priceVersion: quote.priceVersion,
        profiles: quote.lines.map((line) => line.profile),
        confirmed: true,
      })
    )?.exploration
    assert.equal(result?.state, 'completed')
    assert.deepEqual(
      (await booked()).map(({ account, cents }) => ({ account, cents })),
      [
        { account: 'openrouter', cents: 1 },
        { account: 'openrouter', cents: 2 },
      ],
    )
  })

  await suite.test('the invoice of OpenRouter matches every answer', async () => {
    const period = { organization: org, workspace: a, fromMs: start, untilMs: Date.now() + 1000 }
    const evidence = await invoiceEvidence(t.admin, {
      action: 'check-invoice',
      email: 'owner@demo.example',
      ...period,
    })
    const thousandths = items.reduce((sum, item) => sum + Math.round(Number(item.amountUsd) * 1000), 0)
    const report = compareInvoice(
      Invoice.parse({
        ...period,
        currency: 'USD',
        totalUsd: (thousandths / 1000).toFixed(3),
        items,
      }),
      evidence,
    )
    assert.equal(items.length, 7)
    assert.deepEqual(
      report.findings.filter((finding) => finding.issue !== 'wallet'),
      [],
    )
  })

  await suite.test('an answer after the recovery of its run still settles once', async () => {
    beforeReply = async () => {
      await t.admin.query('UPDATE data.visibility_run SET started_at=1 WHERE finished_at IS NULL')
      assert.equal(await t.app.entry(visibilityRuns.recover), 1)
    }
    for (const provider of makers) await single(provider)
    beforeReply = () => Promise.resolve()
    assert.deepEqual(await booked(), viaRouter)
    assert.equal(await spent('openrouter'), 14)
  })

  await suite.test('no other pair of account and maker settles', async () => {
    const pairs = [
      ['openrouter', 'openai'],
      ['openrouter', 'gemini'],
      ['openrouter', 'google_ai_overview'],
      ['anthropic', 'perplexity'],
      ['dataforseo', 'anthropic'],
      ['anthropic', 'openrouter'],
    ] as const
    for (const [kind, provider] of pairs) {
      const id = randomUUID()
      await t.admin.query(
        'INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at) VALUES($1,$2,5,1)',
        [id, kind],
      )
      const proof = { provider, requestId: id, payer: 'operator', costCents: 1, settlesWithResult: true }
      await assert.rejects(
        t.admin.query('SELECT data.settle_visibility_operator($1,$2,$3::jsonb,true)', [
          id,
          provider,
          JSON.stringify(proof),
        ]),
        { code: '23514' },
      )
      await t.admin.query('DELETE FROM app.provider_usage WHERE id=$1', [id])
    }
  })

  await suite.test('direct accounts of both makers settle as before', async () => {
    ai.configure({
      anthropic: { ...(await account('anthropic')), webSearch: false },
      perplexity: {
        ...(await account('perplexity')),
        model: 'perplexity/hydra-1-flash',
        webSearch: false,
      },
    })
    const viaMakers = [answer('anthropic', 'anthropic', 1), answer('perplexity', 'perplexity', 1)]
    for (const provider of makers) await single(provider)
    assert.deepEqual(await booked(), viaMakers)

    const target = { action: 'run-batch', prompts: [question], providers: [...makers] }
    const quote = (await call({ action: 'quote', target }))?.quote
    assert.ok(quote)
    await call({
      ...target,
      approval: quote.approval,
      profiles: quote.lines.map((line) => line.profile),
      maximumCents: quote.totalMaximumCents,
      priceVersion: quote.priceVersion,
      confirmed: true,
      request: quote.approval.request,
    })
    await finish()
    assert.deepEqual(await booked(), viaMakers)

    // The schedule spends without anyone watching. It continues on the direct accounts.
    const page = await ai.schedulePage(owner, a)
    assert.equal(page.payer, 'operator')
    assert.ok(page.schedule)
    assert.ok(page.offers.every((offer) => !offer.via))
    await plans.updateSchedule(await stamped(), a, page.schedule.id, {
      ...(await terms()),
      state: 'active',
    })
    await due()
    const run = (await ai.schedulePage(owner, a)).runs[0]
    assert.equal(run?.source, 'schedule')
    assert.equal(run.status, 'completed')
    // 0.004 and 0.003 USD, rounded up once for the run.
    assert.equal(run.costCents, 1)
    assert.deepEqual(await booked(), viaMakers)

    assert.deepEqual(
      direct.sort(),
      makers.flatMap((maker) => [maker, maker, maker]),
    )
    assert.equal(await spent('anthropic'), 3)
    assert.equal(await spent('perplexity'), 3)
    assert.equal(await spent('openrouter'), 14)
    assert.equal(items.length, 9)
  })

  await suite.test('applying setup to all sites stops the next paid questions', async () => {
    const runs = () => t.admin.query('SELECT id FROM jobs.visibility_batch ORDER BY id')
    const before = await runs()
    assert.ok(before.rows.length)
    await setSetupModules(t, owner, ['visibility'])
    await due()
    assert.deepEqual((await runs()).rows, before.rows)
    assert.equal(direct.length, 6)
  })
})
