// A task from the free list to the live website, worked on by a program over MCP while a
// person answers, sends back and approves in the app. No connection approves its own work.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { PackageId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import type { EventList } from '@crawlfoundry/contracts/agent/updates'
import type {
  Claimed,
  Reported,
  Submitted,
  TaskBrief,
  TaskList,
} from '@crawlfoundry/contracts/agent/actions'
import { ProposalId } from '@crawlfoundry/contracts/agents'
import { finishTask } from '@crawlfoundry/core/task-work'
import { addInstruction, approveTask, reviewTask } from '@crawlfoundry/core/tasks'
import { digest } from '@crawlfoundry/core'
import { listScopes, type Principal } from '@crawlfoundry/database'
import type { z } from 'zod'
import { agentServer, type AgentServer, type Program } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'

const page = 'https://garten.example/schuhe'
// Data of a call that has to work.
function asking(server: AgentServer, me: Program) {
  return async <T>(tool: string, args: object = {}) => {
    const { status, body } = await server.call(me, tool, args)
    assert.equal(status, 200, `${tool} ${JSON.stringify(body)}`)
    return body.data as T
  }
}
// The person in the app, with the state of access the page was opened with.
async function person(t: TestSystem, site: WorkspaceId) {
  const { owner } = t.fixture
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, site))
  assert.ok(scope)
  return { ...owner, expectedAccess: scope.stamp }
}
async function approve(
  t: TestSystem,
  site: WorkspaceId,
  task: PackageId,
  brief: z.infer<typeof TaskBrief>,
) {
  assert.ok(brief.result)
  const { rows } = await t.admin.query<{ revision: number }>(
    'SELECT revision FROM app.workspace WHERE id=$1',
    [site],
  )
  const seen = {
    proposalId: ProposalId.parse(brief.result.id),
    briefVersion: brief.briefVersion,
    revision: rows[0]?.revision ?? 0,
  }
  const { key, expiresAt } = await reviewTask(t.app, await person(t, site), site, task, seen)
  await approveTask(t.app, await person(t, site), site, task, {
    target: 'result',
    ...seen,
    key,
    expiresAt,
  })
}

await test('a program works on a task and a person decides', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a: site } = t.fixture
  const me = await server.connect('mcp', { rights: { sites: ['read'], actions: ['read', 'write'] } })
  const ask = asking(server, me)
  const news = async (since: string) => {
    // Entries appear once their transaction is five seconds old.
    await setTimeout(5_100)
    return ask<z.infer<typeof EventList>>('updates_list', { since, kinds: ['task'] })
  }
  const { mark } = await ask<z.infer<typeof EventList>>('updates_list')
  let task: PackageId | undefined
  let number = 0

  await suite.test('it writes a task down, finds it and claims it by number', async () => {
    const goal = 'Titel der Schuhseite kürzen'
    await ask('actions_save', {
      action: 'create',
      goal,
      rationale: 'Er wird abgeschnitten.',
      pages: [page],
    })
    const { items } = await ask<z.infer<typeof TaskList>>('actions_list', { free: true })
    assert.deepEqual(
      items.map((row) => [row.title, row.status]),
      [[goal, 'free']],
    )
    assert.ok(items[0])
    task = PackageId.parse(items[0].id)
    number = items[0].number
    const refused = await server.call(me, 'actions_work', {
      site,
      action: 'question',
      taskId: String(number),
      question: 'Welche Anrede gilt?',
    })
    assert.partialDeepStrictEqual(refused.body, {
      error: 'conflict',
      reason: 'claim_required',
      retry: 'no',
    })
    const held = await ask<z.infer<typeof Claimed>>('actions_work', {
      action: 'claim',
      taskId: `#${number}`,
      model: 'claude-opus',
    })
    assert.deepEqual([held.claimed, held.brief?.goal, held.brief?.task.status], [true, goal, 'working'])
    // Nobody else takes it meanwhile.
    const second = asking(server, await server.connect('mcp'))
    assert.deepEqual((await second<z.infer<typeof TaskList>>('actions_list', { free: true })).items, [])
  })

  await suite.test('only a person answers its question', async () => {
    assert.ok(task)
    const options = ['Du', 'Sie']
    const asked = await ask<z.infer<typeof Reported>>('actions_work', {
      action: 'question',
      taskId: String(number),
      question: 'Welche Anrede gilt?',
      options,
    })
    const waiting = await ask<{ items: { kind: string; title: string; decides: boolean }[] }>(
      'updates_list',
      { view: 'approvals' },
    )
    assert.partialDeepStrictEqual(waiting.items, [{ kind: 'result', title: 'Welche Anrede gilt?' }])
    await addInstruction(t.app, await person(t, site), site, task, {
      text: 'Sie',
      key: randomUUID(),
      replyTo: asked.lastStep,
    })
    const after = await ask<z.infer<typeof Reported>>('actions_work', {
      action: 'note',
      taskId: String(number),
      note: 'Setze die Antwort um.',
    })
    assert.partialDeepStrictEqual(after.news, [{ kind: 'answered', by: 'person', text: 'Sie' }])
  })

  const brief = () => ask<z.infer<typeof TaskBrief>>('actions_get', { taskId: String(number) })
  const hand = async (kind: string, more: object) =>
    ask<z.infer<typeof Submitted>>('actions_work', {
      action: 'submit',
      taskId: String(number),
      kind,
      briefVersion: (await brief()).briefVersion,
      ...more,
    })
  await suite.test('a result that comes back is improved and approved by a person only', async () => {
    assert.ok(task)
    const first = {
      summary: 'Titel gekürzt.',
      steps: ['Titel ersetzen'],
      pages: [{ url: page, after: 'Schuhe für 15 Euro' }],
      key: randomUUID(),
    }
    const { content } = await hand('instruction', first)
    assert.equal(content.state, 'unchecked')
    assert.equal(content.reason, 'no_right')
    assert.deepEqual(content.conflicts, [])
    assert.equal(content.unproven[0]?.page, page)
    const { result, briefVersion } = await brief()
    // A lost answer may be sent again and counts once.
    await ask('actions_work', {
      action: 'submit',
      taskId: String(number),
      kind: 'instruction',
      briefVersion,
      ...first,
    })
    assert.equal((await brief()).result?.id, result?.id)
    // Not even with the services of the app does a connection approve or finish anything.
    const { rows: grants } = await t.admin.query<{ client: string; resource: string }>(
      'SELECT client,resource FROM app.access_grant WHERE id=$1',
      [me.connection.id],
    )
    assert.ok(grants[0] && result)
    const itself: Principal = {
      kind: 'mcp',
      digest: digest(me.token),
      ...grants[0],
      area: 'actions',
      right: 'write',
    }
    const seen = { proposalId: ProposalId.parse(result.id), briefVersion, revision: 1 }
    await assert.rejects(reviewTask(t.app, itself, site, task, seen), { code: 'forbidden' })
    await assert.rejects(
      approveTask(t.app, itself, site, task, {
        target: 'result',
        ...seen,
        key: randomUUID(),
        expiresAt: Date.now() + 1000,
        override: true,
      }),
      { code: 'forbidden' },
    )
    await assert.rejects(finishTask(t.app, itself, site, task, true), { code: 'forbidden' })
    const { rows } = await t.admin.query<{ state: string }>(
      'SELECT state FROM data.change_proposal WHERE package_id=$1',
      [task],
    )
    assert.deepEqual(rows, [{ state: 'ready' }])

    const text = 'Bitte mit Marke am Ende.'
    await addInstruction(t.app, await person(t, site), site, task, { text, key: randomUUID() })
    const { items } = await news(mark)
    assert.deepEqual(
      items.slice(-2).map(({ event, title }) => [event, title]),
      [
        ['submitted', first.summary],
        ['instructed', text],
      ],
    )
    const again = await brief()
    assert.deepEqual([again.task.status, again.result?.state], ['free', 'superseded'])
    assert.equal(again.instructions.at(-1)?.text, text)
    const late = await server.call(me, 'actions_work', {
      action: 'submit',
      taskId: String(number),
      kind: 'instruction',
      briefVersion,
      ...first,
      key: randomUUID(),
    })
    assert.equal(late.status, 409, 'it worked from an older brief')
    await ask('actions_work', { action: 'claim', taskId: String(number) })
    await hand('instruction', { summary: 'Titel mit Marke.', steps: ['Titel ersetzen'] })
    await approve(t, site, task, await brief())
    assert.equal((await brief()).result?.state, 'approved')
  })

  await suite.test('it reports the change as live and the next crawl decides', async () => {
    assert.ok(task)
    await ask('actions_work', { action: 'claim', taskId: String(number) })
    await hand('implemented', {
      summary: 'Titel ist live.',
      pages: [{ url: page, before: 'Schuhe', after: 'Schuhe | Garten' }],
    })
    assert.equal((await brief()).task.status, 'approval')
    await approve(t, site, task, await brief())
    assert.equal((await brief()).task.status, 'waiting')
  })
})

await test('limits of a program that works on tasks', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a: site, b } = t.fixture
  const me = await server.connect('mcp')
  const eyes = await server.connect('mcp', { rights: { sites: ['read'], actions: ['read'] } })
  const ask = asking(server, me)
  const create = (goal: string, program = me, more: object = {}) =>
    server.call(program, 'actions_save', { action: 'create', goal, rationale: 'Weil.', ...more })

  await suite.test('ten new tasks in four hours, none without the right or elsewhere', async () => {
    // The same task sent twice is one task.
    const twice = [await create('Einmal'), await create('Einmal')]
    assert.deepEqual(
      twice.map(({ status }) => status),
      [200, 200],
    )
    for (let i = 2; i <= 10; i++) assert.equal((await create(`Aufgabe ${i}`)).status, 200)
    assert.equal((await ask<z.infer<typeof TaskList>>('actions_list')).items.length, 10)
    assert.deepEqual([(await create('Elf')).body.error], ['limit_reached'])
    assert.equal((await create('Nur lesen', eyes)).status, 403)
    assert.equal((await create('Andere Website', me, { site: b })).status, 404)
  })
  await suite.test('a removed task comes back from the trash', async () => {
    const find = async () =>
      (await ask<z.infer<typeof TaskList>>('actions_list', { search: 'Aufgabe 2' })).items[0]
    const task = await find()
    assert.equal(task?.status, 'free')
    const rest = await server.connect('api')
    const path = `/api/v1/sites/${site}/tasks/${task.number}`
    assert.equal((await server.rest(rest, 'DELETE', `${path}?reason=not_relevant`)).status, 200)
    assert.equal((await find())?.status, 'removed')
    assert.equal((await server.rest(rest, 'POST', `${path}/restore`, {})).status, 200)
    assert.equal((await find())?.status, 'free')
  })
  await suite.test('finding feedback uses write on both transports, scoped to one website', async () => {
    const [item] = (await ask<z.infer<typeof TaskList>>('actions_list', { search: 'Aufgabe 2' })).items
    assert.ok(item)
    const rights = { sites: ['read'], actions: ['read', 'write'] } as const
    const writer = await server.connect('mcp', {
      rights: { sites: [...rights.sites], actions: [...rights.actions] },
    })
    const api = await server.connect('api', {
      rights: { sites: [...rights.sites], actions: [...rights.actions] },
    })
    const taskId = String(item.number)
    const args = { action: 'update', taskId, wrongFinding: 'The page already has a title.' }
    const path = `/api/v1/sites/${site}/tasks/${taskId}`
    assert.equal((await server.call(eyes, 'actions_save', args)).status, 403)
    assert.equal((await server.call(writer, 'actions_save', { ...args, site: b })).status, 404)
    assert.equal((await server.call(writer, 'actions_save', args)).status, 200)
    assert.equal((await server.rest(api, 'POST', path + '/restore', {})).status, 200)
    assert.equal(
      (await server.rest(api, 'PATCH', path, { wrongFinding: args.wrongFinding })).status,
      200,
    )
    assert.equal((await server.call(writer, 'actions_save', { action: 'restore', taskId })).status, 200)
  })
  await suite.test('review reads and writes have the same limits over MCP and REST', async () => {
    const api = await server.connect('api', { rights: { sites: ['read'], actions: ['read'] } })
    const choice = { kind: 'reject', ref: 'a'.repeat(64), reason: 'later' }
    const path = `/api/v1/sites/${site}/suggestions`
    for (const [view, part] of [
      ['review', ''],
      ['count', '/count'],
      ['archive', '/archive'],
    ] as const) {
      assert.equal((await server.call(eyes, 'actions_list', { view })).status, 200)
      assert.equal((await server.rest(api, 'GET', path + part)).status, 200)
    }
    assert.equal((await server.call(eyes, 'actions_save', { action: 'decide', choice })).status, 403)
    assert.equal((await server.rest(api, 'POST', path + '/decision', { choice })).status, 403)
    assert.equal(
      (await server.call(me, 'actions_save', { action: 'decide', choice, site: b })).status,
      404,
    )
    assert.equal((await server.call(me, 'actions_save', { action: 'decide', choice })).status, 200)
  })
  await suite.test('the end of a connection frees its tasks', async () => {
    const held = await ask<z.infer<typeof Claimed>>('actions_work', { action: 'claim' })
    const task = PackageId.parse(held.brief?.task.id)
    await server.end(me)
    const { rows } = await t.admin.query('SELECT state FROM jobs.agent_run WHERE package_id=$1', [task])
    assert.deepEqual(rows, [{ state: 'revoked' }])
    assert.equal((await server.call(me, 'actions_list', {})).status, 401)
  })
})
