import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import type { ConnectionRights } from '@crawlfoundry/contracts/agent/connections'
import type { AgentArea, AgentRight } from '@crawlfoundry/contracts/agent/common'
import {
  digest,
  exportService,
  exportSource,
  importKeywords,
  library,
  trashService,
} from '@crawlfoundry/core'
import { bind, listScopes, type Principal } from '@crawlfoundry/database'
import { z } from 'zod'
import { agentServer, origin, type Channel, type Program } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'

// A connection reaches the areas and websites it was given, and nothing next to them.
const channels = ['api', 'mcp'] satisfies Channel[]
const acting = (
  { token, channel, address }: Program,
  area: AgentArea,
  right: AgentRight,
): Principal => ({
  ...{ kind: channel, digest: digest(token), client: '', resource: origin + address },
  ...{ area, right },
})

await test('figures imported for another website of the client stay in the app', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, customerA, owner } = t.fixture
  await t.admin.query('UPDATE app.workspace SET customer_id=$2 WHERE id=$1', [b, customerA])
  const { ids } = await importKeywords(t.app, owner, a, {
    ...{ market: 'DE', language: 'de', device: 'mobile', engine: 'google', location: null },
    ...{ source: 'manual', list: null, maximumCents: 0, tracked: true },
    entries: [{ phrase: 'Rosen schneiden', topic: null }],
  })
  const place = { market: 'DE', language: 'de', device: 'desktop', location: null, engine: 'google' }
  const day = new Date().toISOString().slice(0, 10)
  const stats = { volume: 1000, difficulty: 30, competition: null, cpc: null, intent: null, trend: [] }
  const body = {
    ...{ kind: 'domainSnapshot', date: day, market: place, partial: false },
    ...{ source: 'Fixture', domain: 'garten.example', origin: 'snapshot', depth: 100, total: 1 },
    rows: [{ phrase: 'Rosen schneiden', organic: [], stats }],
  }
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
     VALUES($1,$2,'domainSnapshot','Import',$3,$4,$4,$5)`,
    [b, id, JSON.stringify(body), Date.now(), digest(id)],
  )
  const volume = async (actor: Principal) => {
    const page = { order: 'phrase', desc: false, page: 1, size: 25 } as const
    const { items } = await library(t.app, actor, a, page)
    return items.find((row) => row.id === ids[0])?.metrics?.value.volume ?? null
  }
  assert.equal(await volume(owner), 1000)
  for (const channel of channels) {
    const rights = { keywords: ['read'] } satisfies ConnectionRights
    const program = await server.connect(channel, { rights })
    assert.equal(await volume(acting(program, 'keywords', 'read')), null)
  }
})

const list = async (t: TestSystem, site: string) => {
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO data.keyword_list(id,workspace_id,name,mode,created_at,updated_at) VALUES($1,$2,$3,'manual',1,1)`,
    [id, site, id],
  )
  return id
}
const rows = (kind: string) =>
  exportSource({
    kind,
    filter: z.strictObject({}),
    open: () => ({
      file: 'rows',
      columns: [
        {
          key: 'name',
          label: { de: 'Name', en: 'Name' },
          kind: 'text',
          value: (row: { name: string }) => row.name,
        },
      ],
      pages: [[{ name: 'Rosen' }]],
    }),
  })

await test('trash and files belong to the right of their area', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a } = t.fixture
  // A kind of keywords that names no module, as schedules do.
  await t.admin.query(`
    INSERT INTO app.grant_opening(area,need,feature) VALUES('keywords','read',''),('keywords','delete','')
     ON CONFLICT DO NOTHING;
    CREATE FUNCTION data.trash_find_open(w uuid,item text) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS
     $$ SELECT name FROM data.keyword_list WHERE workspace_id=w AND id::text=item $$;
    CREATE FUNCTION data.trash_erase_open(w uuid,item text) RETURNS void LANGUAGE sql SET search_path=pg_catalog,pg_temp AS
     $$ DELETE FROM data.keyword_list WHERE workspace_id=w AND id::text=item $$;
    INSERT INTO app.trash_kind(kind,level,find,erase) VALUES
     ('keywords.open','site','data.trash_find_open','data.trash_erase_open')`)
  const trash = trashService(t.app)
  const files = exportService(t.app, [rows('keywords.rows')])
  const file = { kind: 'keywords.rows', format: 'csv', locale: 'de', filter: {} } as const
  for (const channel of channels) {
    const outside = await server.connect(channel, { rights: { sites: ['read'] } })
    const reader = await server.connect(channel, { rights: { keywords: ['read'] } })
    const editor = await server.connect(channel, { rights: { keywords: ['read', 'write', 'delete'] } })
    const one = { kind: 'keywords.open', items: [await list(t, a)] }
    await assert.rejects(trash.put(acting(outside, 'sites', 'read'), a, one))
    await assert.rejects(trash.put(acting(reader, 'keywords', 'read'), a, one))
    const [entry] = await trash.put(acting(editor, 'keywords', 'delete'), a, one)
    assert.ok(entry)
    const seen = async (program: Program, area: AgentArea) =>
      (await trash.list(acting(program, area, 'read'), a)).items.some(({ id }) => id === entry.id)
    assert.deepEqual([await seen(outside, 'sites'), await seen(reader, 'keywords')], [false, true])
    await assert.rejects(files.create(acting(outside, 'sites', 'read'), a, file))
    assert.ok(await files.create(acting(reader, 'keywords', 'read'), a, file))
  }
})

await test('a program names one of its websites to check a domain', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, org, owner } = t.fixture
  await t.admin.query(
    `INSERT INTO app.grant_opening(area,need,feature) VALUES('ai_visibility','read','visibility'),('ai_visibility','buy','visibility')
     ON CONFLICT DO NOTHING`,
  )
  const terms = (actor: Principal, home: string | null) =>
    t.app.write(actor, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      const { rows } = await tx.execute(
        sql`SELECT jobs.check_terms(${org}::uuid,'prompt','selfhost',${'0'.repeat(64)},${home}::uuid) AS value`,
      )
      return (rows[0]?.value as { availableCents: number | null }).availableCents
    })
  assert.equal(await terms(owner, null), null)
  for (const channel of channels) {
    const program = await server.connect(channel)
    const actor = acting(program, 'ai_visibility', 'read')
    assert.equal(await terms(actor, a), null)
    for (const home of [null, b]) await assert.rejects(terms(actor, home))
  }
})
