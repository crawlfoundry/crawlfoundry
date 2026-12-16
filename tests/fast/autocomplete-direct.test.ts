import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { SuggestionJob, type SuggestionQuery } from '@crawlfoundry/contracts/keywords'
import {
  autocomplete,
  AutocompleteConfig,
  ProviderResponse,
  type ProviderRequest,
} from '@crawlfoundry/core/providers'
import { localSuggestionSet } from '../../tools/local.ts'

const direct = { direct: 'google-web' } as const
const gateway = { address: 'https://suggest.example', token: randomBytes(32).toString('hex') }
const web: SuggestionQuery = {
  ...direct,
  phrase: 'Grüne Räder & Größe? #1',
  market: 'AT',
  language: 'de',
  vertical: 'web',
}

await test('web suggestions disclose exactly one encoded phrase, market and language to the fixed HTTPS source', async () => {
  const calls: ProviderRequest[] = []
  const client = autocomplete(direct, (request) => {
    calls.push(request)
    return Promise.resolve(
      JSON.stringify([web.phrase, ['Räder', 'RÄDER', 'welche Größe?'], [], { private: 'ignored' }]),
    )
  })
  assert.deepEqual(await client.suggest({ ...web, fresh: true }), {
    source: 'autocomplete',
    suggestions: ['Räder', 'welche Größe?'],
  })
  const params = new URLSearchParams({
    client: 'firefox',
    q: web.phrase,
    hl: 'de',
    gl: 'at',
    oe: 'utf-8',
  })
  assert.deepEqual(calls, [
    { method: 'GET', url: 'https://suggestqueries.google.com/complete/search?' + params.toString() },
  ])
})

await test('a direct source, explicit confirmation and web selection must agree before sending', async () => {
  let calls = 0
  const send = () => {
    calls++
    return Promise.resolve('[]')
  }
  for (const invalid of [
    { direct: 'google' },
    { direct: true },
    { ...direct, ...gateway },
    { ...direct, address: 'https://other.example' },
    { ...direct, token: gateway.token },
  ])
    assert.equal(AutocompleteConfig.safeParse(invalid).success, false)
  const source = autocomplete(direct, send)
  await assert.rejects(autocomplete(gateway, send).suggest(web), { issue: 'invalid' })
  await assert.rejects(source.suggest({ ...web, direct: undefined }), { issue: 'invalid' })
  for (const vertical of ['youtube', 'shopping', 'news', 'images'] as const)
    await assert.rejects(source.suggest({ ...web, vertical }), { issue: 'invalid' })
  assert.equal(calls, 0)
})

await test('only validated direct matches can produce an empty result, and failures never trigger fallback', async () => {
  const empty = autocomplete(direct, () => Promise.resolve(JSON.stringify([web.phrase, []])))
  assert.deepEqual(await empty.suggest(web), { source: 'autocomplete', suggestions: [] })
  for (const body of [
    '<html>blocked</html>',
    JSON.stringify(['different phrase', []]),
    JSON.stringify({ ok: true, suggestions: [] }),
    ...[[123], ['bad\nvalue'], ['bad\ufffdencoding'], Array<string>(101).fill('a')].map((items) =>
      JSON.stringify([web.phrase, items]),
    ),
  ]) {
    const source = autocomplete(direct, () => Promise.resolve(body))
    await assert.rejects(source.suggest(web), { issue: 'invalid', message: 'invalid' })
  }
  for (const [failure, issue] of [
    [new ProviderResponse(403), 'access'],
    [new ProviderResponse(429), 'quota'],
    [new ProviderResponse(503), 'unavailable'],
    [new Error(web.phrase), 'unavailable'],
  ] as const) {
    let calls = 0
    const source = autocomplete(direct, () => {
      calls++
      return Promise.reject(failure)
    })
    await assert.rejects(source.suggest(web), { issue, message: issue })
    assert.equal(calls, 1)
  }
})

await test('local cache identity survives a restart and rotates for changes to source, credentials and installation', () => {
  const key = randomBytes(32).toString('hex')
  const epoch = randomUUID()
  const set = localSuggestionSet(key, epoch, gateway)
  assert.equal(SuggestionJob.shape.set.parse(set), set)
  assert.equal(localSuggestionSet(key, epoch, { token: gateway.token, address: gateway.address }), set)
  assert.notEqual(localSuggestionSet(key, epoch, { ...gateway, token: gateway.token + 'x' }), set)
  assert.notEqual(localSuggestionSet(key, epoch, { ...gateway, address: 'https://other.example' }), set)
  assert.notEqual(localSuggestionSet(key, randomUUID(), gateway), set)
  assert.notEqual(localSuggestionSet(key + 'x', epoch, gateway), set)
  const webSet = localSuggestionSet(key, epoch, direct)
  assert.notEqual(webSet, set)
  assert.equal(localSuggestionSet(key, epoch, { ...direct }), webSet)
  assert.notEqual(localSuggestionSet(key, randomUUID(), direct), webSet)
})
