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
import { ConnectionTargets, presetRights } from '@crawlfoundry/contracts/agent/connections'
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
  const signed = { cookie, 'X-Crawl-Session': dashboard.identity.session }
  // Without a scope of its own the program asks for the one the server names: a
  // connection. The person decides which websites and rights that means.
  assert.equal(authorization.searchParams.get('scope'), 'mcp offline_access')
  const { organizations } = ConnectionTargets.parse(
    await (await fetch(api + '/connection-targets', { headers: signed })).json(),
  )
  const customer = organizations
    .find((o) => o.organizationId === t.fixture.org)
    ?.customers.find((c) => c.sites.some((s) => s.id === t.fixture.a))
  assert.ok(customer)
  const consent = await fetch(api + '/oauth/connect/approve', {
    method: 'POST',
    headers: {
      ...signed,
      origin: t.origin,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      request: decodeURIComponent(path.slice('/oauth/consent#'.length)),
      organizationId: t.fixture.org,
      label: 'Local Reader',
      customerId: customer.customerId,
      sites: [t.fixture.a],
      rights: presetRights('view'),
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
    assert.ok((await client.listTools()).tools.some((tool) => tool.name === 'sites_list'))
    const sites = await client.callTool({ name: 'sites_list', arguments: {} })
    assert.ok(!sites.isError)
    const shown = JSON.stringify(sites.structuredContent)
    assert.match(shown, /garten\.example/)
    assert.doesNotMatch(shown, /radhaus\.example/)
  } finally {
    await client.close()
  }
})
