import { priceReply } from '../dataforseo-rates.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { Prompt } from '@crawlfoundry/contracts/documents'
import {
  createVisibilityRegistry,
  VISIBILITY_MODEL_DEFAULTS,
  type VisibilityConfig,
} from '../../packages/core/src/providers/visibility.ts'
import { reconcileDataForSeoVisibility } from '../../packages/core/src/providers/visibility-dataforseo.ts'
import { aiReceipt } from '../../packages/core/src/providers/receipt.ts'
import { readPerplexityOutput } from '../../packages/core/src/providers/visibility-perplexity.ts'
import type { ProviderRequest } from '../../packages/core/src/providers/provider-http.ts'
import { z } from 'zod'

const SentJson = z.looseObject({
  model: z.string().optional(),
  include: z.array(z.string()).optional(),
  tools: z
    .array(
      z.looseObject({
        type: z.string().optional(),
        user_location: z.looseObject({ country: z.string().optional() }).optional(),
      }),
    )
    .optional(),
})

const samplePrompt = Prompt.parse({
  kind: 'prompt',
  text: 'Welche Buchhaltungssoftware eignet sich fuer kleine Unternehmen?',
  market: 'DE',
  language: 'de',
  brand: 'Buchstern',
  tracked: true,
})

const scope = {
  site: WorkspaceId.parse(randomUUID()),
  org: OrganizationId.parse(randomUUID()),
  customer: randomUUID(),
}

await test('central provider defaults use current consumer models with web search and 1-line overrides', () => {
  assert.equal(VISIBILITY_MODEL_DEFAULTS.openai.defaultModel, 'gpt-6-luna')
  assert.equal(VISIBILITY_MODEL_DEFAULTS.gemini.defaultModel, 'gemini-2.5-flash-lite')
  assert.equal(VISIBILITY_MODEL_DEFAULTS.perplexity.defaultModel, 'perplexity/sonar')
  assert.equal(VISIBILITY_MODEL_DEFAULTS.anthropic.defaultModel, 'claude-sonnet-5-6')
  assert.equal(VISIBILITY_MODEL_DEFAULTS.google_ai_overview.defaultModel, 'google-ai-overview')
  assert.equal(VISIBILITY_MODEL_DEFAULTS.google_ai_mode.defaultModel, 'google-ai-mode')

  const secretKey = 'sk-test-secret-do-not-expose-123456'
  const registry = createVisibilityRegistry({
    eurPerUsd: '0.92',
    openai: { apiKey: secretKey, model: 'gpt-6.2-sol' },
    gemini: { apiKey: secretKey, model: 'gemini-2.5-flash-lite' },
    perplexity: { apiKey: secretKey, model: 'perplexity/hydra-1-flash', webSearch: false },
    anthropic: { apiKey: secretKey },
    dataforseo: { login: 'dfs-user@example.com', password: 'dfs-secret-password' },
    local: { local: true, maximumCents: 0, model: 'local-qa:1', port: 11434 },
  })
  const offers = registry.offersForScope(scope, 3)
  assert.equal(offers.length, 7)
  assert.equal(offers.find((o) => o.provider === 'openai')?.model, 'gpt-6.2-sol')
  for (const offer of offers) {
    if (offer.provider === 'local') {
      assert.equal(offer.paid, false)
      assert.equal(offer.maximumCents, 0)
      assert.equal(offer.webSearch, false)
    } else {
      assert.equal(offer.paid, true)
      assert.ok(offer.maximumCents > 0)
      assert.equal(offer.webSearch, offer.provider !== 'perplexity')
      assert.equal(offer.priceVersion, 3)
    }
  }
  const serialized = JSON.stringify(offers)
  assert.equal(serialized.includes(secretKey), false)
  assert.equal(serialized.includes('dfs-secret-password'), false)
  assert.equal(serialized.includes('dfs-user'), false)
})

await test('OpenAI Responses API adapter enables web_search, parses citations/sources/brands and computes USD cost', async () => {
  const seen: ProviderRequest[] = []
  const secret = 'sk-openai-secret-token-value-1234'
  const registry = createVisibilityRegistry({
    openai: { apiKey: secret },
    transports: {
      openai: (req) => {
        seen.push(req)
        return Promise.resolve(
          JSON.stringify({
            id: 'resp_1',
            model: 'gpt-6-luna',
            status: 'completed',
            output: [
              {
                type: 'web_search_call',
                action: {
                  type: 'search',
                  queries: ['buchhaltungssoftware kmu deutschland'],
                  sources: [
                    { url: 'https://buchstern.example/funktionen/?utm_source=chatgpt.com' },
                    { url: 'https://zahlhaus.example/unternehmen?gclid=abc' },
                  ],
                },
              },
              {
                type: 'message',
                content: [
                  {
                    type: 'output_text',
                    text: 'Für kleine Unternehmen empfehlen sich **Buchstern** und **BuchWiese** [1].',
                    annotations: [
                      {
                        type: 'url_citation',
                        url_citation: { url: 'https://buchstern.example/funktionen/?utm_source=openai' },
                      },
                    ],
                  },
                ],
              },
            ],
            usage: {
              input_tokens: 5000,
              output_tokens: 200,
              input_tokens_details: { cached_tokens: 1000 },
            },
          }),
        )
      },
    },
  })

  const reqId = randomUUID()
  const outcome = await registry.ask('openai', samplePrompt, reqId, () => Promise.resolve(true), scope)
  assert.equal(seen.length, 1)
  assert.equal(seen[0]?.url, 'https://api.openai.com/v1/responses')
  assert.equal(seen[0]?.headers?.['x-client-request-id'], reqId)
  const sentBody = SentJson.parse(JSON.parse(seen[0]?.body ?? '{}'))
  assert.equal(sentBody.model, 'gpt-6-luna')
  assert.equal(sentBody.store, false)
  assert.equal(sentBody.service_tier, 'default')
  assert.equal(sentBody.max_tool_calls, 1)
  assert.equal(sentBody.prompt_cache_options, undefined)
  assert.deepEqual(sentBody.include, ['web_search_call.action.sources'])
  assert.equal(sentBody.tools?.[0]?.type, 'web_search')
  assert.equal(sentBody.tools?.[0]?.user_location?.country, 'DE')

  assert.equal(outcome.kind, 'completed')
  assert.deepEqual(outcome.citations, ['https://buchstern.example/funktionen/'])
  assert.deepEqual(outcome.sources, ['https://zahlhaus.example/unternehmen'])
  assert.deepEqual(outcome.followUps, ['buchhaltungssoftware kmu deutschland'])
  assert.ok(outcome.brands.includes('Buchstern'))
  assert.ok(outcome.brands.includes('BuchWiese'))
  // 4000 uncached * 0.10/1M (0.0004) + 1000 cached * 0.01/1M (0.00001) + 200 * 0.50/1M (0.0001) + 1 search (0.01) = 0.01051
  assert.equal(outcome.actualUsd, '0.01051')
  assert.equal(JSON.stringify(outcome).includes(secret), false)
})

await test('Gemini adapter uses Google Search grounding, separates cited chunks and keeps API key in header', async () => {
  const seen: ProviderRequest[] = []
  const secret = 'AIza-test-gemini-secret-key-123456'
  const registry = createVisibilityRegistry({
    gemini: { apiKey: secret, model: 'gemini-2.5-flash-lite' },
    transports: {
      gemini: (req) => {
        seen.push(req)
        return Promise.resolve(
          JSON.stringify({
            responseId: 'gem_1',
            modelVersion: 'gemini-2.5-flash-lite',
            candidates: [
              {
                finishReason: 'STOP',
                content: {
                  parts: [{ text: 'Beliebt sind **Buchstern** und **ZahlBlatt** für den Einstieg.' }],
                },
                groundingMetadata: {
                  webSearchQueries: ['beste buchhaltungssoftware kmu'],
                  groundingChunks: [
                    {
                      web: {
                        uri: 'https://buchstern.example/preise/?utm_medium=cpc',
                        title: 'Buchstern',
                      },
                    },
                    { web: { uri: 'https://zahlblatt.example/funktionen', title: 'ZahlBlatt' } },
                  ],
                  groundingSupports: [{ groundingChunkIndices: [0] }],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 400 },
          }),
        )
      },
    },
  })

  const outcome = await registry.ask(
    'gemini',
    samplePrompt,
    randomUUID(),
    () => Promise.resolve(true),
    scope,
  )
  assert.equal(seen[0]?.url.includes(secret), false)
  assert.equal(seen[0]?.headers?.['x-goog-api-key'], secret)
  const body = SentJson.parse(JSON.parse(seen[0]?.body ?? '{}'))
  assert.deepEqual(body.tools, [{ google_search: {} }])
  assert.deepEqual(body.generationConfig, {
    maxOutputTokens: 2048,
    candidateCount: 1,
    thinkingConfig: { thinkingBudget: 0 },
  })

  assert.equal(outcome.kind, 'completed')
  assert.deepEqual(outcome.citations, ['https://buchstern.example/preise/'])
  assert.deepEqual(outcome.sources, ['https://zahlblatt.example/funktionen'])
  assert.deepEqual(outcome.followUps, ['beste buchhaltungssoftware kmu'])
  assert.ok(outcome.brands.includes('Buchstern'))
  assert.ok(outcome.brands.includes('ZahlBlatt'))
  assert.equal(outcome.actualUsd, '0.03526')
})

await test('Perplexity Agent API adapter posts a bounded text request and uses usage.cost.total_cost', async () => {
  const foreign = aiReceipt('perplexity', {
    id: 'answer_1',
    usage: { cost: { currency: 'EUR', total_cost: '0.00285' } },
  })
  assert.ok(foreign.hash)
  assert.equal(foreign.usd, null)
  const missingCurrency = aiReceipt('perplexity', {
    id: 'answer_1',
    usage: { cost: { total_cost: '0.00285' } },
  })
  assert.equal(missingCurrency.hash, foreign.hash)
  assert.equal(missingCurrency.usd, null)
  const seen: ProviderRequest[] = []
  const registry = createVisibilityRegistry({
    perplexity: {
      apiKey: 'pplx-test-secret-' + '0'.repeat(10),
      model: 'perplexity/hydra-1-flash',
      webSearch: false,
    },
    transports: {
      perplexity: (req) => {
        seen.push(req)
        return Promise.resolve(
          JSON.stringify({
            id: 'resp_pplx_1',
            model: 'perplexity/hydra-1-flash',
            status: 'completed',
            citations: ['https://buchstern.example/test/?ref=pplx'],
            output: [
              {
                type: 'message',
                content: [{ type: 'output_text', text: 'Buchstern überzeugt im Vergleich [1].' }],
              },
            ],
            usage: {
              input_tokens: 400,
              output_tokens: 100,
              cost: { currency: 'USD', total_cost: 0.00285 },
            },
          }),
        )
      },
    },
  })

  const outcome = await registry.ask(
    'perplexity',
    samplePrompt,
    randomUUID(),
    () => Promise.resolve(true),
    scope,
  )
  assert.equal(seen[0]?.url, 'https://api.perplexity.ai/v1/agent')
  const body = SentJson.parse(JSON.parse(seen[0]?.body ?? '{}'))
  assert.equal(body.model, 'perplexity/hydra-1-flash')
  assert.deepEqual(body.tools, [])
  assert.equal(body.tool_choice, 'none')
  assert.equal(body.max_steps, 1)
  assert.equal(body.service_tier, 'default')
  assert.deepEqual(body.multi_agent, { enabled: false })
  assert.equal(outcome.kind, 'completed')
  assert.deepEqual(outcome.citations, ['https://buchstern.example/test/'])
  assert.deepEqual(outcome.sources, [])
  assert.equal(outcome.actualUsd, '0.00285')
})

await test('Perplexity historical search_results keep citations separate from other results', () => {
  const parsed = readPerplexityOutput({
    output: [
      {
        type: 'search_results',
        results: [
          { id: '1', url: 'https://buchstern.example/test/?ref=pplx', title: 'Buchstern' },
          { id: '2', url: 'https://buchhaltung.example/guide', title: 'Guide' },
        ],
      },
      {
        type: 'message',
        content: [{ type: 'output_text', text: 'Buchstern überzeugt im Vergleich [1].' }],
      },
    ],
  })
  assert.deepEqual(parsed.citations, ['https://buchstern.example/test/'])
  assert.deepEqual(parsed.sources, ['https://buchhaltung.example/guide'])
})

await test('Anthropic Claude Messages adapter enables web_search tool, extracts citations and computes USD cost', async () => {
  const seen: ProviderRequest[] = []
  const registry = createVisibilityRegistry({
    anthropic: { apiKey: 'sk-ant-secret-key-1234567890' },
    transports: {
      anthropic: (req) => {
        seen.push(req)
        return Promise.resolve(
          JSON.stringify({
            id: 'msg_1',
            model: 'claude-sonnet-5-6',
            stop_reason: 'end_turn',
            content: [
              {
                type: 'server_tool_use',
                name: 'web_search',
                input: { query: 'buchstern buchhaltung kmu' },
              },
              {
                type: 'web_search_tool_result',
                content: [
                  { type: 'web_search_result', url: 'https://buchstern.example/kmu' },
                  {
                    type: 'web_search_result',
                    url: 'https://buchpost.example/buchhaltung?utm_campaign=x',
                  },
                ],
              },
              {
                type: 'text',
                text: 'Buchstern bietet passende Pakete.',
                citations: [
                  { type: 'web_search_result_location', url: 'https://buchstern.example/kmu' },
                ],
              },
            ],
            usage: {
              input_tokens: 10000,
              output_tokens: 500,
              server_tool_use: { web_search_requests: 1 },
            },
          }),
        )
      },
    },
  })

  const outcome = await registry.ask(
    'anthropic',
    samplePrompt,
    randomUUID(),
    () => Promise.resolve(true),
    scope,
  )
  assert.equal(seen[0]?.url, 'https://api.anthropic.com/v1/messages')
  assert.equal(seen[0]?.headers?.['anthropic-version'], '2023-06-01')
  const body = SentJson.parse(JSON.parse(seen[0]?.body ?? '{}'))
  assert.equal(body.model, 'claude-sonnet-5-6')
  assert.equal(body.tools?.[0]?.type, 'web_search_20250305')
  assert.equal(body.tools?.[0]?.max_uses, 3)
  assert.equal(body.service_tier, 'standard_only')
  assert.equal(body.max_tokens, 2048)
  assert.equal(outcome.kind, 'completed')
  assert.deepEqual(outcome.citations, ['https://buchstern.example/kmu'])
  assert.deepEqual(outcome.sources, ['https://buchpost.example/buchhaltung'])
  assert.deepEqual(outcome.followUps, ['buchstern buchhaltung kmu'])
  assert.equal(outcome.actualUsd, '0.035')
})

await test('an organic result cannot supply an AI answer, brand or charge receipt', async () => {
  const organic = { type: 'organic', title: 'Buchstern', url: 'https://buchstern.example/' }
  const ai = {
    type: 'ai_overview',
    references: null,
    items: [
      { type: 'ai_overview_element', title: null, text: 'Eine andere Lösung.', references: null },
      {
        components: [
          { references: null },
          {
            references: [
              { url: 'https://example.org/facts' },
              { url: 'https://google.com/goto?url=opaque', domain: 'www.b.example' },
              { url: 'https://www.google.com/url?q=opaque', domain: 'b.example' },
            ],
          },
        ],
      },
    ],
  }
  const related = { type: 'related_searches', items: ['Alternativen'] }
  let items: unknown[] = [organic, related]
  let cost: number | undefined = 0.004
  const send = (req: ProviderRequest) =>
    req.url.endsWith('/appendix/user_data')
      ? Promise.resolve(priceReply())
      : Promise.resolve(
          JSON.stringify({
            status_code: 20000,
            tasks: [
              {
                id: 'task',
                data: z.tuple([z.object({ tag: z.uuid() })]).parse(JSON.parse(req.body!))[0],
                status_code: 20000,
                cost,
                result: [{ items }],
              },
            ],
          }),
        )
  const registry = createVisibilityRegistry({
    transports: { google_ai_overview: send, google_ai_mode: send },
  })
  const charges: number[] = []
  registry.configure(
    { dataforseo: { login: 'dfs@example.com', password: 'test-password', eurPerUsd: '1' } },
    {
      reserve: () => Promise.resolve('ok'),
      settle: (_id, cents) => {
        charges.push(cents)
        return Promise.resolve(true)
      },
    },
  )
  const ask = (kind: 'google_ai_overview' | 'google_ai_mode') =>
    registry.ask(kind, samplePrompt, randomUUID(), () => Promise.resolve(true), scope)
  const paid = await ask('google_ai_overview')
  assert.equal(paid.kind, 'failed')
  assert.equal(paid.confirmedUnbilled, false)
  assert.equal(paid.receipt?.missing, 'ai_answer')
  assert.equal(paid.receipt?.costUsd, '0.004')
  assert.equal(paid.receipt?.taskId, 'task')
  assert.deepEqual(charges, [])
  cost = 0
  const free = await ask('google_ai_overview')
  assert.equal(free.kind, 'failed')
  assert.equal(free.confirmedUnbilled, true)
  assert.deepEqual(charges, [0])
  items = [organic, ai, related]
  cost = undefined
  const missing = await ask('google_ai_mode')
  assert.equal(missing.kind, 'failed')
  assert.equal(missing.confirmedUnbilled, false)
  assert.equal(missing.receipt?.missing, 'cost')
  assert.deepEqual(charges, [0])
  cost = 0.004
  for (const kind of ['google_ai_mode', 'google_ai_overview'] as const) {
    const result = await ask(kind)
    assert.equal(result.kind, 'completed')
    assert.equal(result.response, 'Eine andere Lösung.')
    assert.deepEqual(result.brands, [])
    assert.deepEqual(result.citations, ['https://example.org/facts', 'https://b.example'])
    assert.deepEqual(result.followUps, ['Alternativen'])
  }
  assert.deepEqual(charges, [0, 1, 1])
})

await test('an AI Mode answer that returns only our tag is read and billed', async () => {
  const registry = createVisibilityRegistry({
    transports: {
      google_ai_mode: (req) =>
        Promise.resolve(
          req.url.endsWith('/appendix/user_data')
            ? priceReply()
            : JSON.stringify({
                status_code: 20000,
                tasks: [
                  {
                    id: 'task',
                    data: z.tuple([z.object({ tag: z.uuid() })]).parse(JSON.parse(req.body!))[0],
                    status_code: 20000,
                    cost: 0.004,
                    result: [
                      {
                        items: [
                          {
                            type: 'ai_overview',
                            items: [{ type: 'ai_overview_element', text: 'Buchstern hilft.' }],
                          },
                        ],
                      },
                    ],
                  },
                ],
              }),
        ),
    },
  })
  registry.configure(
    { dataforseo: { login: 'dfs@example.com', password: 'test-password', eurPerUsd: '1' } },
    { reserve: () => Promise.resolve('ok'), settle: () => Promise.resolve(true) },
  )
  const answer = await registry.ask(
    'google_ai_mode',
    samplePrompt,
    randomUUID(),
    () => Promise.resolve(true),
    scope,
  )
  assert.equal(answer.kind, 'completed')
  assert.equal(answer.response, 'Buchstern hilft.')
  assert.equal(answer.actualUsd, '0.004')
})

await test('DataForSEO AI Overview / AI Mode unwraps redirects, binds workspace scope and reconciles via id_list', async () => {
  let listedCost = '0.0040'
  const dfsConfig: VisibilityConfig = {
    dataforseo: { login: 'dfs@example.com', password: 'dfs-secret-password', eurPerUsd: '0.92' },
    transports: {
      google_ai_overview: (req) => {
        if (req.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
        if (req.url.endsWith('/v3/serp/id_list')) {
          return Promise.resolve(
            JSON.stringify({
              status_code: 20000,
              tasks: [
                {
                  status_code: 20000,
                  result: [
                    {
                      id: 'task_99',
                      status: 20000,
                      cost: listedCost,
                      tag: 'req-recover',
                      metadata: { tag: 'req-recover' },
                    },
                  ],
                },
              ],
            }),
          )
        }
        if (req.url.includes('/task_get/advanced/task_99')) {
          return Promise.resolve(
            JSON.stringify({
              status_code: 20000,
              tasks: [
                {
                  id: 'task_99',
                  status_code: 20000,
                  cost: 0.004,
                  data: { tag: 'req-recover' },
                  result: [
                    {
                      items: [
                        {
                          type: 'ai_overview',
                          text: 'Buchstern ist für KMU geeignet.',
                          references: [
                            {
                              url: 'https://buchstern.example/goto?url=https%3A%2F%2Fbuchstern.example%2Fkmu%3Futm_source%3Dgoogle',
                            },
                          ],
                        },
                        { type: 'organic', url: 'https://vergleich.example/tool#top' },
                      ],
                    },
                  ],
                },
              ],
            }),
          )
        }
        return Promise.resolve(
          JSON.stringify({
            status_code: 20000,
            tasks: [
              {
                id: 'task_1',
                data: { tag: 'req-1' },
                status_code: 20000,
                cost: 0.004,
                result: [
                  {
                    items: [
                      {
                        type: 'ai_overview',
                        items: [
                          {
                            components: [
                              {
                                markdown: 'Für Einsteiger lohnt sich **Buchstern**.',
                                references: [
                                  { url: 'https://buchstern.example/features?utm_source=serp' },
                                ],
                              },
                            ],
                          },
                        ],
                      },
                      { type: 'organic', url: 'https://ratgeber.example/accounting' },
                      { type: 'people_also_ask', items: [{ title: 'Was kostet Buchstern monatlich?' }] },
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
  const registry = createVisibilityRegistry(dfsConfig)
  const outcome = await registry.ask(
    'google_ai_overview',
    samplePrompt,
    'req-1',
    () => Promise.resolve(true),
    scope,
  )
  assert.equal(outcome.kind, 'completed')
  assert.deepEqual(outcome.citations, ['https://buchstern.example/features'])
  assert.deepEqual(outcome.sources, ['https://ratgeber.example/accounting'])
  assert.deepEqual(outcome.followUps, ['Was kostet Buchstern monatlich?'])
  assert.equal(outcome.actualUsd, '0.004')

  const recovered = await reconcileDataForSeoVisibility(
    dfsConfig.dataforseo!,
    'google_ai_overview',
    samplePrompt,
    'req-recover',
    Date.now(),
    () => Promise.resolve(true),
    dfsConfig.transports?.google_ai_overview,
  )
  assert.ok(recovered && recovered !== 'pending' && recovered.kind === 'completed')
  assert.deepEqual(recovered.citations, ['https://buchstern.example/kmu'])
  assert.deepEqual(recovered.sources, ['https://vergleich.example/tool'])
  listedCost = '0.0039999999999999996'
  const detailed = await reconcileDataForSeoVisibility(
    dfsConfig.dataforseo!,
    'google_ai_overview',
    samplePrompt,
    'req-recover',
    Date.now(),
    () => Promise.resolve(true),
    dfsConfig.transports?.google_ai_overview,
  )
  assert.ok(detailed !== 'pending' && detailed.kind === 'completed')
  assert.equal(detailed.actualUsd, '0.004')
  listedCost = '0'
  assert.equal(
    await reconcileDataForSeoVisibility(
      dfsConfig.dataforseo!,
      'google_ai_overview',
      samplePrompt,
      'req-recover',
      Date.now(),
      () => Promise.resolve(true),
      dfsConfig.transports?.google_ai_overview,
    ),
    'pending',
  )
})

await test('an AI Overview is asked and accepted only without the paid check of the results', async () => {
  let echoed: Record<string, unknown> = {}
  let sent: Record<string, unknown> | undefined
  const tag = 'req-unchecked'
  const task = () => ({
    id: 'task_7',
    status_code: 20000,
    cost: 0.004,
    data: { tag, ...echoed },
    result: [
      {
        items: [
          {
            type: 'ai_overview',
            text: 'Buchstern ist für KMU geeignet.',
            references: [{ url: 'https://buchstern.example/kmu' }],
          },
        ],
      },
    ],
  })
  const config: VisibilityConfig = {
    dataforseo: { login: 'dfs@example.com', password: 'dfs-secret-password', eurPerUsd: '0.92' },
    transports: {
      google_ai_overview: (req) => {
        if (req.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
        if (req.url.endsWith('/v3/serp/id_list'))
          return Promise.resolve(
            JSON.stringify({
              status_code: 20000,
              tasks: [
                {
                  status_code: 20000,
                  result: [{ id: 'task_7', status: 20000, cost: '0.004', tag, metadata: { tag } }],
                },
              ],
            }),
          )
        if (req.method === 'POST')
          sent = z.tuple([z.looseObject({})]).parse(JSON.parse(req.body ?? '[]'))[0]
        return Promise.resolve(JSON.stringify({ status_code: 20000, tasks: [task()] }))
      },
    },
  }
  const ask = () =>
    createVisibilityRegistry(config).ask(
      'google_ai_overview',
      samplePrompt,
      tag,
      () => Promise.resolve(true),
      scope,
    )
  const again = (stored?: Record<string, unknown>) =>
    reconcileDataForSeoVisibility(
      config.dataforseo!,
      'google_ai_overview',
      samplePrompt,
      tag,
      Date.now(),
      () => Promise.resolve(true),
      config.transports?.google_ai_overview,
      stored,
    )

  // The reply does not name it: accepted, and the gap is noted.
  const silent = await ask()
  const options = { resolve_poisoned_results: false, resolve_goto_urls: true }
  assert.partialDeepStrictEqual(sent, options)
  assert.equal(silent.kind, 'completed')
  assert.deepEqual(silent.receipt.sent, options)
  assert.deepEqual(silent.receipt.unconfirmed, Object.keys(options))

  echoed = options
  const named = await ask()
  assert.equal(named.kind, 'completed')
  assert.equal('unconfirmed' in named.receipt, false)

  // Another value is no proof of this order. The purchase stays open instead of being repeated.
  for (echoed of [{ resolve_poisoned_results: true }, { resolve_goto_urls: false }]) {
    const other = await ask()
    assert.equal(other.kind, 'failed')
    assert.equal(other.confirmedUnbilled, false)
    assert.deepEqual(other.receipt?.sent, options)
    assert.equal(await again(other.receipt), 'pending')
  }
  // Orders from before the change named nothing, so nothing is compared.
  const old = await again({ provider: 'google_ai_overview' })
  assert.ok(old && old !== 'pending' && old.kind === 'completed')
  assert.equal('sent' in old.receipt, false)
})

await test('Pre-billing 401/403 HTTP errors are confirmedUnbilled whereas 500/network timeouts stay ambiguous', async () => {
  const { ProviderResponse } = await import('../../packages/core/src/providers/provider-http.ts')
  const registry = createVisibilityRegistry({
    openai: { apiKey: 'sk-openai-secret-value-1234' },
    anthropic: { apiKey: 'sk-ant-secret-value-12345' },
    transports: {
      openai: () => Promise.reject(new ProviderResponse(401)),
      anthropic: () => Promise.reject(new ProviderResponse(503)),
    },
  })
  const unbilled = await registry.ask(
    'openai',
    samplePrompt,
    randomUUID(),
    () => Promise.resolve(true),
    scope,
  )
  assert.equal(unbilled.kind, 'failed')
  assert.equal(unbilled.confirmedUnbilled, true)

  const ambiguous = await registry.ask(
    'anthropic',
    samplePrompt,
    randomUUID(),
    () => Promise.resolve(true),
    scope,
  )
  assert.equal(ambiguous.kind, 'failed')
  assert.equal(ambiguous.confirmedUnbilled, false)
})

await test('operator accounting is deferred until the answer commits, with no synthetic supplier tag or id', async () => {
  const requestId = randomUUID()
  const exact = { id: 'task_12', data: { tag: requestId } }
  let identity: unknown = exact
  let requests = 0
  let calls = 0
  let cost = '0.004'
  const registry = createVisibilityRegistry({
    transports: {
      google_ai_mode: (req) => {
        if (req.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
        requests++
        const task = {
          status_code: 20000,
          cost,
          result: [{ items: [{ type: 'ai_overview', text: 'Antwort zur Buchhaltung.' }] }],
        }
        return Promise.resolve(
          JSON.stringify({ status_code: 20000, tasks: [Object.assign(task, identity)] }),
        )
      },
    },
  })
  registry.configure(
    { dataforseo: { login: 'test', password: 'test', eurPerUsd: '1' } },
    {
      reserve: () => Promise.resolve('ok'),
      settlesWithResult: true,
      settle: () => {
        calls++
        return Promise.resolve(true)
      },
    },
  )
  const ask = (active = true) =>
    registry.ask('google_ai_mode', samplePrompt, requestId, () => Promise.resolve(active), scope)
  const cancelled = await ask(false)
  assert.equal(cancelled.kind, 'failed')
  assert.equal(cancelled.confirmedUnbilled, true)
  assert.equal(cancelled.receipt?.costCents, 0)
  assert.equal(cancelled.receipt?.requestId, requestId)
  assert.equal(cancelled.receipt?.settlesWithResult, true)
  assert.equal(requests, 0)
  const valid = await ask()
  assert.equal(valid.kind, 'completed')
  assert.equal(valid.receipt.costCents, 1)
  assert.equal(valid.receipt.costBasis, 'reported')
  assert.equal(valid.receipt.supplier?.usd, cost)
  assert.equal(valid.receipt.settlesWithResult, true)
  cost = '100'
  const excess = await ask()
  assert.equal(excess.kind, 'failed')
  assert.equal(excess.confirmedUnbilled, false)
  assert.equal(excess.receipt?.settlesWithResult, undefined)
  assert.equal(excess.receipt?.supplier?.usd, cost)
  cost = '999999999999999999'
  const extreme = await ask()
  assert.equal(extreme.kind, 'failed')
  assert.equal(extreme.confirmedUnbilled, false)
  assert.equal(extreme.receipt?.supplier?.usd, cost)
  assert.equal(extreme.receipt?.settlesWithResult, undefined)
  cost = '0'
  for (identity of [{ id: exact.id }, { data: exact.data }, { id: exact.id, data: { tag: 'wrong' } }]) {
    const unknown = await ask()
    assert.equal(unknown.kind, 'failed')
    assert.equal(unknown.confirmedUnbilled, false)
    assert.equal(unknown.receipt?.settlesWithResult, undefined)
    assert.equal(unknown.receipt?.tag, undefined)
  }
  assert.equal(calls, 0)
})

await test('a rejected or lost meter response never confirms settlement or retries the paid dispatch', async () => {
  const registry = createVisibilityRegistry({
    transports: { google_ai_overview: () => assert.fail('pre-dispatch cancellation') },
  })
  for (const settle of [() => Promise.resolve(false), () => Promise.reject(new Error('lost'))]) {
    let attempts = 0
    registry.configure(
      {
        dataforseo: { login: 'test', password: 'test', eurPerUsd: '1' },
        openai: { apiKey: 'simulated-key-for-test', simulated: true },
      },
      {
        reserve: () => Promise.resolve('ok'),
        settle: () => {
          attempts++
          return settle()
        },
      },
    )
    const failed = await registry.ask(
      'google_ai_overview',
      samplePrompt,
      randomUUID(),
      () => Promise.resolve(false),
      scope,
    )
    assert.equal(failed.kind, 'failed')
    assert.equal(failed.confirmedUnbilled, false)
    assert.equal(failed.receipt?.settlement, 'unresolved')
    assert.equal(attempts, 1)
    const paid = await registry.ask(
      'openai',
      samplePrompt,
      randomUUID(),
      () => Promise.resolve(true),
      scope,
    )
    assert.equal(paid.kind, 'failed')
    assert.equal(paid.confirmedUnbilled, false)
    assert.equal(paid.receipt?.costBasis, 'estimate')
    assert.equal(paid.receipt?.settlement, 'unresolved')
    assert.equal(attempts, 2)
  }
})

await test('a completed answer without usage counts cannot prove a zero operator charge', async () => {
  const registry = createVisibilityRegistry({
    transports: {
      openai: () =>
        Promise.resolve(
          JSON.stringify({
            id: 'reply_1',
            status: 'completed',
            output: [
              { type: 'message', content: [{ type: 'output_text', text: 'Antwort zur Buchhaltung.' }] },
            ],
          }),
        ),
    },
  })
  registry.configure(
    { openai: { apiKey: 'simulated-key-for-test' } },
    {
      reserve: () => Promise.resolve('ok'),
      settlesWithResult: true,
      settle: () => assert.fail('deferred'),
    },
  )
  const offer = registry.offersForScope(scope).find((item) => item.provider === 'openai')
  const result = await registry.ask(
    'openai',
    samplePrompt,
    randomUUID(),
    () => Promise.resolve(true),
    scope,
  )
  assert.equal(result.kind, 'completed')
  assert.equal(result.receipt.supplier?.usd, null)
  assert.equal(result.actualUsd, null)
  assert.equal(result.receipt.costCents, offer?.externalMaximumCents)
  assert.equal(result.receipt.costBasis, 'maximum')
})

await test('a changed account profile stops receipt recovery before a task lookup', async () => {
  const tag = randomUUID()
  const requests: string[] = []
  const registry = createVisibilityRegistry({
    transports: {
      google_ai_mode: (req) => {
        if (req.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
        requests.push(req.url)
        registry.configure({ dataforseo: { login: 'test', password: 'test', eurPerUsd: '2' } })
        return Promise.resolve(
          JSON.stringify({
            status_code: 20000,
            tasks: [{ status_code: 20000, result: [{ id: 'one', tag }] }],
          }),
        )
      },
    },
  })
  registry.configure(
    { dataforseo: { login: 'test', password: 'test', eurPerUsd: '1' } },
    {
      reserve: () => assert.fail('no purchase'),
      settle: () => assert.fail('no settlement'),
    },
  )
  const offer = registry.offersForScope(scope).find((o) => o.provider === 'google_ai_mode')!
  const check = () =>
    registry.reconcile(
      'google_ai_mode',
      samplePrompt,
      tag,
      Date.now(),
      () => Promise.resolve(true),
      scope,
      offer.profile,
    )
  assert.equal(await check(), 'pending')
  assert.equal(await check(), 'pending')
  assert.equal(requests.length, 1)
  assert.ok(requests[0]?.endsWith('/id_list'))
})

await test('an expired or settled operator hold blocks recovery even while its cached profile matches', async () => {
  const binding = { grantId: randomUUID(), version: 1, priceVersion: 1, validUntil: null }
  const id = randomUUID()
  let sent = 0
  const registry = createVisibilityRegistry({
    transports: {
      google_ai_mode: (req) => {
        if (req.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
        sent++
        return Promise.resolve('{}')
      },
    },
  })
  const checks: unknown[] = []
  registry.configure(
    { dataforseo: { login: 'test', password: 'test', eurPerUsd: '1', binding } },
    {
      reserve: () => assert.fail('no purchase'),
      settle: () => assert.fail('no settlement'),
      current: (kind, ref, cap, grant) => {
        checks.push({ kind, ref, cap, grant })
        return Promise.resolve(false)
      },
    },
  )
  const offer = registry.offersForScope(scope).find((o) => o.provider === 'google_ai_mode')!
  const result = await registry.reconcile(
    'google_ai_mode',
    samplePrompt,
    id,
    Date.now(),
    () => Promise.resolve(true),
    scope,
    offer.profile,
  )
  assert.equal(result, 'pending')
  assert.equal(sent, 0)
  assert.deepEqual(checks, [
    { kind: 'dataforseo', ref: id, cap: offer.externalMaximumCents, grant: binding },
  ])
})
