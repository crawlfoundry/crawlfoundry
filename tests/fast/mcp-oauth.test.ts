import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  OAuthClientRegistrationRequest,
  OAuthRequestDecision,
  isAllowedPublicUrl,
  isAllowedRedirectUri,
  parseOAuthScopes,
} from '@crawlfoundry/contracts/oauth'
import { Fault } from '@crawlfoundry/core'
import type { Database, Principal } from '@crawlfoundry/database'
import { bearer, readerGuard } from '../../apps/server/src/auth.ts'

const origin = 'http://127.0.0.1:3100'
const emptyDb = {} as Database

await test('redirect URI and public metadata URL validation blocks unsafe targets', () => {
  assert.equal(isAllowedRedirectUri('https://claude.ai/api/mcp/auth_callback'), true)
  assert.equal(isAllowedRedirectUri('http://127.0.0.1:43210/callback'), true)
  assert.equal(isAllowedRedirectUri('http://localhost:3000/cb'), true)
  assert.equal(isAllowedRedirectUri('http://[::1]:8080/cb'), true)
  assert.equal(isAllowedRedirectUri('cursor://anysphere.cursor-retrieval/oauth/callback'), true)

  assert.equal(isAllowedRedirectUri('javascript:alert(1)'), false)
  assert.equal(isAllowedRedirectUri('data:text/html,hi'), false)
  assert.equal(isAllowedRedirectUri('file:///etc/passwd'), false)
  assert.equal(isAllowedRedirectUri('http://evil.example/cb'), false)
  assert.equal(isAllowedRedirectUri('https://user:pass@evil.example/cb'), false)
  assert.equal(isAllowedRedirectUri('https://evil.example/cb#frag'), false)
  assert.equal(isAllowedRedirectUri('https://evil.example/cb\nHost:x'), false)

  assert.equal(isAllowedPublicUrl('https://claude.ai'), true)
  assert.equal(isAllowedPublicUrl('http://127.0.0.1:3000'), true)
  assert.equal(isAllowedPublicUrl('http://evil.example'), false)
  assert.equal(isAllowedPublicUrl('cursor://app'), false)
})

await test('OAuth scope parser and registration/consent contracts enforce boundaries', () => {
  assert.deepEqual(parseOAuthScopes('audit:read offline_access'), ['audit:read', 'offline_access'])
  assert.deepEqual(parseOAuthScopes('mcp:read audit:read'), ['mcp:read', 'audit:read'])
  assert.equal(parseOAuthScopes(''), null)
  assert.equal(parseOAuthScopes('audit:read admin:write'), null)

  assert.equal(
    OAuthClientRegistrationRequest.safeParse({
      application_type: 'web',
      client_name: 'Claude Desktop',
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      token_endpoint_auth_method: 'none',
    }).success,
    true,
  )
  assert.equal(
    OAuthClientRegistrationRequest.safeParse({
      application_type: 'native',
      client_name: 'Bad',
      redirect_uris: ['http://evil.example/cb'],
    }).success,
    false,
  )

  assert.equal(
    OAuthClientRegistrationRequest.safeParse({
      application_type: 'desktop',
      redirect_uris: ['https://client.example/oauth'],
    }).success,
    false,
  )
  assert.equal(
    OAuthRequestDecision.safeParse({
      request: 'A'.repeat(43),
      decision: 'approve',
      organizationId: randomUUID(),
      workspaceId: randomUUID(),
      domain: 'garten.example',
      scope: 'audit:read',
      confirmed: true,
    }).success,
    true,
  )
  assert.equal(
    OAuthRequestDecision.safeParse({
      request: 'A'.repeat(43),
      decision: 'approve',
      organizationId: randomUUID(),
      workspaceId: randomUUID(),
      domain: 'garten.example',
      scope: 'audit:read',
      confirmed: false,
    }).success,
    false,
  )
})

await test('OAuth connections share one rate-limit and touch window across token refreshes', async () => {
  let time = 1_000_000
  let touches = 0
  const guard = readerGuard(emptyDb, {
    limit: 3,
    window: 60_000,
    now: () => time,
    touch: () => {
      touches++
      return Promise.resolve()
    },
  })
  const grantId = randomUUID()
  const access1: Principal = {
    kind: 'mcp',
    digest: `oauth:${grantId}:${'a'.repeat(64)}`,
    client: 'Claude-Desktop.12345678',
    resource: origin + '/mcp',
  }
  const access2: Principal = {
    kind: 'mcp',
    digest: `oauth:${grantId}:${'b'.repeat(64)}`,
    client: 'Claude-Desktop.12345678',
    resource: origin + '/mcp',
  }

  await guard(access1)
  await guard(access2)
  assert.equal(touches, 1)
  time += 10_000
  await guard(access2)
  assert.equal(touches, 1)
  await assert.rejects(
    () => guard(access1),
    (e) => e instanceof Fault && e.code === 'rate_limited',
  )

  time += 60_000
  await guard(access2)
  assert.equal(touches, 2)
})

await test('static bearer authentication remains strict on API and MCP keys', () => {
  const key = 'cfk_' + 'a'.repeat(64)
  const valid = bearer(
    new Request(origin + '/mcp', {
      headers: { Authorization: `Bearer ${key}`, 'X-Crawl-Client': 'audit-reader' },
    }),
    'mcp',
    origin,
  )
  assert.equal(valid.kind, 'mcp')

  assert.throws(
    () =>
      bearer(
        new Request(origin + '/api/v1/dashboard', {
          headers: {
            Authorization: `Bearer cfoa_${'b'.repeat(64)}`,
            'X-Crawl-Client': 'audit-reader',
          },
        }),
        'api',
        origin,
      ),
    (e) => e instanceof Fault && e.code === 'unauthorized',
  )
})
