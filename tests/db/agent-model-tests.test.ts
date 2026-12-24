import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { modelTests } from '@crawlfoundry/core/agent-model-catalog-tests'
import {
  catalogSources,
  reviewedSource,
  type CatalogData,
} from '@crawlfoundry/core/agent-model-catalog-source'
import { providerHub, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { agentModels } from '@crawlfoundry/database'
import { setup } from '../setup.ts'

const file = new URL('../fast/agent-model-catalog-fixture.json', import.meta.url)
const data = JSON.parse(readFileSync(file, 'utf8')) as CatalogData
const key = Buffer.alloc(32, 7)
const forbidden = { code: 'forbidden' }
const conflict = { code: 'conflict' }

// The public list from the stored sample. The key never travels with it.
function list(request: { url: string; headers?: Record<string, string>; body?: string }) {
  assert.equal(request.body, undefined)
  assert.equal(request.headers?.authorization, undefined)
  const source = (['models', 'endpoints', 'providers'] as const).find(
    (k) => catalogSources[k] === request.url,
  )
  if (source) return Promise.resolve(JSON.stringify(data[source]))
  const rows = (data.reviewed as { data: { model_id: string }[] }).data
  const endpoints = rows.filter((e) => reviewedSource(e.model_id) === request.url)
  return Promise.resolve(JSON.stringify({ data: { endpoints } }))
}
// A paid model that does what the test asks for.
function model() {
  const seen: { model: string }[] = []
  const call = (name: string, input: unknown) => ({
    id: name,
    type: 'function',
    function: { name, arguments: JSON.stringify(input) },
  })
  const send = (request: { body?: string }) => {
    const body = JSON.parse(request.body!) as { model: string; messages: { role: string }[] }
    seen.push({ model: body.model })
    const round = body.messages.filter((m) => m.role === 'assistant').length
    const message = [
      { content: '', tool_calls: [call('read_page', { path: '/werkstatt' })] },
      {
        content: '',
        tool_calls: [call('propose_title', { path: '/werkstatt', title: 'Fahrradwerkstatt Rosenheim' })],
      },
      { content: 'Saved.' },
    ][round]
    return Promise.resolve(
      JSON.stringify({
        choices: [{ message, finish_reason: 'stop' }],
        usage: { prompt_tokens: 500, completion_tokens: 50, cost: 0.0002 },
      }),
    )
  }
  return { seen, send }
}

async function prepared(chat: Parameters<typeof modelTests>[2]) {
  const t = await setup()
  const { owner, other } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const hub = providerHub(t.app, key)
  const settings = providerSettingsService(t.app, key, hub, () => Promise.resolve('{}'))
  const save = (version: number) =>
    settings.save(owner, {
      kind: 'openrouter',
      version,
      secret: 'local-synthetic-key',
      settings: { models: ['maker/any'], eurPerUsd: '1', monthlyLimitCents: 10_000 },
    })
  const service = () => modelTests(t.app, hub, list, { chat })
  const held = async () =>
    (
      await t.admin.query<{ state: string; charged_cents: number | null; maximum_cents: number }>(
        'SELECT state,charged_cents,maximum_cents FROM app.agent_model_test ORDER BY requested_at',
      )
    ).rows
  return { t, owner, other, save, service, held }
}

await test('the operator tests new models once, for at most the confirmed amount', async () => {
  const paid = model()
  const { t, owner, other, save, service, held } = await prepared(paid.send)
  await using stack = new AsyncDisposableStack()
  stack.use(t)
  const tests = service()

  // Without an account nothing is offered, and nobody else sees or starts it.
  assert.equal((await tests.view(owner)).state, 'key_missing')
  await assert.rejects(tests.view(other), forbidden)
  assert.ok((await save(0)).ok)
  const offer = await tests.view(owner)
  assert.deepEqual([offer.state, offer.offered, offer.monthUsedCents], ['ready', 0, 0])
  assert.ok(offer.waiting.length > 0)
  assert.equal(
    offer.waiting.reduce((sum, m) => sum + m.maximumCents, 0),
    offer.maximumCents,
  )
  assert.ok(offer.maximumCents <= 100)
  const order = {
    id: randomUUID(),
    releases: offer.waiting.map((m) => m.release),
    maximumCents: offer.maximumCents,
  }
  await assert.rejects(tests.request(other, order), forbidden)
  // Neither fewer models nor another amount than shown.
  await assert.rejects(tests.request(owner, { ...order, releases: order.releases.slice(1) }), conflict)
  await assert.rejects(
    tests.request(owner, { ...order, maximumCents: order.maximumCents - 1 }),
    conflict,
  )
  await tests.run()
  assert.equal(paid.seen.length, 0)
  assert.deepEqual(await held(), [])

  assert.equal((await tests.request(owner, order)).last?.state, 'requested')
  assert.equal((await tests.request(owner, order)).last?.id, order.id)
  await assert.rejects(tests.request(owner, { ...order, id: randomUUID() }), conflict)
  // Two servers at once: only one of them gets the order.
  await Promise.all([tests.run(), service().run()])
  assert.equal(paid.seen.length, order.releases.length * 3)
  const [row, ...more] = await held()
  assert.equal(more.length, 0)
  assert.equal(row?.state, 'done')
  assert.ok(row.charged_cents! > 0 && row.charged_cents! <= order.maximumCents)

  const after = await tests.view(owner)
  assert.deepEqual([after.waiting.length, after.last?.state], [0, 'done'])
  assert.ok(after.last?.outcomes.every((o) => o.result === 'passed'))
  assert.equal(after.monthUsedCents, row.charged_cents)
  // Agents can use the tested models from now on.
  const { catalog } = await t.app.entry((tx) => agentModels.state(tx))
  assert.equal(catalog?.models.length, after.offered)
  assert.ok(after.offered > 0)
  await tests.run()
  assert.equal(paid.seen.length, order.releases.length * 3)
})

await test('an unread bill counts in full and nothing is sent again', async () => {
  let sent = 0
  const lost = () => {
    sent += 1
    return Promise.reject(new Error('Connection lost'))
  }
  const { t, owner, save, service, held } = await prepared(lost)
  await using stack = new AsyncDisposableStack()
  stack.use(t)
  const tests = service()
  assert.ok((await save(0)).ok)
  const offer = await tests.view(owner)
  await tests.request(owner, {
    id: randomUUID(),
    releases: offer.waiting.map((m) => m.release),
    maximumCents: offer.maximumCents,
  })
  await tests.run()
  // The first unclear answer ends the pass.
  assert.equal(sent, 1)
  const [row] = await held()
  assert.deepEqual([row?.state, row?.charged_cents], ['done', offer.waiting[0]!.maximumCents])
  await tests.run()
  assert.equal(sent, 1)
  assert.equal((await tests.view(owner)).waiting.length, offer.waiting.length)

  // A lost process: its order is closed at the maximum and never repeated.
  await t.admin.query(
    `INSERT INTO app.agent_model_test(id,requested_by,requested_at,maximum_cents,models,state,started_at)
     VALUES($1,'user:x',$2,5,'[{"release":"a/b","name":"A","cents":5}]','running',$2)`,
    [randomUUID(), Date.now() - 7_300_000],
  )
  await tests.run()
  assert.equal(sent, 1)
  assert.deepEqual((await held())[0], { state: 'interrupted', charged_cents: 5, maximum_cents: 5 })
})
