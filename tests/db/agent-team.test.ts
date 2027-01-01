// Money, activity and people of an organization through a connection of one client.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { ActivityDays, ActivityOverview } from '@crawlfoundry/contracts/activity'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { organizations } from '@crawlfoundry/database'
import { agentServer, everyRight, without } from '../agent.ts'
import { setup } from '../setup.ts'
import { history, past } from './spending-fixture.ts'

const minute = 60_000

await test('a connection sees money, activity and people of its own client', async (suite) => {
  await using t = await setup()
  const { a, b, customerA, customerB, org, owner, editor, reader } = t.fixture
  const now = Date.now()
  const place = { organization: org, epoch: t.epoch, actor: owner.subject }
  const garden = history(t.admin, { ...place, workspace: a, customer: customerA })
  const bikes = history(t.admin, { ...place, workspace: b, customer: customerB })
  const start = now - 3 * 86_400_000
  await past(t.admin, async () => {
    await garden.audit({ start, end: start + minute, cents: 20 })
    await bikes.audit({ start, end: start + minute, cents: 5 })
  })
  await t.admin.query(`UPDATE app.customer SET name='Fahrrad Geheim' WHERE id=$1`, [customerB])
  await using server = await agentServer(t)
  const full = await server.connect('mcp')
  const spending = async (args: object = {}, program = full) =>
    server.call(program, 'team_spending', args)

  await suite.test('spending holds the websites of the connection only', async () => {
    const own = await spending({ group: 'site' })
    assert.partialDeepStrictEqual(own.body.data, { total: { jobs: 1, charged: { cents: 20 } } })
    assert.deepEqual(
      (own.body.data as { parts: { website: string }[] }).parts.map(({ website }) => website),
      ['garten.example'],
    )
    assert.ok(!own.text.includes('Geheim'))
    const jobs = await spending({ view: 'purchases' })
    assert.partialDeepStrictEqual(jobs.body.data, {
      items: [{ website: 'garten.example', charged: { cents: 20 } }],
    })
    const noAudit = await server.connect('mcp', { rights: without('audit', 'buy') })
    const limited = await spending({ view: 'purchases' }, noAudit)
    assert.partialDeepStrictEqual(limited.body.data, {
      items: [{ tool: 'audit', charged: null, reserved: null, providerUsd: null }],
    })
    const hidden = { jobs: 1, charged: null, providerUsd: null }
    for (const group of ['tool', 'site', 'customer', 'result']) {
      const report = await spending({ group, tool: 'audit', interval: 'week' }, noAudit)
      assert.partialDeepStrictEqual(report.body.data, { total: hidden, parts: [hidden] })
      const { course } = report.body.data as { course: { jobs: number }[] }
      assert.partialDeepStrictEqual(
        course.find((part) => part.jobs === 1),
        hidden,
      )
    }
    const api = await server.connect('api', { rights: without('audit', 'buy') })
    const path = `/api/v1/organizations/${org}/spending/export?format=json`
    const { body } = await server.rest(api, 'GET', path)
    const file = await server.rest(api, 'GET', new URL((body.data as { url: string }).url).pathname)
    assert.partialDeepStrictEqual(JSON.parse(file.text), [{ cents: null, heldCents: null }])
    assert.equal((await spending({ website: b })).status, 404)
  })

  await suite.test('balance and limits only for a connection that may buy', async () => {
    const poor = await server.connect('mcp', { rights: { team: ['read'], sites: ['read'] } })
    // Invoices belong to the whole organization, so a selection of websites never reads them.
    for (const connection of [undefined, poor])
      assert.equal((await spending({ view: 'invoices' }, connection)).status, 404)
    for (const view of ['balance', 'limits']) {
      assert.equal((await spending({ view })).status, 200, view)
      const refused = await spending({ view }, poor)
      assert.equal(refused.status, 200, view)
      assert.partialDeepStrictEqual(refused.body, { missing: [{ reason: 'no_right' }] })
    }
    const { body } = await spending({ view: 'balance' }, poor)
    assert.deepEqual(body.data, { available: null, reserved: null })
  })

  await suite.test('customer totals and budgets stay within the connection', async () => {
    await t.admin.query("UPDATE app.customer SET name='Garden' WHERE id=$1", [customerA])
    await t.admin.query(
      `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
       VALUES(gen_random_uuid(),'customer',$1,'cents','monthly',100),
        (gen_random_uuid(),'customer',$2,'cents','monthly',200),
        (gen_random_uuid(),'workspace',$3,'cents','monthly',80),
        (gen_random_uuid(),'workspace',$3,'jobs','parallel',1)`,
      [customerA, customerB, a],
    )
    const limits = await spending({ view: 'limits' })
    assert.match(limits.text, new RegExp(customerA))
    assert.partialDeepStrictEqual(limits.body.data, {
      customers: [{ customer: customerA, maximum: 100 }],
    })
    const { items } = limits.body.data as {
      items: { website: string | null; customer?: string; maximum: number }[]
    }
    assert.ok(items.every((item) => !('customer' in item)))
    assert.ok(items.some((item) => item.website === 'garten.example' && item.maximum === 80))
    assert.ok(!limits.text.includes(customerB))
    for (const channel of ['api', 'mcp'] as const) {
      const read = await server.connect(channel, { rights: { team: ['read'], sites: ['read'] } })
      const result =
        channel === 'api'
          ? await server.rest(read, 'GET', `/api/v1/organizations/${org}/limits`)
          : await spending({ view: 'limits' }, read)
      assert.equal(result.status, 200)
      const data = result.body.data as { items: { unit: string }[]; customers: unknown[] }
      assert.deepEqual(data.customers, [])
      assert.ok(
        data.items.some((item) => item.unit === 'jobs'),
        result.text,
      )
      assert.ok(data.items.every((item) => item.unit !== 'cents'))
      assert.partialDeepStrictEqual(result.body, {
        missing: [{ fields: ['items', 'customers'], reason: 'no_right' }],
      })
    }
    const grouped = await spending({ group: 'customer' })
    assert.partialDeepStrictEqual(grouped.body.data, {
      parts: [{ key: customerA, charged: { cents: 20 } }],
    })
    assert.ok(!grouped.text.includes(customerB))
  })

  await suite.test('people without their address and without other websites', async () => {
    await t.admin.query(`UPDATE auth."user" SET name='privat@studio.example' WHERE id=$1`, [
      editor.subject,
    ])
    const { body, text } = await server.call(full, 'team_activity', { view: 'members' })
    const { items } = body.data as { items: { name: string | null; websites: string[] }[] }
    assert.ok(items.length >= 2)
    assert.ok(!text.includes('@'), 'an address is never part of the answer')
    assert.deepEqual([...new Set(items.flatMap(({ websites }) => websites))], ['garten.example'])
    const timeline = await server.call(full, 'team_activity', { view: 'timeline' })
    assert.equal(timeline.status, 200)
    assert.ok(!timeline.text.includes('Geheim') && !timeline.text.includes(b))
  })

  await suite.test('a file holds the same rows', async () => {
    const api = await server.connect('api')
    const path = `/api/v1/organizations/${org}`
    for (const kind of ['spending', 'activity']) {
      const { status, text } = await server.rest(api, 'GET', `${path}/${kind}/export?format=json`)
      assert.equal(status, 200, text)
      assert.ok(!text.includes('Geheim') && !text.includes('@') && !text.includes(b), kind)
    }
  })

  await suite.test('whatever a program changes names the connection and its person', async () => {
    await t.admin.query("UPDATE app.workspace SET market='DE',language='de' WHERE id=$1", [a])
    await t.admin.query(`UPDATE auth."user" SET name='Robin Keller' WHERE id=$1`, [owner.subject])
    const program = await server.connect('mcp')
    const { label } = program.connection
    const call = async (tool: string, args: object) => {
      const { status, body, text } = await server.call(program, tool, args)
      assert.equal(status, 200, text)
      return body.data
    }
    const keywords = [{ phrase: 'rosen schneiden' }]
    await call('keywords_save', { action: 'add', market: 'DE', language: 'de', keywords })
    await call('content_brief_save', { keyword: 'rosen schneiden' })
    const look = { agency: 'Studio Grün', primary: '#1d3a8a', accent: '#f59e0b', font: 'classic' }
    await call('reports_save', { action: 'brand', ...look })
    const alerts = [{ on: 'clicks_drop', value: 20 }]
    const { id: scheduleId } = (await call('schedules_save', {
      ...{ action: 'create', kind: 'watch', alerts },
    })) as { id: string }
    await call('schedules_save', { action: 'set_state', scheduleIds: [scheduleId], state: 'paused' })
    await call('items_delete', { kind: 'automation.schedule', ids: [scheduleId] })
    await call('sites_save', { action: 'create', domain: 'neu.example' })
    const { number } = (await call('actions_save', {
      ...{ action: 'create', goal: 'Titel kürzen', rationale: 'Weil.' },
    })) as { number: number }
    await call('research_start', {
      ...{ action: 'start', seeds: ['Rosen'], market: 'DE', language: 'de' },
    })
    assert.ok(number)

    const own = { kind: 'connection', name: label, person: 'Robin Keller' }
    const timeline = async (kind: string) =>
      (
        (await call('team_activity', { view: 'timeline', period: '1m', kind, limit: 50 })) as {
          items: { event: string; by: { kind: string; name: string } }[]
        }
      ).items.filter(({ by }) => by.name === label || by.kind === 'person')
    const changes = await timeline('changes')
    assert.deepEqual(changes.map(({ event }) => event).sort(), [
      'automation.schedules.create',
      'automation.schedules.state',
      'content.brief_save',
      'items.delete',
      'keywords.add',
      'reports.save_brand',
      'research.start',
    ])
    const tasks = await timeline('tasks')
    assert.deepEqual(
      tasks.map(({ event }) => event),
      ['created'],
    )
    const rows = [...changes, ...tasks]
    for (const { event, by } of rows) assert.deepEqual(by, own, event)

    // The same in the app, where it can be filtered by that connection.
    const session = owner.kind === 'session' ? owner.sessionId : ''
    const team = await t.app.read(owner, (tx) => organizations.info(tx, org))
    const app = async (path: string, body: object) => {
      const reply = await server.request(`/api/v1/organizations/${org}/activity/${path}`, {
        method: 'POST',
        headers: {
          ...{ cookie: 'owner', 'content-type': 'application/json', origin: server.origin },
          'X-Crawl-Session': createHash('sha256').update(session).digest('hex'),
          'X-Crawl-Access': team!.accessRevision,
        },
        body: JSON.stringify({ zone: 'Europe/Berlin', period: 14, ...body }),
      })
      assert.equal(reply.status, 200)
      return reply.json() as Promise<unknown>
    }
    const { triggers } = ActivityOverview.parse(await app('overview', {}))
    const key = triggers.find(({ trigger }) => trigger.by === 'connection' && trigger.client === label)
    assert.deepEqual(key?.trigger, {
      ...{ by: 'connection', kind: 'mcp', name: 'Robin Keller', client: label },
    })
    const shown = ActivityDays.parse(await app('days', { by: key.key })).days.flatMap((day) => [
      ...day.changes,
      ...day.tasks,
    ])
    // The new website does not belong to the connection yet, so only the app shows it.
    assert.equal(shown.length, rows.length + 1)
    assert.ok(shown.some((row) => 'action' in row && row.action === 'addSite'))
    for (const { trigger } of shown) assert.deepEqual(trigger, key.trigger)
    const titles = shown.flatMap((row) => ('title' in row && row.title ? [row.title.de] : []))
    assert.ok(
      titles.includes('Briefing speichern') && titles.includes('Keywords anlegen'),
      titles.join(),
    )
    const found = await app('days', { term: label })
    assert.ok(ActivityDays.parse(found).days.length, 'the search finds a connection by its name')
  })

  await suite.test('every change of a program is listed once', async () => {
    const { rows } = await t.admin.query<{ listed: string[] }>('SELECT app.activity_listed() AS listed')
    const known = new Set(capabilities.capabilities.map(({ id }) => id))
    assert.deepEqual(
      rows[0]?.listed.filter((id) => !known.has(id)),
      [],
      'a renamed capability is renamed there too',
    )
  })

  await suite.test('no right, no answer', async () => {
    const none = await server.connect('api', { rights: without('team', 'read') })
    const { status } = await server.rest(none, 'GET', `/api/v1/organizations/${org}/spending`)
    assert.equal(status, 403)
    assert.ok(everyRight.team?.includes('read'))
    // A person without the role lends no more than they have.
    await assert.rejects(
      server.connect('mcp', { person: reader, rights: { team: ['read'], sites: ['read'] } }),
    )
  })
})
