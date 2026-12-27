import { ProviderResponse } from '@crawlfoundry/core/providers'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { AgentRunId } from '@crawlfoundry/contracts/agents'
import {
  linkedAgents,
  reconcileConnect,
  playbookVersion,
  openRouterChat,
  RunBudget,
  roleSpecs,
  runAgent,
} from '@crawlfoundry/core/agent-loop'
import {
  agentCard,
  brief,
  call,
  fakeModels,
  fakeStore,
  reply,
  task,
  type Script,
} from './agent-loop-fixture.ts'

// Consume the actual offered token allowance on every round. A model
// reporting more than its reservation is a separate reconciliation case.
function repeatedReads(packageId: string): Script {
  return (request) =>
    reply([call('read_task', { packageId })], {
      inputTokens: Math.floor(JSON.stringify(request.messages).length / 3),
      outputTokens: request.maxOutputTokens,
    })
}

await test('a run stops at its cost cap, settles once and never charges above the cap', async () => {
  const maker = agentCard('maker', 'content_maker')
  const t = task(brief(maker))
  const { store, state, runId } = fakeStore({ agent: maker, team: [maker], tasks: [t] })
  const { deps, requests, meter } = fakeModels(repeatedReads(t.packageId))
  const result = await runAgent(runId, { store, ...deps, limits: { outputTokens: 50_000 } })
  assert.equal(result.status, 'settled')
  assert.ok(result.status === 'settled')
  assert.equal(result.state, 'budget_exhausted')
  assert.equal(result.chargedCents, 0, 'unbilled runs charge no balance')
  assert.ok(
    result.spentCents > roleSpecs.maker.runCents - 10 && result.spentCents <= roleSpecs.maker.runCents,
  )
  assert.ok(requests.length > 1 && requests.length < 30)
  assert.equal(state.settles.length, 1)
  // Unbilled: the operator meter carries exactly what the run counted.
  assert.equal(meter.settled, result.spentCents)
  const closing = state.writes.filter((w) => w.op === 'step').at(-1)!
  assert.deepEqual((closing.args[1] as { kind: string }).kind, 'worked')
})

await test('a billed run reserves before each call and stops exactly at the maximum', async () => {
  const maker = agentCard('maker', 'content_maker')
  const t = task(brief(maker))
  const { store, state, runId } = fakeStore({
    agent: maker,
    team: [maker],
    tasks: [t],
    info: { maximumCents: 120, priceVersion: 1 },
  })
  const { deps } = fakeModels(repeatedReads(t.packageId))
  const result = await runAgent(runId, { store, ...deps, channel: () => Promise.resolve('cloud') })
  assert.ok(result.status === 'settled')
  assert.equal(result.state, 'budget_exhausted')
  assert.ok(result.chargedCents > 100 && result.chargedCents <= 120)
  assert.equal(result.chargedCents, result.spentCents)
  assert.equal(state.settles.length, 1)
})

await test('missing funding or channel never turns into operator spending', async () => {
  const agent = agentCard('maker', 'content_maker')
  for (const priceVersion of [null, 1]) {
    const { store, runId } = fakeStore({
      agent,
      team: [agent],
      tasks: [],
      info: { priceVersion, maximumCents: priceVersion ? 100 : 0 },
    })
    const { deps, requests, meter } = fakeModels(() => assert.fail('provider called'))
    const result = await runAgent(runId, {
      store,
      ...deps,
      models: { available: () => deps.models.available(), open: (choice) => deps.models.open(choice) },
      channel: () => Promise.resolve(undefined),
    })
    assert.ok(result.status === 'settled' && result.state === 'failed' && result.chargedCents === 0)
    assert.deepEqual(requests, [])
    assert.equal(meter.reserved, 0)
  }
})

await test('zero wallet approval and a stopped environment never reach the provider', async () => {
  const agent = agentCard('maker', 'content_maker')
  for (const reason of ['zero', 'reserve', 'renew'] as const) {
    const info = { priceVersion: 1, maximumCents: reason === 'zero' ? 0 : 120 }
    const { store, state, runId } = fakeStore({ agent, team: [agent], tasks: [], info })
    const { deps, requests, meter } = fakeModels(() => reply([]))
    if (reason === 'reserve') deps.meter.reserve = () => Promise.resolve('stopped')
    if (reason === 'renew') store.renew = () => Promise.resolve(false)
    const result = await runAgent(runId, { store, ...deps })
    assert.ok(result.status === 'settled')
    assert.equal(result.state, reason === 'zero' ? 'budget_exhausted' : 'cancelled')
    assert.equal(result.chargedCents, 0)
    assert.equal(result.rounds, reason === 'zero' ? 0 : 1)
    assert.equal(requests.length, 0)
    assert.equal(meter.refs.size, 0)
    assert.equal(state.settles.length, 1)
  }
})

await test('an unreadable model answer retains the supplier receipt without charging or retrying', async () => {
  const maker = agentCard('maker', 'content_maker')
  const { store, state, runId } = fakeStore({
    agent: maker,
    team: [maker],
    tasks: [],
    info: { maximumCents: 120, priceVersion: 1 },
  })
  const receipt = { provider: 'openrouter' as const, hash: 'd'.repeat(64), usd: '0.00015' }
  const { deps, meter, requests } = fakeModels(() => ({ ok: false, confirmedUnbilled: false, receipt }))
  assert.equal((await runAgent(runId, { store, ...deps })).status, 'acceptance_unknown')
  assert.equal(requests.length, 1)
  assert.equal(meter.settled, 0)
  assert.equal(state.settles.length, 0)
  assert.deepEqual([...meter.receipts.values()], [receipt])
  assert.deepEqual([...meter.receipts.keys()], [...meter.refs.keys()])
})

await test('only a confirmed unbilled rejection permits another call', async () => {
  const maker = agentCard('maker', 'content_maker')
  const info = { maximumCents: 120, priceVersion: 1 }
  for (const kind of ['unknown', 'throw', 'missing', 'overcharge', 'overusage', 'unbilled']) {
    const { store, state, runId } = fakeStore({ agent: maker, team: [maker], tasks: [], info })
    const { deps, meter, requests } = fakeModels(() => {
      if (kind === 'throw') throw new Error('Simulated transport failure')
      if (kind === 'overusage')
        return reply([call('read_task', {})], { inputTokens: 150_000, outputTokens: 10_000_000 })
      if (kind === 'overcharge') return { ...reply([]), usage: { ...reply([]).usage, costUsd: '100' } }
      if (kind === 'missing') return { ...reply([]), usage: null }
      return { ok: false, confirmedUnbilled: kind === 'unbilled' }
    })
    const result = await runAgent(runId, { store, ...deps })
    const safe = kind === 'unbilled'
    assert.equal(result.status, safe ? 'settled' : 'acceptance_unknown')
    assert.equal(requests.length, safe ? 2 : 1)
    assert.equal(meter.settled, 0)
    assert.equal(meter.refs.size, safe ? 0 : 1)
    assert.equal(state.settles.length, safe ? 1 : 0)
    assert.equal(state.writes.at(-1)?.op, safe ? 'settle' : 'hold')
  }
})

await test('OpenRouter pre-execution failures settle once, a server error keeps the hold', async () => {
  const agent = agentCard('maker', 'content_maker')
  for (const [status, reason] of [
    [402, 'provider_balance'],
    [401, 'provider_access'],
    [403, 'provider_access'],
    [429, 'provider_busy'],
    [400, 'model_unavailable'],
    [404, 'model_unavailable'],
    [422, 'model_unavailable'],
    [503, null],
  ] as const) {
    const { store, state, runId } = fakeStore({
      agent,
      team: [agent],
      tasks: [],
      info: { maximumCents: 120, priceVersion: 1 },
    })
    let calls = 0
    const { deps, meter } = fakeModels(() => assert.fail('Unexpected fallback'))
    const open = deps.models.open.bind(deps.models)
    deps.models.open = (choice) => {
      const model = open(choice)!
      const client = openRouterChat({ price: model.price, apiKey: 'fixture' }, () => {
        calls++
        return Promise.reject(new ProviderResponse(status))
      })
      return { ...model, client }
    }
    const result = await runAgent(runId, { store, ...deps })
    assert.equal(calls, status === 429 ? 2 : 1)
    assert.equal(meter.settled, 0)
    assert.equal(meter.refs.size, reason ? 0 : 1)
    assert.equal(state.settles.length, reason ? 1 : 0)
    if (!reason) assert.equal(result.status, 'acceptance_unknown')
    else {
      assert.ok(result.status === 'settled')
      assert.deepEqual([result.state, result.failure, result.chargedCents], ['failed', reason, 0])
    }
  }
})

await test('one busy response preserves paid work and settles each call once', async () => {
  const agent = agentCard('maker', 'content_maker')
  const t = task(brief(agent))
  const { store, state, runId } = fakeStore({
    agent,
    team: [agent],
    tasks: [t],
    info: { maximumCents: 120, priceVersion: 1 },
  })
  const { deps, meter, requests } = fakeModels((_request, n) => {
    if (n === 2) return { ok: false, confirmedUnbilled: true, reason: 'provider_busy' }
    const answer = reply(n === 1 ? [call('read_task', { packageId: t.packageId })] : [])
    return { ...answer, usage: { ...answer.usage, costUsd: '0.01' } }
  })
  const charges: number[] = []
  const settle = deps.meter.settle.bind(deps.meter)
  deps.meter.settle = (ref, cents) => {
    charges.push(cents)
    return settle(ref, cents)
  }
  const result = await runAgent(runId, { store, ...deps })
  assert.ok(result.status === 'settled' && result.state === 'completed')
  assert.equal(result.failure, undefined)
  assert.equal(requests.length, 3)
  assert.deepEqual(charges, [1, 0, 1])
  assert.equal(meter.refs.size, 0)
  assert.equal(result.chargedCents, 2)
  assert.equal(state.settles.length, 1)
})

await test('parallel reservations never exceed the budget', async () => {
  const budget = new RunBudget(100)
  const holds = await Promise.all(
    Array.from({ length: 10 }, () => Promise.resolve().then(() => budget.reserve(30))),
  )
  const granted = holds.filter((h) => h !== null)
  assert.equal(granted.length, 3)
  for (const h of granted) budget.settle(h, 10_000)
  assert.equal(budget.spent, 90)
  assert.equal(budget.settle(granted[0]!, 30), 0, 'a hold settles once')
  assert.equal(budget.reserve(11), null)
  assert.ok(budget.reserve(10))
})

await test('two deliveries of the same run settle it once', async () => {
  const maker = agentCard('maker', 'content_maker')
  const t = task(brief(maker))
  const { store, state, runId } = fakeStore({ agent: maker, team: [maker], tasks: [t] })
  const { deps } = fakeModels(() => reply([call('finish', { summary: 'Nothing to do' })]))
  const [a, b] = await Promise.all([
    runAgent(runId, { store, ...deps }),
    runAgent(runId, { store, ...deps }),
  ])
  assert.deepEqual([a.status, b.status].sort(), ['settled', 'skipped'])
  assert.equal(state.settles.length, 1)
})
await test('a late Connect turn is collected only by a running agent', async (t) => {
  const grant = randomUUID()
  const operation = AgentRunId.parse(randomUUID())
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  let reads = 0
  const peer = linkedAgents(grant, {
    open: () => Promise.resolve({ state: 'open' } as const),
    agentModels: () => assert.fail(),
    close: () => Promise.resolve({ state: 'refused', reason: 'unknown' } as const),
    agentTurn: () => Promise.resolve({ state: 'pending' } as const),
    part: () => {
      if (++reads === 1) {
        now += 180_000
        return Promise.resolve({ state: 'pending' as const })
      }
      return Promise.resolve({
        state: 'answered' as const,
        answer: JSON.stringify({
          text: 'Done',
          toolCalls: [],
          inputTokens: 20,
          outputTokens: 1,
          spentCents: 1,
        }),
      })
    },
  })
  const run = peer.run(operation, 100, {
    model: 'model',
    priceHash: 'a'.repeat(64),
    playbookVersion,
    role: 'strategist',
    type: 'strategist',
    name: null,
    workTypes: [],
    instructions: '',
    knowledge: false,
    company: false,
    evidence: [],
  })
  const result = await run.turn(1, [{ role: 'user', content: 'Check' }], () => Promise.resolve(true))
  assert.ok(typeof result !== 'string' && result.outcome.ok)
  assert.equal(reads, 2)
  const later = AgentRunId.parse(randomUUID())
  const held = [operation, later].map((runId) => ({ runId, grantId: grant }))
  const settled = await reconcileConnect(
    {
      held: () => Promise.resolve(held),
      recover: (id, proof) => {
        assert.equal(id, later)
        assert.equal(proof.chargedCents, 0)
        return Promise.resolve(true)
      },
    },
    {
      ...peer,
      close: (id) =>
        id === operation ? Promise.reject(new SyntaxError('Unreadable receipt')) : peer.close(id),
    },
  )
  assert.equal(settled, 1)
  assert.equal(reads, 2, 'recovery does not fetch another answer')
})
