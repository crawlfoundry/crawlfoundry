import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { dispatchJsonPost } from '../../packages/core/src/providers/visibility-normalize.ts'
import { test } from 'node:test'
import { Prompt } from '@crawlfoundry/contracts/documents'
import { createVisibilityRegistry } from '../../packages/core/src/providers/visibility.ts'
import { openAiMaximumUsd } from '../../packages/core/src/providers/visibility-models.ts'
import { priceReply } from '../dataforseo-rates.ts'

const prompt = Prompt.parse({
  kind: 'prompt',
  text: 'Was kostet eine Buchhaltung?',
  brand: 'Buchstern',
  market: 'DE',
  language: 'de',
  tracked: false,
})
const allow = () => Promise.resolve(true)

await test('live SERP requires an exact free account check and a fresh grant before either paid search', async () => {
  const calls: string[] = []
  let account = priceReply()
  let revoked = false
  const send = ({ method, url }: { method?: string; url: string }) => {
    calls.push(url)
    assert.equal(method, 'GET')
    if (account === priceReply()) revoked = true
    return Promise.resolve(account)
  }
  const registry = createVisibilityRegistry({
    dataforseo: { login: 'test', password: 'test' },
    transports: { google_ai_mode: send, google_ai_overview: send },
  })
  for (const provider of ['google_ai_mode', 'google_ai_overview'] as const) {
    for (const price of [
      priceReply(0.009),
      priceReply().replace('"cost":0.002', '"cost":0.004'),
      priceReply().replace('"cost":0.002', '"cost":0.002,"cost":0.001'),
      priceReply().replace('"cost":0,', '"cost":0.0001,'),
      priceReply(),
    ]) {
      revoked = false
      account = price
      calls.length = 0
      const result = await registry.ask(provider, prompt, randomUUID(), () => Promise.resolve(!revoked))
      assert.equal(result.kind, 'failed')
      assert.equal(result.confirmedUnbilled, true)
      assert.deepEqual(calls, ['https://api.dataforseo.com/v3/appendix/user_data'])
    }
  }
})

await test('OpenAI reserves one standard search and all cache writes at the selected model tariff', async () => {
  assert.equal(openAiMaximumUsd('gpt-6-luna', 2048, true), '0.03')
  assert.equal(openAiMaximumUsd('gpt-6-luna', 8192, true), '0.031504')
  assert.equal(openAiMaximumUsd('gpt-6.2-sol', 2048, true), '0.37864')
  assert.equal(openAiMaximumUsd('gpt-6.3-astra', 2048, true), '1.48456')
  assert.equal(openAiMaximumUsd('gpt-unknown', 2048, true), null)
  const model = 'gpt-6.3-astra'
  const usage = {
    input_tokens: 1000,
    input_tokens_details: { cached_tokens: 200, cache_write_tokens: 100 },
    output_tokens: 500,
  }
  const result = {
    model: model + '-2026-10-12',
    status: 'completed',
    service_tier: 'default',
    output_text: 'Buchhaltung.',
    usage,
  }
  let response: unknown = result
  const registry = createVisibilityRegistry({
    openai: { model, apiKey: 'simulated-key-not-live' },
    transports: { openai: () => Promise.resolve(JSON.stringify(response)) },
  })
  assert.equal(registry.offersForScope()[0]?.maximumUsd, '1.48456')
  const ask = () => registry.ask('openai', prompt, randomUUID(), allow)
  const first = await ask()
  assert.equal(first.kind, 'completed')
  // 700 ordinary + 200 cached + 100 written + 500 output. No search was used.
  assert.equal(first.actualUsd, '0.02668')
  for (const conflict of [
    { service_tier: 'priority' },
    { model: 'gpt-6.3-astra-pro' },
    { usage: { ...usage, input_tokens: 299 } },
    { usage: { ...usage, output_tokens: 2049 } },
    { output: [{ type: 'web_search_call' }, { type: 'web_search_call' }] },
  ]) {
    response = { ...result, ...conflict }
    const failed = await ask()
    assert.equal(failed.kind, 'failed')
    assert.equal(failed.confirmedUnbilled, false)
  }
})

await test('only allowlisted diagnostics survive failed POSTs, timeout and conflict preserve the hold', async (t) => {
  let status = 400
  const secret = 'customer-data-not-for-logs'
  let error: Record<string, string> = {
    code: 'unsupported_value',
    param: 'max_tool_calls',
    message: secret,
  }
  const server = createServer((_, res) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error }))
  }).listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const run = async () => {
    const reply = await dispatchJsonPost({
      url: 'http://127.0.0.1:' + address.port + '/v1/responses',
      headers: {},
      body: { input: secret },
      authorize: allow,
      allowLoopback: true,
    })
    assert.equal(reply.ok, false)
    assert.equal(JSON.stringify(reply).includes(secret), false)
    return reply
  }
  assert.deepEqual((await run()).receipt, {
    httpStatus: 400,
    errorCode: 'unsupported_value',
    invalidParameter: 'max_tool_calls',
  })
  error = { code: secret, param: secret, type: 'invalid_request_error' }
  for (status of [400, 401, 403, 404, 422, 429, 408, 409, 425, 500, 503]) {
    const reply = await run()
    assert.deepEqual(reply.receipt, { httpStatus: status })
    assert.equal(reply.confirmedUnbilled, [400, 401, 403, 404, 422, 429].includes(status))
  }
  status = 400
  error = { code: 'unsupported_parameter', message: secret.repeat(500) }
  assert.deepEqual((await run()).receipt, { httpStatus: 400 })
})

await test('provider diagnostics ignore malformed details and recognize an invalid key', async () => {
  const { ProviderResponse } = await import('../../packages/core/src/providers/provider-http.ts')
  const details: unknown[] = [null, 1, 'private', {}, { reason: ['API_KEY_INVALID'] }]
  const reply = () => new ProviderResponse(400, JSON.stringify({ error: { details } }))
  assert.deepEqual(reply().diagnostic, {})
  details.push({ reason: 'API_KEY_INVALID' })
  assert.deepEqual(reply().diagnostic, { errorCode: 'API_KEY_INVALID' })
  // The code names an empty account, the type of OpenAI covers every billing error.
  const named = (error: object) => new ProviderResponse(429, JSON.stringify({ error })).diagnostic
  const type = 'insufficient_quota'
  assert.deepEqual(named({ type, code: 'credit_balance_exhausted' }), {
    errorCode: 'credit_balance_exhausted',
  })
  assert.deepEqual(named({ type, code: null }), { errorCode: type })
  // Gemini has one code for a used-up prepaid balance and for too many requests.
  const gemini = (message: string) => named({ code: 429, status: 'RESOURCE_EXHAUSTED', message })
  assert.deepEqual(gemini('Your prepayment credits are depleted. Please go to AI Studio.'), {
    errorCode: 'credit_balance_exhausted',
  })
  assert.deepEqual(gemini('You exceeded your current quota.'), {})
  const limit = 'enforced_spend_limit_reached'
  assert.deepEqual(named({ type: 'rate_limit_error', details: { error_code: limit } }), {
    errorCode: limit,
  })
})

await test('direct AI distinguishes exhausted credit, a refused key and temporary throttling', async () => {
  const { ProviderResponse } = await import('../../packages/core/src/providers/provider-http.ts')
  for (const [status, code, issue] of [
    [429, 'credit_balance_exhausted', 'balance'],
    [429, 'insufficient_quota', 'provider_limit'],
    [429, 'project_spend_limit_exceeded', 'provider_limit'],
    [402, 'insufficient_credits', 'balance'],
    [402, 402, 'balance'],
    [402, 'billing_error', 'access'],
    [401, 'invalid_api_key', 'access'],
    [403, 'permission_denied', 'access'],
    [429, 'rate_limit_exceeded', 'busy'],
  ] as const) {
    const error = new ProviderResponse(status, JSON.stringify({ error: { code, message: 'private' } }))
    const result = await dispatchJsonPost({
      directAi: true,
      url: 'https://example.test/answers',
      headers: {},
      body: {},
      authorize: allow,
      send: () => Promise.reject(error),
    })
    assert.equal(result.ok, false)
    assert.equal(result.issue, issue)
    assert.equal(result.confirmedUnbilled, true)
    assert.equal(JSON.stringify(result).includes('private'), false)
  }
})
