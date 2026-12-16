import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { Suggestions, type SuggestionQuery } from '@crawlfoundry/contracts/keywords'
import { autocomplete, providerHttp, ProviderResponse } from '@crawlfoundry/core/providers'

const config = {
  address: 'https://suggest.example/autocomplete-gateway/',
  token: 'test-only-autocomplete-gateway-token',
}
const query: SuggestionQuery = {
  phrase: '  Fahrrad   für Kinder  ',
  language: 'de',
  market: 'AT',
  vertical: 'shopping',
}
const valid = { ok: true, suggestions: [], upstreamSource: 'http' }

await test('autocomplete sends only the selected phrase and market to the configured endpoint', async () => {
  const calls: unknown[] = []
  const gateway = autocomplete(config, (request) => {
    calls.push(request)
    return Promise.resolve(
      JSON.stringify({
        ...valid,
        latencyMs: 21,
        internal: config.token,
        suggestions: ['Grüne Räder', 'Günstiges Rad', 'GRÜNE   RÄDER', 'grüne ra\u0308der'],
      }),
    )
  })
  const data = await gateway.suggest(query)
  assert.deepEqual(calls, [
    {
      method: 'POST',
      url: 'https://suggest.example/autocomplete-gateway/v1/suggest',
      headers: { authorization: 'Bearer ' + config.token, 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'Fahrrad für Kinder',
        locale: 'de',
        country: 'at',
        vertical: 'shopping',
      }),
    },
  ])
  assert.deepEqual(data, { source: 'autocomplete', suggestions: ['Grüne Räder', 'Günstiges Rad'] })
  assert.deepEqual(Suggestions.parse(data), data)
})

await test('a loopback gateway uses the dedicated transport and never follows a redirect', async () => {
  const paths: (string | undefined)[] = []
  await using server = createServer((request, response) => {
    paths.push(request.url)
    request.resume()
    if (request.headers.authorization !== 'Bearer ' + config.token) return response.writeHead(401).end()
    if (paths.length === 2) return response.writeHead(307, { location: '/elsewhere' }).end()
    return response.end(JSON.stringify({ ...valid, upstreamSource: 'browserless' }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const socket = server.address()
  assert.ok(socket && typeof socket === 'object')
  const address = 'http://127.0.0.1:' + socket.port
  const gateway = autocomplete({ ...config, address }, providerHttp(address))
  assert.deepEqual(await gateway.suggest(query), { source: 'autocomplete', suggestions: [] })
  await assert.rejects(gateway.suggest(query), { issue: 'invalid' })
  assert.deepEqual(paths, ['/v1/suggest', '/v1/suggest'])
})

await test('invalid gateway settings and unsupported queries are rejected before transmission', async () => {
  const send = () => {
    throw new Error('unexpected transport call')
  }
  for (const address of [
    'http://suggest.example',
    'http://localhost:9000',
    'http://127.0.0.1:0',
    'http://127.0.0.1.example:8000',
    'https://127.0.0.1',
    'https://user:password@suggest.example',
    'https://suggest.example:8443',
    'https://suggest.example/%2e%2e',
    'https://suggest.example/path?key=secret',
    'https://suggest.example/#fragment',
    'https://suggest.internal',
  ])
    assert.throws(() => autocomplete({ ...config, address }, send), { issue: 'setup', message: 'setup' })
  for (const token of ['short', config.token + '\r\nheader'])
    assert.throws(() => autocomplete({ ...config, token }, send), { issue: 'setup', message: 'setup' })

  const gateway = autocomplete(config, send)
  const privateInput = { ...query, workspaceId: 'private' }
  for (const invalid of [privateInput, { ...query, phrase: ' ' }, { ...query, phrase: 'a'.repeat(181) }])
    await assert.rejects(gateway.suggest(invalid), { issue: 'invalid' })
})

await test('autocomplete distinguishes upstream failure from no matches and rejects malformed or secret values', async () => {
  for (const body of [
    '{',
    JSON.stringify({ ...valid, ok: false }),
    JSON.stringify({ ...valid, upstreamSource: 'unsupported' }),
    ...[[config.token], ['bad\nvalue'], [123], Array<string>(101).fill('a')].map((suggestions) =>
      JSON.stringify({ ...valid, suggestions }),
    ),
  ]) {
    const gateway = autocomplete(config, () => Promise.resolve(body))
    await assert.rejects(gateway.suggest(query), { issue: 'invalid', message: 'invalid' })
  }
  const empty = autocomplete(config, () =>
    Promise.resolve(JSON.stringify({ ...valid, upstreamSource: 'empty' })),
  )
  await assert.rejects(empty.suggest(query), { issue: 'unavailable' })
})

await test('autocomplete propagates only a bounded issue code and never falls back to another service', async () => {
  for (const [failure, issue] of [
    [new ProviderResponse(401), 'access'],
    [new ProviderResponse(429), 'quota'],
    [new ProviderResponse(503), 'unavailable'],
    [new Error(config.token), 'unavailable'],
  ] as const) {
    let calls = 0
    const gateway = autocomplete(config, () => {
      calls++
      return Promise.reject(failure)
    })
    await assert.rejects(gateway.suggest(query), { issue, message: issue })
    assert.equal(calls, 1)
  }
})
