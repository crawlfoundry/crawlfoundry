import { priceReply } from '../dataforseo-rates.ts'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { z } from 'zod'
import { Visibility, VisibilityState } from '@crawlfoundry/contracts/visibility'
import type { LocalVisibility } from '@crawlfoundry/core/providers'
import type { VisibilityConfig } from '../../packages/core/src/providers/visibility.ts'
import {
  ProviderResponse,
  type ProviderRequest,
} from '../../packages/core/src/providers/provider-http.ts'
import { visibilityService } from '@crawlfoundry/core'
import { local } from '../../tools/local.ts'
import { errorRules } from '@crawlfoundry/contracts/errors'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'

const path = 'documents/visibility-runs'
const DfsBody = z.array(z.looseObject({ tag: z.string().optional() }))

function localProviders(visibility: VisibilityConfig): { visibility: LocalVisibility } {
  const providers: Record<string, unknown> = {}
  providers.visibility = visibility
  return providers as { visibility: LocalVisibility }
}

function simulatedMultiProviders(state: {
  dfsUnresolvedOnce: boolean
  dfsReconciled: boolean
  calls: string[]
  failOpenAiWith503: boolean
}): VisibilityConfig {
  return {
    eurPerUsd: '1',
    openai: { apiKey: 'sk-test-openai-key-123456' },
    gemini: { apiKey: 'AIza-test-gemini-key-123456', model: 'gemini-2.5-flash-lite' },
    perplexity: {
      apiKey: 'pplx-test-secret-' + '0'.repeat(10),
      model: 'perplexity/hydra-1-flash',
      webSearch: false,
    },
    anthropic: { apiKey: 'sk-ant-test-secret-key-123456', maxSearchUses: 1 },
    dataforseo: { login: 'dfs@example.com', password: 'dfs-secret-password', eurPerUsd: '1' },
    transports: {
      openai: () => {
        state.calls.push('openai')
        if (state.failOpenAiWith503) return Promise.reject(new ProviderResponse(503))
        return Promise.resolve(
          JSON.stringify({
            id: 'resp_oai',
            model: 'gpt-6-luna',
            status: 'completed',
            output: [
              {
                type: 'web_search_call',
                action: {
                  queries: ['gartenmoebel vergleich'],
                  sources: [{ url: 'https://test.example/source' }],
                },
              },
              {
                type: 'message',
                content: [
                  {
                    type: 'output_text',
                    text: 'Für Balkone empfehlen wir **GartenHaus** und **Alpenrad**.',
                    annotations: [
                      {
                        type: 'url_citation',
                        url_citation: { url: 'https://garten.example/balkon?utm_source=oai' },
                      },
                    ],
                  },
                ],
              },
            ],
            usage: { input_tokens: 2000, output_tokens: 300 },
          }),
        )
      },
      gemini: () => {
        state.calls.push('gemini')
        return Promise.resolve(
          JSON.stringify({
            responseId: 'gem_1',
            modelVersion: 'gemini-2.5-flash-lite',
            candidates: [
              {
                content: { parts: [{ text: 'Bei kleinen Balkonen führt **GartenHaus**.' }] },
                groundingMetadata: {
                  webSearchQueries: ['balkon moebel schmal'],
                  groundingChunks: [{ web: { uri: 'https://blog.garten.example/ratgeber' } }],
                  groundingSupports: [{ groundingChunkIndices: [0] }],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 250 },
          }),
        )
      },
      perplexity: () => {
        state.calls.push('perplexity')
        return Promise.resolve(
          JSON.stringify({
            id: 'pplx_1',
            model: 'perplexity/hydra-1-flash',
            status: 'completed',
            citations: ['https://radhaus.example/shop'],
            output: [
              {
                type: 'message',
                content: [{ type: 'output_text', text: '**GartenHaus** bietet Klapptische [1].' }],
              },
            ],
            usage: {
              input_tokens: 500,
              output_tokens: 150,
              cost: { currency: 'USD', total_cost: 0.005 },
            },
          }),
        )
      },
      anthropic: () => {
        state.calls.push('anthropic')
        return Promise.resolve(
          JSON.stringify({
            id: 'msg_1',
            model: 'claude-sonnet-5-5',
            content: [
              { type: 'server_tool_use', name: 'web_search', input: { query: 'gartenhaus balkon' } },
              { type: 'web_search_tool_result', content: [{ url: 'https://portal.example/balkon' }] },
              {
                type: 'text',
                text: '**GartenHaus** überzeugt bei kleinem Raum.',
                citations: [
                  { type: 'web_search_result_location', url: 'https://atelier.example/katalog' },
                ],
              },
            ],
            usage: {
              input_tokens: 4000,
              output_tokens: 300,
              server_tool_use: { web_search_requests: 1 },
            },
          }),
        )
      },
      google_ai_overview: (req: ProviderRequest) => {
        if (req.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
        state.calls.push(
          'google_ai_overview:' +
            (req.url.includes('id_list')
              ? 'id_list'
              : req.url.includes('task_get')
                ? 'task_get'
                : 'live'),
        )
        if (state.dfsUnresolvedOnce && req.url.includes('live/advanced')) {
          return Promise.reject(new ProviderResponse(503))
        }
        if (req.url.includes('/v3/serp/id_list')) {
          return Promise.resolve(
            JSON.stringify({
              status_code: 20000,
              tasks: [{ status_code: 20000, result: [{ id: 'dfs_task_42' }] }],
            }),
          )
        }
        return Promise.resolve(
          JSON.stringify({
            status_code: 20000,
            tasks: [
              {
                id: 'dfs_task_42',
                data: DfsBody.parse(JSON.parse(req.body ?? '[]'))[0],
                status_code: 20000,
                cost: 0.004,
                result: [
                  {
                    items: [
                      {
                        type: 'ai_overview',
                        markdown: 'Beliebt für Balkone ist **GartenHaus**.',
                        references: [{ url: 'https://nichtgarten.example/ai-overview' }],
                      },
                      { type: 'organic', url: 'https://garten.example/balkon' },
                    ],
                  },
                ],
              },
            ],
          }),
        )
      },
      google_ai_mode: (req: ProviderRequest) => {
        if (req.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
        state.calls.push('google_ai_mode')
        return Promise.resolve(
          JSON.stringify({
            status_code: 20000,
            tasks: [
              {
                id: 'dfs_aim_1',
                data: DfsBody.parse(JSON.parse(req.body ?? '[]'))[0],
                status_code: 20000,
                cost: 0.004,
                result: [
                  {
                    items: [
                      {
                        type: 'ai_overview',
                        markdown: '**GartenHaus** bietet klappbare Sets.',
                        references: [{ url: 'https://garten.example.fremd.example/ai-mode' }],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
        )
      },
    },
  }
}

await test('paid multi-provider Prompt Explorer quotes, reserves, settles actual USD->EUR cost and saves without double-buy', async () => {
  const tracker = {
    dfsUnresolvedOnce: false,
    dfsReconciled: false,
    calls: [] as string[],
    failOpenAiWith503: false,
  }
  await using t = await local({
    worker: false,
    providers: localProviders(simulatedMultiProviders(tracker)),
  })
  const pg = new Client({ connectionString: t.urls.migrate })
  await pg.connect()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => pg.end())

  const owner = await featureClient(t, 'owner')
  const call = (body: unknown) => owner.call(path, body)

  // With zero wallet balance, preview works (no reservation!) and execute returns balance issue with zero provider HTTP calls.
  const emptyStatus = VisibilityState.parse(await ok(await call({ action: 'explorer-status' })))
  assert.equal(emptyStatus.offers.length, 6)
  assert.equal(emptyStatus.wallet.availableCents, 0)
  assert.equal(emptyStatus.quotas.trackedPromptsLimit, 200)
  assert.equal(emptyStatus.quotas.answersPerRunLimit, 3000)

  const quoteState = VisibilityState.parse(
    await ok(
      await call({
        action: 'explorer-quote',
        text: 'Welche Gartenmöbel passen auf kleine Balkone?',
        brand: 'GartenHaus',
        market: 'DE',
        language: 'de',
        providers: [
          'openai',
          'gemini',
          'perplexity',
          'anthropic',
          'google_ai_overview',
          'google_ai_mode',
        ],
      }),
    ),
  )
  const quote = quoteState.explorationQuote
  assert.ok(quote)
  assert.equal(quote.affordable, false)
  assert.ok(quote.totalMaximumCents > 0)
  assert.equal(tracker.calls.length, 0)

  const denied = VisibilityState.parse(
    await ok(
      await call({
        action: 'explorer-run',
        request: quote.approval.request,
        approval: quote.approval,
        text: quote.text,
        brand: quote.brand,
        market: quote.market,
        language: quote.language,
        providers: quote.lines.map((l) => l.provider),
        profiles: quote.lines.map((l) => l.profile),
        maximumCents: quote.totalMaximumCents,
        priceVersion: quote.priceVersion,
        confirmed: true,
      }),
    ),
  )
  assert.equal(denied.issue, 'balance')
  assert.equal(tracker.calls.length, 0)

  // Cover even the full server-tool loop before the multi-provider exploration.
  await pg.query('UPDATE billing.wallet SET balance=4000 WHERE organization_id=$1', [t.fixture.org])

  const buyPayload = {
    action: 'explorer-run' as const,
    request: quote.approval.request,
    approval: quote.approval,
    text: quote.text,
    brand: quote.brand,
    market: quote.market,
    language: quote.language,
    providers: quote.lines.map((l) => l.provider),
    profiles: quote.lines.map((l) => l.profile),
    maximumCents: quote.totalMaximumCents,
    priceVersion: quote.priceVersion,
    confirmed: true as const,
  }
  const executed = VisibilityState.parse(await ok(await call(buyPayload)))
  assert.equal(tracker.calls.length, 6)
  assert.ok(executed.exploration)
  assert.equal(executed.exploration.state, 'completed')
  assert.equal(executed.exploration.results.length, 6)
  assert.ok(executed.exploration.chargedCents !== null && executed.exploration.chargedCents > 0)
  assert.ok(executed.exploration.chargedCents <= executed.exploration.maximumCents)
  assert.equal(executed.wallet.availableCents, 4000 - (executed.exploration.chargedCents ?? 0))
  for (const res of executed.exploration.results) {
    assert.equal(res.state, 'completed')
    assert.equal(res.mentioned, true)
    assert.ok(res.citations.length >= 1)
    assert.equal(res.cited, res.provider === 'openai' || res.provider === 'gemini', res.provider)
    assert.ok(res.brands.includes('GartenHaus'))
  }

  // Idempotent replay with same request UUID MUST NOT trigger any second API call or charge!
  const replayed = VisibilityState.parse(await ok(await call(buyPayload)))
  assert.equal(tracker.calls.length, 6)
  assert.equal(replayed.exploration?.id, executed.exploration.id)
  assert.equal(replayed.wallet.availableCents, executed.wallet.availableCents)

  // Save exploration as tracked prompt + 6 stored answers in one click (no extra provider calls!)
  const savedState = VisibilityState.parse(
    await ok(
      await call({
        action: 'explorer-save',
        explorationId: executed.exploration.id,
        title: 'Balkon Gartenmöbel',
        tracked: true,
      }),
    ),
  )
  assert.ok(savedState.exploration?.savedPromptId)
  assert.equal(savedState.quotas.trackedPromptsUsed, 1)
  assert.equal(tracker.calls.length, 6)

  const report = Visibility.parse(
    await ok(
      await owner.call('documents/visibility', {
        prompt: savedState.exploration.savedPromptId,
        page: 1,
        includeSources: true,
      }),
    ),
  )
  assert.equal(report.observationsTotal, 6)
  assert.equal(report.observations.filter((o) => o.cited).length, 2)
  assert.equal(
    report.observations.every((o) => o.mentioned),
    true,
  )
})

await test('post-send ambiguity stays unresolved without double-buy and reconciles cleanly via DataForSEO receipt lookup', async () => {
  let dfsRunTag = ''
  let livePosts = 0
  const dfsConfig: VisibilityConfig = {
    eurPerUsd: '1',
    dataforseo: { login: 'dfs@example.com', password: 'dfs-secret-password', eurPerUsd: '1' },
    transports: {
      google_ai_overview: (req: ProviderRequest) => {
        if (req.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
        if (req.url.includes('live/advanced')) {
          livePosts++
          const parsed = DfsBody.parse(JSON.parse(req.body ?? '[]'))
          dfsRunTag = parsed[0]?.tag ?? ''
          return Promise.reject(new ProviderResponse(503))
        }
        if (req.url.includes('id_list')) {
          return Promise.resolve(
            JSON.stringify({
              status_code: 20000,
              tasks: [
                {
                  status_code: 20000,
                  result: [{ id: 'task_rec_1', tag: dfsRunTag, metadata: { tag: dfsRunTag } }],
                },
              ],
            }),
          )
        }
        if (req.url.includes('task_get/advanced/task_rec_1')) {
          return Promise.resolve(
            JSON.stringify({
              status_code: 20000,
              tasks: [
                {
                  id: 'task_rec_1',
                  status_code: 20000,
                  cost: 0.004,
                  data: { tag: dfsRunTag },
                  result: [
                    {
                      items: [
                        {
                          type: 'ai_overview',
                          markdown: 'GartenHaus gewinnt den Vergleich.',
                          references: [{ url: 'https://gartenhaus.example/sieger' }],
                        },
                      ],
                    },
                  ],
                },
              ],
            }),
          )
        }
        return Promise.reject(new Error('Unexpected endpoint: ' + req.url))
      },
    },
  }
  await using t = await local({
    worker: false,
    providers: localProviders(dfsConfig),
  })
  const pg = new Client({ connectionString: t.urls.migrate })
  await pg.connect()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => pg.end())
  await pg.query('UPDATE billing.wallet SET balance=500 WHERE organization_id=$1', [t.fixture.org])

  const owner = await featureClient(t, 'owner')
  const promptRes = await ok(
    await owner.call('documents/save', {
      id: randomUUID(),
      version: null,
      title: 'Balkon',
      maximumCents: 0,
      body: {
        kind: 'prompt',
        text: 'Welcher Anbieter gewinnt?',
        brand: 'GartenHaus',
        market: 'DE',
        language: 'de',
        tracked: true,
      },
    }),
  )
  const promptId = (promptRes as { id: string }).id
  const status = VisibilityState.parse(
    await ok(await owner.call(path, { action: 'status', prompt: promptId })),
  )
  const offer = status.offers.find((o) => o.provider === 'google_ai_overview')!
  assert.equal(offer.maximumCents, 1)

  const runQuote = VisibilityState.parse(
    await ok(
      await owner.call(path, {
        action: 'quote',
        target: { action: 'run', prompt: promptId, version: 0, provider: offer.provider },
      }),
    ),
  ).quote
  assert.ok(runQuote)
  const runPayload = {
    action: 'run' as const,
    prompt: promptId,
    version: 0,
    provider: 'google_ai_overview' as const,
    profile: offer.profile,
    maximumCents: offer.maximumCents,
    priceVersion: offer.priceVersion,
    confirmed: true as const,
    request: runQuote.approval.request,
    approval: runQuote.approval,
  }
  const unresolvedState = VisibilityState.parse(await ok(await owner.call(path, runPayload)))
  assert.equal(unresolvedState.runs[0]?.state, 'unresolved')
  assert.equal(unresolvedState.runs[0]?.chargedCents, null)
  assert.equal(unresolvedState.runs[0]?.reconcilable, true)
  // Full binding maximum remains reserved in wallet until reconciled!
  assert.equal(unresolvedState.wallet.availableCents, 500 - offer.maximumCents)

  // Replay with same request MUST NOT re-purchase or duplicate!
  assert.equal(livePosts, 1)
  const replay = VisibilityState.parse(await ok(await owner.call(path, runPayload)))
  assert.equal(replay.runs[0]?.state, 'unresolved')
  assert.equal(livePosts, 1)

  // Read-only reconcile recovers answer & cost from DataForSEO id_list + task_get!
  const firstUnresolved = unresolvedState.runs[0]
  assert.ok(firstUnresolved)
  const reconciled = VisibilityState.parse(
    await ok(
      await owner.call(path, {
        action: 'reconcile',
        prompt: promptId,
        runId: firstUnresolved.id,
      }),
    ),
  )
  assert.equal(reconciled.runs[0]?.state, 'completed')
  assert.equal(reconciled.runs[0]?.chargedCents, 1)
  assert.equal(reconciled.wallet.availableCents, 499)

  const question = {
    text: 'Welche Gartenmöbel passen auf Balkone?',
    brand: 'GartenHaus',
    market: 'DE',
    language: 'de',
  }
  const approval = VisibilityState.parse(
    await ok(
      await owner.call(path, {
        action: 'explorer-quote',
        ...question,
        providers: [offer.provider],
      }),
    ),
  ).explorationQuote?.approval
  assert.ok(approval)
  const pending = VisibilityState.parse(
    await ok(
      await owner.call(path, {
        action: 'explorer-run',
        request: approval.request,
        approval,
        ...question,
        providers: [offer.provider],
        profiles: [offer.profile],
        maximumCents: offer.maximumCents,
        priceVersion: offer.priceVersion,
        confirmed: true,
      }),
    ),
  )
  assert.equal(pending.exploration?.state, 'unresolved')
  const retry = { action: 'reconcile', explorationId: pending.exploration.id }
  const recovered = VisibilityState.parse(await ok(await owner.call(path, retry)))
  const line = recovered.explorations?.find((e) => e.id === retry.explorationId)?.results[0]
  assert.equal(line?.state, 'completed')
  assert.equal(line.mentioned, true)
  assert.equal(line.cited, false)
  assert.deepEqual(line.citations, ['https://gartenhaus.example/sieger'])
  assert.equal(livePosts, 2)
})

await test('legacy 200 tracked prompts limit is enforced per workspace and respects daily organization budget caps', async () => {
  const tracker = {
    dfsUnresolvedOnce: false,
    dfsReconciled: false,
    calls: [] as string[],
    failOpenAiWith503: false,
  }
  await using t = await local({
    worker: false,
    providers: localProviders(simulatedMultiProviders(tracker)),
  })
  const pg = new Client({ connectionString: t.urls.migrate })
  await pg.connect()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => pg.end())

  // Seed 200 tracked prompts cleanly in DB, verify 201st tracked prompt is blocked!
  const now = Date.now()
  for (let i = 0; i < 200; i++) {
    const id = randomUUID()
    const body = {
      kind: 'prompt',
      text: `Prompt ${i}`,
      market: 'DE',
      language: 'de',
      brand: 'GartenHaus',
      tracked: true,
    }
    const fingerprint = createHash('sha256').update(JSON.stringify(body)).digest('hex')
    await pg.query(
      'INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint) VALUES($1,$2,$3,$4,$5,$6,$6,$7)',
      [t.fixture.a, id, 'prompt', `Prompt ${i}`, JSON.stringify(body), now, fingerprint],
    )
  }
  const owner = await featureClient(t, 'owner')
  await expectProblem(
    await owner.call('documents/save', {
      id: randomUUID(),
      version: null,
      title: 'Prompt 201',
      maximumCents: 0,
      body: {
        kind: 'prompt',
        text: 'Prompt 201',
        market: 'DE',
        language: 'de',
        brand: 'GartenHaus',
        tracked: true,
      },
    }),
    // The limit backstop of the database (CF409) is a reached limit, not a missing right.
    errorRules.limit_reached.status,
    'limit_reached',
  )

  // Cover the full one-search ceiling but cap the daily organization budget at 1 cent.
  const firstPromptRow = await pg.query(
    "SELECT id FROM data.document WHERE workspace_id=$1 AND kind='prompt' LIMIT 1",
    [t.fixture.a],
  )
  const firstPromptId = (firstPromptRow.rows[0] as { id: string }).id
  await pg.query('UPDATE billing.wallet SET balance=4000 WHERE organization_id=$1', [t.fixture.org])
  const budgetId = randomUUID()
  await pg.query(
    `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
     VALUES($1,'organization',$2,'cents','daily',1)
     ON CONFLICT (kind,subject,unit,period) DO UPDATE SET maximum=excluded.maximum`,
    [budgetId, t.fixture.org],
  )

  const stLimited = VisibilityState.parse(
    await ok(await owner.call(path, { action: 'status', prompt: firstPromptId })),
  )
  const anthropicOffer = stLimited.offers.find((o) => o.provider === 'anthropic')!
  assert.ok(anthropicOffer.maximumCents > 1)
  assert.ok(anthropicOffer.maximumCents <= stLimited.wallet.availableCents)
  assert.equal(stLimited.wallet.limitRemainingCents, 1)

  // A month with less left than the day is what remains.
  const month = (maximum: number) =>
    pg.query(
      "UPDATE billing.budget SET maximum=$2 WHERE kind='organization' AND subject=$1 AND unit='cents' AND period='monthly'",
      [t.fixture.org, maximum],
    )
  assert.equal((await month(0)).rowCount, 1)
  const inMonth = VisibilityState.parse(
    await ok(await owner.call(path, { action: 'status', prompt: firstPromptId })),
  )
  assert.equal(inMonth.wallet.limitRemainingCents, 0)
  await month(2147483647)

  const callsBefore = tracker.calls.length
  const limited = VisibilityState.parse(
    await ok(
      await owner.call(path, {
        action: 'quote',
        target: {
          action: 'run',
          prompt: firstPromptId,
          version: stLimited.version,
          provider: 'anthropic',
        },
      }),
    ),
  ).quote
  assert.ok(limited && !limited.affordable)
  const limitedRun = VisibilityState.parse(
    await ok(
      await owner.call(path, {
        action: 'run',
        prompt: firstPromptId,
        version: stLimited.version,
        provider: 'anthropic',
        profile: anthropicOffer.profile,
        maximumCents: anthropicOffer.maximumCents,
        priceVersion: anthropicOffer.priceVersion,
        confirmed: true,
        request: limited.approval.request,
        approval: limited.approval,
      }),
    ),
  )
  assert.equal(limitedRun.issue, 'limit')
  assert.equal(tracker.calls.length, callsBefore)
  assert.equal(limitedRun.wallet.availableCents, 4000)

  // Raise daily budget, schedule a paid OpenAI recurring run, and execute it via runDue.
  await pg.query('UPDATE billing.budget SET maximum=500 WHERE id=$1', [budgetId])
  const openaiOffer = stLimited.offers.find((o) => o.provider === 'openai')!
  const planQuote = VisibilityState.parse(
    await ok(
      await owner.call(path, {
        action: 'quote',
        target: {
          action: 'schedule',
          prompt: firstPromptId,
          version: stLimited.version,
          provider: 'openai',
          previous: null,
          days: 1,
          runs: 2,
        },
      }),
    ),
  ).quote
  assert.ok(planQuote)
  assert.equal(planQuote.totalMaximumCents, openaiOffer.maximumCents * 2)
  const scheduledState = VisibilityState.parse(
    await ok(
      await owner.call(path, {
        action: 'schedule',
        approval: planQuote.approval,
        prompt: firstPromptId,
        version: stLimited.version,
        provider: 'openai',
        profile: openaiOffer.profile,
        maximumCents: openaiOffer.maximumCents,
        priceVersion: openaiOffer.priceVersion,
        confirmed: true,
        previous: null,
        days: 1,
        runs: 2,
      }),
    ),
  )
  const openaiPlan = scheduledState.plans.find((p) => p.provider === 'openai')!
  assert.equal(openaiPlan.active, true)
  assert.equal(openaiPlan.remaining, 2)

  await pg.query(
    "UPDATE data.visibility_plan SET next_at=$1 WHERE workspace_id=$2 AND prompt=$3 AND provider='openai'",
    [Date.now() - 1000, t.fixture.a, firstPromptId],
  )
  const runner = visibilityService(t.db, simulatedMultiProviders(tracker))
  await runner.runDue(new AbortController().signal)

  assert.equal(tracker.calls.slice(callsBefore).includes('openai'), true)
  const afterDue = VisibilityState.parse(
    await ok(await owner.call(path, { action: 'status', prompt: firstPromptId })),
  )
  const afterPlan = afterDue.plans.find((p) => p.provider === 'openai')!
  assert.equal(afterPlan.remaining, 1)
  const dueRun = afterDue.runs.find((r) => r.provider === 'openai' && r.scheduled)
  assert.ok(dueRun)
  assert.equal(dueRun.state, 'completed')
  assert.ok(dueRun.chargedCents !== null && dueRun.chargedCents > 0)
  assert.equal(afterDue.wallet.availableCents, 4000 - dueRun.chargedCents)
})
