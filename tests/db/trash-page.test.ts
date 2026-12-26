// The trash as a page: what was deleted at a stretch is one step, counted by area and by who did it,
// and everything comes back on its own with a clear answer.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { TrashStepsQuery } from '@crawlfoundry/contracts/trash'
import { AgentId } from '@crawlfoundry/contracts/agents'
import { automationService, scheduleService, trashService } from '@crawlfoundry/core'
import { rankingService } from '@crawlfoundry/core/rankings'
import { agents, type Principal } from '@crawlfoundry/database'
import { binKinds, binPlace } from '../../apps/web/src/trash-kinds.ts'
import { agentServer } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'
import { visibilityRows } from './visibility-rows.ts'

const code = (code: string) => ({ code })
const minute = 60_000
const lists = 'keywords.list'

const list = async (t: TestSystem, site: string, name: string) => {
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO data.keyword_list(id,workspace_id,name,mode,created_at,updated_at) VALUES($1,$2,$3,'manual',1,1)`,
    [id, site, name],
  )
  return id
}
// As if everything so far had happened earlier.
const earlier = (t: TestSystem, minutes: number) =>
  t.admin.query('UPDATE app.trash_entry SET at=at-$1,expires_at=expires_at-$1', [minutes * minute])

await test('what one person deletes at a stretch is one step', async (suite) => {
  await using t = await setup()
  const { a, b, owner, editor, reader, other } = t.fixture
  const trash = trashService(t.app)
  const put = async (who: Principal, name: string, site = a) =>
    (await trash.put(who, site, { kind: lists, items: [await list(t, site, name)] }))[0]!
  const steps = async (query: TrashStepsQuery = {}, who: Principal = owner, site: WorkspaceId = a) =>
    trash.page(who, site).steps(query)
  const shown = async (query: TrashStepsQuery = {}) =>
    (await steps(query)).items.map(({ count, items }) => [count, ...items.map(({ label }) => label)])

  await suite.test('pauses of ten minutes and the end of an hour part two steps', async () => {
    await put(owner, 'A')
    await earlier(t, 9)
    await put(owner, 'B')
    assert.deepEqual(await shown(), [[2, 'B', 'A']])
    await earlier(t, 11)
    await put(owner, 'C')
    assert.deepEqual(await shown(), [
      [1, 'C'],
      [2, 'B', 'A'],
    ])
    for (const name of ['D', 'E', 'F', 'G', 'H', 'I']) {
      await earlier(t, 9)
      await put(owner, name)
    }
    // I came 54 minutes after C, J would come 63 minutes after it.
    await earlier(t, 9)
    await put(owner, 'J')
    assert.deepEqual(await shown(), [
      [1, 'J'],
      [7, 'I', 'H', 'G', 'F'],
      [2, 'B', 'A'],
    ])
  })

  await suite.test('the rest of a step and further steps load page by page', async () => {
    const first = await steps({ limit: 1 })
    const second = await steps({ limit: 1, cursor: first.nextCursor! })
    const last = await steps({ limit: 1, cursor: second.nextCursor! })
    assert.deepEqual(
      [first, second, last].map(({ items }) => items[0]?.count),
      [1, 7, 2],
    )
    assert.equal(last.nextCursor, null)
    const long = second.items[0]!
    assert.equal(long.at, long.items[0]!.at)
    assert.ok(long.expiresAt < long.items[0]!.expiresAt)
    const page = trash.page(owner, a)
    const start = await page.entries({ step: long.id, limit: 5 })
    const rest = await page.entries({ step: long.id, limit: 5, cursor: start.nextCursor! })
    assert.equal([...start.items, ...rest.items].map(({ label }) => label).join(''), 'IHGFEDC')
    assert.equal(rest.nextCursor, null)
    // A step of one website is unknown to another.
    assert.deepEqual((await trash.page(owner, b).entries({ step: long.id })).items, [])
  })

  await suite.test('another person starts a step of their own', async () => {
    const view = { kind: 'keywords.view', items: [randomUUID()] }
    await t.admin.query(
      `INSERT INTO data.keyword_saved_view(id,workspace_id,name,state,created_at,updated_at) VALUES($1,$2,'Leicht','{}',1,1)`,
      [view.items[0], a],
    )
    await trash.put(editor, a, view)
    const { items, counts } = await steps()
    assert.deepEqual([items[0]?.by, items[0]?.count, items[0]?.connection], [editor.name, 1, null])
    assert.equal(counts.total, 11)
    assert.deepEqual(counts.areas, [{ area: 'keywords', count: 11 }])
    assert.deepEqual(
      counts.who.map(({ by, count }) => [by, count]),
      [
        [owner.name, 10],
        [editor.name, 1],
      ],
    )
    const [, second] = counts.who
    assert.deepEqual(await shown({ who: second!.key }), [[1, 'Leicht']])
    assert.deepEqual(await shown({ who: 'programs' }), [])
    assert.equal((await steps({ who: 'people' })).items.length, 4)
    // The counts name everything, whatever the filter leaves.
    assert.equal((await steps({ area: 'reports' })).counts.total, 11)
    assert.deepEqual(await shown({ area: 'reports' }), [])
  })

  await suite.test('an address never stands in for a name', async () => {
    const name = 'jana@agentur.example'
    await t.admin.query('UPDATE auth."user" SET name=$2 WHERE id=$1', [editor.subject, name])
    const page = await steps()
    assert.equal(page.items[0]?.by, null)
    assert.doesNotMatch(JSON.stringify([page, await trash.list(owner, a)]), /@/)
  })

  await suite.test('only people who may bring something back open it', async () => {
    await assert.rejects(steps({}, reader), code('forbidden'))
    await assert.rejects(trash.page(reader, a).entries(), code('forbidden'))
    await assert.rejects(steps({}, other), code('not_found'))
    const mine = (await steps({}, editor)).items
    // Lists are for managers, a saved view is for everybody who edits.
    assert.deepEqual(
      mine.slice(0, 2).map(({ items }) => items.map(({ state }) => state)),
      [['ready'], ['role']],
    )
    const [entry] = mine[1]!.items
    const { items } = await trash.page(editor, a).bring({ ids: [entry!.id] })
    assert.deepEqual(items, [{ id: entry!.id, error: 'not_found', needs: null }])
    const all = { ids: [entry!.id] }
    await assert.rejects(trash.page(reader, a).bring(all), code('forbidden'))
    const foreign = await trash.page(owner, b).bring(all)
    assert.deepEqual(foreign.items, [{ id: entry!.id, error: 'not_found', needs: null }])
    assert.equal((await steps()).counts.total, 11)
  })

  await suite.test('a module that is off hides its things', async () => {
    const change = (modules: string) =>
      t.admin.query(`UPDATE app.organization SET disabled_modules=$1 WHERE id=$2`, [
        modules,
        t.fixture.org,
      ])
    await change('{keywords}')
    assert.deepEqual((await steps()).counts, { total: 0, areas: [], who: [] })
    await change('{}')
  })
})

await test('a program has its own steps, and saved rankings stay with their person', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, owner, editor } = t.fixture
  const trash = trashService(t.app)
  const program = await server.connect('mcp', { sites: [a] })
  const ids = [await list(t, a, 'Eins'), await list(t, a, 'Zwei')]
  await trash.put(owner, a, { kind: lists, items: [await list(t, a, 'Selbst')] })
  await server.call(program, 'items_delete', { site: a, kind: lists, ids })
  const { items, counts } = await trash.page(owner, a).steps()
  const { label } = program.connection
  assert.deepEqual(
    items.map(({ by, connection, count }) => [by, connection, count]),
    [
      [owner.name, label, 2],
      [owner.name, null, 1],
    ],
  )
  const key = counts.who.find(({ connection }) => connection)?.key
  assert.match(key!, /^program-[0-9a-f]{12}$/)
  for (const who of [key!, 'programs'])
    assert.equal((await trash.page(owner, a).steps({ who })).items.length, 1)

  const rankings = rankingService(t.app)
  const area = 'rankings' as const
  const view = await rankings.saveView(editor, a, { area, name: 'Privat', state: {} })
  await rankings.removeView(editor, a, { area, id: view.items[0]!.id })
  const seen = async (who: Principal) =>
    (await trash.page(who, a).steps({ area: 'rankings' })).items.map(({ items }) => items[0]?.label)
  assert.deepEqual([await seen(editor), await seen(owner)], [['Privat'], []])
  assert.equal((await trash.list(owner, a, { kinds: ['rankings.view'] })).items.length, 0)
})

await test('everything comes back on its own and says why not', async (suite) => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const trash = trashService(t.app)
  const page = trash.page(owner, a)
  const rows = visibilityRows(t)

  await suite.test('one refusal never holds up the others', async () => {
    const [free, taken] = [await list(t, a, 'Frei'), await list(t, a, 'Belegt')]
    const [one] = await trash.put(owner, a, { kind: lists, items: [free] })
    const [two] = await trash.put(owner, a, { kind: lists, items: [taken] })
    await list(t, a, 'Belegt')
    const unknown = randomUUID()
    const { items } = await page.bring({ ids: [two!.id, unknown, one!.id] })
    assert.deepEqual(
      items.map(({ id, error }) => [id, error]),
      [
        [two!.id, 'duplicate'],
        [unknown, 'not_found'],
        [one!.id, null],
      ],
    )
    const left = await page.entries()
    assert.deepEqual(
      left.items.map(({ label, state }) => [label, state]),
      [['Belegt', 'ready']],
    )
  })

  await suite.test('an answer comes back with its question, or names it', async () => {
    const question = await rows.question(a, 'Wer bietet Hochbeete an?')
    const time = Date.now() - minute
    await rows.answer(a, question, 'openai', time, { response: 'GartenHaus.' })
    const second = await rows.answer(a, question, 'gemini', time, { response: 'Beetwelt.' })
    const [answer] = await trash.put(owner, a, { kind: 'ai_visibility.answer', items: [second] })
    const [asked] = await trash.put(owner, a, { kind: 'ai_visibility.question', items: [question] })
    const alone = await page.bring({ ids: [answer!.id] })
    assert.deepEqual(alone.items, [{ id: answer!.id, error: 'conflict', needs: asked }])
    const both = await page.bring({ ids: [answer!.id, asked!.id] })
    assert.deepEqual(
      both.items.map(({ error }) => error),
      [null, null],
    )
  })

  await suite.test('right after deleting, the thing itself is name enough', async () => {
    const kept = await list(t, a, 'Rückgängig')
    await trash.put(owner, a, { kind: lists, items: [kept] })
    const { items } = await page.bring({ kind: lists, items: [kept.toUpperCase(), 'nie da'] })
    assert.deepEqual(items.map(({ error }) => error).sort(), ['not_found', null].sort())
    const again = await page.bring({ kind: lists, items: [kept] })
    assert.deepEqual(again.items, [{ id: kept, error: 'not_found', needs: null }])
  })

  await suite.test('a schedule stays paused', async () => {
    const plans = scheduleService(t.app, { automation: automationService(t.app) })
    const { id } = await plans.save(owner, a, { tool: 'audit', name: 'Technik' })
    const state = async () =>
      (
        await t.admin.query<{ state: string }>(
          'SELECT state FROM jobs.automation_schedule WHERE id=$1',
          [id],
        )
      ).rows[0]
    assert.deepEqual(await state(), { state: 'active' })
    await trash.put(owner, a, { kind: 'automation.schedule', items: [id] })
    await page.bring({ kind: 'automation.schedule', items: [id] })
    assert.deepEqual(await state(), { state: 'paused' })
  })

  await suite.test('an agent somebody removed lies there and comes back paused', async () => {
    const id = AgentId.parse(randomUUID())
    await t.admin.query(
      `INSERT INTO app.agent(id,organization_id,workspace_id,type,role,pace,state,budget_cents,revision,
        created_by,created_at) VALUES($1,$2,$3,'content_maker','maker','daily','active',0,1,$4,1)`,
      [id, t.fixture.org, a, owner.subject],
    )
    await t.app.write(owner, (tx) => agents.removeAgent(tx, t.fixture.org, id, 1))
    const { items } = await page.steps({ area: 'actions' })
    assert.equal(items[0]?.items[0]?.item, id)
    const { items: back } = await page.bring({ kind: 'actions.agent', items: [id] })
    assert.equal(back[0]?.error, null)
    const { rows } = await t.admin.query('SELECT state FROM app.agent WHERE id=$1', [id])
    assert.deepEqual(rows, [{ state: 'paused' }])
    assert.equal((await page.steps({ area: 'actions' })).items.length, 0)
  })

  await suite.test('the app has words, a symbol and a place for every kind', async () => {
    const { rows } = await t.admin.query<{ kind: string }>('SELECT kind FROM app.trash_kind ORDER BY 1')
    assert.deepEqual(
      rows.map(({ kind }) => kind),
      Object.keys(binKinds).sort(),
    )
    for (const { kind } of rows) assert.ok(binPlace({ kind }), kind)
  })

  await suite.test('every kind tells its state in a transaction that only reads', async () => {
    await t.admin.query(
      `INSERT INTO app.trash_entry(workspace_id,organization_id,kind,item,label,actor,at,expires_at,epoch)
       SELECT CASE k.level WHEN 'site' THEN $1::uuid END,CASE k.level WHEN 'organization' THEN $2::uuid END,
        k.kind,gen_random_uuid()::text,k.kind,$3,1,2,i.epoch FROM app.trash_kind k CROSS JOIN app.installation i`,
      [a, t.fixture.org, owner.subject],
    )
    const kinds = await t.admin.query<{ level: string; n: number }>(
      'SELECT level,count(*)::int AS n FROM app.trash_kind GROUP BY 1',
    )
    const size = Object.fromEntries(kinds.rows.map(({ level, n }) => [level, n]))
    const gone = async (home: typeof page) =>
      (await home.entries({ limit: 200 })).items.filter(({ state }) => state === 'gone').length
    assert.equal(await gone(page), size.site)
    assert.equal(await gone(trash.organization.page(owner, t.fixture.org)), size.organization)
  })
})

await test('the organization has a page of its own', async () => {
  await using t = await setup()
  const { org, foreignOrg, owner, editor, other } = t.fixture
  const trash = trashService(t.app).organization
  const kind = 'reports.template'
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO app.report_template(id,organization_id,name,content,updated_by,created_at,updated_at)
     VALUES($1,$2,'Monatlich','{}',$3,1,1)`,
    [id, org, owner.subject],
  )
  await trash.put(owner, org, { kind, items: [id] })
  const { items, counts } = await trash.page(owner, org).steps()
  assert.deepEqual([items[0]?.items[0]?.label, counts.total], ['Monatlich', 1])
  for (const who of [editor, other])
    await assert.rejects(trash.page(who, org).steps(), code('forbidden'))
  await assert.rejects(trash.page(owner, foreignOrg).steps(), code('forbidden'))
  const back = { kind, items: [id] }
  await assert.rejects(trash.page(other, org).bring(back), code('forbidden'))
  assert.equal((await trash.page(owner, org).bring(back)).items[0]?.error, null)
})
