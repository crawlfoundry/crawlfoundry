import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { Client as PgClient } from 'pg'
import { z } from 'zod'
import { WebsiteContext, WorkspaceBinding } from '@crawlfoundry/contracts/reader'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import {
  AuthorizationServerMetadata,
  OAuthClientRegistrationResponse,
  OAuthConnections,
  OAuthDecisionResult,
  OAuthRequestPreview,
  OAuthTokenResponse,
  ProtectedResourceMetadata,
} from '@crawlfoundry/contracts/oauth'
import { Readers } from '@crawlfoundry/contracts/settings'
import { local } from '../../tools/local.ts'
import { connect, expectProblem, legacy, modern } from '../client.ts'
import { featureClient, ok } from '../features.ts'

const challengeFor = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

async function connectOAuthMcp(
  origin: string,
  version: typeof legacy | typeof modern,
  accessToken: string,
  clientName = 'Claude Desktop',
) {
  const client = new Client(
    { name: clientName, version: '1.0.0' },
    {
      versionNegotiation: { mode: version === modern ? { pin: modern } : 'legacy' },
      supportedProtocolVersions: [version],
    },
  )
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', origin), {
    requestInit: {
      headers: {
        Authorization: 'Bearer ' + accessToken,
      },
    },
  })
  await client.connect(transport)
  return client
}

const errorBodySchema = z.object({ error: z.string() })

async function oauthFetchToken(
  origin: string,
  params: Record<string, string>,
  headers: Record<string, string> = {},
) {
  return fetch(origin + '/oauth/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...headers,
    },
    body: new URLSearchParams(params).toString(),
  })
}

await test('MCP OAuth 2.1 end-to-end flow, PKCE, refresh rotation, reuse revocation, and boundaries', async () => {
  await using t = await local()
  const pg = new PgClient({ connectionString: t.urls.migrate })
  await pg.connect()
  try {
    const { a, b, c, org, foreignOrg, grant } = t.fixture
    const owner = await featureClient(t, 'owner')
    const editor = await featureClient(t, 'editor')
    const other = await featureClient(t, 'other')
    const session = owner.data.identity.session
    const loginRes = await fetch(t.origin + '/api/v1/login', {
      method: 'POST',
      headers: { origin: t.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@demo.example', password: t.password }),
    })
    const ownerCookie = loginRes.headers
      .getSetCookie()
      .map((item) => item.split(';')[0])
      .join('; ')

    // Obtain owner fresh session token after re-login.
    const freshOwnerDash = Dashboard.parse(
      await (await fetch(t.origin + '/api/v1/dashboard', { headers: { cookie: ownerCookie } })).json(),
    )
    const freshSession = freshOwnerDash.identity.session

    // 1. 401 on /mcp includes WWW-Authenticate pointing to Protected Resource Metadata.
    const unauth = await fetch(t.origin + '/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    })
    const wwwUnauth = unauth.headers.get('www-authenticate') ?? ''
    assert.match(wwwUnauth, /Bearer\s+/)
    assert.match(
      wwwUnauth,
      new RegExp(
        `resource_metadata="${t.origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\.well-known/oauth-protected-resource/mcp"`,
      ),
    )
    await expectProblem(unauth, 401)
    assert.equal((await fetch(t.origin + '/mcp')).status, 405)

    // 2. Metadata endpoints return compliant OAuth 2.1 / RFC 9728 metadata.
    const prm = ProtectedResourceMetadata.parse(
      await (await fetch(t.origin + '/.well-known/oauth-protected-resource/mcp')).json(),
    )
    assert.equal(prm.resource, t.origin + '/mcp')
    assert.deepEqual(prm.authorization_servers, [t.origin])
    assert.equal((await fetch(t.origin + '/.well-known/oauth-protected-resource')).status, 200)

    const asm = AuthorizationServerMetadata.parse(
      await (await fetch(t.origin + '/.well-known/oauth-authorization-server')).json(),
    )
    assert.deepEqual(asm.code_challenge_methods_supported, ['S256'])
    assert.equal(asm.token_endpoint, t.origin + '/oauth/token')

    // 3. Dynamic Client Registration (public PKCE client).
    const redirectUri = 'http://127.0.0.1:43123/oauth/callback'
    const regRes = await fetch(t.origin + '/oauth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Claude Desktop',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
      }),
    })
    assert.equal(regRes.status, 201)
    const registered = OAuthClientRegistrationResponse.parse(await regRes.json())
    assert.equal(registered.client_secret, undefined)

    // Foreign redirect_uri, plain PKCE, missing PKCE, and wrong resource are rejected.
    const verifier = 'contract-verifier-abcdefghijklmnopqrstuvwxyz-0123456789'
    const challenge = challengeFor(verifier)

    const badRedirectAuth = await fetch(
      t.origin +
        '/oauth/authorize?' +
        new URLSearchParams({
          client_id: registered.client_id,
          redirect_uri: 'https://evil.example/steal',
          response_type: 'code',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          resource: t.origin + '/mcp',
        }).toString(),
      { redirect: 'manual' },
    )
    assert.equal(badRedirectAuth.status, 400)
    assert.equal(badRedirectAuth.headers.get('location'), null)

    const plainPkceAuth = await fetch(
      t.origin +
        '/oauth/authorize?' +
        new URLSearchParams({
          client_id: registered.client_id,
          redirect_uri: redirectUri,
          response_type: 'code',
          code_challenge: challenge,
          code_challenge_method: 'plain',
          resource: t.origin + '/mcp',
        }).toString(),
      { redirect: 'manual' },
    )
    assert.equal(plainPkceAuth.status, 400)

    const badResourceAuth = await fetch(
      t.origin +
        '/oauth/authorize?' +
        new URLSearchParams({
          client_id: registered.client_id,
          redirect_uri: redirectUri,
          response_type: 'code',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          resource: 'https://other.example/mcp',
        }).toString(),
      { redirect: 'manual' },
    )
    assert.equal(badResourceAuth.status, 400)
    assert.equal(errorBodySchema.parse(await badResourceAuth.json()).error, 'invalid_target')

    // 4. Valid authorize request redirects cleanly to SPA hash consent fragment.
    const authRes = await fetch(
      t.origin +
        '/oauth/authorize?' +
        new URLSearchParams({
          client_id: registered.client_id,
          redirect_uri: redirectUri,
          response_type: 'code',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          resource: t.origin + '/mcp',
          scope: 'audit:read offline_access',
          state: 'state-xyz',
        }).toString(),
      { redirect: 'manual' },
    )
    assert.equal(authRes.status, 303)
    const locationHeader = authRes.headers.get('location') ?? ''
    // The request token travels only in the fragment of the consent page.
    assert.ok(locationHeader.startsWith('/oauth/consent#'))
    const requestToken = decodeURIComponent(locationHeader.slice('/oauth/consent#'.length))

    // Consent preview requires authenticated session.
    const unauthPreview = await fetch(t.origin + '/api/v1/oauth/request/preview', {
      method: 'POST',
      headers: {
        origin: t.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': session,
      },
      body: JSON.stringify({ request: requestToken }),
    })
    assert.equal(unauthPreview.status, 401)

    // Foreign organization / non-owner rejected cleanly on consent decide.
    const editorLogin = await fetch(t.origin + '/api/v1/login', {
      method: 'POST',
      headers: { origin: t.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'editor@demo.example', password: t.password }),
    })
    const editorCookie = editorLogin.headers
      .getSetCookie()
      .map((item) => item.split(';')[0])
      .join('; ')
    const editorDash = Dashboard.parse(
      await (await fetch(t.origin + '/api/v1/dashboard', { headers: { cookie: editorCookie } })).json(),
    )
    const editorDecideRes = await fetch(t.origin + '/api/v1/oauth/request/decide', {
      method: 'POST',
      headers: {
        origin: t.origin,
        cookie: editorCookie,
        'content-type': 'application/json',
        'X-Crawl-Session': editorDash.identity.session,
      },
      body: JSON.stringify({
        request: requestToken,
        decision: 'approve',
        organizationId: org,
        workspaceId: a,
        domain: 'garten.example',
        scope: 'audit:read',
        confirmed: true,
      }),
    })
    assert.equal(editorDecideRes.status, 403)
    void editor

    const previewRes = await fetch(t.origin + '/api/v1/oauth/request/preview', {
      method: 'POST',
      headers: {
        cookie: ownerCookie,
        origin: t.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': freshSession,
      },
      body: JSON.stringify({ request: requestToken }),
    })
    assert.equal(previewRes.status, 200)
    const preview = OAuthRequestPreview.parse(await previewRes.json())
    assert.equal(preview.clientName, 'Claude Desktop')
    assert.ok(preview.organizations[0]?.sites.some((s) => s.workspaceId === a))

    // Foreign organization decision rejected (403/404).
    const crossSiteCheck = await other.call('settings', undefined, a)
    assert.equal(crossSiteCheck.status, 404)
    const wrongOrgDecide = await fetch(t.origin + '/api/v1/oauth/request/decide', {
      method: 'POST',
      headers: {
        cookie: ownerCookie,
        origin: t.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': freshSession,
      },
      body: JSON.stringify({
        request: requestToken,
        decision: 'approve',
        organizationId: foreignOrg,
        workspaceId: a,
        domain: 'garten.example',
        scope: 'audit:read',
        confirmed: true,
      }),
    })
    assert.equal(wrongOrgDecide.status, 403)
    const foreignSiteDecide = await fetch(t.origin + '/api/v1/oauth/request/decide', {
      method: 'POST',
      headers: {
        cookie: ownerCookie,
        origin: t.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': freshSession,
      },
      body: JSON.stringify({
        request: requestToken,
        decision: 'approve',
        organizationId: foreignOrg,
        workspaceId: c,
        domain: 'atelier.example',
        scope: 'audit:read',
        confirmed: true,
      }),
    })
    assert.equal(foreignSiteDecide.status, 404)

    // Owner approves request for site a.
    const decideRes = await fetch(t.origin + '/api/v1/oauth/request/decide', {
      method: 'POST',
      headers: {
        cookie: ownerCookie,
        origin: t.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': freshSession,
      },
      body: JSON.stringify({
        request: requestToken,
        decision: 'approve',
        organizationId: org,
        workspaceId: a,
        domain: 'garten.example',
        scope: 'audit:read',
        lifetimeDays: 30,
        confirmed: true,
      }),
    })
    assert.equal(decideRes.status, 200)
    const decided = OAuthDecisionResult.parse(await decideRes.json())
    const callbackUrl = new URL(decided.redirectTo)
    assert.equal(callbackUrl.searchParams.get('state'), 'state-xyz')
    const code = callbackUrl.searchParams.get('code')!

    // Wrong code_verifier, wrong redirect_uri, and wrong resource are rejected before redemption.
    const wrongVerifierRes = await oauthFetchToken(t.origin, {
      grant_type: 'authorization_code',
      code,
      client_id: registered.client_id,
      redirect_uri: redirectUri,
      code_verifier: 'wrong-verifier-abcdefghijklmnopqrstuvwxyz-0123456789',
      resource: t.origin + '/mcp',
    })
    assert.equal(wrongVerifierRes.status, 400)

    const wrongRedirectTokenRes = await oauthFetchToken(t.origin, {
      grant_type: 'authorization_code',
      code,
      client_id: registered.client_id,
      redirect_uri: 'http://127.0.0.1:43123/other',
      code_verifier: verifier,
      resource: t.origin + '/mcp',
    })
    assert.equal(wrongRedirectTokenRes.status, 400)

    const wrongResourceTokenRes = await oauthFetchToken(t.origin, {
      grant_type: 'authorization_code',
      code,
      client_id: registered.client_id,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource: 'https://other.example/mcp',
    })
    assert.equal(wrongResourceTokenRes.status, 400)
    assert.equal(errorBodySchema.parse(await wrongResourceTokenRes.json()).error, 'invalid_target')

    // Valid token exchange succeeds.
    const tokenRes = await oauthFetchToken(t.origin, {
      grant_type: 'authorization_code',
      code,
      client_id: registered.client_id,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource: t.origin + '/mcp',
    })
    assert.equal(tokenRes.status, 200)
    assert.equal(tokenRes.headers.get('cache-control'), 'no-store')
    const tokens1 = OAuthTokenResponse.parse(await tokenRes.json())

    // 5. MCP client works WITHOUT X-Crawl-Client header in both modern & legacy profiles.
    for (const profile of [modern, legacy] as const) {
      const mcpClient = await connectOAuthMcp(t.origin, profile, tokens1.access_token, 'Claude Desktop')
      try {
        const listed = await mcpClient.listTools()
        assert.ok(listed.tools.some((tool) => tool.name === 'audit_summary'))
        const binding = WorkspaceBinding.parse(
          (await mcpClient.callTool({ name: 'workspace_binding' })).structuredContent,
        )
        assert.deepEqual(binding, { workspaceId: a, domain: 'garten.example' })
        const called = await mcpClient.callTool({
          name: 'website_context',
          arguments: { workspaceId: binding.workspaceId },
        })
        assert.equal(WebsiteContext.parse(called.structuredContent).workspaceId, a)
        const crossSiteMcp = await mcpClient.callTool({
          name: 'website_context',
          arguments: { workspaceId: b },
        })
        assert.equal(crossSiteMcp.isError, true)
      } finally {
        await mcpClient.close()
      }
    }

    // Cannot use MCP OAuth token against REST /api/v1 endpoints.
    await expectProblem(
      await fetch(t.origin + `/api/v1/workspaces/${a}/settings`, {
        headers: { Authorization: 'Bearer ' + tokens1.access_token },
      }),
      401,
    )

    // OAuth connection appears in shared readers list with lastUsed and friendly name in oauth/connections.
    const ownerDashAfter = Dashboard.parse(
      await (await fetch(t.origin + '/api/v1/dashboard', { headers: { cookie: ownerCookie } })).json(),
    )
    const siteA = ownerDashAfter.sites.find((s) => s.workspaceId === a)!
    const readersRes = Readers.parse(
      await ok(
        await fetch(t.origin + `/api/v1/workspaces/${a}/settings/readers`, {
          headers: {
            cookie: ownerCookie,
            'X-Crawl-Session': freshSession,
            'X-Crawl-Access': siteA.accessRevision,
          },
        }),
      ),
    )
    const oauthListRes = OAuthConnections.parse(
      await ok(
        await fetch(t.origin + `/api/v1/workspaces/${a}/oauth/connections`, {
          headers: {
            cookie: ownerCookie,
            'X-Crawl-Session': freshSession,
            'X-Crawl-Access': siteA.accessRevision,
          },
        }),
      ),
    )
    const connInfo = oauthListRes.connections.find((c) => c.clientId === registered.client_id)
    assert.ok(connInfo)
    assert.equal(connInfo.clientName, 'Claude Desktop')
    const grantInList = readersRes.readers.find((r) => r.id === connInfo.grantId)
    assert.ok(grantInList)
    assert.ok(grantInList.lastUsed !== null)
    assert.ok(grantInList.expires !== null)

    // 6. Expired access token returns 401 with WWW-Authenticate error="invalid_token", then refreshes cleanly.
    await pg.query("UPDATE app.oauth_access_token SET expires_at = now() - interval '1 second'")
    const expiredMcpRes = await fetch(t.origin + '/mcp', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + tokens1.access_token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize' }),
    })
    assert.match(expiredMcpRes.headers.get('www-authenticate') ?? '', /error="invalid_token"/)
    await expectProblem(expiredMcpRes, 401)

    const refreshRes = await oauthFetchToken(t.origin, {
      grant_type: 'refresh_token',
      refresh_token: tokens1.refresh_token,
      client_id: registered.client_id,
      resource: t.origin + '/mcp',
    })
    assert.equal(refreshRes.status, 200)
    const tokens2 = OAuthTokenResponse.parse(await refreshRes.json())
    assert.notEqual(tokens2.access_token, tokens1.access_token)
    assert.notEqual(tokens2.refresh_token, tokens1.refresh_token)

    const refreshedMcp = await connectOAuthMcp(t.origin, modern, tokens2.access_token, 'Claude Desktop')
    try {
      const called2 = await refreshedMcp.callTool({
        name: 'website_context',
        arguments: { workspaceId: a },
      })
      assert.equal(WebsiteContext.parse(called2.structuredContent).workspaceId, a)
    } finally {
      await refreshedMcp.close()
    }

    // 7. Reusing rotated refresh token revokes the entire chain (rt2 AND at2 immediately invalid).
    const reuseRes = await oauthFetchToken(t.origin, {
      grant_type: 'refresh_token',
      refresh_token: tokens1.refresh_token,
      client_id: registered.client_id,
    })
    assert.equal(reuseRes.status, 400)
    assert.equal(errorBodySchema.parse(await reuseRes.json()).error, 'invalid_grant')

    const rt2AfterReuse = await oauthFetchToken(t.origin, {
      grant_type: 'refresh_token',
      refresh_token: tokens2.refresh_token,
      client_id: registered.client_id,
    })
    assert.equal(rt2AfterReuse.status, 400)

    const at2AfterReuse = await fetch(t.origin + '/mcp', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + tokens2.access_token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize' }),
    })
    await expectProblem(at2AfterReuse, 401)

    // 8. Owner immediate revocation via shared settings/readers/revoke works immediately.
    const auth3 = await fetch(
      t.origin +
        '/oauth/authorize?' +
        new URLSearchParams({
          client_id: registered.client_id,
          redirect_uri: redirectUri,
          response_type: 'code',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          // Without a scope a program asks for a connection (tests/db/agent-oauth.test.ts).
          scope: 'audit:read',
          resource: t.origin + '/mcp',
        }).toString(),
      { redirect: 'manual' },
    )
    const req3 = decodeURIComponent((auth3.headers.get('location') ?? '').split('#')[1] ?? '')
    const dec3 = OAuthDecisionResult.parse(
      await ok(
        await fetch(t.origin + '/api/v1/oauth/request/decide', {
          method: 'POST',
          headers: {
            cookie: ownerCookie,
            origin: t.origin,
            'content-type': 'application/json',
            'X-Crawl-Session': freshSession,
          },
          body: JSON.stringify({
            request: req3,
            decision: 'approve',
            organizationId: org,
            workspaceId: a,
            domain: 'garten.example',
            scope: 'audit:read',
            confirmed: true,
          }),
        }),
      ),
    )
    const code3 = new URL(dec3.redirectTo).searchParams.get('code')!
    const tok3 = OAuthTokenResponse.parse(
      await (
        await oauthFetchToken(t.origin, {
          grant_type: 'authorization_code',
          code: code3,
          client_id: registered.client_id,
          redirect_uri: redirectUri,
          code_verifier: verifier,
        })
      ).json(),
    )
    const conn3List = OAuthConnections.parse(
      await ok(
        await fetch(t.origin + `/api/v1/workspaces/${a}/oauth/connections`, {
          headers: {
            cookie: ownerCookie,
            'X-Crawl-Session': freshSession,
            'X-Crawl-Access': siteA.accessRevision,
          },
        }),
      ),
    )
    const grant3Id = conn3List.connections[0]!.grantId
    const revokeRes = await fetch(t.origin + `/api/v1/workspaces/${a}/settings/readers/revoke`, {
      method: 'POST',
      headers: {
        cookie: ownerCookie,
        origin: t.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': freshSession,
        'X-Crawl-Access': siteA.accessRevision,
      },
      body: JSON.stringify({ id: grant3Id }),
    })
    assert.equal(revokeRes.status, 200)

    await expectProblem(
      await fetch(t.origin + '/mcp', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + tok3.access_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'initialize' }),
      }),
      401,
    )

    // 9. Existing static durable keys keep working identically alongside OAuth.
    const staticClient = await connect(t, modern, grant)
    try {
      const res = await staticClient.callTool({
        name: 'website_context',
        arguments: { workspaceId: a },
      })
      assert.equal(WebsiteContext.parse(res.structuredContent).workspaceId, a)
    } finally {
      await staticClient.close()
    }

    // 10. Consent deny returns access_denied redirect, and /oauth/revoke + role revocation invalidate tokens.
    const authDeny = await fetch(
      t.origin +
        '/oauth/authorize?' +
        new URLSearchParams({
          client_id: registered.client_id,
          redirect_uri: redirectUri,
          response_type: 'code',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          resource: t.origin + '/mcp',
          state: 'deny-state',
        }).toString(),
      { redirect: 'manual' },
    )
    const reqDeny = decodeURIComponent((authDeny.headers.get('location') ?? '').split('#')[1] ?? '')
    const denied = OAuthDecisionResult.parse(
      await ok(
        await fetch(t.origin + '/api/v1/oauth/request/decide', {
          method: 'POST',
          headers: {
            cookie: ownerCookie,
            origin: t.origin,
            'content-type': 'application/json',
            'X-Crawl-Session': freshSession,
          },
          body: JSON.stringify({ request: reqDeny, decision: 'deny' }),
        }),
      ),
    )
    const denyUrl = new URL(denied.redirectTo)
    assert.equal(denyUrl.searchParams.get('error'), 'access_denied')
    assert.equal(denyUrl.searchParams.get('state'), 'deny-state')

    // Confidential client + /oauth/revoke + membership role downgrade invalidation.
    const confReg = OAuthClientRegistrationResponse.parse(
      await (
        await fetch(t.origin + '/oauth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client_name: 'Cursor MCP',
            redirect_uris: ['cursor://anysphere.cursor-retrieval/oauth/callback'],
            token_endpoint_auth_method: 'client_secret_basic',
          }),
        })
      ).json(),
    )
    assert.ok(confReg.client_secret)
    const basicAuth =
      'Basic ' +
      Buffer.from(
        `${encodeURIComponent(confReg.client_id)}:${encodeURIComponent(confReg.client_secret)}`,
      ).toString('base64')

    const auth4 = await fetch(
      t.origin +
        '/oauth/authorize?' +
        new URLSearchParams({
          client_id: confReg.client_id,
          redirect_uri: 'cursor://anysphere.cursor-retrieval/oauth/callback',
          response_type: 'code',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          // Without a scope a program asks for a connection (tests/db/agent-oauth.test.ts).
          scope: 'audit:read',
          resource: t.origin + '/mcp',
        }).toString(),
      { redirect: 'manual' },
    )
    const req4 = decodeURIComponent((auth4.headers.get('location') ?? '').split('#')[1] ?? '')
    const dec4 = OAuthDecisionResult.parse(
      await ok(
        await fetch(t.origin + '/api/v1/oauth/request/decide', {
          method: 'POST',
          headers: {
            cookie: ownerCookie,
            origin: t.origin,
            'content-type': 'application/json',
            'X-Crawl-Session': freshSession,
          },
          body: JSON.stringify({
            request: req4,
            decision: 'approve',
            organizationId: org,
            workspaceId: a,
            domain: 'garten.example',
            scope: 'audit:read',
            confirmed: true,
          }),
        }),
      ),
    )
    const code4 = new URL(dec4.redirectTo).searchParams.get('code')!
    // Missing Basic secret fails 400 invalid_client, valid Basic auth succeeds.
    assert.equal(
      (
        await oauthFetchToken(t.origin, {
          grant_type: 'authorization_code',
          code: code4,
          client_id: confReg.client_id,
          redirect_uri: 'cursor://anysphere.cursor-retrieval/oauth/callback',
          code_verifier: verifier,
        })
      ).status,
      400,
    )
    const tok4 = OAuthTokenResponse.parse(
      await (
        await oauthFetchToken(
          t.origin,
          {
            grant_type: 'authorization_code',
            code: code4,
            redirect_uri: 'cursor://anysphere.cursor-retrieval/oauth/callback',
            code_verifier: verifier,
          },
          { Authorization: basicAuth },
        )
      ).json(),
    )

    // Revoking owner's membership role immediately invalidates OAuth token and restoring doesn't revive.
    const ownerSubRow = await pg.query<{ user_id: string }>(
      "SELECT user_id FROM app.membership WHERE organization_id=$1 AND role='owner' LIMIT 1",
      [org],
    )
    const ownerUserId = ownerSubRow.rows[0]!.user_id
    await pg.query("UPDATE app.membership SET role='admin' WHERE user_id=$1 AND organization_id=$2", [
      ownerUserId,
      org,
    ])
    await expectProblem(
      await fetch(t.origin + '/mcp', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + tok4.access_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'initialize' }),
      }),
      401,
    )
    await pg.query("UPDATE app.membership SET role='owner' WHERE user_id=$1 AND organization_id=$2", [
      ownerUserId,
      org,
    ])
    await expectProblem(
      await fetch(t.origin + '/mcp', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + tok4.access_token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'initialize' }),
      }),
      401,
    )

    // RFC 7009 /oauth/revoke accepts valid client revocation cleanly.
    const revokeEndpointRes = await fetch(t.origin + '/oauth/revoke', {
      method: 'POST',
      headers: {
        Authorization: basicAuth,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ token: tok4.refresh_token }).toString(),
    })
    assert.equal(revokeEndpointRes.status, 200)
  } finally {
    await pg.end()
  }
})
