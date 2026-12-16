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
  brand: 'Lexware',
  tracked: true,
})

const scope = {
  site: WorkspaceId.parse(randomUUID()),
  org: OrganizationId.parse(randomUUID()),
  customer: randomUUID(),
}

await test('central provider defaults use current consumer models with web search and 1-line overrides', () => {
  assert.equal(VISIBILITY_MODEL_DEFAULTS.openai.defaultModel, 'gpt-6-luna')
  assert.equal(VISIBILITY_MODEL_DEFAULTS.gemini.defaultModel, 'gemini-3.8-flash')
  assert.equal(VISIBILITY_MODEL_DEFAULTS.perplexity.defaultModel, 'perplexity/sonar')
  assert.equal(VISIBILITY_MODEL_DEFAULTS.anthropic.defaultModel, 'claude-sonnet-5-5')
  assert.equal(VISIBILITY_MODEL_DEFAULTS.google_ai_overview.defaultModel, 'google-ai-overview')
  assert.equal(VISIBILITY_MODEL_DEFAULTS.google_ai_mode.defaultModel, 'google-ai-mode')

  const secretKey = 'sk-test-secret-do-not-expose-123456'
  const registry = createVisibilityRegistry({
    eurPerUsd: '0.92',
    openai: { apiKey: secretKey, model: 'gpt-6.2-sol' },
    gemini: { apiKey: secretKey },
    perplexity: { apiKey: secretKey },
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
      assert.equal(offer.webSearch, true)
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
                    { url: 'https://lexware.de/funktionen/?utm_source=chatgpt.com' },
                    { url: 'https://datev.de/unternehmen?gclid=abc' },
                  ],
                },
              },
              {
                type: 'message',
                content: [
                  {
                    type: 'output_text',
                    text: 'Für kleine Unternehmen empfehlen sich **Lexware** und **SevDesk** [1].',
                    annotations: [
                      {
                        type: 'url_citation',
                        url_citation: { url: 'https://lexware.de/funktionen/?utm_source=openai' },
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
  assert.deepEqual(sentBody.include, ['web_search_call.action.sources'])
  assert.equal(sentBody.tools?.[0]?.type, 'web_search')
  assert.equal(sentBody.tools?.[0]?.user_location?.country, 'DE')

  assert.equal(outcome.kind, 'completed')
  assert.deepEqual(outcome.citations, ['https://lexware.de/funktionen/'])
  assert.deepEqual(outcome.sources, ['https://datev.de/unternehmen'])
  assert.deepEqual(outcome.followUps, ['buchhaltungssoftware kmu deutschland'])
  assert.ok(outcome.brands.includes('Lexware'))
  assert.ok(outcome.brands.includes('SevDesk'))
  // 4000 uncached * 0.10/1M (0.0004) + 1000 cached * 0.01/1M (0.00001) + 200 * 0.50/1M (0.0001) + 1 search (0.01) = 0.01051
  assert.equal(outcome.actualUsd, '0.01051')
  assert.equal(JSON.stringify(outcome).includes(secret), false)
})

await test('Gemini adapter uses Google Search grounding, separates cited chunks and keeps API key in header', async () => {
  const seen: ProviderRequest[] = []
  const secret = 'AIza-test-gemini-secret-key-123456'
  const registry = createVisibilityRegistry({
    gemini: { apiKey: secret },
    transports: {
      gemini: (req) => {
        seen.push(req)
        return Promise.resolve(
          JSON.stringify({
            responseId: 'gem_1',
            modelVersion: 'gemini-3.8-flash',
            candidates: [
              {
                finishReason: 'STOP',
                content: {
                  parts: [{ text: 'Beliebt sind **Lexware** und **FastBill** für den Einstieg.' }],
                },
                groundingMetadata: {
                  webSearchQueries: ['beste buchhaltungssoftware kmu'],
                  groundingChunks: [
                    { web: { uri: 'https://lexware.de/preise/?utm_medium=cpc', title: 'Lexware' } },
                    { web: { uri: 'https://fastbill.com/funktionen', title: 'FastBill' } },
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

  assert.equal(outcome.kind, 'completed')
  assert.deepEqual(outcome.citations, ['https://lexware.de/preise/'])
  assert.deepEqual(outcome.sources, ['https://fastbill.com/funktionen'])
  assert.deepEqual(outcome.followUps, ['beste buchhaltungssoftware kmu'])
  assert.ok(outcome.brands.includes('Lexware'))
  assert.ok(outcome.brands.includes('FastBill'))
  assert.equal(outcome.actualUsd, '0.01625')
})

await test('Perplexity Agent API adapter posts to /v1/agent and uses search_results + usage.cost.total_cost', async () => {
  const seen: ProviderRequest[] = []
  const registry = createVisibilityRegistry({
    perplexity: { apiKey: 'pplx-secret-key-1234567890' },
    transports: {
      perplexity: (req) => {
        seen.push(req)
        return Promise.resolve(
          JSON.stringify({
            id: 'resp_pplx_1',
            model: 'perplexity/sonar',
            status: 'completed',
            output: [
              {
                type: 'search_results',
                results: [
                  { id: '1', url: 'https://lexware.de/test/?ref=pplx', title: 'Lexware' },
                  { id: '2', url: 'https://buchhaltung.example/guide', title: 'Guide' },
                ],
              },
              {
                type: 'message',
                content: [{ type: 'output_text', text: 'Lexware überzeugt im Vergleich [1].' }],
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
  assert.equal(body.model, 'perplexity/sonar')
  assert.deepEqual(body.tools, [{ type: 'web_search' }])
  assert.equal(outcome.kind, 'completed')
  assert.deepEqual(outcome.citations, ['https://lexware.de/test/'])
  assert.deepEqual(outcome.sources, ['https://buchhaltung.example/guide'])
  assert.equal(outcome.actualUsd, '0.00285')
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
            model: 'claude-sonnet-5-5',
            stop_reason: 'end_turn',
            content: [
              {
                type: 'server_tool_use',
                name: 'web_search',
                input: { query: 'lexware buchhaltung kmu' },
              },
              {
                type: 'web_search_tool_result',
                content: [
                  { type: 'web_search_result', url: 'https://lexware.de/kmu' },
                  { type: 'web_search_result', url: 'https://haufe.de/buchhaltung?utm_campaign=x' },
                ],
              },
              {
                type: 'text',
                text: 'Lexware bietet passende Pakete.',
                citations: [{ type: 'web_search_result_location', url: 'https://lexware.de/kmu' }],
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
  assert.equal(body.model, 'claude-sonnet-5-5')
  assert.equal(body.tools?.[0]?.type, 'web_search_20250305')
  assert.equal(outcome.kind, 'completed')
  assert.deepEqual(outcome.citations, ['https://lexware.de/kmu'])
  assert.deepEqual(outcome.sources, ['https://haufe.de/buchhaltung'])
  assert.deepEqual(outcome.followUps, ['lexware buchhaltung kmu'])
  assert.equal(outcome.actualUsd, '0.035')
})

await test('DataForSEO AI Overview / AI Mode unwraps redirects, binds workspace scope and reconciles via id_list', async () => {
  const dfsConfig: VisibilityConfig = {
    dataforseo: { login: 'dfs@example.com', password: 'dfs-secret-password', eurPerUsd: '0.92' },
    transports: {
      google_ai_overview: (req) => {
        if (req.url.endsWith('/v3/serp/id_list')) {
          return Promise.resolve(
            JSON.stringify({
              status_code: 20000,
              tasks: [
                {
                  status_code: 20000,
                  result: [{ id: 'task_99', tag: 'req-recover', metadata: { tag: 'req-recover' } }],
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
                          text: 'Lexware ist für KMU geeignet.',
                          references: [
                            {
                              url: 'https://lexware.de/goto?url=https%3A%2F%2Flexware.de%2Fkmu%3Futm_source%3Dgoogle',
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
                                markdown: 'Für Einsteiger lohnt sich **Lexware**.',
                                references: [{ url: 'https://lexware.de/features?utm_source=serp' }],
                              },
                            ],
                          },
                        ],
                      },
                      { type: 'organic', url: 'https://ratgeber.example/accounting' },
                      { type: 'people_also_ask', items: [{ title: 'Was kostet Lexware monatlich?' }] },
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
  assert.deepEqual(outcome.citations, ['https://lexware.de/features'])
  assert.deepEqual(outcome.sources, ['https://ratgeber.example/accounting'])
  assert.deepEqual(outcome.followUps, ['Was kostet Lexware monatlich?'])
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
  assert.deepEqual(recovered.citations, ['https://lexware.de/kmu'])
  assert.deepEqual(recovered.sources, ['https://vergleich.example/tool'])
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
