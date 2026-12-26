import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { FileReady } from '@crawlfoundry/contracts/agent/items'
import { ProjectContext, SiteList } from '@crawlfoundry/contracts/agent/sites'
import { agentServer } from '../agent.ts'
import { setup } from '../setup.ts'
import { change, fill } from './closure-fixture.ts'

await test('archived websites show read rights and the way back', async () => {
  await using use = new AsyncDisposableStack()
  const t = use.use(await setup())
  const server = use.use(await agentServer(t))
  const program = await server.connect('mcp')
  const { a, owner, org } = t.fixture
  const list = async () => SiteList.parse((await server.call(program, 'sites_list', {})).body.data)
  const active = await list()
  assert.equal(active.items[0]?.archived, false)
  assert.ok(active.rights.keywords?.includes('write'))
  await change(t, owner, org, { kind: 'site', target: a, action: 'archive' })
  const sites = await list()
  const context = ProjectContext.parse((await server.call(program, 'project_context', {})).body.data)
  assert.equal(sites.items[0]?.archived, true)
  assert.equal(context.website.archived, true)
  assert.match(context.next ?? '', /organization settings under Archive and trash/)
  // The rights of the list belong to the connection and hold for its other websites.
  assert.deepEqual(sites.rights, active.rights)
  assert.deepEqual(Object.keys(context.rights).sort(), Object.keys(active.rights).sort())
  for (const allowed of Object.values(context.rights)) assert.deepEqual(allowed, ['read'])
  const refused = await server.call(program, 'keywords_save', {
    action: 'add',
    keywords: [{ phrase: 'neu' }],
  })
  assert.equal(refused.status, 403)
})

await test('empty exports distinguish missing sources from filters without matches', async () => {
  await using use = new AsyncDisposableStack()
  const t = use.use(await setup())
  const server = use.use(await agentServer(t))
  const program = await server.connect('mcp')
  const create = (kind: string, filter = {}) =>
    server.call(program, 'exports_create', { kind, format: 'csv', filter })
  for (const [kind, reason] of Object.entries({
    'backlinks.changes': 'not_measured',
    'competitors.keyword_gaps': 'not_measured',
    'content.care': 'not_measured',
    'rankings.keywords': 'not_measured',
    'ai_visibility.answers': 'not_measured',
    'local.profiles': 'not_measured',
    'audit.pages': 'not_measured',
    'search_console.days': 'not_connected',
    'search_console.index': 'not_connected',
    'visitors.days': 'not_connected',
    'behavior.pages': 'not_connected',
  })) {
    const { status, body } = await create(kind)
    assert.equal(status, 200, kind)
    assert.equal(FileReady.parse(body.data).rows, 0, kind)
    assert.partialDeepStrictEqual(body.missing, [{ fields: ['rows'], reason }], kind)
  }
  assert.equal((await create('audit.pages', { audit: randomUUID() })).status, 404)
  const foreign = await server.call(program, 'exports_create', {
    site: t.fixture.b,
    kind: 'audit.pages',
    format: 'csv',
  })
  assert.equal(foreign.status, 404)
  await fill(t)
  const filtered = await create('audit.pages', { search: 'no-such-page' })
  assert.equal(FileReady.parse(filtered.body.data).rows, 0)
  assert.deepEqual(filtered.body.missing, [])
})
