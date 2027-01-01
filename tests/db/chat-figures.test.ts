import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { ChatFields, ChatFigures, type ChatPayload } from '@crawlfoundry/contracts/chat'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { Fault } from '@crawlfoundry/core'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { readable } from '@crawlfoundry/core/capabilities/registry'
import { displayOf, drawnQueries } from '@crawlfoundry/core/chat-displays'
import { chatFeatures } from '@crawlfoundry/core/chat-figures'
import { chat, StorageError, type Database, type Principal } from '@crawlfoundry/database'
import { chatRoutes } from '@crawlfoundry/server/chats'
import type { Compact } from '../../apps/web/src/display/compact.ts'
import { formats } from '../../apps/web/src/display/format.ts'
import { prepare as actionRows } from '../capabilities/actions.ts'
import { prepare as answerRows } from '../capabilities/ai-visibility.ts'
import { prepare as auditRows } from '../capabilities/audit.ts'
import { prepare as domainRows } from '../capabilities/domains.ts'
import { prepare as keywordRows } from '../capabilities/keywords.ts'
import { prepare as localRows } from '../capabilities/local.ts'
import { prepare as rankingRows } from '../capabilities/rankings.ts'
import { prepare as reportRows } from '../capabilities/reports.ts'
import { setup, type TestSystem } from '../setup.ts'
import { scoped, start } from './chat-access-fixture.ts'

const entryOf = (id: string) =>
  capabilities.capabilities.find((entry) => entry.id === id) ?? assert.fail(id)
const shown = (id: string, input: Record<string, unknown> = entryOf(id).example): ChatPayload => ({
  kind: 'display',
  display: displayOf(id) ?? 'none',
  input: { id, input: ChatFields.parse(input) },
})
const codeOf = (error: unknown) =>
  error instanceof Fault || error instanceof StorageError ? error.code : 'internal'

// One answered question whose parts the worker stored, and the route a browser asks.
async function answered(t: TestSystem, stack: AsyncDisposableStack, parts: ChatPayload[]) {
  const { worker, record, turn, lease } = await start(t, stack)
  const numbers: number[] = []
  for (const part of parts) {
    const { number } = await worker.process((tx) => chat.append(tx, lease, part))
    numbers.push(number)
  }
  const ask = async (
    number: number,
    {
      person = t.fixture.editor,
      site = t.fixture.a,
      db = t.app,
      round = turn.id,
    }: { person?: Principal; site?: WorkspaceId; db?: Database; round?: string } = {},
  ) => {
    const stamp = await scoped(t, person, (_, s) => Promise.resolve(s.stamp), false, site).catch(
      () => 'none',
    )
    const actor = () => Promise.resolve({ ...person, expectedAccess: stamp })
    const server = chatRoutes({ db, actor }, () => () => undefined, 'https://app.example')
    server.onError((error, c) => c.json({ error: codeOf(error) }, 400))
    const path = `/api/v1/workspaces/${site}/chats/${record.id}/turns/${round}/parts/${number}/figures`
    const reply = await server.request(path, { headers: { 'X-Crawl-Session': 'test' } })
    return { status: reply.status, body: (await reply.json()) as unknown }
  }
  return { ask, numbers, record }
}

await test('every display draws the figures of its stored query with the rights of the person', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { admin, app, fixture } = t
  const { owner, a: site, org, customerA: customer } = fixture
  for (const prepare of [
    ...[actionRows, answerRows, auditRows, domainRows, keywordRows, localRows, rankingRows, reportRows],
  ])
    await prepare({ admin, app, owner, site, org, customer })
  const { ask, numbers } = await answered(
    t,
    stack,
    drawnQueries.map((id) => shown(id)),
  )
  const view = { t: (word: string) => word, f: formats('de', 'UTC'), locale: 'de' } as const
  const empty: string[] = []
  for (const [index, id] of drawnQueries.entries()) {
    const { status, body } = await ask(numbers[index]!)
    assert.equal(status, 200, id + ' ' + JSON.stringify(body))
    const answer = ChatFigures.parse(body)
    assert.equal(answer.site?.id, site, id)
    const { compact } = (await import(`../../apps/web/src/displays/${displayOf(id)}.ts`)) as {
      compact: Compact
    }
    const card = compact(answer, view)
    assert.ok(card.title, id)
    if (id === 'domains.history')
      assert.deepEqual(
        card.rows.map((row) => row[1]),
        [900, 800, 700, 600, 500],
      )
    if (!card.rows.length) empty.push(id)
  }
  // The examples have no open finding and no earlier list to compare. Both say so in words.
  assert.deepEqual(empty.sort(), ['audit.findings', 'domains.changes'])
})

await test('figures stay with the person, the website and the module of the answer', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { a, b, c, editor, owner, other, org } = t.fixture
  const { ask, numbers } = await answered(t, stack, [
    shown('rankings.summary', {}),
    { kind: 'display', display: 'audit', input: { id: 'rankings.summary', input: {} } },
    shown('rankings.summary', { obsolete: true }),
    { kind: 'display', display: 'open_view', input: { view: 'audit', address: '/x' } },
    { kind: 'text', text: 'rankings.summary' },
    { kind: 'offer', product: 'answer_lab', selection: {} },
    { kind: 'display', display: 'ai', input: { id: 'ai_visibility.lab_draft', input: {} } },
    { kind: 'display', display: 'rankings', input: { id: 'rankings.table', input: { site: b } } },
    { kind: 'display', display: 'rankings', input: { id: 'rankings.measure', input: {} } },
  ])
  const [first, ...unusable] = numbers
  const refused = async (...input: Parameters<typeof ask>) => {
    const { status, body } = await ask(...input)
    assert.ok(status >= 400, JSON.stringify(body))
    return (body as { error: string }).error
  }
  assert.equal((await ask(first!)).status, 200)
  // Links, words and queries no display draws have no figures, nor has another website inside.
  for (const number of [...unusable, 99]) assert.notEqual(await refused(number), 'internal')
  for (const [person, site] of [
    [owner, a],
    [other, a],
    [editor, b],
    [other, c],
  ] as const)
    assert.ok(['not_found', 'forbidden'].includes(await refused(first!, { person, site })))
  await t.admin.query("UPDATE app.organization SET disabled_modules='{keywords}' WHERE id=$1", [org])
  assert.notEqual((await ask(first!)).status, 200)
  await t.admin.query("UPDATE app.organization SET disabled_modules='{}' WHERE id=$1", [org])
  assert.equal((await ask(first!)).status, 200)
  for (const table of ['access_grant', 'assignment', 'membership'])
    await t.admin.query(`DELETE FROM app.${table} WHERE organization_id=$1 AND user_id=$2`, [
      org,
      editor.subject,
    ])
  assert.ok(['not_found', 'forbidden'].includes(await refused(first!)))
})

await test('a display disappears even when the conversation is deleted during the read', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { ask, record } = await answered(t, stack, [shown('rankings.summary', {})])
  const missing = await ask(2)
  assert.deepEqual(missing.body, { error: 'not_found' })
  assert.deepEqual(await ask(1, { person: t.fixture.owner }), missing)
  assert.deepEqual(await ask(1, { round: record.id }), missing)
  let removed = false
  const db: Database = {
    ...t.app,
    read: async (actor, run) => {
      const result = await t.app.read(actor, run)
      if (!removed) removed = await scoped(t, t.fixture.editor, (tx) => chat.remove(tx, record.id), true)
      return result
    },
  }
  assert.deepEqual(await ask(1, { db }), missing)
  assert.ok(removed)
  assert.deepEqual(await ask(1), missing)
})

await test('the module of an area is the one the chat itself needs', async () => {
  await using t = await setup()
  const areas = AgentArea.options.filter((area) => drawnQueries.some((id) => id.startsWith(area + '.')))
  for (const area of areas) {
    const { rows } = await t.admin.query('SELECT app.own_agent_feature($1) AS feature', [area])
    assert.deepEqual(rows, [{ feature: chatFeatures[area] ?? '' }], area)
  }
  for (const id of drawnQueries) assert.ok(readable('chat', AgentArea.options, entryOf(id)), id)
})
