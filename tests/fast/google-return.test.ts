import assert from 'node:assert/strict'
import { test } from 'node:test'
import { googleReturn } from '../../tools/developer-google.ts'

await test('local Google return only accepts the configured TLS host and a single, scoped response', () => {
  const origin = 'https://localhost:3002'
  const path = '/api/site-audit/google/callback'
  const state = 'a'.repeat(43)
  const host = 'localhost:3002'
  for (const value of [
    'http://' + host + path,
    'https://other.example:3002' + path,
    'https://a@' + host + path,
    origin + '/',
    origin + path + '?x',
    origin + path + '#x',
  ])
    assert.throws(() => googleReturn(value, 3101))
  const redirect = googleReturn(origin + path, 3101)
  const req = path + '?state=' + state + '&code=synthetic'
  assert.equal(redirect('localhost:3003', req), undefined)
  for (const bad of [
    '/other' + req,
    req + '&state=' + state,
    req + '&code=a',
    req + '&error=b',
    req + '&iss=https://example.org',
    path + '?code=x',
    path + '?state=' + state,
  ])
    assert.equal(redirect(host, bad), undefined)
  const base = 'http://127.0.0.1:3101/api/v1/google/callback?state=' + state
  assert.deepEqual(redirect(host, req + '&scope=private&iss=https://accounts.google.com'), {
    state,
    location: base + '&code=synthetic&iss=https%3A%2F%2Faccounts.google.com',
  })
  for (const [error, safe] of [
    ['access_denied&error_description=approved+test+users+only+private', 'not_tester'],
    ['invalid_client&error_description=private', 'invalid_client'],
    ['private-answer', 'server_error'],
  ] as const) {
    const result = redirect(host, path + '?state=' + state + '&error=' + error)
    assert.equal(result?.location, base + '&error=' + safe)
  }
  assert.deepEqual(redirect(host, path + '?state=' + state + '&error=access_denied'), {
    state,
    location: base + '&error=access_denied',
  })
})
