import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  auth,
  Client,
  StreamableHTTPClientTransport,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
} from '@modelcontextprotocol/client'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { WorkspaceBinding } from '@crawlfoundry/contracts/reader'
import { OAuthDecisionResult } from '@crawlfoundry/contracts/oauth'
import { local } from '../../tools/local.ts'
import { login } from '../client.ts'

// Exercise discovery and the SDK's default registration metadata before giving
// the client any credentials. The consent decision belongs to the site owner.
await test('a standard MCP client registers and connects without prepared credentials', async () => {
  await using t = await local()
  const serverUrl = new URL('/mcp', t.origin)
  const redirectUrl = 'http://127.0.0.1:43123/return'
  const state = randomUUID()
  let registration: StoredOAuthClientInformation | undefined
  let tokens: StoredOAuthTokens | undefined
  let discovery: OAuthDiscoveryState | undefined
  let authorization: URL | undefined
  let verifier = ''
  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadata: {
      client_name: 'Local Reader',
      redirect_uris: [redirectUrl],
      token_endpoint_auth_method: 'none',
      scope: 'audit:read',
    },
    clientInformation: () => registration,
    saveClientInformation(value) {
      registration = value
    },
    tokens: () => tokens,
    saveTokens(value) {
      tokens = value
    },
    discoveryState: () => discovery,
    saveDiscoveryState(value) {
      discovery = value
    },
    state: () => state,
    saveCodeVerifier(value) {
      verifier = value
    },
    codeVerifier: () => verifier,
    redirectToAuthorization(url) {
      authorization = url
    },
  }
  assert.equal(await auth(provider, { serverUrl }), 'REDIRECT')
  assert.ok(authorization)
  assert.equal(authorization.origin, t.origin)
  const request = await fetch(authorization, { redirect: 'manual' })
  assert.equal(request.status, 303)
  const path = request.headers.get('location') ?? ''
  assert.ok(path.startsWith('/oauth/consent#'))
  const cookie = await login(t, 'owner')
  const api = t.origin + '/api/v1'
  const dashboard = Dashboard.parse(
    await (await fetch(api + '/dashboard', { headers: { cookie } })).json(),
  )
  const consent = await fetch(api + '/oauth/request/decide', {
    method: 'POST',
    headers: {
      cookie,
      origin: t.origin,
      'content-type': 'application/json',
      'X-Crawl-Session': dashboard.identity.session,
    },
    body: JSON.stringify({
      request: decodeURIComponent(path.slice('/oauth/consent#'.length)),
      decision: 'approve',
      organizationId: t.fixture.org,
      workspaceId: t.fixture.a,
      domain: 'garten.example',
      scope: 'audit:read',
      lifetimeDays: 30,
      confirmed: true,
    }),
  })
  assert.equal(consent.status, 200)
  const url = new URL(OAuthDecisionResult.parse(await consent.json()).redirectTo)
  assert.equal(url.origin + url.pathname, redirectUrl)
  assert.equal(url.searchParams.get('state'), state)
  const code = url.searchParams.get('code')
  assert.ok(code)
  assert.equal(await auth(provider, { serverUrl, authorizationCode: code }), 'AUTHORIZED')
  const client = new Client({ name: 'Local Reader', version: '1.0' })
  try {
    await client.connect(new StreamableHTTPClientTransport(serverUrl, { authProvider: provider }))
    assert.ok((await client.listTools()).tools.some((tool) => tool.name === 'workspace_binding'))
    const binding = WorkspaceBinding.parse(
      (await client.callTool({ name: 'workspace_binding' })).structuredContent,
    )
    assert.deepEqual(binding, { workspaceId: t.fixture.a, domain: 'garten.example' })
  } finally {
    await client.close()
  }
})
