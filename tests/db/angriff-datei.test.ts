// An exported file opens for the connection that asked, as long as it may still read the area the
// rows come from.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import type { ConnectionRights } from '@crawlfoundry/contracts/agent/connections'
import { agentConnections, digest, exportService, exportSources } from '@crawlfoundry/core'
import { exportFiles, type Principal } from '@crawlfoundry/database'
import { agentServer, everyRight, origin, without, type Program } from '../agent.ts'
import { setup } from '../setup.ts'
import { resolveScope } from '../../packages/core/src/access.ts'

const reading = ({ token, channel, address }: Program, area: AgentArea): Principal => ({
  ...{ kind: channel, digest: digest(token), client: '', resource: origin + address },
  ...{ area, right: 'read' },
})

await test('an exported file closes with the right to read its area', async () => {
  await using t = await setup()
  const { a, org, owner } = t.fixture
  await using server = await agentServer(t)
  const program = await server.connect('api')
  const entry = { market: 'DE', language: 'de', keywords: [{ phrase: 'hecke schneiden' }] }
  const list = `/api/v1/sites/${a}/keywords`
  assert.equal((await server.rest(program, 'POST', list, entry)).status, 200)
  const made = await server.rest(program, 'GET', list + '/export?format=csv')
  assert.equal(made.status, 200, made.text)
  const { id } = made.body.data as { id: string }
  const files = exportService(t.app, exportSources(t.app))
  const opens = (by: Program, area: AgentArea = 'keywords') =>
    files.open(reading(by, area), a, id).then(
      ({ file }) => file.rows === 1,
      () => false,
    )
  assert.equal(await opens(program), true)
  assert.equal(await opens(await server.connect('api')), false)

  const change = (rights: ConnectionRights) =>
    agentConnections.changeConnection(t.app, owner, org, program.connection.id, { rights })
  await change(without('keywords', 'read'))
  // The link names the file and not its area. SQL knows it, whatever the caller says.
  assert.deepEqual([await opens(program), await opens(program, 'sites')], [false, false])
  await change(everyRight)
  assert.equal(await opens(program), true)
  await server.end(program)
  assert.equal(await opens(program), false)
})

await test('every kind of file closes with its own area and with no other', async () => {
  await using t = await setup()
  const { a, org, owner } = t.fixture
  await using server = await agentServer(t)
  const program = await server.connect('api')
  // The kind of a file and the area it belongs to. Without a website it is one of the organization.
  const members = { kind: 'team.members', area: 'team', site: null } as const
  const kinds = [
    { kind: 'keywords.list', area: 'keywords', site: a },
    { kind: 'behavior.pages', area: 'visitors', site: a },
    { kind: 'visitors.pages', area: 'visitors', site: a },
    { kind: 'ai_visibility.answers', area: 'ai_visibility', site: a },
    { kind: 'ai_visibility.check', area: 'ai_visibility', site: null },
    { kind: 'backlinks.check', area: 'backlinks', site: null },
    members,
  ] as const
  const change = (rights: ConnectionRights) =>
    agentConnections.changeConnection(t.app, owner, org, program.connection.id, { rights })
  const actor = { ...reading(program, 'keywords'), area: 'any' } as Principal
  const create = ({ kind, site }: (typeof kinds)[number]) =>
    t.app.write(actor, async (tx) => {
      if (site) await resolveScope(tx, site, 'read')
      const id = await exportFiles.open(tx, site ? { site } : { org }, {
        kind,
        format: 'csv',
        name: 'liste.csv',
      })
      await exportFiles.close(tx, id, 0)
      return id
    })
  const broad = await create(members)
  const legacy = await create(members)
  await t.admin.query('UPDATE app.export_file SET team_access=NULL WHERE id=$1', [legacy])
  const find = (id: string) => t.app.read(actor, (tx) => exportFiles.find(tx, { org }, id))
  assert.equal(await find(legacy), null)
  assert.ok(await find(broad))

  // Organization files remember every right held at creation. Isolate each area.
  const files = new Map<string, string>()
  for (const entry of kinds) {
    if (!entry.site) await change({ [entry.area]: ['read'] })
    files.set(entry.kind, await create(entry))
  }
  await change(everyRight)
  assert.ok(await find(broad))
  const opens = async () => {
    const open: string[] = []
    for (const { kind, site } of kinds) {
      const found = await t.app.read(actor, async (tx) => {
        if (site) await resolveScope(tx, site, 'read')
        return exportFiles.find(tx, site ? { site } : { org }, files.get(kind)!)
      })
      if (found) open.push(kind)
    }
    return open
  }
  const all = kinds.map(({ kind }) => kind)
  assert.deepEqual(await opens(), all)
  for (const area of new Set(kinds.map((entry) => entry.area))) {
    await change(without(area, 'read'))
    assert.equal(await find(broad), null, area)
    assert.deepEqual(
      await opens(),
      kinds.filter((entry) => entry.area !== area).map(({ kind }) => kind),
      area,
    )
  }
})
