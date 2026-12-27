import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { presetRights, programOf } from '@crawlfoundry/contracts/agent/connections'
import { agentConnections, Fault, oauth } from '@crawlfoundry/core'
import { StorageError } from '@crawlfoundry/database'
import { agentServer, origin } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'

// Signing in from a program with the scope mcp: one connection for one client, bound to
// the exact address the program asked for.
const redirectUri = 'https://claude.ai/api/mcp/auth_callback'
const verifier = 'agent-oauth-verifier-abcdefghijklmnopqrstuvwxyz-0123456789'
const challenge = createHash('sha256').update(verifier).digest('base64url')
const code = (expected: string) => (error: unknown) =>
  (error instanceof Fault || error instanceof StorageError) && error.code === expected

async function client(t: TestSystem) {
  const made = await oauth.registerClient(t.app, {
    client_name: 'Claude Code',
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: 'none',
  })
  assert.ok(made.ok)
  return made.client.client_id
}
const begin = (t: TestSystem, clientId: string, resource: string | null, scope: string | null) =>
  oauth.beginAuthorize(
    t.app,
    origin,
    new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'back',
      ...(resource !== null && { resource }),
      ...(scope !== null && { scope }),
    }),
  )
async function ask(...input: Parameters<typeof begin>) {
  const asked = await begin(...input)
  assert.ok(asked.ok, JSON.stringify(asked))
  return asked.requestToken
}

await test('signing in with the scope mcp', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, org, foreignOrg, customerA, customerB, owner, editor, other } = t.fixture
  const clientId = await client(t)
  const scope = 'mcp offline_access'
  const choice = {
    label: 'Claude Code',
    customerId: customerA,
    sites: [a],
    rights: presetRights('work'),
    lifetimeDays: null,
    confirmed: true as const,
    organizationId: org,
  }
  const approve = (request: string, more: Partial<typeof choice> = {}, person = owner) =>
    agentConnections.approveConnection(t.app, person, { ...choice, ...more, request })
  const trade = async (redirectTo: string, resource: string) => {
    const url = new URL(redirectTo)
    assert.equal(url.searchParams.get('state'), 'back')
    const token = url.searchParams.get('code')
    assert.ok(token)
    const traded = await oauth.tokenEndpoint(
      t.app,
      origin,
      {
        grant_type: 'authorization_code',
        code: token,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource,
      },
      { clientId, authMethod: 'none', secret: null },
    )
    assert.ok(traded.ok, JSON.stringify(traded))
    return traded.token
  }
  // The status of tools/list with a token at an address.
  async function reach(token: string, address: string) {
    const answer = await server.request(address, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-protocol-version': '2025-11-25',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })
    return { status: answer.status, challenge: answer.headers.get('www-authenticate') }
  }

  await suite.test('the address names its own metadata', async () => {
    for (const path of ['/mcp', '/mcp/' + customerA]) {
      const refused = await reach('cfoa_' + '0'.repeat(64), path)
      assert.equal(refused.status, 401)
      const metadata = `/.well-known/oauth-protected-resource${path}`
      assert.ok(refused.challenge?.includes(origin + metadata), refused.challenge ?? '')
      const described = (await (await server.request(metadata)).json()) as { resource: string }
      assert.equal(described.resource, origin + path)
    }
    assert.equal((await reach('cfoa_' + '0'.repeat(64), '/mcp/nobody')).status, 404)
  })
  await suite.test('a request holds one kind of access and one known address', async () => {
    const wrong = [
      [origin + '/mcp', 'mcp audit:read', 'invalid_scope'],
      [origin + '/mcp/' + customerA, 'audit:read offline_access', 'invalid_scope'],
      [origin + '/mcp/x', scope, 'invalid_target'],
      [origin + '/mcp?tools=other', scope, 'invalid_target'],
      ['https://other.example/mcp', scope, 'invalid_target'],
    ] as const
    for (const [resource, wanted, error] of wrong) {
      const refused = await begin(t, clientId, resource, wanted)
      assert.equal(refused.ok ? null : refused.error, error)
    }
  })
  await suite.test('the address of a client takes only this client', async () => {
    const resource = origin + '/mcp/' + customerA
    const request = await ask(t, clientId, resource, null)
    const seen = await agentConnections.connectRequest(t.app, owner, { request })
    assert.equal(seen.customerId, customerA)
    assert.deepEqual(
      seen.organizations.flatMap(({ customers }) => customers.map(({ customerId }) => customerId)),
      [customerA],
    )
    // The screen for a key of one website cannot answer it.
    await assert.rejects(
      oauth.decideRequest(t.app, owner, {
        request,
        decision: 'approve',
        organizationId: org,
        workspaceId: a,
        domain: 'garten.example',
        scope: 'audit:read',
        confirmed: true,
      }),
    )
    await assert.rejects(approve(request, { customerId: customerB, sites: [b] }), code('forbidden'))
    await assert.rejects(approve(request, {}, editor), code('forbidden'))
    await assert.rejects(approve(request, { organizationId: foreignOrg }, other))

    const token = await trade((await approve(request)).redirectTo, resource)
    assert.equal(token.scope, scope)
    assert.equal((await reach(token.access_token, '/mcp/' + customerA)).status, 200)
    assert.equal((await reach(token.access_token, '/mcp')).status, 401)
    assert.equal((await reach(token.access_token, '/mcp/' + customerB)).status, 401)
    // Approving twice is not possible.
    await assert.rejects(approve(request), code('detail_expired'))
  })
  await suite.test('it renews for 90 days without use, changes at once and ends', async () => {
    // Some programs name the whole address they were given. It is the same access.
    const compact = origin + '/mcp?tools=compact'
    const token = await trade(
      (await approve(await ask(t, clientId, compact, scope))).redirectTo,
      compact,
    )
    assert.equal((await reach(token.access_token, '/mcp?tools=compact')).status, 200)
    assert.equal((await reach(token.access_token, '/mcp')).status, 200)
    const {
      rows: [stored],
    } = await t.admin.query<{ id: string; days: number }>(
      `SELECT r.grant_id AS id,round(extract(epoch FROM r.expires_at-now())/86400)::int AS days
       FROM app.oauth_refresh_token r JOIN app.access_grant g ON g.id=r.grant_id WHERE g.resource=$1
         AND g.customer_id IS NOT NULL`,
      [origin + '/mcp'],
    )
    assert.ok(stored)
    assert.equal(stored.days, 90)
    const renewed = await oauth.tokenEndpoint(
      t.app,
      origin,
      { grant_type: 'refresh_token', refresh_token: token.refresh_token },
      { clientId, authMethod: 'none', secret: null },
    )
    assert.ok(renewed.ok)
    assert.equal((await reach(renewed.token.access_token, '/mcp')).status, 200)
    const { connections } = await agentConnections.listConnections(t.app, owner, org)
    const entry = connections.find(({ id }) => id === stored.id)
    assert.deepEqual([entry?.label, entry?.preset, entry?.kind], ['Claude Code', 'work', 'mcp'])
    await agentConnections.endConnection(t.app, owner, org, stored.id)
    assert.equal((await reach(renewed.token.access_token, '/mcp')).status, 401)
    const ended = await oauth.tokenEndpoint(
      t.app,
      origin,
      { grant_type: 'refresh_token', refresh_token: renewed.token.refresh_token },
      { clientId, authMethod: 'none', secret: null },
    )
    assert.equal(ended.ok ? null : ended.error, 'invalid_grant')
  })
  await suite.test('the page of the owner knows the program and its number', async () => {
    const list = async () =>
      (await agentConnections.listConnections(t.app, owner, org)).connections.sort(
        (x, y) => x.number - y.number,
      )
    // Two connections were opened so far, and the second has ended.
    assert.deepEqual(
      (await list()).map(({ number }) => number),
      [1],
    )
    const request = await ask(t, clientId, origin + '/mcp', scope)
    const { redirectTo } = await approve(request)
    const opened = (await list()).at(-1)
    assert.ok(opened)
    assert.equal(opened.number, 3)
    assert.deepEqual(opened.client, {
      name: 'Claude Code',
      redirects: [redirectUri],
      // Nobody calls it connected before the program has its token.
      ready: false,
    })
    await trade(redirectTo, origin + '/mcp')
    assert.equal((await list()).at(-1)?.client?.ready, true)
    await agentConnections.endConnection(t.app, owner, org, opened.id)
    // A number is never given twice.
    await approve(await ask(t, clientId, origin + '/mcp', scope))
    assert.equal((await list()).at(-1)?.number, 4)
  })
  await suite.test('one OAuth sign-in reaches two customers only at the general address', async () => {
    const resource = origin + '/mcp'
    const allow = (request: string) =>
      agentConnections.approveConnection(t.app, owner, {
        request,
        organizationId: org,
        label: 'Agency',
        selection: 'selected',
        sites: [a, b],
        rights: presetRights('view'),
        lifetimeDays: null,
        confirmed: true,
      })
    await assert.rejects(
      allow(await ask(t, clientId, resource + '/' + customerA, scope)),
      code('forbidden'),
    )
    const approved = await allow(await ask(t, clientId, resource, scope))
    const token = await trade(approved.redirectTo, resource)
    const { connections } = await agentConnections.listConnections(t.app, owner, org)
    const connection = connections.find((entry) => entry.label === 'Agency')
    assert.ok(connection?.client?.ready)
    const program = { channel: 'mcp' as const, token: token.access_token, connection, address: '/mcp' }
    const listed = await server.call(program, 'sites_list', {})
    assert.equal(listed.status, 200)
    const data = listed.body.data as { items: { id: string }[] }
    assert.deepEqual(new Set(data.items.map((row) => row.id)), new Set([a, b]))
    for (const site of ['garten.example', b]) {
      assert.equal((await server.call(program, 'keywords_list', { site })).status, 200)
      const missing = await server.call(program, 'keywords_list', {})
      assert.equal(missing.status, 400)
      assert.match(missing.text, /sites_list/)
    }
    await server.end(program)
    assert.equal((await reach(token.access_token, '/mcp')).status, 401)
  })
  await suite.test(
    'consent excludes a customer before the first call and keeps the sign-in',
    async () => {
      const resource = origin + '/mcp'
      const { redirectTo } = await agentConnections.approveConnection(t.app, owner, {
        request: await ask(t, clientId, resource, scope),
        organizationId: org,
        label: 'Limited',
        selection: 'allIncludingFuture',
        excludedCustomers: [customerB],
        rights: presetRights('view'),
        lifetimeDays: null,
        confirmed: true,
      })
      const { access_token: token } = await trade(redirectTo, resource)
      const { connections } = await agentConnections.listConnections(t.app, owner, org)
      const connection = connections.find((entry) => entry.label === 'Limited')
      assert.ok(connection?.client?.ready)
      const program = { channel: 'mcp' as const, token, connection, address: '/mcp' }
      const read = async () => (await server.call(program, 'keywords_list', { site: b })).status
      assert.equal(await read(), 404)
      await agentConnections.changeConnection(t.app, owner, org, connection.id, {
        restoreCustomers: [customerB],
      })
      assert.equal(await read(), 200)
      await server.end(program)
    },
  )
  await suite.test('without the right the request names the people to ask', async () => {
    const request = await ask(t, clientId, origin + '/mcp', scope)
    const seen = await agentConnections.connectRequest(t.app, editor, { request })
    assert.deepEqual([seen.organizations, seen.missing], [[], 'owner'])
    const {
      rows: [team],
    } = await t.admin.query<{ name: string; owner: string }>(
      `SELECT o.name,u.name AS owner FROM app.organization o JOIN auth."user" u ON u.id=$2 WHERE o.id=$1`,
      [org, owner.subject],
    )
    assert.deepEqual(seen.helpers, [{ name: team?.name, owners: [team?.owner] }])
    // A client learns whose app this is, but no names.
    await t.admin.query(
      `UPDATE app.membership SET level='customer' WHERE user_id=$1 AND organization_id=$2`,
      [editor.subject, org],
    )
    const client = await agentConnections.connectRequest(t.app, editor, { request })
    assert.deepEqual(client.helpers, [{ name: team?.name, owners: [] }])
    // The address of a client this owner does not have.
    const foreign = await agentConnections.connectRequest(t.app, other, {
      request: await ask(t, clientId, origin + '/mcp/' + customerA, scope),
    })
    assert.deepEqual([foreign.organizations, foreign.missing], [[], 'customer'])
  })
})

await test('a program is known by the address it returns to, not by its name', () => {
  for (const [name, redirect, id, place, host] of [
    ['Anything', 'https://claude.ai/api/mcp/auth_callback', 'claude', 'known', 'claude.ai'],
    [
      'Claude',
      'https://claude.ai.evil.example/api/mcp/auth_callback',
      null,
      'foreign',
      'claude.ai.evil.example',
    ],
    ['Claude', 'https://claude.ai/other', null, 'foreign', 'claude.ai'],
    [
      'ChatGPT',
      'https://chatgpt.com/connector_platform_oauth_redirect',
      'chatgpt',
      'known',
      'chatgpt.com',
    ],
    ['ChatGPT', 'https://chatgpt.com/connector/oauth/abc', 'chatgpt', 'known', 'chatgpt.com'],
    ['Claude Code (x)', 'http://localhost:4711/callback', 'claude_code', 'computer', 'localhost:4711'],
    ['Codex', 'http://127.0.0.1:4711/callback/a', 'codex', 'computer', '127.0.0.1:4711'],
    ['Something', 'http://localhost:4711/callback', null, 'computer', 'localhost:4711'],
  ] as const)
    assert.deepEqual(programOf(name, redirect), { id, place, host }, redirect)
})
