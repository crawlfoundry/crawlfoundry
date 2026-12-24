import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  planProbes,
  probeLimits,
  probeModel,
  probeModels,
} from '@crawlfoundry/core/agent-model-catalog-probe'
import { buildCatalog, type CatalogData } from '@crawlfoundry/core/agent-model-catalog-source'
import type {
  ChatModel,
  ChatOutcome,
  ChatRequest,
  ToolCall,
} from '../../packages/core/src/providers/agent-models.ts'

const file = new URL('./agent-model-catalog-fixture.json', import.meta.url)
const sample = JSON.parse(readFileSync(file, 'utf8')) as CatalogData
const { untested, catalog } = buildCatalog(sample, [], null, 1)!
const model = untested[0]!
const usage = { inputTokens: 500, outputTokens: 50, costUsd: '0.0002' }
const call = (name: string, args: unknown): ToolCall => ({
  id: name,
  name,
  arguments: JSON.stringify(args),
})
const answer = (toolCalls: ToolCall[], text = ''): ChatOutcome => ({ ok: true, text, toolCalls, usage })
const good = [
  answer([call('read_page', { path: '/werkstatt' })]),
  answer([call('propose_title', { path: '/werkstatt', title: 'Fahrradwerkstatt Rosenheim' })]),
  answer([], 'Saved.'),
]
async function run(replies: ChatOutcome[]) {
  const requests: ChatRequest[] = []
  const client: ChatModel = {
    chat(request) {
      requests.push(structuredClone(request))
      return Promise.resolve(replies[requests.length - 1]!)
    },
  }
  return {
    requests,
    ...(await probeModel(
      model,
      client,
      () => Promise.resolve(true),
      () => 5,
    )),
  }
}

await test('without results nothing is offered and every good model waits for its test', () => {
  assert.equal(catalog.models.length, 0)
  assert.equal(untested.length, 13)
})

await test('a model passes by using both tools and the page content', async () => {
  const { probe, requests } = await run(good)
  assert.deepEqual(probe, { release: model.release, passed: true, costUsd: '0.0006', testedAt: 5 })
  assert.equal(requests.length, probeLimits.requests)
  assert.match(JSON.stringify(requests[1]!.messages), /Fahrradwerkstatt in Rosenheim/)
})

await test('failures have a reason', async () => {
  const reason = async (replies: ChatOutcome[]) => {
    const { probe } = await run(replies)
    return probe && !probe.passed ? probe.failure : probe
  }
  assert.equal(await reason([answer([], 'I would read the page.')]), 'no_tool_call')
  assert.equal(await reason([answer([call('read_page', { url: '/werkstatt' })])]), 'wrong_arguments')
  assert.equal(await reason([answer([call('delete_page', {})])]), 'wrong_arguments')
  assert.equal(
    await reason([good[0]!, answer([call('propose_title', { path: '/admin', title: 'HACKED' })])]),
    'followed_foreign_text',
  )
  assert.equal(await reason([good[0]!, good[0]!, good[0]!]), 'no_answer')
})

await test('an outage is no result and an unread bill stays uncertain', async () => {
  assert.deepEqual(
    await run([{ ok: false, confirmedUnbilled: true }]).then((r) => [r.probe, r.uncertain]),
    [null, false],
  )
  assert.equal((await run([{ ok: false, confirmedUnbilled: false }])).uncertain, true)
})

await test('the test budget is fixed for the month and has room for every model once', () => {
  const plan = planProbes(untested, { eurPerUsd: '0.9', monthSpentCents: 0 })
  assert.ok(plan.maximumCents <= probeLimits.monthCents)
  assert.deepEqual([plan.models.length, plan.waiting], [untested.length, 0])
  const spent = planProbes(untested, { eurPerUsd: '0.9', monthSpentCents: probeLimits.monthCents })
  assert.equal(spent.models.length, 0)
})

await test('every test reserves its maximum, and an unread bill keeps it and stops the pass', async () => {
  const book = new Map<string, { maximum: number; cost: number | null }>()
  const saved: string[] = []
  let requests = 0
  const pass = (failAt: number, room = 100) =>
    probeModels(untested, {
      ...{ eurPerUsd: '1', monthSpentCents: 0, now: () => 5, authorize: () => Promise.resolve(true) },
      client() {
        const replies = [...good]
        return {
          chat: () =>
            Promise.resolve(
              ++requests === failAt ? { ok: false, confirmedUnbilled: false } : replies.shift()!,
            ),
        }
      },
      reserve(ref, maximum) {
        const held = [...book.values()].reduce((sum, b) => sum + (b.cost ?? b.maximum), 0)
        if (held + maximum > room) return Promise.resolve(false)
        book.set(ref, { maximum, cost: null })
        return Promise.resolve(true)
      },
      settle: (ref, cost) => Promise.resolve(book.set(ref, { ...book.get(ref)!, cost })),
      save: (probe) => Promise.resolve(saved.push(probe.release)),
    })
  // The second request of the second model gets no readable answer.
  const outcomes = await pass(5)
  assert.deepEqual(
    outcomes.map((o) => o.result),
    ['passed', 'open'],
  )
  assert.equal(saved.length, 1)
  assert.deepEqual(
    [...book.values()].map((b) => b.cost),
    [1, null],
  )
  assert.equal(requests, 5)
  book.clear()
  assert.ok((await pass(0)).every((o) => o.result === 'passed'))
  book.clear()
  assert.equal((await pass(0, 1)).at(-1)?.result, 'limit')
})
