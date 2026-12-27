// The reach of a connection under attack: moves, archives, transfers and changes in every order.
// Nothing may open a website that the owner switched off or never chose.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { sql } from 'drizzle-orm'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  presetRights,
  type ChangeConnection,
  type CreateConnection,
} from '@crawlfoundry/contracts/agent/connections'
import { agentConnections } from '@crawlfoundry/core'
import { organizations, type Principal } from '@crawlfoundry/database'
import { agentServer, type Program } from '../agent.ts'
import { setup } from '../setup.ts'
import { change as closure } from './closure-fixture.ts'
import { handovers } from './handover.ts'

type Rules = Pick<
  CreateConnection,
  'selection' | 'sites' | 'customers' | 'excludedSites' | 'excludedCustomers'
>

async function reach(resources: AsyncDisposableStack) {
  const t = resources.use(await setup())
  const server = resources.use(await agentServer(t))
  const { owner, editor, org, customerA, customerB } = t.fixture
  await t.admin.query(
    `UPDATE app.customer SET name=CASE id WHEN $1::uuid THEN 'Garten' ELSE 'Laden' END WHERE id=ANY($2)`,
    [customerA, [customerA, customerB]],
  )
  const start = async (rules: Rules, kind: 'api' | 'mcp' = 'api'): Promise<Program> => {
    const made = await agentConnections.createConnection(t.app, owner, org, server.origin, {
      ...{ kind, label: 'Reach', rights: presetRights('buy'), lifetimeDays: null },
      requestId: randomUUID(),
      ...rules,
    })
    return { ...made, channel: kind, address: new URL(made.resource).pathname }
  }
  const change = (key: Program, input: ChangeConnection) =>
    agentConnections.changeConnection(t.app, owner, org, key.connection.id, input)
  const list = (person: Principal = owner) => agentConnections.listConnections(t.app, person, org)
  const entry = async (key: Program) =>
    (await list()).connections.find((c) => c.id === key.connection.id) ?? assert.fail()
  const status = async (key: Program, site: string) =>
    (await server.rest(key, 'GET', `/api/v1/sites/${site}/keywords`)).status
  async function customer(name: string | null) {
    const id = randomUUID()
    await t.admin.query('INSERT INTO app.customer(id,organization_id,name) VALUES($1,$2,$3)', [
      id,
      org,
      name,
    ])
    return id
  }
  async function site(owned: string) {
    const id = WorkspaceId.parse(randomUUID())
    await t.admin.query(
      'INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,$4)',
      [id, org, owned, id + '.example'],
    )
    return id
  }
  // The real command, made by an admin who may not change any connection.
  async function move(workspaceId: WorkspaceId, customerId: string) {
    await t.admin.query(
      `UPDATE app.membership SET role='admin',level='manage',scope='all' WHERE user_id=$1 AND organization_id=$2 AND role<>'admin'`,
      [editor.subject, org],
    )
    const info = (await t.app.read(editor, (tx) => organizations.info(tx, org))) ?? assert.fail()
    const done = await t.app.write({ ...editor, expectedAccess: info.accessRevision }, (tx) =>
      organizations.change(
        tx,
        info,
        { action: 'assign', workspaceId, customerId },
        null,
        () => ({}),
        randomUUID(),
      ),
    )
    assert.ok(!('error' in done), JSON.stringify(done))
  }
  const shut = async (action: 'archive' | 'restore' | 'delete', target: string, kind = 'site') =>
    assert.partialDeepStrictEqual(await closure(t, owner, org, { action, kind, target }), { action })
  return { ...t, server, start, change, list, entry, status, customer, site, move, shut }
}

const cases =
  (suite: TestContext) => (name: string, run: (t: Awaited<ReturnType<typeof reach>>) => unknown) =>
    suite.test(name, async () => {
      await using resources = new AsyncDisposableStack()
      await run(await reach(resources))
    })

await test('a switched-off customer keeps its websites off when they move', async (suite) => {
  const check = cases(suite)
  await check('an admin cannot open them again', async (t) => {
    const { a, b, org, owner, customerA, customerB } = t.fixture
    const all = await t.start({ selection: 'allIncludingFuture' })
    const whole = await t.start({ selection: 'selected', customers: [customerA, customerB] })
    const fixed = await t.start({ selection: 'allCurrent' })
    const keys = [all, whole, fixed]
    for (const key of keys) await t.change(key, { removeCustomers: [customerB] })
    await t.move(b, customerA)
    for (const key of keys) {
      assert.equal(await t.status(key, b), 404)
      assert.equal(await t.status(key, a), 200)
    }
    // The website is off by itself now. The customer it left can come back without it.
    for (const key of [all, whole]) {
      assert.deepEqual((await t.entry(key)).excludedSites, [b])
      const { events } = await agentConnections.connectionActivity(t.app, owner, org, key.connection.id)
      assert.equal(events.filter((e) => e.event === 'grant_changed').length, 2)
      await t.change(key, { restoreCustomers: [customerB] })
      assert.equal(await t.status(key, b), 404)
      await t.change(key, { restoreSites: [b] })
      assert.equal(await t.status(key, b), 200)
    }
  })
  await check('a website without a named customer stays off as well', async (t) => {
    const { customerA } = t.fixture
    const single = await t.customer(null)
    const site = await t.site(single)
    const key = await t.start({ selection: 'allIncludingFuture' })
    await t.change(key, { removeCustomers: [single] })
    await t.move(site, customerA)
    assert.equal(await t.status(key, site), 404)
    assert.deepEqual((await t.entry(key)).excludedSites, [site])
  })
  await check('moving on to another switched-off customer changes nothing', async (t) => {
    const { a, b, customerA, customerB } = t.fixture
    const key = await t.start({ selection: 'allIncludingFuture' })
    await t.change(key, { removeCustomers: [customerA, customerB] })
    await t.move(b, customerA)
    assert.deepEqual((await t.entry(key)).sites, [])
    await t.change(key, { restoreCustomers: [customerA] })
    assert.equal(await t.status(key, a), 200)
    assert.equal(await t.status(key, b), 200)
  })
})

await test('a former selection never brings back another website', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await reach(resources)
  const { b, c, org, owner, other, foreignOrg, customerB } = t.fixture
  const key = await t.start({ selection: 'allCurrent' })
  await t.change(key, { removeCustomers: [customerB] })
  const came = await handovers(t).move([other, foreignOrg], [owner, org], c)
  await t.move(came, customerB)
  // It came from another organization, so it is new here.
  await t.change(key, { restoreCustomers: [customerB] })
  assert.equal(await t.status(key, came), 404)
  // The same with another domain.
  const swapped = await t.site(customerB)
  await t.change(key, { selection: 'allCurrent' })
  assert.equal(await t.status(key, swapped), 200)
  await t.change(key, { removeCustomers: [customerB] })
  await t.admin.query("UPDATE app.workspace SET domain='anders.example' WHERE id=$1", [swapped])
  await t.change(key, { restoreCustomers: [customerB] })
  assert.equal(await t.status(key, swapped), 404)
  assert.equal(await t.status(key, b), 200)
})

await test('archived websites and customers keep their exceptions', async (suite) => {
  const check = cases(suite)
  await check('they can be named again when the rules are replaced', async (t) => {
    const { a, b, customerA, customerB } = t.fixture
    for (const target of [
      { kind: 'site', id: b },
      { kind: 'customer', id: customerB },
    ]) {
      const key = await t.start({ selection: 'allIncludingFuture' })
      const off = target.kind === 'site' ? { removeSites: [b] } : { removeCustomers: [customerB] }
      await t.change(key, off)
      await t.shut('archive', target.id, target.kind)
      const { excludedSites, excludedCustomers } = await t.entry(key)
      const rules = {
        ...(excludedSites?.length && { excludedSites }),
        ...(excludedCustomers?.length && { excludedCustomers }),
      }
      assert.deepEqual(
        rules,
        target.kind === 'site' ? { excludedSites: [b] } : { excludedCustomers: [customerB] },
      )
      await t.change(key, { selection: 'allIncludingFuture', ...rules })
      await t.shut('restore', target.id, target.kind)
      assert.equal(await t.status(key, b), 404)
      assert.equal(await t.status(key, a), 200)
    }
    // A whole customer stays chosen while it is archived.
    const whole = await t.start({ selection: 'selected', customers: [customerA, customerB] })
    await t.shut('archive', customerB, 'customer')
    const { customers } = await t.entry(whole)
    assert.deepEqual(new Set(customers), new Set([customerA, customerB]))
    await t.change(whole, { selection: 'selected', customers })
    await t.shut('restore', customerB, 'customer')
    assert.equal(await t.status(whole, b), 200)
  })
  await check('the trash hides them without forgetting them', async (t) => {
    const { a, b, customerA, customerB } = t.fixture
    const third = await t.customer('Dritter')
    const key = await t.start({ selection: 'allIncludingFuture' })
    await t.change(key, { removeSites: [b], removeCustomers: [third] })
    const { rows } = await t.admin.query<{ domain: string }>(
      'SELECT domain FROM app.workspace WHERE id=$1',
      [b],
    )
    const drop = (kind: string, target: string, confirm = '') =>
      closure(t, t.fixture.owner, t.fixture.org, { action: 'delete', kind, target, confirm })
    assert.partialDeepStrictEqual(await drop('site', b, rows[0]?.domain), { action: 'delete' })
    assert.partialDeepStrictEqual(await drop('customer', third, 'Dritter'), { action: 'delete' })
    const seen = await t.entry(key)
    assert.deepEqual([seen.excludedSites, seen.excludedCustomers], [[], []])
    await t.change(key, { selection: 'allIncludingFuture' })
    await t.shut('restore', b)
    await t.shut('restore', third, 'customer')
    const back = await t.entry(key)
    assert.deepEqual([back.excludedSites, back.excludedCustomers], [[b], [third]])
    await t.move(b, customerA)
    assert.equal(await t.status(key, b), 404)
    assert.equal(await t.status(key, await t.site(third)), 404)
    assert.equal(await t.status(key, await t.site(customerB)), 200)
    assert.equal(await t.status(key, a), 200)
  })
  await check('they can be switched on while they are archived', async (t) => {
    const { b, customerB } = t.fixture
    const one = await t.start({ selection: 'allIncludingFuture' })
    const fixed = await t.start({ selection: 'allCurrent' })
    await t.change(one, { removeSites: [b] })
    await t.change(fixed, { removeCustomers: [customerB] })
    await t.shut('archive', b)
    await t.change(one, { restoreSites: [b] })
    await t.change(fixed, { restoreCustomers: [customerB] })
    // Reading stays possible like for every other connection, nothing else.
    for (const key of [one, fixed]) {
      assert.equal(await t.status(key, b), 200)
      const write = await t.server.rest(key, 'POST', `/api/v1/sites/${b}/keywords`, {
        keywords: ['tulpen'],
      })
      assert.notEqual(write.status, 200, write.text)
    }
    await t.shut('restore', b)
    for (const key of [one, fixed]) assert.equal(await t.status(key, b), 200)
  })
})

await test('a website from the trash comes back by the hand of the owner', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await reach(resources)
  const { a, b, c, org, owner, customerA, customerB } = t.fixture
  const all = await t.start({ selection: 'allIncludingFuture' })
  const whole = await t.start({ selection: 'selected', customers: [customerB], sites: [a] })
  const fixed = await t.start({ selection: 'allCurrent' })
  const { rows } = await t.admin.query<{ domain: string }>(
    'SELECT domain FROM app.workspace WHERE id=$1',
    [b],
  )
  const gone = { action: 'delete', kind: 'site', target: b, confirm: rows[0]?.domain }
  assert.partialDeepStrictEqual(await closure(t, owner, org, gone), { action: 'delete' })
  await t.shut('restore', b)
  for (const key of [all, whole, fixed]) assert.equal(await t.status(key, b), 404)
  for (const key of [all, whole]) {
    await t.change(key, { restoreSites: [b] })
    assert.equal(await t.status(key, b), 200)
    await assert.rejects(t.change(key, { restoreSites: [c] }), { code: 'not_found' })
  }
  // Only what the rules name. A fixed list has to be confirmed anew.
  await assert.rejects(t.change(fixed, { restoreSites: [b] }), { code: 'not_found' })
  const late = await t.site(customerA)
  await assert.rejects(t.change(whole, { restoreSites: [late] }), { code: 'not_found' })
  await t.change(fixed, { selection: 'allCurrent' })
  assert.equal(await t.status(fixed, b), 200)
})

await test('a customer without websites can be switched off in advance', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await reach(resources)
  const { customerC } = t.fixture
  const empty = await t.customer('Noch leer')
  const key = await t.start({ selection: 'allIncludingFuture' })
  await assert.rejects(t.change(key, { removeCustomers: [customerC] }), { code: 'not_found' })
  await assert.rejects(t.change(key, { removeCustomers: [randomUUID()] }), { code: 'not_found' })
  assert.deepEqual((await t.change(key, { removeCustomers: [empty] })).excludedCustomers, [empty])
  const site = await t.site(empty)
  assert.equal(await t.status(key, site), 404)
  await t.change(key, { restoreCustomers: [empty] })
  assert.equal(await t.status(key, site), 200)
  // A fixed selection never reached it.
  const fixed = await t.start({ selection: 'allCurrent' })
  const other = await t.customer('Auch leer')
  await assert.rejects(t.change(fixed, { removeCustomers: [other] }), { code: 'not_found' })
})

await test('customers a connection has left do not count towards its limit', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await reach(resources)
  const { a, b } = t.fixture
  const wide = await t.start({ selection: 'allIncludingFuture' })
  await t.change(wide, { selection: 'selected', sites: [a] })
  for (let i = 0; i < 20; i++) await t.start({ selection: 'selected', sites: [b] })
  await assert.rejects(t.start({ selection: 'selected', sites: [b] }), { code: 'limit_reached' })
  await assert.rejects(t.change(wide, { selection: 'selected', sites: [a, b] }), {
    code: 'limit_reached',
  })
  assert.equal(await t.status(wide, b), 404)
})

await test('the overview shows each person their own part', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await reach(resources)
  const { a, b, c, editor, customerA, customerB, org } = t.fixture
  const empty = await t.customer('Noch leer')
  const left = await t.customer(null)
  const key = await t.start({ selection: 'allIncludingFuture' })
  await t.change(key, { removeSites: [b] })
  const hidden = await t.start({ selection: 'selected', customers: [customerB] })
  const mine = await t.start({ selection: 'selected', customers: [customerB], sites: [a] })
  const all = await t.list()
  // The rest of a customer without a name and without websites says nothing to anybody.
  assert.deepEqual(
    new Set(all.customers.map((x) => x.customerId)),
    new Set([customerA, customerB, empty]),
  )
  const text = JSON.stringify(await t.list(editor))
  const { rows } = await t.admin.query<{ domain: string }>(
    'SELECT domain FROM app.workspace WHERE id=ANY($1)',
    [[b, c]],
  )
  for (const secret of [
    b,
    c,
    customerB,
    empty,
    left,
    hidden.connection.id,
    ...rows.map((r) => r.domain),
  ])
    assert.ok(!text.includes(secret), secret)
  for (const word of ['Laden', 'Noch leer', '"budgetCoversAll"']) assert.ok(!text.includes(word), word)
  const view = await t.list(editor)
  assert.deepEqual(
    new Set(view.connections.map((x) => x.id)),
    new Set([key.connection.id, mine.connection.id]),
  )
  for (const connection of view.connections) {
    assert.deepEqual([connection.createdBy, connection.lastUsed, connection.client], [null, null, null])
    assert.deepEqual([connection.customers, connection.excludedSites], [[], []])
  }
  await assert.rejects(
    agentConnections.changeConnection(t.app, editor, org, key.connection.id, { removeSites: [a] }),
    { code: 'forbidden' },
  )
})

await test('REST and MCP say the same about blocked, unknown and foreign websites', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await reach(resources)
  const { a, b, c, customerA, customerB } = t.fixture
  const extra = await t.site(customerA)
  for (const kind of ['api', 'mcp'] as const) {
    const off = await t.start({ selection: 'allIncludingFuture' }, kind)
    await t.change(off, { removeCustomers: [customerB] })
    const never = await t.start({ selection: 'selected', sites: [a, extra] }, kind)
    for (const key of [off, never]) {
      const replies = []
      for (const site of [b, c, randomUUID()]) {
        const reply =
          kind === 'api'
            ? await t.server.rest(key, 'GET', `/api/v1/sites/${site}/keywords`)
            : await t.server.call(key, 'sites_overview', { site })
        assert.equal(reply.status, 404, reply.text)
        const { requestId, structuredContent } = reply.body as {
          requestId?: string
          structuredContent?: { requestId: string }
        }
        const id = requestId ?? structuredContent?.requestId ?? assert.fail(reply.text)
        replies.push(
          reply.text.replaceAll(id, 'ID').replaceAll(id.slice(0, 8), 'ID').replaceAll(site, 'SITE'),
        )
      }
      assert.equal(new Set(replies).size, 1, replies.join('\n'))
    }
  }
})

await test('a program cannot touch the rules it lives under', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await reach(resources)
  const { a, b, org, owner, customerB } = t.fixture
  const key = await t.start({ selection: 'allIncludingFuture' })
  await t.change(key, { removeSites: [a], removeCustomers: [customerB] })
  // Not even the person behind it reaches the tables or the helpers directly.
  for (const statement of [
    sql`UPDATE app.access_grant SET excluded_sites='{}' WHERE id=${key.connection.id}`,
    sql`UPDATE app.access_grant SET revoked=false WHERE parent_id=${key.connection.id}`,
    sql`INSERT INTO app.grant_site SELECT id,organization_id,customer_id,${b} FROM app.access_grant WHERE parent_id=${key.connection.id}`,
    sql`SELECT app.follow_site(${b},NULL)`,
    sql`SELECT app.attach_sites(g,ARRAY[${b}]::uuid[]) FROM app.access_grant g WHERE id=${key.connection.id}`,
    sql`SELECT app.connection_choice(${owner.subject},${org},'{"selection":"allCurrent"}')`,
  ])
    await assert.rejects(t.app.write(owner, (tx) => tx.execute(statement)))
  // Whoever writes without an owner in the browser can only narrow.
  for (const change of [
    "excluded_sites='{}'",
    "selection='allCurrent'",
    `included_customers=ARRAY['${customerB}']::uuid[]`,
    "expires_at='infinity',label='x',user_id='y'",
  ])
    await assert.rejects(
      t.admin.query(`UPDATE app.access_grant SET ${change} WHERE id=$1`, [key.connection.id]),
    )
  for (const change of ['revoked=false', `paused_sites=ARRAY['${b}']::uuid[]`])
    await assert.rejects(
      t.admin.query(`UPDATE app.access_grant SET ${change} WHERE parent_id=$1 AND customer_id=$2`, [
        key.connection.id,
        customerB,
      ]),
    )
  assert.deepEqual((await t.entry(key)).sites, [])
})

await test('switching a customer off wins against a website that joins it at the same moment', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await reach(resources)
  const { customerA, customerB } = t.fixture
  for (let round = 0; round < 6; round++) {
    const key = await t.start({ selection: 'allIncludingFuture' })
    const site = await t.site(customerA)
    assert.equal(await t.status(key, site), 200)
    const off = () => t.change(key, { removeCustomers: [customerB] })
    const join = () => t.move(site, customerB)
    await Promise.all(round % 2 ? [off(), join()] : [join(), off()])
    assert.equal(await t.status(key, site), 404)
    await t.server.end(key)
  }
})

await test('a website that was handed over opens for nobody when it is restored', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await reach(resources)
  const { a, b, org, owner, other, foreignOrg, customerA, customerB } = t.fixture
  const reader = randomBytes(32).toString('hex')
  await t.admin.query(
    `INSERT INTO app.access_grant(id,user_id,organization_id,workspace_id,kind,client,resource,scope,token_hash,epoch,expires_at)
     SELECT gen_random_uuid(),$1,$2,$3,'mcp','reader','https://seo.example/mcp','audit:read',$4,epoch,'infinity' FROM app.installation`,
    [owner.subject, org, b, reader],
  )
  const keys = {
    future: await t.start({ selection: 'allIncludingFuture' }),
    current: await t.start({ selection: 'allCurrent' }),
    customer: await t.start({ selection: 'selected', customers: [customerA, customerB] }),
    single: await t.start({ selection: 'selected', sites: [a, b] }),
    // Only this website, or its customer switched off before.
    only: await t.start({ selection: 'selected', sites: [b] }),
    off: await t.start({ selection: 'allCurrent' }),
  }
  await t.change(keys.off, { removeCustomers: [customerB] })
  await handovers(t).move([owner, org], [other, foreignOrg], b)
  const { rows } = await t.admin.query('SELECT revoked FROM app.access_grant WHERE token_hash=$1', [
    reader,
  ])
  assert.deepEqual(rows, [{ revoked: true }])
  const closed = async (step: string) => {
    for (const [name, key] of Object.entries(keys)) {
      assert.equal(await t.status(key, b), 404, `${name} ${step}`)
      if (name !== 'only') assert.equal(await t.status(key, a), 200, `${name} ${step}`)
      assert.deepEqual((await t.entry(key)).excludedSites, [b], `${name} ${step}`)
    }
  }
  await closed('in the archive')
  // Back in the organization it stays off, also when its whole customer is switched on.
  await t.shut('restore', b)
  await closed('restored')
  await t.change(keys.off, { restoreCustomers: [customerB] })
  await closed('with its customer')
  for (const key of Object.values(keys)) {
    await t.change(key, { restoreSites: [b] })
    assert.equal(await t.status(key, b), 200)
  }
})

await test('a sign-in stays quick next to connections with a hundred customers', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await reach(resources)
  const { org, owner, a } = t.fixture
  await t.admin.query(
    `INSERT INTO app.customer(id,organization_id,name)
     SELECT gen_random_uuid(),$1,'Kunde '||n FROM generate_series(1,98) n`,
    [org],
  )
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain)
     SELECT gen_random_uuid(),$1,c.id,c.id||'-'||n||'.example' FROM app.customer c
     CROSS JOIN generate_series(1,10) n WHERE c.organization_id=$1 AND c.name LIKE 'Kunde %'`,
    [org],
  )
  const keys = []
  for (let i = 0; i < 5; i++) keys.push(await t.start({ selection: 'allIncludingFuture' }))
  // Without fresh statistics this once compared every grant with every website, for people too.
  const started = performance.now()
  const { rows } = await t.app.read(owner, (tx) =>
    tx.execute(sql`SELECT count(*)::int AS n FROM app.identity()`),
  )
  assert.deepEqual(rows, [{ n: 1 }])
  for (const key of keys) assert.equal(await t.status(key, a), 200)
  assert.ok(performance.now() - started < 20_000)
})
