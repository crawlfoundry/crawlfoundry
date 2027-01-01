// Websites, clients and news through a connection, and what stays with people.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { dashboard, ordersPage } from '@crawlfoundry/core'
import { Work } from '@crawlfoundry/contracts/runs'
import { agentServer, toQuery } from '../agent.ts'
import { prepare } from '../capabilities/sites.ts'
import { setup } from '../setup.ts'

type Rows = { items: Record<string, unknown>[] }

await test('a program can give its unnamed client a first name', async () => {
  await using t = await setup()
  const { customerA, customerB, org } = t.fixture
  await t.admin.query('UPDATE app.customer SET name=NULL WHERE id=$1', [customerA])
  await using server = await agentServer(t)
  const api = await server.connect('api')
  const rename = (id: string) =>
    server.rest(api, 'PATCH', `/api/v1/organizations/${org}/customers/${id}`, { client: 'Garten REST' })
  for (const id of [customerA, 'own'])
    assert.deepEqual((await rename(id)).body.data, { id: customerA, name: 'Garten REST' })
  assert.equal((await rename(customerB)).status, 404)
  const { rows } = await t.admin.query('SELECT name FROM app.customer WHERE id=$1', [customerA])
  assert.deepEqual(rows, [{ name: 'Garten REST' }])
})

await test('a program maintains its own client and reads what is new', async (suite) => {
  await using t = await setup()
  const { a, b, customerA, customerB, org, owner, reader } = t.fixture
  await prepare({ admin: t.admin, app: t.app, owner, site: a, org, customer: customerA })
  await using server = await agentServer(t)
  const me = await server.connect('mcp')
  const eyes = await server.connect('mcp', { rights: { sites: ['read'], automation: ['read'] } })
  const save = (args: object, program = me) => server.call(program, 'sites_save', args)

  await suite.test('a new website belongs to the client but not yet to the connection', async () => {
    const invalid = await save({ action: 'create', domain: 'localhost' })
    assert.partialDeepStrictEqual(invalid.body, {
      error: 'invalid_request',
      fields: [{ path: 'domain', issue: 'invalid_domain' }],
    })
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
    assert.partialDeepStrictEqual((await save({ action: 'create', domain: others[0]?.domain })).body, {
      error: 'conflict',
      reason: 'domain_unavailable',
      retry: 'no',
    })
    assert.equal((await save({ action: 'create', domain }, eyes)).status, 403)
  })

  await suite.test('one area outside its allowed period leaves other figures available', async () => {
    const reply = await server.call(me, 'sites_figures', {
      areas: ['actions', 'audit'],
      from: '2021-01-01',
      to: '2024-01-01',
    })
    assert.equal(reply.status, 200)
    assert.partialDeepStrictEqual(reply.body.data, {
      items: [
        {
          workspaceId: a,
          areas: [{ area: 'actions', figures: [], missing: 'unavailable' }, { area: 'audit' }],
        },
      ],
    })
    const [item] = (reply.body.data as { items: { areas: { missing?: string }[] }[] }).items
    assert.notEqual(item?.areas[1]?.missing, 'unavailable')
  })

  await suite.test('REST and MCP share ready reports and respect area rights', async () => {
    const input = { areas: ['reports'] }
    const api = await server.connect('api')
    const path = '/api/v1/organizations/' + org + '/sites/figures' + toQuery(input)
    const rest = await server.rest(api, 'GET', path)
    const rpc = await server.call(me, 'sites_figures', input)
    assert.equal(rest.status, 200)
    assert.equal(rpc.status, 200)
    assert.deepEqual(rest.body.data, rpc.body.data)
    assert.partialDeepStrictEqual(rpc.body.data, {
      items: [
        { workspaceId: a, areas: [{ area: 'reports', figures: [{ name: 'ready_reports', value: 0 }] }] },
      ],
    })
    const denied = await server.call(eyes, 'sites_figures', input)
    assert.partialDeepStrictEqual(denied.body.data, {
      items: [{ workspaceId: a, areas: [{ area: 'reports', figures: [], missing: 'no_right' }] }],
    })
  })

  await suite.test('figures explain missing rights without leaking values', async () => {
    const compared = await server.call(eyes, 'sites_figures', { areas: ['actions', 'audit'] })
    assert.deepEqual(compared.body.data, {
      items: [
        {
          workspaceId: a,
          domain: 'garten.example',
          areas: ['actions', 'audit'].map((area) => ({
            area,
            figures: [],
            asOf: null,
            missing: 'no_right',
          })),
        },
      ],
    })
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

  await suite.test('website defaults require write access and both current revisions', async () => {
    const card = await server.call(eyes, 'sites_card', { site: a })
    const { revision } = card.body.data as { revision: number }
    const tracking = { revision: 0, device: 'mobile', place: null, depth: 20, excludeTerms: ['Probe'] }
    const request = { action: 'update', website: a, revision, market: 'GB', language: 'en', tracking }
    assert.equal((await save(request, eyes)).status, 403)
    assert.equal((await save({ ...request, website: t.fixture.c })).status, 404)
    const changed = await save(request)
    assert.partialDeepStrictEqual(changed.body.data, {
      revision: revision + 1,
      market: 'GB',
      language: 'en',
      tracking: { ...tracking, revision: 1 },
    })
    const api = await server.connect('api')
    const path = '/api/v1/sites/' + a
    const stale = await server.rest(api, 'PATCH', path, { market: 'AT', revision })
    assert.equal(stale.body.error, 'conflict')
    const conflict = await save({ ...request, revision: revision + 1, market: 'DE' })
    assert.equal(conflict.body.error, 'conflict')
    const after = await server.rest(api, 'GET', path)
    assert.partialDeepStrictEqual(after.body.data, {
      market: 'GB',
      language: 'en',
      tracking: { ...tracking, revision: 1 },
    })
    const fresh = await server.rest(api, 'PATCH', path, { market: 'AT', revision: revision + 1 })
    assert.partialDeepStrictEqual(fresh.body.data, {
      market: 'AT',
      language: 'en',
      revision: revision + 2,
    })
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

    // These messages do not fit in one default tool answer.
    await t.admin.query(
      `INSERT INTO app.automation_notification(workspace_id,organization_id,schedule_id,recipient_user_id,event,title,message,created_at)
       SELECT workspace_id,organization_id,schedule_id,recipient_user_id,event,title,repeat('x',1900),created_at+n
       FROM app.automation_notification CROSS JOIN generate_series(1,5) n
       WHERE workspace_id=$1 AND organization_id=$2 AND recipient_user_id=$3 AND event='finished'`,
      [a, org, owner.subject],
    )
    const consume = { markRead: true, unread: true }
    const first = await list(consume)
    const shown = (first.body.data as Rows).items
    assert.ok(shown.length > 0 && shown.length < 5)
    const remaining = await list({ unread: true, limit: 5 })
    const pending = (remaining.body.data as Rows).items
    assert.equal(pending.length, 5 - shown.length)
    const { next } = first.body.page as { next: string }
    assert.ok(next)
    const rest = await list({ ...consume, cursor: next, limit: 5 })
    assert.deepEqual(
      (rest.body.data as Rows).items,
      pending.map((row) => ({ ...row, read: true })),
    )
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
    const claimed = await server.call(me, 'actions_work', { action: 'claim' })
    const { run } = (claimed.body.data as { claim: { run: string } }).claim
    const api = await server.connect('api', { rights: { actions: ['read'] } })
    const check = async (state: string) => {
      const { view } = await dashboard(t.app, owner)
      assert.ok(view)
      const page = await ordersPage(t.app, owner, { view, workspaceId: a, kind: 'agent' })
      assert.equal(page.ownAgents, undefined)
      const row = page.rows.find((item) => item.operationId === run)
      assert.ok(row?.kind === 'agent')
      assert.equal(row.state, state)
      assert.equal(row.detail.agentId, null)
      assert.equal(row.agent?.id, me.connection.id)
      const { agentId, channel, ...legacy } = row.detail
      assert.equal(channel, 'work')
      assert.equal(agentId, null)
      Work.parse({ kind: row.kind, detail: legacy })
      const rest = await server.rest(api, 'GET', '/api/v1/sites/' + a + '/runs/' + run)
      const mcp = await server.call(me, 'runs_get', { view: 'one', runId: run })
      for (const reply of [rest, mcp]) {
        assert.partialDeepStrictEqual(reply.body.data, { id: run, kind: 'agent', state })
        assert.ok(!Object.hasOwn(reply.body.data as object, 'agentId'))
      }
      assert.ok(row.detail.taskId)
      return row.detail.taskId
    }
    const taskId = await check('running')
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
    const release = await server.call(me, 'actions_work', { action: 'release', taskId })
    assert.partialDeepStrictEqual(release.body.data, { status: 'released' })
    await check('cancelled')
    await setTimeout(5_100)
    const ended = await news(me, { since: mark, kinds: ['run'] })
    assert.ok((ended.body.data as Rows).items.some((item) => item.id === run && item.run === 'agent'))
  })
})
