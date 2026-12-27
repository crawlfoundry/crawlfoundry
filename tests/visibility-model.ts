import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import { LocalVisibility } from '@crawlfoundry/core/providers'

// Free provider checks are separate from the transport counting paid calls.
export function modelProbe({ url }: { url: string }): Promise<string> {
  if (url.endsWith('/appendix/user_data')) return Promise.resolve('{"status_code":20000}')
  if (url.startsWith('https://suggestqueries.google.com/'))
    return Promise.resolve('["crawl foundry",[]]')
  if (url.startsWith('https://gateway.example/'))
    return Promise.resolve('{"ok":true,"upstreamSource":"http","suggestions":[]}')
  if (url === 'https://api.openai.com/v1/models')
    return Promise.resolve('{"data":[{"id":"gpt-6-luna"},{"id":"gpt-6.2-sol"}]}')
  if (url === 'https://generativelanguage.googleapis.com/v1beta/models')
    return Promise.resolve('{"models":[{"name":"models/gemini-2.5-flash-lite"}]}')
  if (url === 'https://openrouter.ai/api/v1/key') return Promise.resolve('{"data":{"limit":5}}')
  const base = 'https://openrouter.ai/api/v1/models'
  const extra = ['anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.6', 'google/gemini-3.8-flash']
  const context_length = 128000
  const pricing = { prompt: '0.000002', completion: '0.00001' }
  const supported_parameters = ['max_tokens', 'tools']
  if (url === base)
    return Promise.resolve(
      JSON.stringify({
        data: [
          { id: 'openai/gpt-5.2' },
          { id: 'openai/gpt-6-luna' },
          { id: 'anthropic/claude-haiku-5.5' },
          ...extra.map((id) => ({
            id,
            canonical_slug: id,
            created: 1700000000,
            context_length,
            pricing,
            supported_parameters,
            name: id.startsWith('google/')
              ? 'Google: Gemini 3.8 Flash'
              : id.includes('opus')
                ? 'Anthropic: Claude Opus 5.5'
                : 'Anthropic: Claude Sonnet 5.6',
            architecture: { output_modalities: ['text'] },
          })),
        ],
      }),
    )
  const model_id = extra.find((id) => url === base + '/' + id + '/endpoints')
  if (!model_id) throw new Error('Unexpected provider request')
  const tag = model_id.split('/')[0]
  return Promise.resolve(
    JSON.stringify({
      data: {
        endpoints: [
          { model_id, provider_name: tag, tag, context_length, pricing, supported_parameters },
        ],
      },
    }),
  )
}

export async function visibilityModel() {
  const calls: { path: string | undefined; body: unknown }[] = []
  const model = 'local-qa:1'
  const state = {
    answer: 'Foundry helps teams compare pages. [1] https://unverified.example/',
    citation: 'https://guide.example/pages',
    research: 'https://reference.example/index',
    model,
    finish: 'stop',
    status: 200,
    redirect: '',
    hold: () => Promise.resolve(),
  }
  const server = createServer((req, res) => {
    async function send() {
      calls.push({ path: req.url, body: await json(req) })
      await state.hold()
      res.writeHead(state.status, {
        'content-type': 'application/json',
        ...(state.redirect ? { location: state.redirect } : {}),
      })
      res.end(
        JSON.stringify({
          model: state.model,
          choices: [
            {
              finish_reason: state.finish,
              message: {
                role: 'assistant',
                content: state.answer,
                annotations: state.citation
                  ? [
                      {
                        type: 'url_citation',
                        url_citation: { url: state.citation, start_index: 0, end_index: 3 },
                      },
                    ]
                  : [],
              },
            },
          ],
          usage: { completion_tokens: 12 },
          sources: state.research ? [state.research] : [],
        }),
      )
    }
    send().catch(() => res.destroy())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a loopback port')
  const visibility = LocalVisibility.parse({
    local: true,
    port: address.port,
    model,
    maximumCents: 0,
  })
  return {
    calls,
    state,
    providers: { visibility },
    [Symbol.asyncDispose]: () => server[Symbol.asyncDispose](),
  }
}

// Public OpenRouter model and endpoint fields, 2026-12-27.
export const routerSample = [
  {
    id: 'anthropic/claude-haiku-5.5',
    canonical_slug: 'anthropic/claude-haiku-5.5-20261007',
    name: 'Anthropic: Claude Haiku 5.5',
    created: 1791397883,
    context_length: 1000000,
    pricing: {
      prompt: '0.0000001',
      completion: '0.0000005',
      web_search: '0.01',
      input_cache_read: '0.00000001',
      input_cache_write: '0.000000125',
      input_cache_write_1h: '0.0000002',
      overrides: [
        {
          min_prompt_tokens: 100000,
          prompt: '0.0000005',
          completion: '0.0000025',
          input_cache_read: '0.00000005',
          input_cache_write: '0.000000625',
          input_cache_write_1h: '0.000001',
        },
      ],
    },
    endpoints: [
      {
        tag: 'anthropic',
        provider_name: 'Anthropic',
        status: 0,
        service_tier: null,
        max_completion_tokens: 128000,
        pricing: {
          prompt: '0.0000001',
          completion: '0.0000005',
          web_search: '0.01',
          input_cache_read: '0.00000001',
          input_cache_write: '0.000000125',
          input_cache_write_1h: '0.0000002',
          discount: 0,
          overrides: [
            {
              min_prompt_tokens: 100000,
              prompt: '0.0000005',
              completion: '0.0000025',
              input_cache_read: '0.00000005',
              input_cache_write: '0.000000625',
              input_cache_write_1h: '0.000001',
            },
          ],
        },
      },
    ],
  },
  {
    id: 'anthropic/claude-opus-5.6',
    canonical_slug: 'anthropic/claude-opus-5.6-20261221',
    name: 'Anthropic: Claude Opus 5.6',
    created: 1797877359,
    context_length: 1000000,
    pricing: {
      prompt: '0.000004',
      completion: '0.00002',
      web_search: '0.01',
      input_cache_read: '0.0000002',
      input_cache_write: '0.000005',
      input_cache_write_1h: '0.000008',
    },
    endpoints: [
      {
        tag: 'anthropic',
        provider_name: 'Anthropic',
        status: 0,
        service_tier: null,
        max_completion_tokens: 128000,
        pricing: {
          prompt: '0.000004',
          completion: '0.00002',
          web_search: '0.01',
          input_cache_read: '0.0000002',
          input_cache_write: '0.000005',
          input_cache_write_1h: '0.000008',
          discount: 0,
        },
      },
    ],
  },
  {
    id: 'google/gemini-3.8-flash',
    canonical_slug: 'google/gemini-3.8-flash-20260902',
    name: 'Google: Gemini 3.8 Flash',
    created: 1788362056,
    context_length: 1048576,
    pricing: {
      prompt: '0.000000825',
      completion: '0.000004125',
      image: '0.000000825',
      audio: '0.000000825',
      input_audio_cache: '0.0000000825',
      web_search: '0.014',
      internal_reasoning: '0.000004125',
      input_cache_read: '0.0000000825',
      input_cache_write: '0.0000000416666666666667',
    },
    endpoints: [
      {
        tag: 'google-ai-studio/flex',
        provider_name: 'Google AI Studio',
        status: 0,
        service_tier: 'flex',
        max_completion_tokens: 65536,
        pricing: {
          prompt: '0.000000375',
          completion: '0.000001875',
          image: '0.000000375',
          audio: '0.000000375',
          input_audio_cache: '0.0000000375',
          web_search: '0.014',
          internal_reasoning: '0.000001875',
          input_cache_read: '0.0000000375',
          input_cache_write: '0.0000000208333333333333',
          discount: 0.5,
        },
      },
      {
        tag: 'google-ai-studio',
        provider_name: 'Google AI Studio',
        status: 0,
        service_tier: null,
        max_completion_tokens: 65536,
        pricing: {
          prompt: '0.00000075',
          completion: '0.00000375',
          image: '0.00000075',
          audio: '0.00000075',
          input_audio_cache: '0.000000075',
          web_search: '0.014',
          internal_reasoning: '0.00000375',
          input_cache_read: '0.000000075',
          input_cache_write: '0.0000000416666666666667',
          discount: 0.5,
        },
      },
    ],
  },
  {
    id: 'openai/gpt-6-luna',
    canonical_slug: 'openai/gpt-6-luna-20260922',
    name: 'OpenAI: GPT-6 Luna',
    created: 1790100786,
    context_length: 1050000,
    pricing: {
      prompt: '0.0000001',
      completion: '0.0000005',
      web_search: '0.01',
      input_cache_read: '0.00000001',
      input_cache_write: '0.000000125',
      overrides: [
        {
          min_prompt_tokens: 272000,
          prompt: '0.0000002',
          completion: '0.00000075',
          input_cache_read: '0.00000002',
          input_cache_write: '0.00000025',
        },
      ],
    },
    endpoints: [
      {
        tag: 'openai/flex',
        provider_name: 'OpenAI',
        status: 0,
        service_tier: 'flex',
        max_completion_tokens: 128000,
        pricing: {
          prompt: '0.00000005',
          completion: '0.00000025',
          web_search: '0.01',
          input_cache_read: '0.000000005',
          input_cache_write: '0.0000000625',
          discount: 0,
          overrides: [
            {
              min_prompt_tokens: 272000,
              prompt: '0.0000001',
              completion: '0.000000375',
              input_cache_read: '0.00000001',
              input_cache_write: '0.000000125',
            },
          ],
        },
      },
      {
        tag: 'amazon-bedrock/global',
        provider_name: 'Amazon Bedrock',
        status: 0,
        service_tier: null,
        max_completion_tokens: 128000,
        pricing: {
          prompt: '0.0000001',
          completion: '0.0000005',
          web_search: '0.012',
          input_cache_read: '0.00000001',
          input_cache_write: '0.000000125',
          discount: 0,
          overrides: [
            {
              min_prompt_tokens: 272000,
              prompt: '0.0000002',
              completion: '0.00000075',
              input_cache_read: '0.00000002',
              input_cache_write: '0.00000025',
            },
          ],
        },
      },
      {
        tag: 'openai',
        provider_name: 'OpenAI',
        status: -5,
        service_tier: null,
        max_completion_tokens: 128000,
        pricing: {
          prompt: '0.0000001',
          completion: '0.0000005',
          web_search: '0.01',
          input_cache_read: '0.00000001',
          input_cache_write: '0.000000125',
          discount: 0,
          overrides: [
            {
              min_prompt_tokens: 272000,
              prompt: '0.0000002',
              completion: '0.00000075',
              input_cache_read: '0.00000002',
              input_cache_write: '0.00000025',
            },
          ],
        },
      },
    ],
  },
  {
    id: 'perplexity/sonar',
    canonical_slug: 'perplexity/sonar',
    name: 'Perplexity: Sonar',
    created: 1738013808,
    context_length: 127072,
    pricing: { prompt: '0.000001', completion: '0.000001', web_search: '0.005' },
    endpoints: [
      {
        tag: 'perplexity',
        provider_name: 'Perplexity',
        status: 0,
        service_tier: null,
        max_completion_tokens: 114364,
        pricing: { prompt: '0.000001', completion: '0.000001', web_search: '0.005', discount: 0 },
      },
    ],
  },
]
