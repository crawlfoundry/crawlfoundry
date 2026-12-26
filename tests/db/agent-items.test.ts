// Files and the trash for programs: the right counts in the area of the thing, a file opens
// for whoever asked and for nobody else.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { ItemKind } from '@crawlfoundry/contracts/agent/items'
import { automationService, digest, scheduleService, startAudit, trashService } from '@crawlfoundry/core'
import type { Principal } from '@crawlfoundry/database'
import { agentServer, everyRight, origin, type Program, type Reply } from '../agent.ts'
import { setup, standard, type TestSystem } from '../setup.ts'

type Item = Record<string, unknown>
const data = ({ body, text }: Reply) => (body.data ?? assert.fail(text)) as Item
const items = (reply: Reply) => data(reply).items as Item[]
const refusal = ({ status, body }: Reply) => [status, body.error]
const forbidden = [403, 'forbidden']

async function website(t: TestSystem) {
  const id = randomUUID() as WorkspaceId
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'laden.example')`,
    [id, t.fixture.org, t.fixture.customerA],
  )
  return id
}
await test('programs delete and bring back what their rights cover', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, owner } = t.fixture
  const sibling = await website(t)
  const program = await server.connect('mcp', { sites: [a, sibling] })
  const call = (name: string, args: object, from: Program = program, site: string = a) =>
    server.call(from, name, { site, ...args })
  const plans = scheduleService(t.app, { automation: automationService(t.app) })
  const plan = async (name: string) => (await plans.save(owner, a, { tool: 'audit', name })).id
  const kind = 'automation.schedule'

  await suite.test('every kind with a trash has its name in the tools', async () => {
    const { rows } = await t.admin.query<{ kind: string }>('SELECT kind FROM app.trash_kind')
    const unnamed = rows.filter(({ kind }) => !ItemKind.safeParse(kind).success)
    assert.deepEqual(unnamed, [])
  })

  await suite.test('one answer for each, and a repeat changes nothing', async () => {
    const [first, second] = [await plan('Eins'), await plan('Zwei')]
    const unknown = randomUUID()
    const ids = [first, unknown, second, first]
    const found = items(await call('items_delete', { kind, ids }))
    assert.deepEqual(
      found.map(({ id, result, error, label }) => [id, result, error, label]),
      [
        [first, 'deleted', null, 'Eins'],
        [unknown, 'failed', 'not_found', null],
        [second, 'deleted', null, 'Zwei'],
      ],
    )
    const again = items(await call('items_delete', { kind, ids: [first] }))
    const entries = await t.admin.query('SELECT FROM app.trash_entry WHERE item=$1', [first])
    assert.equal(entries.rowCount, 1)
    assert.ok(['deleted', 'failed'].includes(String(again[0]?.result)))

    const waiting = items(await call('items_restore', { action: 'list' }))
    assert.deepEqual(waiting.map(({ label }) => label).sort(), ['Eins', 'Zwei'])
    assert.ok(waiting.every(({ program: name }) => name === program.connection.label))
    // Another website of the same connection knows nothing about them.
    assert.deepEqual(items(await call('items_restore', { action: 'list' }, program, sibling)), [])
    const back = { action: 'restore', kind, ids: [first, unknown] }
    assert.partialDeepStrictEqual(items(await call('items_restore', back, program, sibling)), [
      { result: 'failed', error: 'not_in_trash' },
      { result: 'failed', error: 'not_in_trash' },
    ])
    assert.partialDeepStrictEqual(items(await call('items_restore', back)), [
      { id: first, result: 'restored', error: null, label: 'Eins' },
      { id: unknown, result: 'failed', error: 'not_in_trash' },
    ])
    assert.partialDeepStrictEqual(items(await call('items_restore', back)), [
      { result: 'failed', error: 'not_in_trash' },
      { result: 'failed' },
    ])
  })

  await suite.test('the right counts in the area of the thing', async () => {
    const id = await plan('Drei')
    const writer = await server.connect('mcp', {
      rights: { ...everyRight, automation: ['read', 'write'] },
    })
    assert.deepEqual(refusal(await call('items_delete', { kind, ids: [id] }, writer)), forbidden)
    const { rowCount } = await t.admin.query('SELECT FROM app.trash_entry WHERE item=$1', [id])
    assert.equal(rowCount, 0)
    await call('items_delete', { kind, ids: [id] })
    // Writing is enough to bring something back.
    const back = await call('items_restore', { action: 'restore', kind, ids: [id] }, writer)
    assert.partialDeepStrictEqual(items(back), [{ result: 'restored', label: 'Drei' }])
  })
  await suite.test('the database asks for the right as well', async () => {
    // A capability that names the wrong right for what it does.
    const as = (right: 'write' | 'delete') =>
      ({
        ...{ kind: 'mcp', digest: digest(program.token), client: '', area: 'automation', right },
        resource: new URL(program.address, origin).href,
      }) as Principal
    const trash = trashService(t.app)
    const put = { kind, items: [await plan('Vier')] }
    await assert.rejects(trash.put(as('write'), a, put), { code: 'forbidden' })
    const [entry] = await trash.put(as('delete'), a, put)
    const ids = [entry?.id ?? assert.fail()]
    await assert.rejects(trash.restore(as('delete'), a, { ids }), { code: 'forbidden' })
    assert.equal((await trash.restore(as('write'), a, { ids })).length, 1)
  })
  await suite.test('things of the organization come back in their area', async () => {
    const id = randomUUID()
    await t.admin.query(
      `INSERT INTO app.report_template(id,organization_id,name,content,updated_by,created_at,updated_at)
       VALUES($1,$2,'Monatlich','{}',$3,1,1)`,
      [id, t.fixture.org, owner.subject],
    )
    const template = { kind: 'reports.template', ids: [id] }
    const shared = { action: 'list', of: 'organization' }
    // Only a connection for every website reaches what belongs to the organization, and only
    // what it made itself.
    const wide = await server.connect('mcp')
    assert.partialDeepStrictEqual(items(await call('items_delete', template, wide)), [
      { result: 'failed', error: 'forbidden' },
    ])
    await t.admin.query('UPDATE app.report_template SET grant_id=$2 WHERE id=$1', [
      id,
      wide.connection.id,
    ])
    assert.partialDeepStrictEqual(items(await call('items_delete', template, wide)), [
      { result: 'deleted', label: 'Monatlich' },
    ])
    assert.partialDeepStrictEqual(items(await call('items_restore', shared, wide)), [
      { id, kind: 'reports.template', label: 'Monatlich' },
    ])
    // Whoever may only write audits sees nothing of it.
    const narrow = await server.connect('mcp', { rights: { audit: ['read', 'write'] } })
    assert.deepEqual(items(await call('items_restore', shared, narrow)), [])
    const back = { action: 'restore', ...template }
    assert.partialDeepStrictEqual(items(await call('items_restore', back, wide)), [
      { result: 'restored', label: 'Monatlich' },
    ])
  })
  await suite.test('the numbers name areas and programs, and each opens on its own', async () => {
    const own = await server.connect('mcp')
    const ids = [await plan('Fünf'), await plan('Sechs')]
    await call('items_delete', { kind, ids }, own)
    const { total, areas, who } = data(await call('items_restore', { action: 'summary' }, own)) as {
      total: number
      areas: unknown
      who: { key: string; by: string; program: string; count: number }[]
    }
    assert.deepEqual(areas, [{ area: 'automation', count: total }])
    const mine = who.find(({ program: name }) => name === own.connection.label)
    assert.deepEqual([mine?.by, mine?.count], [owner.name, 2])
    const found = items(await call('items_restore', { action: 'list', who: mine?.key }, own))
    assert.deepEqual(found.map(({ label }) => label).sort(), ['Fünf', 'Sechs'])
    assert.equal(new Set(found.map(({ step }) => step)).size, 1)
  })
  await suite.test('no more than 100 at a time', async () => {
    const ids = Array.from({ length: 101 }, () => randomUUID())
    assert.deepEqual(refusal(await call('items_delete', { kind, ids })), [400, 'invalid_request'])
  })
})

await test('a file opens for the connection that asked and for its person', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, org, foreignOrg, owner } = t.fixture
  await startAudit(t.app, owner, a, randomUUID(), standard)
  const mine = await server.connect('api')
  const kind = 'automation.runs'
  const made = data(await server.rest(mine, 'POST', `/api/v1/sites/${a}/exports`, { kind }))
  assert.equal(made.rows, 1)
  const path = new URL(String(made.url)).pathname
  const open = (headers: Record<string, string>, address = path) => server.request(address, { headers })
  const bearer = ({ token }: Program) => ({ authorization: 'Bearer ' + token })

  await suite.test('with the same key, or signed in', async () => {
    for (const headers of [bearer(mine), { cookie: 'owner' }]) {
      const file = await open(headers)
      assert.equal(file.status, 200)
      assert.match(file.headers.get('content-disposition') ?? '', /^attachment/)
      assert.match(await file.text(), /"audit"/)
    }
    assert.notEqual((await open({})).status, 200)
    assert.equal((await open(bearer(mine), path.replace(org, foreignOrg))).status, 404)
  })
  const create = (program: Program, args: object) =>
    server.call(program, 'exports_create', { site: a, view: 'file', ...args })
  await suite.test('a tool hands it to the person, its key opens nothing else', async () => {
    const program = await server.connect('mcp')
    const { url } = data(await create(program, { kind }))
    const address = new URL(String(url)).pathname
    assert.equal((await open({ cookie: 'owner' }, address)).status, 200)
    assert.equal((await open(bearer(program), address)).status, 401)
    assert.equal((await open(bearer(mine), address)).status, 404)
  })
  await suite.test('not for another connection, and not after the end', async () => {
    const other = await server.connect('api')
    assert.equal((await open(bearer(other))).status, 404)
    await server.end(mine)
    assert.equal((await open(bearer(mine))).status, 401)
  })
  await suite.test('only lists of areas it may read', async () => {
    const { keywords } = everyRight
    const narrow = await server.connect('mcp', { rights: { keywords: keywords ?? [] } })
    const { items: kinds } = data(
      await server.call(narrow, 'exports_create', { site: a, view: 'kinds' }),
    ) as { items: { kind: string; filter: unknown }[] }
    assert.ok(kinds.length)
    assert.deepEqual(new Set(kinds.map(({ kind }) => kind.split('.')[0])), new Set(['keywords']))
    assert.deepEqual(refusal(await create(narrow, { kind: 'automation.runs' })), forbidden)
    assert.deepEqual(refusal(await create(narrow, { kind: 'audit.pages' })), forbidden)
    const unheard = await create(narrow, { kind: 'keywords.unheard' })
    assert.deepEqual(refusal(unheard), [400, 'invalid_request'])
  })
})
