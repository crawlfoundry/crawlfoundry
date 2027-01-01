import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { presetRights, type ChangeConnection } from '@crawlfoundry/contracts/agent/connections'
import { agentConnections } from '@crawlfoundry/core'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { execute, type ConnectionCaller } from '@crawlfoundry/core/capabilities/execute'
import { knowledge } from '../../apps/server/src/seo-knowledge.ts'
import { codeFor } from '../../apps/server/src/transport.ts'
import type { Principal } from '@crawlfoundry/database'
import { agentServer, type Program } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'
import { change as closure } from './closure-fixture.ts'
import { handovers } from './handover.ts'
import { connect } from './shared-connection.ts'

await test('50 websites share one key, each call stays with its customer', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { org, customerA, customerB, owner, a, b, c } = t.fixture
  const add = async (count: number, offset: number) => {
    const { rows } = await t.admin.query<{ id: WorkspaceId }>(
      `INSERT INTO app.workspace(id,organization_id,customer_id,domain)
       SELECT gen_random_uuid(),$1,$2,'shop'||n||'.example' FROM generate_series(1+$3::int,$3::int+$4::int) n
       RETURNING id`,
      [org, customerA, offset, count],
    )
    return rows.map(({ id }) => id)
  }
  const sites = [a, b, ...(await add(48, 0))]
  const key = await connect(t, server.origin, 'selected', { sites })
  assert.equal(key.connection.sites.length, 50)
  const figures = await server.rest(
    key,
    'GET',
    '/api/v1/organizations/' + org + '/sites/figures?areas=audit&limit=50',
  )
  assert.equal((figures.body.data as { items: unknown[] }).items.length, 10)
  assert.partialDeepStrictEqual(figures.body.page, { total: 50 })
  assert.deepEqual(
    new Set(key.connection.sites.map((s) => s.customerId)),
    new Set([customerA, customerB]),
  )
  assert.equal((await agentConnections.listConnections(t.app, owner, org)).connections.length, 1)
  await assert.rejects(connect(t, server.origin, 'selected', { sites: [a, c] }), { code: 'not_found' })
  const read = (id: string) => server.rest(key, 'GET', '/api/v1/sites/' + id + '/keywords')
  for (const id of [a, b]) assert.equal((await read(id)).status, 200)
  assert.equal((await read(c)).status, 404)
  const first = await server.rest(key, 'GET', '/api/v1/me?site=' + a)
  assert.partialDeepStrictEqual(first.body.data, { id: key.connection.id, websites: [{ id: a }] })
  const me = await server.rest(key, 'GET', '/api/v1/me?site=' + b)
  assert.equal(me.status, 200)
  assert.partialDeepStrictEqual(me.body.data, { id: key.connection.id, websites: [{ id: b }] })
  const path = '/api/v1/organizations/' + org + '/customers'
  const missing = await server.rest(key, 'GET', path)
  assert.equal(missing.status, 400)
  assert.equal(missing.body.callWith, 'GET /api/v1/sites')
  const customers = await server.rest(key, 'GET', path + '?site=' + b)
  assert.equal(customers.status, 200)
  const data = customers.body.data as { items: { id: string }[] }
  assert.deepEqual(
    data.items.map(({ id }) => id),
    [customerB],
  )
  const legacy = await server.connect('api')
  assert.equal((await server.rest(legacy, 'GET', path)).status, 200)
  assert.equal((await server.rest(legacy, 'GET', '/api/v1/sites/' + b + '/keywords')).status, 404)
  await add(950, 48)
  const all = await connect(t, server.origin, 'allCurrent')
  assert.equal(all.connection.sites.length, 1000)
  assert.equal((await server.rest(all, 'GET', '/api/v1/sites/' + a + '/keywords')).status, 200)
  // A call looks up the website it names. The list and a wrong name still know all of them.
  const actor = await actorOf(t, all)
  const open = async (wanted?: string) =>
    (await agentConnections.openConnection(t.app, actor, wanted))?.sites.length
  assert.deepEqual([await open(a), await open(' SHOP1.example '), await open(c)], [1, 1, 1000])
  assert.equal(await open('\0'), 1000)
  await server.end(key)
  for (const id of [a, b]) assert.equal((await read(id)).status, 401)
})

// The sign-in of a key as the server reads it.
async function actorOf(
  t: Pick<TestSystem, 'admin'>,
  { connection, token }: Program,
): Promise<Principal> {
  const { rows } = await t.admin.query<{ client: string; resource: string }>(
    'SELECT client,resource FROM app.access_grant WHERE id=$1',
    [connection.id],
  )
  const { client, resource } = rows[0] ?? assert.fail()
  return { kind: 'api', digest: createHash('sha256').update(token).digest('hex'), client, resource }
}

await test('a file opens with the shared key for its own customer only', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, org } = t.fixture
  const key = await connect(t, server.origin, 'allCurrent')
  const other = await connect(t, server.origin, 'selected', { sites: [b] })
  const create = async (path: string, kind: string) => {
    const { status, body, text } = await server.rest(key, 'POST', path, { kind, format: 'csv' })
    assert.equal(status, 200, text)
    const { pathname, search } = new URL((body.data as { url: string }).url)
    return pathname + search
  }
  const get = async ({ token }: Program, path: string) =>
    (await server.request(path, { headers: { authorization: 'Bearer ' + token } })).status
  const file = await create(`/api/v1/sites/${a}/exports`, 'keywords.list')
  assert.equal(await get(key, file), 200)
  assert.equal(await get(other, file), 404)
  assert.equal(await get(key, file.replace(a, b)), 404)
  const team = await create(`/api/v1/organizations/${org}/exports?site=${a}`, 'automation.runs')
  assert.equal(await get(key, team), 200)
  assert.equal(await get(key, team.replace(a, b)), 404)
  assert.equal(await get(key, team.split('?')[0] ?? ''), 400)
  // The person behind the connection opens both in the browser.
  for (const path of [file, team])
    assert.equal((await server.request(path, { headers: { cookie: 'owner' } })).status, 200)
})

await test('moves, new customers, partial withdrawal and loss of ownership', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, org, customerA, customerB, owner } = t.fixture
  const selected = await connect(t, server.origin, 'selected', { sites: [a, b] })
  const current = await connect(t, server.origin, 'allCurrent')
  const future = await connect(t, server.origin, 'allIncludingFuture')
  const status = async (program: Program, id: string) =>
    (await server.rest(program, 'GET', '/api/v1/sites/' + id + '/keywords')).status
  const customer = randomUUID()
  const site = randomUUID() as WorkspaceId
  await t.admin.query('INSERT INTO app.customer(id,organization_id) VALUES ($1,$2)', [customer, org])
  const insert = (id: string, client: string, domain: string) =>
    t.admin.query(
      'INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES ($1,$2,$3,$4)',
      [id, org, client, domain],
    )
  await insert(site, customer, 'neu.example')
  assert.equal(await status(future, site), 200)
  const { rows } = await t.admin.query<{ rights: string[] }>(
    `SELECT array_agg(r.need ORDER BY r.need) AS rights FROM app.access_grant g
     JOIN app.grant_site t ON t.grant_id=g.id JOIN app.grant_right r ON r.grant_id=g.id
     WHERE g.parent_id=$1 AND t.workspace_id=$2 AND r.area='keywords'`,
    [future.connection.id, site],
  )
  assert.deepEqual(rows[0]?.rights, ['buy', 'delete', 'read', 'run', 'write'])
  assert.equal(await status(current, site), 404)
  assert.equal(await status(selected, site), 404)
  const move = (client: string) =>
    t.admin.query('UPDATE app.workspace SET customer_id=$1 WHERE id=$2', [client, a])
  await move(customerB)
  assert.equal(await status(selected, a), 404)
  assert.equal(await status(current, a), 200)
  assert.equal(await status(future, a), 200)
  await move(customerA)
  assert.equal(await status(selected, a), 404)
  await agentConnections.changeConnection(t.app, owner, org, future.connection.id, {
    removeCustomers: [customerB],
    removeSites: [site],
  })
  const later = randomUUID()
  await insert(later, customerB, 'spaeter.example')
  for (const id of [b, later, site]) assert.equal(await status(future, id), 404)
  assert.equal(await status(future, a), 200)
  await move(customerB)
  assert.equal(await status(future, a), 404)
  assert.equal(await status(current, a), 200)
  for (const role of ['admin', 'owner']) {
    await t.admin.query('UPDATE app.membership SET role=$1 WHERE user_id=$2 AND organization_id=$3', [
      role,
      owner.subject,
      org,
    ])
    assert.equal(await status(current, a), 401)
    assert.equal(await status(selected, b), 401)
  }
})

await test('a transfer to another organization removes the website from every selection', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { owner, org, other, foreignOrg, a, b } = t.fixture
  const keys = [
    await connect(t, server.origin, 'selected', { sites: [a, b] }),
    await connect(t, server.origin, 'allCurrent'),
    await connect(t, server.origin, 'allIncludingFuture'),
  ]
  await handovers(t).move([owner, org], [other, foreignOrg], b)
  for (const key of keys) {
    const reply = await server.rest(key, 'GET', '/api/v1/sites')
    assert.equal(reply.status, 200)
    assert.deepEqual(
      (reply.body.data as { items: { id: string }[] }).items.map((s) => s.id),
      [a],
    )
    assert.equal((await server.rest(key, 'GET', '/api/v1/sites/' + b + '/keywords')).status, 404)
  }
})

await test('figures authorize each website for both transports', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, org, foreignOrg } = t.fixture
  const path = (team: string) => '/api/v1/organizations/' + team + '/sites/figures?areas=audit'
  const rest = await connect(t, server.origin, 'selected', { sites: [a, b] })
  const mcp = await connect(t, server.origin, 'selected', { channel: 'mcp', sites: [a, b] })
  const response = await server.rest(rest, 'GET', path(org))
  assert.equal(response.status, 200)
  const rows = response.body.data as { items: { workspaceId: string }[] }
  assert.deepEqual(new Set(rows.items.map((row) => row.workspaceId)), new Set([a, b]))
  assert.equal((await server.rest(rest, 'GET', path(foreignOrg))).status, 404)
  const compared = await server.call(mcp, 'sites_figures', { areas: ['audit'] })
  assert.deepEqual(compared.body.data, rows)
  const first = await server.call(mcp, 'sites_figures', { areas: ['audit'], limit: 1 })
  const { next, total } = first.body.page as { next: string; total: number }
  assert.ok(next)
  assert.equal(total, 2)
  assert.deepEqual(first.body.data, { items: rows.items.slice(0, 1) })
  const second = await server.call(mcp, 'sites_figures', { areas: ['audit'], cursor: next, limit: 1 })
  assert.deepEqual(second.body.data, { items: rows.items.slice(1) })
  assert.partialDeepStrictEqual(second.body.page, { next: null, total: 2 })
  const limited = await server.rest(rest, 'GET', path(org) + '&limit=1')
  assert.deepEqual(limited.body.data, first.body.data)
  assert.partialDeepStrictEqual(limited.body.page, { total: 2 })
  await agentConnections.changeConnection(t.app, t.fixture.owner, org, mcp.connection.id, {
    removeSites: [b],
  })
  const remaining = await server.call(mcp, 'sites_figures', { areas: ['audit'] })
  assert.deepEqual(remaining.body.data, { items: rows.items.filter((row) => row.workspaceId === a) })

  // The directory was read just before one site was removed.
  const actor = await actorOf(t, rest)
  assert.ok(actor.kind === 'api')
  const directory = await agentConnections.openConnection(t.app, actor)
  assert.ok(directory)
  await agentConnections.changeConnection(t.app, t.fixture.owner, org, rest.connection.id, {
    removeSites: [b],
  })
  const figures = capabilities.capabilities.find((entry) => entry.id === 'sites.figures')
  assert.ok(figures)
  const caller: ConnectionCaller = {
    ...directory,
    db: t.app,
    actor,
    channel: 'api',
    origin: server.origin,
    knowledge,
    codeFor,
    purchases: new Proxy(
      {},
      { get: () => assert.fail('Figures are free') },
    ) as ConnectionCaller['purchases'],
  }
  const stale = await execute(caller, figures, { organization: org }, { areas: ['audit'] })
  const items = (stale.data as typeof rows).items
  assert.deepEqual(
    items.find((row) => row.workspaceId === a),
    rows.items.find((row) => row.workspaceId === a),
  )
  assert.deepEqual(
    items.find((row) => row.workspaceId === b),
    {
      workspaceId: b,
      domain: null,
      missing: 'no_right',
      areas: [{ area: 'audit', figures: [], asOf: null, missing: 'no_right' }],
    },
  )
})

await test('a website from another organization counts as new', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { owner, org, other, foreignOrg, c } = t.fixture
  const current = await connect(t, server.origin, 'allCurrent')
  const future = await connect(t, server.origin, 'allIncludingFuture')
  let site = c
  const status = async (program: Program) =>
    (await server.rest(program, 'GET', '/api/v1/sites/' + site + '/keywords')).status
  assert.equal(await status(future), 404)
  site = await handovers(t).move([other, foreignOrg], [owner, org], c)
  assert.deepEqual([await status(current), await status(future)], [404, 200])
  // Taken back by hand it stays away, whatever else changes on it.
  await agentConnections.changeConnection(t.app, owner, org, future.connection.id, {
    removeSites: [site],
  })
  await t.admin.query('UPDATE app.workspace SET organization_id=organization_id WHERE id=$1', [site])
  assert.equal(await status(future), 404)
})

await test('a program learns whether its new website is connected', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, customerB } = t.fixture
  // Without a name every website is a customer of its own.
  await t.admin.query('UPDATE app.customer SET name=NULL WHERE id=$1', [customerB])
  for (const [selection, connected] of [
    ['allCurrent', false],
    ['allIncludingFuture', true],
  ] as const) {
    const key = await connect(t, server.origin, selection, { channel: 'mcp' })
    for (const site of [a, b]) {
      const domain = `${selection}-${site.slice(0, 8)}.example`.toLowerCase()
      const made = await server.call(key, 'sites_save', { action: 'create', domain, site })
      assert.partialDeepStrictEqual(made.body, { data: { domain, connected } }, made.text)
      const seen = await server.call(key, 'sites_overview', { site: domain })
      assert.equal(seen.status, connected ? 200 : 404, seen.text)
    }
  }
})

await test('a customer grant cannot select further customers', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const key = await connect(t, server.origin, 'allCurrent')
  // An existing grant never changes its reach, whoever asks.
  await assert.rejects(
    t.admin.query("UPDATE app.access_grant SET selection='allCurrent' WHERE parent_id=$1", [
      key.connection.id,
    ]),
    { code: 'CF403' },
  )
  // The table refuses a new one of this kind.
  await assert.rejects(
    t.admin.query(
      `INSERT INTO app.access_grant SELECT (jsonb_populate_record(g,jsonb_build_object('id',gen_random_uuid(),
         'token_hash','child:'||gen_random_uuid(),'selection','allCurrent'))).* FROM app.access_grant g WHERE g.parent_id=$1`,
      [key.connection.id],
    ),
    { code: '23514', constraint: 'grant_selection' },
  )
})

await test('each selection can switch off its last website and resume the same grant', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { owner, org, a, b, customerB } = t.fixture
  for (const mode of ['selected', 'allCurrent', 'allIncludingFuture'] as const) {
    const key = await connect(t, server.origin, mode, mode === 'selected' ? { sites: [a, b] } : {})
    const change = (input: ChangeConnection) =>
      agentConnections.changeConnection(t.app, owner, org, key.connection.id, input)
    const off = await change({ removeSites: [a], removeCustomers: [customerB] })
    assert.deepEqual(off.sites, [])
    assert.deepEqual(off.excludedSites, [a])
    assert.deepEqual(off.excludedCustomers, [customerB])
    const one = await change({ restoreCustomers: [customerB] })
    assert.deepEqual(
      one.sites.map((s) => s.id),
      [b],
    )
    const both = await change({ restoreSites: [a] })
    assert.equal(both.id, key.connection.id)
    assert.deepEqual(both.excludedSites, [])
    for (const id of [a, b]) {
      assert.equal((await server.rest(key, 'GET', '/api/v1/sites/' + id + '/keywords')).status, 200)
    }
    const log = await agentConnections.connectionActivity(t.app, owner, org, key.connection.id)
    assert.equal(log.events.filter((e) => e.event === 'grant_changed').length, 3)
  }
})

await test('exceptions follow the site or the customer and survive reopening', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { owner, org, a, b, customerA, customerB } = t.fixture
  const key = await connect(t, server.origin, 'allIncludingFuture')
  const change = (input: ChangeConnection) =>
    agentConnections.changeConnection(t.app, owner, org, key.connection.id, input)
  const current = async () => {
    const { connections } = await agentConnections.listConnections(t.app, owner, org)
    return connections.find((x) => x.id === key.connection.id) ?? assert.fail()
  }
  await change({ removeSites: [a], removeCustomers: [customerB] })
  for (const customer of [customerB, customerA]) {
    await t.admin.query('UPDATE app.workspace SET customer_id=$1 WHERE id=$2', [customer, a])
    assert.deepEqual((await current()).sites, [])
  }
  const later = randomUUID()
  await t.admin.query(
    'INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES ($1,$2,$3,$4)',
    [later, org, customerB, 'later.example'],
  )
  const archive = async (target: string) => {
    for (const action of ['archive', 'restore']) {
      assert.partialDeepStrictEqual(await closure(t, owner, org, { action, kind: 'site', target }), {
        action,
      })
    }
  }
  await archive(a)
  await archive(b)
  assert.deepEqual((await current()).sites, [])
  assert.deepEqual((await current()).excludedSites, [a])
  const restored = await change({ restoreCustomers: [customerB] })
  assert.deepEqual(new Set(restored.sites.map((s) => s.id)), new Set([b, later]))
  const target = { kind: 'site', target: b }
  await closure(t, owner, org, { ...target, action: 'archive' })
  const during = await connect(t, server.origin, 'allIncludingFuture')
  assert.ok(!during.connection.sites.some((s) => s.id === b))
  await closure(t, owner, org, { ...target, action: 'restore' })
  assert.equal((await server.rest(during, 'GET', '/api/v1/sites/' + b + '/keywords')).status, 200)
  assert.ok((await current()).sites.some((s) => s.id === b))
  assert.deepEqual((await current()).excludedSites, [a])
})

await test('a handover changes nothing for programs before both sides agree', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { owner, other, org, foreignOrg, a } = t.fixture
  const { act, claimed } = handovers(t)
  const before = await connect(t, server.origin, 'allIncludingFuture')
  const proof = await claimed([owner, org], [other, foreignOrg], a)
  const during = await connect(t, server.origin, 'allIncludingFuture')
  const open = async () => {
    for (const key of [before, during])
      assert.equal((await server.rest(key, 'GET', '/api/v1/sites/' + a + '/keywords')).status, 200)
  }
  await open()
  assert.equal((await act([owner, org], { action: 'withdraw', id: proof.id })).action, 'withdraw')
  await open()
})

await test('a replacement narrows immediately and a whole customer follows new websites', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { owner, org, a, b, customerA, customerB } = t.fixture
  const key = await connect(t, server.origin, 'selected', { sites: [a] })
  const change = (input: ChangeConnection) =>
    agentConnections.changeConnection(t.app, owner, org, key.connection.id, input)
  const status = async (site: string) =>
    (await server.rest(key, 'GET', '/api/v1/sites/' + site + '/keywords')).status
  assert.equal(await status(b), 404)
  await change({ selection: 'allIncludingFuture' })
  assert.equal(await status(b), 200)
  await change({ selection: 'selected', sites: [a] })
  assert.equal(await status(b), 404)
  await change({ selection: 'selected', customers: [customerA], sites: [b] })
  const later = async (customer: string) => {
    const id = randomUUID()
    await t.admin.query(
      'INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES ($1,$2,$3,$4)',
      [id, org, customer, id + '.example'],
    )
    return id
  }
  assert.equal(await status(await later(customerA)), 200)
  assert.equal(await status(await later(customerB)), 404)
  assert.equal(await status(b), 200)
  const view = await agentConnections.listConnections(t.app, owner, org)
  const find = (id: string) => view.customers.find((c) => c.customerId === id)
  assert.deepEqual(find(customerA)?.access, [
    { connectionId: key.connection.id, reason: 'customer', partial: false },
  ])
  assert.deepEqual(find(customerB)?.access, [
    { connectionId: key.connection.id, reason: 'site', partial: true },
  ])
})

await test('both kinds of key start with their exceptions and reject foreign rules', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { owner, org, a, b, c, customerB, customerC } = t.fixture
  for (const kind of ['api', 'mcp'] as const) {
    const create = (excludedSites: WorkspaceId[], excludedCustomers: string[]) =>
      agentConnections.createConnection(t.app, owner, org, server.origin, {
        label: 'Reader',
        kind,
        lifetimeDays: null,
        requestId: randomUUID(),
        selection: 'allIncludingFuture',
        rights: presetRights('view'),
        excludedSites,
        excludedCustomers,
      })
    await assert.rejects(create([c], [customerB]), { code: 'not_found' })
    await assert.rejects(create([a], [customerC]), { code: 'not_found' })
    const { connection } = await create([a], [customerB])
    assert.deepEqual(connection.sites, [])
    assert.deepEqual(connection.excludedSites, [a])
    assert.deepEqual(connection.excludedCustomers, [customerB])
    const enabled = await agentConnections.changeConnection(t.app, owner, org, connection.id, {
      restoreCustomers: [customerB],
    })
    assert.deepEqual(
      enabled.sites.map((s) => s.id),
      [b],
    )
  }
})

await test('scope changes serialize and cannot be made by programs or on ended grants', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { owner, editor, other, org, foreignOrg, a, b, customerC } = t.fixture
  const key = await connect(t, server.origin, 'allIncludingFuture')
  const change = (input: ChangeConnection, actor: Principal = owner, team = org) =>
    agentConnections.changeConnection(t.app, actor, team, key.connection.id, input)
  await change({ removeSites: [a] })
  const enable = { restoreSites: [a] }
  const program = await actorOf(t, key)
  await assert.rejects(change(enable, program), { code: 'forbidden' })
  await assert.rejects(change(enable, editor), { code: 'forbidden' })
  await assert.rejects(change(enable, other, foreignOrg), { code: 'not_found' })
  await assert.rejects(change({ selection: 'selected', customers: [customerC] }), { code: 'not_found' })
  await assert.rejects(
    t.app.write(program, (tx) =>
      tx.execute(
        sql`SELECT app.change_connection(${org},${key.connection.id},${JSON.stringify(enable)}::jsonb)`,
      ),
    ),
    { code: 'forbidden' },
  )
  await Promise.all([change(enable), change({ removeSites: [b] })])
  const list = await agentConnections.listConnections(t.app, owner, org)
  assert.deepEqual(list.connections[0]?.excludedSites, [b])
  assert.deepEqual(
    list.connections[0]?.sites.map((s) => s.id),
    [a],
  )
  await server.end(key)
  await assert.rejects(change({ restoreSites: [b] }), { code: 'not_found' })
  const expired = await connect(t, server.origin, 'selected', { sites: [a] })
  await t.admin.query('UPDATE app.access_grant SET expires_at=now() WHERE id=$1', [
    expired.connection.id,
  ])
  await assert.rejects(
    agentConnections.changeConnection(t.app, owner, org, expired.connection.id, {
      selection: 'allIncludingFuture',
    }),
    { code: 'not_found' },
  )
})

await test('the directory only names visible customers and drops revoked assignments', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { editor, owner, org, customerA, customerB, b } = t.fixture
  const key = await connect(t, server.origin, 'allIncludingFuture')
  await agentConnections.changeConnection(t.app, owner, org, key.connection.id, { removeSites: [b] })
  const hidden = await connect(t, server.origin, 'selected', { sites: [b] })
  const list = () => agentConnections.listConnections(t.app, editor, org)
  const view = await list()
  assert.equal(view.canChange, false)
  assert.deepEqual(
    view.customers.map((c) => c.customerId),
    [customerA],
  )
  assert.deepEqual(view.spending, [])
  assert.deepEqual(view.customers[0]?.sites[0]?.access, [
    { connectionId: key.connection.id, reason: 'everywhere' },
  ])
  for (const id of [b, customerB, hidden.connection.id]) assert.ok(!JSON.stringify(view).includes(id))
  await t.admin.query('DELETE FROM app.assignment WHERE user_id=$1 AND organization_id=$2', [
    editor.subject,
    org,
  ])
  await assert.rejects(list(), { code: 'forbidden' })
})

await test('one directory contains fifty customers and a thousand sites', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { org, owner } = t.fixture
  await t.admin.query(
    `INSERT INTO app.customer(id,organization_id) SELECT gen_random_uuid(),$1 FROM generate_series(1,48)`,
    [org],
  )
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain)
     SELECT gen_random_uuid(),$1,c.id,'shop'||c.n||'-'||i||'.example'
     FROM (SELECT id,row_number() OVER (ORDER BY id) AS n FROM app.customer WHERE organization_id=$1) c
     CROSS JOIN generate_series(1,20) i WHERE (c.n-1)*20+i<=998`,
    [org],
  )
  await connect(t, server.origin, 'allIncludingFuture')
  const view = await agentConnections.listConnections(t.app, owner, org)
  assert.equal(view.customers.length, 50)
  assert.equal(view.customers.flatMap((c) => c.sites).length, 1000)
  assert.ok(view.customers.every((c) => c.sites.every((s) => s.access.length === 1)))
})
