// Recorded response shapes of the free connection checks, one per provider.
// No request leaves the process. Each check must authenticate exactly like
// the paid path and must never send a billable request.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ProviderResponse, type ProviderRequest } from '@crawlfoundry/core/providers'
import { probeProvider, type InstallationProfile } from '@crawlfoundry/core/provider-settings'

const apiKey = 'sk-test-' + '0'.repeat(16)
const ai = (models: string[]) => ({
  apiKey,
  grantId: '79f44970-4698-4f11-845f-b46640d0e8ba',
  version: 1,
  settings: { models, eurPerUsd: '0.92', monthlyLimitCents: 2000 },
})
const profile: InstallationProfile = {
  dataforseo: {
    settings: {
      login: 'api@studio.example',
      eurPerUsd: '0.92',
      keywords: true,
      domainRows: null,
      linkRows: null,
      aiSearch: false,
      dailyLimitCents: 500,
      monthlyLimitCents: 5000,
    },
    password: 'dfs-password-1234',
    opened: true,
    grantId: '6f1c4f5e-3b0a-4c49-9e0f-2a8f5c1d7b10',
    priceVersion: 1,
    validUntil: Date.now() + 86400000,
    version: 1,
  },
  autocomplete: { direct: 'google-web' },
  ai: {
    openai: ai(['gpt-6-luna']),
    gemini: ai(['gemini-3.8-flash']),
    anthropic: ai(['claude-sonnet-5-5']),
    perplexity: ai(['perplexity/sonar']),
    openrouter: ai(['openai/gpt-5.2']),
  },
}

// Shapes as returned by each service, shortened to the fields the check reads.
const recorded = {
  dataforseo: {
    version: '0.1.20261201',
    status_code: 20000,
    status_message: 'Ok.',
    time: '0.0412 sec.',
    cost: 0,
    tasks_count: 1,
    tasks_error: 0,
    tasks: [
      {
        id: '12171200-1535-0216-0000-2b0b0f9d3a01',
        status_code: 20000,
        status_message: 'Ok.',
        cost: 0,
        result_count: 1,
        path: ['v3', 'appendix', 'user_data'],
        data: { api: 'appendix', function: 'user_data' },
        result: [{ login: 'api@studio.example', timezone: 'UTC', money: { total: 50, balance: 49.5 } }],
      },
    ],
  },
  dataforseoDenied: {
    version: '0.1.20261201',
    status_code: 40100,
    status_message: 'You are not authorized to access this resource.',
    tasks_count: 0,
    tasks_error: 0,
    tasks: null,
  },
  openai: {
    object: 'list',
    data: [{ id: 'gpt-6-luna', object: 'model', created: 1786000000, owned_by: 'openai' }],
  },
  gemini: {
    models: [
      {
        name: 'models/gemini-3.8-flash',
        displayName: 'Gemini 3.8 Flash',
        supportedGenerationMethods: ['generateContent', 'countTokens'],
      },
    ],
    nextPageToken: 'page-two',
  },
  anthropic: {
    data: [
      {
        type: 'model',
        id: 'claude-sonnet-5-5',
        display_name: 'Claude Sonnet 5.5',
        created_at: '2026-09-30T00:00:00Z',
      },
    ],
    has_more: false,
    first_id: 'claude-sonnet-5-5',
    last_id: 'claude-sonnet-5-5',
  },
  // GET /api/v1/key answers with the key's own limit and spend.
  openrouter: {
    data: {
      label: 'sk-or-v1-abc...xyz',
      is_management_key: false,
      is_provisioning_key: false,
      limit: 50,
      limit_reset: 'monthly',
      limit_remaining: 49.21,
      include_byok_in_limit: false,
      usage: 0.79,
      usage_daily: 0.12,
      usage_weekly: 0.4,
      usage_monthly: 0.79,
      byok_usage: 0,
      is_free_tier: false,
      expires_at: null,
      free_model_daily_requests: { used: 0, limit: 1000, remaining: 1000 },
    },
  },
  suggest: ['crawl foundry', ['crawl foundry seo', 'crawl foundry pricing']],
}

function recorder(reply: (request: ProviderRequest) => unknown) {
  const seen: ProviderRequest[] = []
  const send = (request: ProviderRequest) => {
    seen.push(request)
    const value = reply(request)
    if (value instanceof Error) return Promise.reject(value)
    return Promise.resolve(JSON.stringify(value))
  }
  return { seen, send }
}

await test('each free check authenticates like the paid path and reads the recorded answer', async () => {
  const cases = [
    ['dataforseo', recorded.dataforseo, 'https://api.dataforseo.com/v3/appendix/user_data'],
    ['openai', recorded.openai, 'https://api.openai.com/v1/models'],
    ['gemini', recorded.gemini, 'https://generativelanguage.googleapis.com/v1beta/models'],
    ['anthropic', recorded.anthropic, 'https://api.anthropic.com/v1/models'],
    ['openrouter', recorded.openrouter, 'https://openrouter.ai/api/v1/key'],
  ] as const
  for (const [kind, reply, url] of cases) {
    const { seen, send } = recorder(() => reply)
    assert.equal(await probeProvider(kind, profile, send), 'ok', kind)
    assert.equal(seen.length, 1)
    assert.equal(seen[0]?.url, url)
    assert.equal(seen[0]?.method, 'GET')
    assert.equal(seen[0]?.body, undefined)
  }
  const basic = 'Basic ' + Buffer.from('api@studio.example:dfs-password-1234').toString('base64')
  const headers = async (
    kind: 'dataforseo' | 'openai' | 'gemini' | 'anthropic' | 'perplexity' | 'openrouter',
  ) => {
    const { seen, send } = recorder(() => ({}))
    await probeProvider(kind, profile, send)
    return seen[0]?.headers
  }
  assert.equal((await headers('dataforseo'))?.authorization, basic)
  assert.equal((await headers('openai'))?.authorization, 'Bearer ' + apiKey)
  assert.equal((await headers('gemini'))?.['x-goog-api-key'], apiKey)
  assert.deepEqual(await headers('anthropic'), {
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
  })
  assert.equal((await headers('perplexity'))?.authorization, 'Bearer ' + apiKey)
  assert.deepEqual(await headers('openrouter'), { authorization: 'Bearer ' + apiKey })
})

await test('rejected access, outages and odd answers map to the operator outcomes', async () => {
  const run = async (kind: Parameters<typeof probeProvider>[0], reply: unknown) =>
    probeProvider(kind, profile, recorder(() => reply).send)
  assert.equal(await run('dataforseo', recorded.dataforseoDenied), 'auth')
  assert.equal(await run('dataforseo', new ProviderResponse(401)), 'auth')
  assert.equal(await run('dataforseo', { status_code: 50000 }), 'unavailable')
  assert.equal(await run('dataforseo', ['unexpected']), 'unavailable')
  for (const kind of ['openai', 'gemini', 'anthropic', 'perplexity', 'openrouter'] as const) {
    assert.equal(await run(kind, new ProviderResponse(401)), 'auth', kind)
    assert.equal(await run(kind, new ProviderResponse(403)), 'auth', kind)
    assert.equal(await run(kind, new ProviderResponse(503)), 'unavailable', kind)
  }
  // Perplexity has no free listing. The empty request is refused after the key
  // was accepted, which never starts a billable answer.
  const { seen, send } = recorder(() => new ProviderResponse(400))
  assert.equal(await probeProvider('perplexity', profile, send), 'ok')
  assert.deepEqual(
    seen.map(({ url, method, body }) => ({ url, method, body })),
    [{ url: 'https://api.perplexity.ai/v1/agent', method: 'POST', body: '{}' }],
  )
  // A provider without settings is never contacted.
  const silent = recorder(() => assert.fail('No request expected'))
  assert.equal(await probeProvider('openai', { ai: {} }, silent.send), 'invalid')
  assert.equal(await probeProvider('dataforseo', { ai: {} }, silent.send), 'invalid')
  assert.equal(silent.seen.length, 0)
})

await test('the autocomplete check runs one suggestion lookup in the stored mode', async () => {
  const direct = recorder(() => recorded.suggest)
  assert.equal(await probeProvider('autocomplete', profile, direct.send), 'ok')
  assert.equal(direct.seen.length, 1)
  assert.match(direct.seen[0]?.url ?? '', /^https:\/\/suggestqueries\.google\.com\/complete\/search\?/)
  const gateway = recorder(() => ({
    ok: true,
    upstreamSource: 'http',
    suggestions: ['crawl foundry seo'],
  }))
  const config = {
    ...profile,
    autocomplete: { address: 'https://suggest.studio.example', token: 'g'.repeat(40) },
  }
  assert.equal(await probeProvider('autocomplete', config, gateway.send), 'ok')
  assert.equal(gateway.seen.length, 1)
  assert.equal(JSON.stringify(gateway.seen).includes('dfs-password'), false)
})
