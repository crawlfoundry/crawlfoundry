// An exported file opens for the connection that asked, as long as it may still read the area the
// rows come from.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import type { ConnectionRights } from '@crawlfoundry/contracts/agent/connections'
import { agentConnections, digest, exportService, exportSources } from '@crawlfoundry/core'
import type { Principal } from '@crawlfoundry/database'
import { sql } from 'drizzle-orm'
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
  const kinds = [
    { kind: 'keywords.list', area: 'keywords', site: a },
    { kind: 'behavior.pages', area: 'visitors', site: a },
    { kind: 'visitors.pages', area: 'visitors', site: a },
    { kind: 'ai_visibility.answers', area: 'ai_visibility', site: a },
    { kind: 'ai_visibility.check', area: 'ai_visibility', site: null },
    { kind: 'backlinks.check', area: 'backlinks', site: null },
    { kind: 'team.members', area: 'team', site: null },
  ] as const
  const files = new Map<string, string>()
  for (const { kind, site } of kinds) {
    const { rows } = await t.admin.query<{ id: string }>(
      `INSERT INTO app.export_file(workspace_id,organization_id,kind,format,name,actor,binding,at,expires_at,rows,bytes)
       SELECT $1,$2,$3,'csv','liste.csv',g.user_id,'grant:'||g.id,x.at,x.at+86400000,0,0
       FROM app.access_grant g,(SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS at) x WHERE g.id=$4 RETURNING id`,
      [site, site ? null : org, kind, program.connection.id],
    )
    files.set(kind, rows[0]?.id ?? assert.fail())
  }
  const opens = async () => {
    const open: string[] = []
    for (const { kind, site } of kinds) {
      const actor = { ...reading(program, 'keywords'), area: 'any' } as Principal
      const found = await t.app.read(actor, async (tx) => {
        if (site) await resolveScope(tx, site, 'read')
        const { rows } = await tx.execute(
          sql`SELECT app.export_find(${site},${site ? null : org},${files.get(kind)}) AS file`,
        )
        return rows[0]?.file
      })
      if (found) open.push(kind)
    }
    return open
  }
  const all = kinds.map(({ kind }) => kind)
  assert.deepEqual(await opens(), all)
  for (const area of new Set(kinds.map((entry) => entry.area))) {
    await agentConnections.changeConnection(t.app, owner, org, program.connection.id, {
      rights: without(area, 'read'),
    })
    assert.deepEqual(
      await opens(),
      kinds.filter((entry) => entry.area !== area).map(({ kind }) => kind),
      area,
    )
  }
})
