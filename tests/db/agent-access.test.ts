import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { ConnectionActivity } from '@crawlfoundry/contracts/agent/connections'
import { agentConnections, Fault } from '@crawlfoundry/core'
import { StorageError, type Principal } from '@crawlfoundry/database'
import { agentServer, everyRight, origin, type Reply } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'

// What a connection reaches, and what ends it (ADR 0020). tests/db/capabilities.test.ts
// asks every capability, this file asks the rules around them.
const code = (expected: string) => (error: unknown) =>
  (error instanceof Fault || error instanceof StorageError) && error.code === expected
const list = (site: string) => `/api/v1/sites/${site}/keywords`
const status = async (reply: Promise<Reply>) => (await reply).status
async function website(t: TestSystem, customer = t.fixture.customerA, domain = 'laden.example') {
  const id = randomUUID() as WorkspaceId
  await t.admin.query(
    'INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,$4)',
    [id, t.fixture.org, customer, domain],
  )
  return id
}
const tools = async (reply: Promise<Reply>) => {
  const { body } = await reply
  const { tools } = body.result as {
    tools: { name: string; annotations: Record<string, boolean>; _meta?: Record<string, unknown> }[]
  }
  return tools
}

await test('a key of one website keeps exactly what it had', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { grant, apiKey, a, org } = t.fixture
  const old = (key: typeof grant, path: string, init: RequestInit = {}, client = key.identity.client) =>
    server.request(path, {
      ...init,
      headers: {
        authorization: 'Bearer ' + key.token,
        ...(client && { 'x-crawl-client': client }),
        ...(init.method === 'POST' && {
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          'mcp-protocol-version': '2025-11-25',
        }),
      },
    })
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
  const answer = await old(grant, '/mcp', { method: 'POST', body })
  assert.equal(answer.status, 200)
  const names = [...(await answer.text()).matchAll(/"name":"([a-z_]+)"/g)].map(([, name]) => name)
  assert.ok(names.length > 0)
  for (const name of ['sites_list', 'keywords_list', 'keywords_save']) assert.ok(!names.includes(name))
  // Its name of the client still belongs to it.
  assert.equal((await old(grant, '/mcp', { method: 'POST', body }, 'another-client')).status, 401)
  assert.equal((await old(grant, '/mcp', { method: 'POST', body }, '')).status, 401)
  assert.equal((await old(apiKey, `/api/v1/workspaces/${a}/context`)).status, 200)
  for (const path of [
    '/api/v1/sites',
    list(a),
    `/api/v1/sites/${a}/overview`,
    `/api/v1/organizations/${org}/connections`,
    `/api/v1/workspaces/${a}/keywords`,
  ])
    assert.ok([401, 403, 404].includes((await old(apiKey, path)).status), path)
  const { rows } = await t.admin.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM app.grant_call WHERE grant_id=ANY($1)',
    [[grant.id, apiKey.id]],
  )
  assert.equal(rows[0]?.n, 0)
})

await test('without a sign-in every check says no and never leaves it open', async () => {
  await using t = await setup()
  const app = new Client({ connectionString: t.urls.app })
  await app.connect()
  try {
    await app.query('BEGIN')
    for (const credential of [
      '',
      JSON.stringify({ kind: 'schedule' }),
      JSON.stringify({ kind: 'mcp' }),
    ]) {
      await app.query(`SELECT set_config('cf.credential',$1,true)`, [credential])
      const { rows } = await app.query<{ channel: string; crawl: boolean; manage: boolean }>(
        'SELECT app.channel() AS channel,data.may_crawl($1) AS crawl,app.may_manage($1) AS manage',
        [t.fixture.a],
      )
      const channel = credential.includes('mcp') ? 'mcp' : 'none'
      assert.deepEqual(rows, [{ channel, crawl: false, manage: false }])
    }
  } finally {
    await app.end()
  }
})

await test('a connection follows its websites and its person', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, org, customerA, customerB, owner, editor, other, foreignOrg, customerC, c } = t.fixture
  const second = await website(t)
  const both = { sites: [a, second] }

  await suite.test('a closed area gives no website hints', async () => {
    const program = await server.connect('mcp', { ...both, rights: { audit: ['read'] } })
    for (const args of [{}, { site: c }, { site: randomUUID() }]) {
      const reply = await server.call(program, 'keywords_list', args)
      assert.equal(reply.status, 403)
      assert.equal(reply.body.error, 'forbidden')
      assert.doesNotMatch(reply.text, /garten\.example|laden\.example/)
    }
  })
  await suite.test('two websites need the name of one', async () => {
    const program = await server.connect('mcp', both)
    const without = await server.call(program, 'keywords_list', {})
    assert.equal(without.status, 400)
    // Both names are the program's own websites, so it may read them here.
    assert.deepEqual(without.body.fields, [
      { path: 'site', issue: 'required', allowed: ['garten.example', 'laden.example'] },
    ])
    for (const site of [second, 'laden.example'])
      assert.deepEqual((await server.call(program, 'keywords_list', { site })).body.site, {
        id: second,
        domain: 'laden.example',
      })
    assert.equal((await server.call(program, 'keywords_list', { site: 'radhaus.example' })).status, 404)
  })
  await suite.test('a website that changes its client leaves, the others stay', async () => {
    const program = await server.connect('api', both)
    const single = await server.connect('api', { sites: [second] })
    assert.equal(await status(server.rest(program, 'GET', list(second))), 200)
    await t.admin.query('UPDATE app.workspace SET customer_id=$1 WHERE id=$2', [customerB, second])
    assert.equal(await status(server.rest(program, 'GET', list(second))), 404)
    assert.equal(await status(server.rest(program, 'GET', list(a))), 200)
    assert.equal(await status(server.rest(single, 'GET', list(second))), 401)
    await t.admin.query('UPDATE app.workspace SET customer_id=$1 WHERE id=$2', [customerA, second])
    // Coming back does not open anything again.
    assert.equal(await status(server.rest(program, 'GET', list(second))), 404)
  })
  await suite.test('only an owner opens one, for one client at a time', async () => {
    await assert.rejects(server.connect('api', { person: editor }), code('forbidden'))
    await assert.rejects(
      server.connect('api', { person: other }),
      (error) => code('forbidden')(error) || code('not_found')(error),
    )
    for (const wrong of [
      { sites: [a, b] },
      { sites: [b] },
      { sites: [c] },
      { customer: customerC, sites: [c] },
    ])
      await assert.rejects(server.connect('api', wrong), code('not_found'))
    const programs: Principal[] = [
      { kind: 'api', digest: 'a'.repeat(64), client: '', resource: origin + '/api/v1' },
    ]
    for (const program of programs)
      await assert.rejects(server.connect('api', { person: program }), code('forbidden'))
  })
  await suite.test('narrowing, renaming and ending work at once', async () => {
    const program = await server.connect('api', { sites: [a] })
    const change = (input: Parameters<typeof agentConnections.changeConnection>[4]) =>
      agentConnections.changeConnection(t.app, owner, org, program.connection.id, input)
    assert.equal(program.connection.preset, 'buy')
    const renamed = await change({ label: 'Redaktion' })
    assert.deepEqual([renamed.label, renamed.preset], ['Redaktion', 'buy'])
    const narrowed = await change({ rights: { sites: ['read'], keywords: ['read'] } })
    assert.deepEqual(
      [narrowed.preset, narrowed.rights],
      ['custom', { sites: ['read'], keywords: ['read'] }],
    )
    const entry = { market: 'DE', language: 'de', keywords: [{ phrase: 'zaun' }] }
    assert.equal(await status(server.rest(program, 'GET', list(a))), 200)
    assert.equal(await status(server.rest(program, 'POST', list(a), entry)), 403)
    assert.equal(await status(server.rest(program, 'GET', '/api/v1/knowledge/topics')), 403)
    await change({ rights: everyRight })
    assert.equal(await status(server.rest(program, 'POST', list(a), entry)), 200)
    await assert.rejects(change({ sites: [b] }), code('not_found'))

    const activity = ConnectionActivity.parse(
      await agentConnections.connectionActivity(t.app, owner, org, program.connection.id),
    )
    assert.deepEqual(
      activity.changes.map(({ capability, outcome, siteId }) => [capability, outcome, siteId]),
      [
        ['keywords.add', 'ok', a],
        ['keywords.add', 'forbidden', a],
      ],
    )
    assert.ok(activity.reads.length > 0)
    await assert.rejects(
      agentConnections.connectionActivity(t.app, other, foreignOrg, program.connection.id),
      code('not_found'),
    )
    await server.end(program)
    assert.equal(await status(server.rest(program, 'GET', list(a))), 401)
    const { connections } = await agentConnections.listConnections(t.app, owner, org)
    assert.ok(connections.every(({ id }) => id !== program.connection.id))
  })
  await suite.test('a person who loses the role ends every connection', async () => {
    const program = await server.connect('mcp')
    assert.equal(await status(server.call(program, 'sites_list', {})), 200)
    await t.admin.query(
      `UPDATE app.membership SET role='admin' WHERE user_id=$1 AND organization_id=$2`,
      [owner.subject, org],
    )
    assert.equal(await status(server.call(program, 'sites_list', {})), 401)
    await t.admin.query(
      `UPDATE app.membership SET role='owner' WHERE user_id=$1 AND organization_id=$2`,
      [owner.subject, org],
    )
    assert.equal(await status(server.call(program, 'sites_list', {})), 401)
  })
})

await test('no program can manage connections', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { org } = t.fixture
  const program = await server.connect('api')
  const base = `/api/v1/organizations/${org}/connections`
  const own = `${base}/${program.connection.id}`
  for (const [method, path, body] of [
    ['GET', '/api/v1/connection-targets'],
    ['GET', base],
    ['GET', own + '/activity'],
    ['POST', own + '/change', { rights: everyRight }],
    ['POST', own + '/end', {}],
  ] as const)
    assert.ok([401, 403].includes(await status(server.rest(program, method, path, body))), path)
  const { rows } = await t.admin.query<{ names: string[] }>(
    `SELECT ARRAY(SELECT p.proname::text FROM pg_proc p WHERE p.pronamespace='app'::regnamespace
       AND p.proname IN ('write_connection','write_grant_rights','connection_view','grant_opens','grant_owner')
       AND has_function_privilege('cf_app',p.oid,'EXECUTE')) AS names`,
  )
  assert.deepEqual(rows[0]?.names, [])
})

await test('MCP offers the tools of the rights, all at once or few', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a } = t.fixture
  const program = await server.connect('mcp')
  const compact = program.address + '?tools=compact'

  await suite.test('hints tell reading, adding and changing apart', async () => {
    const all = await tools(server.rpc(program, 'tools/list'))
    const hints = Object.fromEntries(all.map(({ name, annotations }) => [name, annotations]))
    assert.equal(hints.keywords_list?.readOnlyHint, true)
    assert.equal(hints.project_remember?.destructiveHint, false)
    assert.equal(hints.keywords_save?.destructiveHint, true)
    // A public link and an e-mail leave the app.
    assert.deepEqual(
      ['reports_share', 'reports_send', 'keywords_save'].map((name) => hints[name]?.openWorldHint),
      [true, true, false],
    )
    const always = all.filter(({ _meta }) => _meta?.['anthropic/alwaysLoad']).map(({ name }) => name)
    assert.deepEqual(always, [
      'sites_list',
      'sites_overview',
      'project_context',
      'updates_list',
      'purchases_confirm',
      'seo_knowledge',
      'project_remember',
      'runs_get',
    ])
  })
  await suite.test('a connection that reads sees no other tools', async () => {
    const reading = await server.connect('mcp', { rights: { sites: ['read'], keywords: ['read'] } })
    const names = (await tools(server.rpc(reading, 'tools/list'))).map(({ name }) => name)
    assert.deepEqual(names, [
      'sites_list',
      'sites_overview',
      'project_context',
      'updates_list',
      'runs_get',
      'sites_card',
      'sites_connections',
      'sites_figures',
      'sites_my_records',
      'sites_connection_read',
      'sites_organization_read',
      'keywords_list',
      'keyword_groups_list',
      'keywords_site_read',
      'runs_organization_read',
      'exports_create',
      'exports_organization_read',
    ])
    assert.equal(await status(server.call(reading, 'keywords_save', { action: 'add' })), 403)
    const few = (await tools(server.rpc(reading, 'tools/list', {}, reading.address + '?tools=compact')))
      .map(({ name }) => name)
      .filter((name) => name.startsWith('tools_'))
    assert.deepEqual(few, ['tools_find', 'tools_read'])
  })
  await suite.test('few tools find and call the others by their consequence', async () => {
    const found = await server.call(program, 'tools_find', { search: 'keywords add' }, compact)
    const [first] = found.body.tools as { name: string; callWith: string; input?: object }[]
    assert.deepEqual([first?.name, first?.callWith], ['keywords_save', 'tools_change'])
    assert.ok(first?.input)
    const add = {
      name: 'keywords_save',
      input: { action: 'add', market: 'DE', language: 'de', keywords: [{ phrase: 'hecke' }] },
    }
    const wrong = await server.call(program, 'tools_read', add, compact)
    assert.deepEqual([wrong.status, wrong.body.fields], [400, [{ path: 'name', issue: 'other_tool' }]])
    assert.equal((await server.call(program, 'tools_change', add, compact)).status, 200)
    const read = await server.call(program, 'tools_read', { name: 'keywords_list' }, compact)
    assert.equal((read.body.page as { total: number }).total, 1)
    assert.equal((await server.rpc(program, 'tools/list', {}, program.address + '?tools=x')).status, 400)
  })
  await suite.test('a text of 150,000 characters fits, more than 1 MiB does not', async () => {
    const long = await server.call(program, 'project_remember', {
      category: 'fact',
      title: 'Lang',
      text: 'ü'.repeat(150_000),
    })
    // The limit of the entry answers, not the limit of the request.
    const field = { path: 'text', issue: 'too_big', maximum: 4000, unit: 'characters' }
    assert.deepEqual([long.status, long.body.fields], [400, [field]])
    assert.equal(await status(server.rpc(program, 'ping', { pad: 'x'.repeat(1_100_000) })), 413)
    const api = await server.connect('api')
    const path = `/api/v1/sites/${a}/knowledge/entries`
    const big = await server.rest(api, 'POST', path, { pad: 'x'.repeat(1_100_000) })
    assert.equal(big.status, 413)
    // Without a valid key nothing beyond the small limit is read.
    const token = 'cfk_' + 'a'.repeat(64)
    const pad = { pad: 'x'.repeat(100_000) }
    assert.equal(await status(server.rpc({ ...program, token }, 'ping', pad)), 401)
    assert.equal(await status(server.rest({ ...api, token }, 'POST', path, pad)), 401)
    // A stream does not tell its length, so it is checked like a large text.
    const streamed = await server.request('/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: new Blob([JSON.stringify(pad)]).stream(),
      duplex: 'half',
    } as RequestInit & { headers: Record<string, string> })
    assert.equal(streamed.status, 401)
  })
})

await test('REST distinguishes missing authorization, bad input and unknown objects', async () => {
  await using t = await setup()
  const { a } = t.fixture
  await t.admin.query('UPDATE app.workspace SET offline=false WHERE id=$1', [a])
  await using server = await agentServer(t)
  const program = await server.connect('api')
  const site = '/api/v1/sites/' + a
  for (const path of ['/me', '/sites', '/knowledge/topics'])
    assert.equal((await server.request('/api/v1' + path)).status, 401, path)
  assert.equal((await server.request('/api/v1/me', { headers: { cookie: 'owner' } })).status, 401)
  const path = site + '/audits/imports'
  assert.equal((await server.request(path, { method: 'POST' })).status, 401)
  const id = randomUUID()
  const post = (part: string, value: object) => server.rest(program, 'POST', site + part, value)
  assert.equal((await post('/audits/' + id + '/cancel', {})).status, 404)
  assert.equal((await post('/audits/' + id + '/rechecks/preview', { urls: ['/'] })).status, 404)
  assert.equal(
    (
      await post('/ai/lab/' + id + '/preview', {
        revision: 1,
        purpose: 'answers',
        count: 5,
      })
    ).status,
    404,
  )
  assert.equal((await server.rest(program, 'GET', site + '/reports/' + id + '/answers')).status, 404)
  assert.partialDeepStrictEqual((await post('/index/checks', { urls: ['/rosen'] })).body, {
    error: 'conflict',
    reason: 'not_connected',
    retry: 'no',
  })
  assert.equal((await server.rest(program, 'GET', site + '/index/pages/1')).status, 404)
  const imported = await server.rest(program, 'POST', path, {
    files: [{ path: '/', html: '<!doctype html><title>Garten</title><h1>Garten</h1>' }],
    requestId: randomUUID(),
  })
  assert.partialDeepStrictEqual(imported.body, {
    error: 'invalid_request',
    fields: [{ path: 'siteId', issue: 'offline_required' }],
  })
  for (const json of [true, false]) {
    const response = await server.request(path, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + program.token,
        ...(json && { 'Content-Type': 'application/json' }),
      },
      body: new TextEncoder().encode('{'),
    })
    assert.equal(response.status, 400)
    assert.partialDeepStrictEqual(await response.json(), {
      fields: [
        json ? { path: 'body', issue: 'invalid_json' } : { path: 'Content-Type', issue: 'required' },
      ],
    })
  }
})

await test('the description of the REST API names what the server offers', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const program = await server.connect('api')
  const { status, body } = await server.rest(program, 'GET', '/api/v1/openapi.json')
  assert.equal(status, 200)
  const doc = body as {
    openapi: string
    paths: Record<
      string,
      Record<string, { operationId: string; requestBody?: object; responses: object }>
    >
  }
  assert.match(doc.openapi, /^3\.1\./)
  const operations = Object.values(doc.paths).flatMap((path) => Object.values(path))
  const ids = operations.map(({ operationId }) => operationId)
  assert.equal(new Set(ids).size, ids.length)
  assert.ok(ids.includes('keywords.list'))
  const path = '/api/v1/workspaces/{workspaceId}/tasks/{packageId}/start'
  const start = doc.paths[path]?.post
  assert.partialDeepStrictEqual(start, {
    operationId: 'actions.start_session',
    security: [{ session: [] }],
  })
  assert.match(JSON.stringify(start?.requestBody), /"wallet"/)
  assert.match(JSON.stringify(start?.responses), /"wallet"/)
  const refused = await server.rest(
    program,
    'POST',
    `/api/v1/workspaces/${t.fixture.a}/tasks/${randomUUID()}/start`,
    {
      key: randomUUID(),
      maximumCents: 50,
      wallet: { proof: 'a'.repeat(64), expiresAt: Date.now() + 5000 },
    },
  )
  assert.equal(refused.status, 403)
  assert.equal(refused.body.reason, 'start_forbidden')
  const anonymous = await server.request('/api/v1/openapi.json')
  assert.equal(anonymous.status, 200)
})
