// Tasks from an audit as a connection reads and works them, beside a confirmed company profile.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SuggestionList, TaskBrief, TaskList } from '@crawlfoundry/contracts/agent/actions'
import type { Findings, RulePages, Summary } from '@crawlfoundry/contracts/agent/audit-api'
import { saveProfile } from '@crawlfoundry/core'
import { createTask } from '@crawlfoundry/core/task-work'
import type { z } from 'zod'
import { agentServer, type Reply } from '../agent.ts'
import { setup } from '../setup.ts'
import { gardenAudit, pages } from './content-fixture.ts'

const dataOf = <T extends z.ZodType>(reply: Reply) => {
  assert.equal(reply.status, 200, reply.text)
  return reply.body.data as z.infer<T>
}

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
  pages['/balkon'] = known.replace(/<title>.*?<\/title>/, '')
  await gardenAudit(t).finally(() => (pages['/balkon'] = known))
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
