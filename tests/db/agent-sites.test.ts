// Websites, clients and news through a connection, and what stays with people.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { agentServer } from '../agent.ts'
import { prepare } from '../capabilities/sites.ts'
import { setup } from '../setup.ts'

type Rows = { items: Record<string, unknown>[] }

await test('a program maintains its own client and reads what is new', async (suite) => {
  await using t = await setup()
  const { a, b, customerA, customerB, org, owner, reader } = t.fixture
  await prepare({ admin: t.admin, app: t.app, owner, site: a, org, customer: customerA })
  await using server = await agentServer(t)
  const me = await server.connect('mcp')
  const eyes = await server.connect('mcp', { rights: { sites: ['read'], automation: ['read'] } })
  const save = (args: object, program = me) => server.call(program, 'sites_save', args)

  await suite.test('a new website belongs to the client but not yet to the connection', async () => {
    const domain = 'neu.example'
    const made = await save({ action: 'create', domain })
    assert.partialDeepStrictEqual(made.body, { data: { domain, connected: false } })
    assert.deepEqual((await save({ action: 'create', domain })).body.data, made.body.data)
    const { id } = made.body.data as { id: string }
    const { rows } = await t.admin.query('SELECT customer_id FROM app.workspace WHERE domain=$1', [
      domain,
    ])
    assert.deepEqual(rows, [{ customer_id: customerA }])
    assert.equal((await server.call(me, 'sites_overview', { site: id })).status, 404)
    const { body } = await server.call(me, 'sites_list', {})
    assert.deepEqual(
      (body.data as Rows).items.map((site) => site.domain),
      ['garten.example'],
    )
    // A website of another client says no more than that it cannot be added.
    const { rows: others } = await t.admin.query<{ domain: string }>(
      'SELECT domain FROM app.workspace WHERE id=$1',
      [b],
    )
    assert.equal((await save({ action: 'create', domain: others[0]?.domain })).body.error, 'conflict')
    assert.equal((await save({ action: 'create', domain }, eyes)).status, 403)
  })

  await suite.test('names change for the own website and client only', async () => {
    const named = await save({
      action: 'update',
      website: 'garten.example',
      name: 'Laden',
      hidden: ['rankings'],
    })
    assert.partialDeepStrictEqual(named.body.data, { name: 'Laden', hidden: ['rankings'] })
    assert.equal((await save({ action: 'update', website: b, name: 'Fremd' })).status, 404)
    const client = await save({ action: 'update_client', customerId: 'own', client: 'Garten Nord' })
    assert.deepEqual(client.body.data, { id: customerA, name: 'Garten Nord' })
    const other = await save({ action: 'update_client', customerId: customerB, client: 'Fremd' })
    assert.equal(other.status, 404)
    const { rows } = await t.admin.query<{ action: string }>(
      `SELECT action FROM app.organization_event WHERE organization_id=$1 ORDER BY at`,
      [org],
    )
    assert.deepEqual(rows.map(({ action }) => action).slice(-2), ['addSite', 'renameCustomer'])
  })

  await suite.test('messages hide measured values and are marked only with the right', async () => {
    const list = (args: object = {}, program = me) =>
      server.call(program, 'updates_list', { view: 'notifications', ...args })
    const { body } = await list({}, eyes)
    const rows = (body.data as Rows).items
    assert.deepEqual(
      rows.map(({ event, message }) => [event, message]),
      [
        ['threshold_reached', null],
        ['finished', '50 Seiten geprüft.'],
      ],
    )
    assert.equal((await list({ markRead: true }, eyes)).status, 403)
    assert.partialDeepStrictEqual((await list({ markRead: true })).body.data, { unread: 0 })
    assert.deepEqual((await list({ unread: true })).body.data, { items: [], unread: 0 })
  })

  await suite.test('open requests of the own website, never those of others', async () => {
    const now = Date.now()
    for (const [target, reason] of [
      [a, 'Ich pflege den Shop.'],
      [b, 'Geheimer Wunsch'],
    ])
      await t.admin.query(
        `INSERT INTO app.access_request(id,organization_id,requester_id,approver_id,kind,target_id,level,reason,created_at,last_asked_at,expires_at,updated_at)
         VALUES(gen_random_uuid(),$1,$2,$3,'site',$4,'edit',$5,$6,$6,$7,$6)`,
        [org, reader.subject, owner.subject, target, reason, now, now + 86_400_000],
      )
    const { body, text } = await server.call(me, 'updates_list', { view: 'approvals' })
    assert.partialDeepStrictEqual(body.data, {
      items: [{ kind: 'access', website: 'garten.example', mine: false, decides: true }],
    })
    assert.ok(!text.includes('Geheimer'))
  })

  await suite.test('news go on from the mark and only in areas with a right', async () => {
    const news = (program: typeof me, args: object = {}) => server.call(program, 'updates_list', args)
    const first = await news(me)
    const { mark } = first.body.data as { mark: string }
    await server.call(me, 'actions_save', { action: 'create', goal: 'Titel kürzen', rationale: 'Weil.' })
    await server.call(me, 'actions_work', { action: 'claim' })
    // Entries appear once their transaction is five seconds old.
    await setTimeout(5_100)
    const next = await news(me, { since: mark, kinds: ['task'] })
    assert.deepEqual(
      (next.body.data as Rows).items.map(({ kind, event }) => [kind, event]),
      [
        ['task', 'created'],
        ['task', 'claimed'],
      ],
    )
    const blind = await news(eyes, { since: mark, kinds: ['task'] })
    assert.partialDeepStrictEqual(blind.body, {
      data: { items: [] },
      missing: [{ fields: ['items.task'], reason: 'no_right' }],
    })
    assert.equal((await news(me, { website: b })).status, 404)
  })
})
