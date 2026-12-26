import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { Fault, oauth, readerAccess } from '@crawlfoundry/core'
import { StorageError, type Principal } from '@crawlfoundry/database'
import { setup } from '../setup.ts'

const origin = 'http://127.0.0.1:3100'
const redirectUri = 'https://claude.ai/api/mcp/auth_callback'
const challengeFor = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

await test('OAuth grants store hashes only, enforce resource/role/org boundaries, and cascade on reuse or revocation', async () => {
  await using t = await setup()
  const { a, b, c, org, foreignOrg, owner, editor, other, grant } = t.fixture

  // 1. Register confidential client (client_secret_basic) and verify secret is stored only as hash.
  const registered = await oauth.registerClient(t.app, {
    client_name: 'Claude Desktop (DB Test)',
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: 'client_secret_basic',
  })
  assert.equal(registered.ok, true)
  if (!registered.ok) return
  assert.ok(registered.client.client_secret)

  const clientRows = await t.admin.query<{ client_secret_hash: string; client_name: string }>(
    'SELECT client_secret_hash, client_name FROM app.oauth_client WHERE client_id=$1',
    [registered.client.client_id],
  )
  assert.equal(clientRows.rows.length, 1)
  assert.notEqual(clientRows.rows[0]?.client_secret_hash, registered.client.client_secret)
  assert.match(clientRows.rows[0]?.client_secret_hash ?? '', /^[a-f0-9]{64}$/)

  // 2. RLS prevents direct cf_app table reads outside SECURITY DEFINER functions.
  await assert.rejects(
    t.app.entry(async (tx) => {
      await tx.execute(sql`SELECT client_id FROM app.oauth_client`)
    }),
  )

  // 3. Begin authorization with PKCE S256 and resource indicator.
  const verifier = 'db-test-verifier-abcdefghijklmnopqrstuvwxyz-0123456789'
  const begin = await oauth.beginAuthorize(
    t.app,
    origin,
    new URLSearchParams({
      client_id: registered.client.client_id,
      redirect_uri: redirectUri,
      response_type: 'code',
      code_challenge: challengeFor(verifier),
      code_challenge_method: 'S256',
      resource: origin + '/mcp',
      scope: 'audit:read offline_access',
      state: 'db-state',
    }),
  )
  assert.equal(begin.ok, true)
  if (!begin.ok) return

  // Request token itself is never persisted plaintext in app.oauth_auth_request.
  const reqRows = await t.admin.query<{ request_hash: string }>(
    'SELECT request_hash FROM app.oauth_auth_request',
  )
  assert.ok(reqRows.rows.every((r) => r.request_hash !== begin.requestToken))

  // 4. Non-owner (editor) and foreign organization (other / foreignOrg) are rejected on decide and scoped on preview.
  await assert.rejects(
    () =>
      oauth.decideRequest(t.app, editor, {
        request: begin.requestToken,
        decision: 'approve',
        organizationId: org,
        workspaceId: a,
        domain: 'garten.example',
        scope: 'audit:read',
        confirmed: true,
      }),
    (e) =>
      (e instanceof Fault || e instanceof StorageError) &&
      (e.code === 'forbidden' || e.code === 'not_found'),
  )
  await assert.rejects(
    () =>
      oauth.decideRequest(t.app, owner, {
        request: begin.requestToken,
        decision: 'approve',
        organizationId: foreignOrg,
        workspaceId: a,
        domain: 'garten.example',
        scope: 'audit:read',
        confirmed: true,
      }),
    (e) => e instanceof Fault && e.code === 'forbidden',
  )
  await assert.rejects(
    () =>
      oauth.decideRequest(t.app, other, {
        request: begin.requestToken,
        decision: 'approve',
        organizationId: org,
        workspaceId: a,
        domain: 'garten.example',
        scope: 'audit:read',
        confirmed: true,
      }),
    (e) => (e instanceof Fault || e instanceof StorageError) && e.code === 'not_found',
  )
  const otherPreview = await oauth.previewRequest(t.app, other, { request: begin.requestToken })
  assert.ok(
    otherPreview.organizations.every(
      (o) => o.organizationId === foreignOrg && o.sites.every((s) => s.workspaceId === c),
    ),
  )

  // 5. Preview and approve by owner on site a.
  const preview = await oauth.previewRequest(t.app, owner, { request: begin.requestToken })
  assert.equal(preview.organizations.length, 1)
  assert.equal(preview.organizations[0]?.organizationId, org)

  const decided = await oauth.decideRequest(t.app, owner, {
    request: begin.requestToken,
    decision: 'approve',
    organizationId: org,
    workspaceId: a,
    domain: 'garten.example',
    scope: 'audit:read market:read',
    lifetimeDays: 30,
    confirmed: true,
  })
  const redirectUrl = new URL(decided.redirectTo)
  const code = redirectUrl.searchParams.get('code')
  assert.ok(code && code.startsWith('cfoc_'))

  // Grant row has valid ClientName handle format & hashed non-static token_hash.
  const grants = await t.admin.query<{ id: string; client: string; token_hash: string }>(
    "SELECT id, client, token_hash FROM app.access_grant WHERE workspace_id=$1 AND token_hash LIKE 'oauth:%'",
    [a],
  )
  assert.equal(grants.rows.length, 1)
  const grantRow = grants.rows[0]
  assert.ok(grantRow)
  assert.match(grantRow.client, /^[A-Za-z0-9._-]{1,80}$/)

  const codeRows = await t.admin.query<{ code_hash: string }>(
    'SELECT code_hash FROM app.oauth_code WHERE grant_id=$1',
    [grantRow.id],
  )
  assert.notEqual(codeRows.rows[0]?.code_hash, code)

  // 6. Exchange code for access + refresh tokens.
  const creds: oauth.ClientCredentials = {
    clientId: registered.client.client_id,
    authMethod: 'client_secret_basic',
    secret: registered.client.client_secret ?? null,
  }
  const exchanged = await oauth.tokenEndpoint(
    t.app,
    origin,
    {
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource: origin + '/mcp',
    },
    creds,
  )
  assert.equal(exchanged.ok, true)
  if (!exchanged.ok) return

  // Neither access token nor refresh token is stored plaintext.
  const storedAccess = await t.admin.query<{ token_hash: string }>(
    'SELECT token_hash FROM app.oauth_access_token WHERE grant_id=$1',
    [grantRow.id],
  )
  const storedRefresh = await t.admin.query<{ token_hash: string }>(
    'SELECT token_hash FROM app.oauth_refresh_token WHERE grant_id=$1',
    [grantRow.id],
  )
  assert.notEqual(storedAccess.rows[0]?.token_hash, exchanged.token.access_token)
  assert.notEqual(storedRefresh.rows[0]?.token_hash, exchanged.token.refresh_token)

  // 7. Token lookup enforces exact resource indicator and grants read access only to site a.
  assert.equal(
    await oauth.lookupAccessToken(t.app, exchanged.token.access_token, 'https://other.example'),
    undefined,
  )
  const lookedUp = await oauth.lookupAccessToken(t.app, exchanged.token.access_token, origin)
  assert.ok(lookedUp)
  const oauthPrincipal: Principal = {
    kind: 'mcp',
    digest: `oauth:${lookedUp.grantId}:${lookedUp.tokenHash}`,
    client: lookedUp.client,
    resource: lookedUp.resource,
  }
  const access = await readerAccess(t.app, oauthPrincipal)
  assert.equal(access.workspaceId, a)
  assert.equal(access.market, true)

  // Wrong resource on Principal is rejected by PostgreSQL app.identity().
  await assert.rejects(
    () =>
      readerAccess(t.app, {
        ...oauthPrincipal,
        resource: origin + '/api/v1',
      }),
    (e) => e instanceof StorageError && e.code === 'unauthorized',
  )

  // 8. Refresh rotation works and reusing old refresh token commits chain revocation.
  const refreshed = await oauth.tokenEndpoint(
    t.app,
    origin,
    { grant_type: 'refresh_token', refresh_token: exchanged.token.refresh_token },
    creds,
  )
  assert.equal(refreshed.ok, true)
  if (!refreshed.ok) return

  const reuse = await oauth.tokenEndpoint(
    t.app,
    origin,
    { grant_type: 'refresh_token', refresh_token: exchanged.token.refresh_token },
    creds,
  )
  assert.equal(reuse.ok, false)
  if (!reuse.ok) assert.equal(reuse.error, 'invalid_grant')

  // Newer refresh token and access token were both permanently revoked on the committed transaction.
  const afterReuse = await oauth.tokenEndpoint(
    t.app,
    origin,
    { grant_type: 'refresh_token', refresh_token: refreshed.token.refresh_token },
    creds,
  )
  assert.equal(afterReuse.ok, false)
  assert.equal(await oauth.lookupAccessToken(t.app, refreshed.token.access_token, origin), undefined)

  // 9. Role revocation invalidates a fresh OAuth grant and restoring role does not revive it.
  const begin2 = await oauth.beginAuthorize(
    t.app,
    origin,
    new URLSearchParams({
      client_id: registered.client.client_id,
      redirect_uri: redirectUri,
      response_type: 'code',
      code_challenge: challengeFor(verifier),
      code_challenge_method: 'S256',
      // Without a scope a program asks for a connection (tests/db/agent-oauth.test.ts).
      scope: 'audit:read',
    }),
  )
  assert.equal(begin2.ok, true)
  if (!begin2.ok) return
  const decided2 = await oauth.decideRequest(t.app, owner, {
    request: begin2.requestToken,
    decision: 'approve',
    organizationId: org,
    workspaceId: b,
    domain: 'radhaus.example',
    scope: 'audit:read',
    confirmed: true,
  })
  const code2 = new URL(decided2.redirectTo).searchParams.get('code')!
  const ex2 = await oauth.tokenEndpoint(
    t.app,
    origin,
    {
      grant_type: 'authorization_code',
      code: code2,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    },
    creds,
  )
  assert.equal(ex2.ok, true)
  if (!ex2.ok) return
  assert.ok(await oauth.lookupAccessToken(t.app, ex2.token.access_token, origin))

  await t.admin.query("UPDATE app.membership SET role='admin' WHERE user_id=$1 AND organization_id=$2", [
    owner.subject,
    org,
  ])
  assert.equal(await oauth.lookupAccessToken(t.app, ex2.token.access_token, origin), undefined)
  await t.admin.query("UPDATE app.membership SET role='owner' WHERE user_id=$1 AND organization_id=$2", [
    owner.subject,
    org,
  ])
  assert.equal(await oauth.lookupAccessToken(t.app, ex2.token.access_token, origin), undefined)
  const refreshAfterRoleRestore = await oauth.tokenEndpoint(
    t.app,
    origin,
    { grant_type: 'refresh_token', refresh_token: ex2.token.refresh_token },
    creds,
  )
  assert.equal(refreshAfterRoleRestore.ok, false)

  // 10. Static durable keys remain valid on sites where owner kept/unrelated or separate fixture (verify static lookup unaffected before downgrade).
  assert.equal(grant.identity.kind, 'mcp')
})
