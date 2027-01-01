// Tasks from an audit as a connection reads and works them, beside a confirmed company profile.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SuggestionList, TaskBrief, TaskList } from '@crawlfoundry/contracts/agent/actions'
import type { Findings, RulePages, Summary } from '@crawlfoundry/contracts/agent/audit-api'
import { saveProfile } from '@crawlfoundry/core'
import { taskBoard } from '@crawlfoundry/core/tasks'
import { createTask, suggestTaskPages } from '@crawlfoundry/core/task-work'
import type { TaskPageMatches } from '@crawlfoundry/contracts/task-work'
import type { z } from 'zod'
import { agentServer, without, type Reply } from '../agent.ts'
import { setup } from '../setup.ts'
import { gardenAudit, pages } from './content-fixture.ts'

const dataOf = <T extends z.ZodType>(reply: Reply) => {
  assert.equal(reply.status, 200, reply.text)
  return reply.body.data as z.infer<T>
}

await test('task suggestions rank distinct whole words before limiting the audit to 500 paths', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const audit = await gardenAudit(t)
  await t.admin.query(
    `WITH added AS (
       INSERT INTO data.url_ref(workspace_id,normalization,path)
       SELECT $1,1,'/'||n||CASE WHEN n=600 THEN '/Tulpen-pflege'
         ELSE '/tulpen-tulpen-pflegeleicht' END FROM generate_series(10,600) n
       RETURNING workspace_id,id,path
     ) INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
       SELECT workspace_id,$2,id,split_part(path,'/',2)::int,200,
         (SELECT facts FROM data.audit_page WHERE audit_id=$2 AND ordinal=0),'{}',0,0 FROM added`,
    [a, audit],
  )
  const found = await suggestTaskPages(t.app, owner, a, { text: 'Tulpen Pflege' })
  assert.equal(found.pages[0], 'https://garten.example/600/Tulpen-pflege')
})

await test('a finding of an audit becomes a task somebody can read and work on', async (suite) => {
  await using t = await setup()
  const { a: site, owner } = t.fixture
  await t.admin.query("UPDATE app.workspace SET market='DE',language='de' WHERE id=$1", [site])
  await saveProfile(t.app, owner, site, {
    ...{ brand: 'Garten Beispiel', audience: 'Privatkunden', offer: 'Wir pflegen Gärten.' },
    goal: 'Mehr Anfragen',
  })
  const old = await createTask(t.app, owner, site, {
    from: 'free',
    task: { goal: 'Bilder verkleinern', rationale: 'Die Seite lädt langsam.' },
  })
  await gardenAudit(t)
  const known = pages['/balkon']!
  await gardenAudit(t, { ...pages, '/balkon': known.replace(/<title>.*?<\/title>/, '') })
  await using server = await agentServer(t)
  const program = await server.connect('mcp')
  const call = (tool: string, args: object = {}) => server.call(program, tool, { site, ...args })
  const read = async (taskId: string, view: string) => call('actions_get', { taskId, view })

  await suite.test('the overview names pages of what got worse and what to fix first', async () => {
    const { worse, fixFirst } = dataOf<typeof Summary>(await call('audit_overview'))
    const lost = worse.find(({ rule }) => rule === 'title_missing')
    assert.deepEqual(lost?.paths, ['/balkon'])
    assert.deepEqual(fixFirst.find(({ rule }) => rule === 'http_error')?.paths, ['/alt'])
  })

  await suite.test('only whole words of this website suggest task pages', async () => {
    const text = 'ROSEN Pflege auf dem Balkon prüfen'
    const found = await suggestTaskPages(t.app, owner, site, { text })
    assert.equal(found.pages[0], 'https://garten.example/rosen-pflege')
    assert.equal(found.pages.length, 3)
    const reply = await call('actions_list', { view: 'pages', text })
    assert.deepEqual(dataOf<typeof TaskPageMatches>(reply), found)
    const api = await server.connect('api')
    const path = '/api/v1/sites/' + site + '/tasks/page-suggestions?text=' + encodeURIComponent(text)
    assert.deepEqual(dataOf<typeof TaskPageMatches>(await server.rest(api, 'GET', path)), found)
    const limited = { rights: without('audit', 'read') }
    for (const denied of [
      await server.call(await server.connect('mcp', limited), 'actions_list', {
        site,
        view: 'pages',
        text,
      }),
      await server.rest(await server.connect('api', limited), 'GET', path),
    ]) {
      assert.deepEqual(dataOf<typeof TaskPageMatches>(denied), { pages: [] })
      assert.deepEqual(denied.body.missing, [{ fields: ['pages'], reason: 'no_right' }])
    }
    assert.deepEqual(await suggestTaskPages(t.app, owner, site, { text: 'Rosenkohl' }), { pages: [] })
    const empty = await call('actions_list', { view: 'pages', text: 'Rosenkohl' })
    assert.deepEqual(dataOf<typeof TaskPageMatches>(empty), { pages: [] })
    assert.deepEqual(empty.body.missing, [])
    assert.deepEqual(await suggestTaskPages(t.app, owner, t.fixture.b, { text }), { pages: [] })
    await assert.rejects(suggestTaskPages(t.app, t.fixture.other, site, { text }), { code: 'not_found' })
  })

  type Suggested = z.infer<typeof SuggestionList>['items']
  const suggested = async (): Promise<Suggested> =>
    dataOf<typeof SuggestionList>(await call('actions_list', { view: 'suggestions' })).items
  const titled = (items: Suggested) => items.map(({ title }) => title)
  const [gone, missing] = ['Seite /alt nicht erreichbar (404)', 'Seitentitel fehlt: /balkon']

  await suite.test('the lost title and the broken page are suggestions', async () => {
    const items = await suggested()
    assert.ok(titled(items).includes(gone), JSON.stringify(titled(items)))
    assert.ok(titled(items).includes(missing), JSON.stringify(titled(items)))
    const { id } = items.find(({ title }) => title === missing)!
    const made = await call('actions_save', { action: 'create', suggestion: id })
    assert.equal(made.status, 200, made.text)
    assert.ok(!titled(await suggested()).includes(missing))
  })

  await suite.test('a task of the finding has a readable title, its brief opens', async () => {
    const { items: rules, run } = dataOf<typeof Findings>(await call('audit_findings'))
    assert.ok(run && rules.some(({ rule }) => rule === 'http_error'))
    const found = await call('audit_findings', { view: 'rule', rule: 'http_error' })
    const [page] = dataOf<typeof RulePages>(found).items
    const made = await call('actions_save', {
      action: 'create',
      finding: { auditId: run.id, urlId: page!.id, rule: 'http_error' },
    })
    const { task } = made.body.data as { task: string }
    for (const id of [task, old.packageId])
      for (const view of ['brief', 'events', 'results']) {
        const reply = await read(id, view)
        assert.equal(reply.status, 200, `${view} ${reply.text}`)
      }
    const brief = dataOf<typeof TaskBrief>(await read(task, 'brief'))
    assert.partialDeepStrictEqual(brief.task, { title: gone, subject: 'http_error' })
    assert.partialDeepStrictEqual(brief.company, { brand: 'Garten Beispiel' })
    const { items } = dataOf<typeof TaskList>(await call('actions_list', { search: 'nicht erreichbar' }))
    assert.deepEqual(
      items.map(({ id, title }) => [id, title]),
      [[task, gone]],
    )
    assert.ok(!titled(await suggested()).includes(gone))
  })

  await suite.test('an instruction comes back as it was stored', async () => {
    const said = await call('actions_save', {
      ...{ action: 'instruct', taskId: old.packageId, text: '  Bitte kurz halten.  ' },
    })
    assert.equal((said.body.data as { text: string }).text, 'Bitte kurz halten.')
  })

  await suite.test('a task is deleted by its number as everywhere else', async () => {
    const { items } = dataOf<typeof TaskList>(await call('actions_list', { search: 'Bilder' }))
    const { id, number } = items[0]!
    const gone = await call('items_delete', { kind: 'actions.task', ids: [String(number), '999'] })
    assert.partialDeepStrictEqual((gone.body.data as { items: object[] }).items, [
      { id: String(number), result: 'deleted', label: `#${String(number)} Bilder verkleinern` },
      { id: '999', result: 'failed', error: 'not_found' },
    ])
    const back = await call('items_restore', { action: 'restore', kind: 'actions.task', ids: [id] })
    assert.partialDeepStrictEqual((back.body.data as { items: object[] }).items, [
      { result: 'restored' },
    ])
  })
})

await test('the board reports an extra free task only when a second page exists', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const create = (n: number) =>
    createTask(t.app, owner, a, {
      from: 'free',
      task: { goal: 'Seite ' + n + ' prüfen', rationale: 'Offene Frage' },
    })
  // The board includes completed tasks. Only 200 may be open at once.
  const createdAt = Date.now()
  for (let i = 1; i <= 200; i++) await create(i)
  await assert.rejects(create(201), { code: 'limit_reached' })
  await t.admin.query(
    "UPDATE data.work_package SET decision='applied',decided_by=$1,decided_at=$2 WHERE workspace_id=$3 AND decision IS NULL",
    [owner.subject, Date.now(), a],
  )
  for (let i = 201; i <= 300; i++) await create(i)
  const full = await taskBoard(t.app, owner, a)
  assert.deepEqual([full.more, full.free.length], [false, 300])
  assert.equal(full.free.filter((task) => task.decision === 'applied').length, 200)
  await create(301)
  await t.admin.query('UPDATE data.work_package SET created_at=$1 WHERE workspace_id=$2', [createdAt, a])
  const first = await taskBoard(t.app, owner, a)
  const open = first.free.find((task) => task.decision === null)
  assert.ok(open)
  await t.admin.query(
    "UPDATE data.work_package SET decision='declined',decided_by=$1,decided_at=$2 WHERE workspace_id=$3 AND id=$4",
    [owner.subject, Date.now(), a, open.packageId],
  )
  const last = await taskBoard(t.app, owner, a, 300)
  assert.deepEqual([first.more, first.free.length, last.more, last.free.length], [true, 300, false, 1])
  assert.equal(new Set([...first.free, ...last.free].map((task) => task.packageId)).size, 301)
  assert.deepEqual([first.tasks.length, last.tasks.length], [300, 1])
  assert.equal(new Set([...first.tasks, ...last.tasks].map((task) => task.packageId)).size, 301)
})
