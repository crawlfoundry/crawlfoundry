import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { buildCatalog, type CatalogData } from '@crawlfoundry/core/agent-model-catalog-source'
import { agentModels, connectLinks, type Database } from '@crawlfoundry/database'
import { AgentRunId } from '@crawlfoundry/contracts/agents'
import { AgentAnswer, LinkCall, SignedReply } from '@crawlfoundry/contracts/connect-link'
import { ProviderResponse } from '@crawlfoundry/core/providers'
import { priceProof } from '@crawlfoundry/core/agent-model-catalog'
import { linkedAgents, playbookVersion } from '@crawlfoundry/core/agent-loop'
import { modelTariff } from '@crawlfoundry/core/platform-catalog'
import { linkClient, type Post } from '../../packages/core/src/connect-relay/client.ts'
import type { RelayConfig } from '../../packages/core/src/connect-relay/config.ts'
import { contexts, identity, signed } from '../../packages/core/src/connect-relay/signature.ts'
import { supplierAccount } from '../../packages/core/src/connect-relay/supplier.ts'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import type { TestSystem } from '../setup.ts'
import { value } from './connect-link-fixture.ts'

type Link = Parameters<typeof linkClient>[2] & { client: ReturnType<typeof linkClient> }
type Links = {
  admin: TestSystem['admin']
  db: Database
  a: Link
  b: Link
  pinned: Parameters<typeof linkClient>[1]
}

export async function checkAgentOffer({
  admin,
  db,
  a,
  b,
  pinned,
  post,
  paid,
}: Links & { post: Post; paid: readonly unknown[] }) {
  const file = new URL('../fast/agent-model-catalog-fixture.json', import.meta.url)
  const data = JSON.parse(readFileSync(file, 'utf8')) as CatalogData
  const { catalog } = buildCatalog(data, [], null, Date.now())!
  await admin.query(
    `INSERT INTO app.provider_setting(kind,settings,sealed,version,grant_id,updated_at,tested_at,test_outcome)
       VALUES('openrouter',$1,'simulation-only',1,gen_random_uuid(),1,2,'ok')`,
    [{ models: [], eurPerUsd: '0.95', monthlyLimitCents: 5000 }],
  )
  // A relay that has not read its list yet says so. The built-in models remain.
  assert.equal(await a.client.agentModels(), null)
  assert.ok(await db.entry((tx) => agentModels.save(tx, catalog, null)))
  const offer = await a.client.agentModels()
  assert.ok(offer)
  assert.equal(offer.defaultModel, 'anthropic/claude-opus-5.6')
  assert.equal(offer.eurPerUsd, '0.95')
  assert.equal(offer.fetchedAt, catalog.fetchedAt)
  assert.deepEqual(await b.client.agentModels(), offer)
  assert.ok(!('selection' in offer) && !('earlier' in offer))
  assert.equal(paid.length, 0)
  const old = linkClient(() => Promise.resolve({ status: 400, body: null }), pinned, a)
  assert.equal(await old.agentModels(), null)
  const unavailable = linkClient(() => Promise.resolve({ status: 503, body: null }), pinned, a)
  await assert.rejects(unavailable.agentModels())
  await assert.rejects(linkClient(post, pinned, { ...a, key: identity() }).agentModels())
}

export async function checkAgentSale({
  admin,
  db,
  a,
  b,
  pinned,
  quick,
  config,
  epoch,
  wallet,
  org,
}: Links & {
  quick: { wait: (ms: number) => Promise<void> }
  config: RelayConfig
  epoch: string
  wallet: (org: string) => Promise<{ balance: number; reserved: number }>
  org: string
}) {
  const buyer = b
  const account = 'd'.repeat(64)
  const modelConfig = {
    ...config,
    eurPerUsd: '0.95',
    openrouter: { apiKey: 'simulated-only' },
    accounts: { ...config.accounts, openrouter: account },
  }
  const tool = { id: 'first', name: 'read_task', arguments: '{}' }
  const calls: string[] = []
  const restart = () =>
    createRelay({
      config: modelConfig,
      db,
      store: connectLinks.relayStore(db),
      supplier: supplierAccount(modelConfig, (request) => {
        calls.push(request.body!)
        const answer = JSON.stringify({
          id: 'gen-agent-' + calls.length,
          choices: [
            {
              message: {
                content: 'Next',
                tool_calls: [
                  {
                    id: tool.id,
                    function: {
                      name: tool.name,
                      arguments: tool.arguments,
                    },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 80, completion_tokens: 10, cost: 0.002 },
        })
        return Promise.resolve(answer)
      }),
    }).app
  let app = restart()
  let disconnect = false
  const client = linkClient(
    async (path, body) => {
      const result = await app.request(path, { method: 'POST', body: JSON.stringify(body) })
      if (disconnect) {
        disconnect = false
        app = restart()
        return { status: 502, body: null }
      }
      return { status: result.status, body: await result.json() }
    },
    pinned,
    buyer,
    quick,
  )
  const catalog = await client.agentModels()
  const model = catalog?.models.find((m) => m.price.route?.storage === 'none')
  assert.ok(model && catalog)
  const priceHash = priceProof(model.price).hash
  const profile = {
    model: model.model,
    priceHash,
    tariff: modelTariff('connect', catalog.eurPerUsd, priceHash),
    playbookVersion,
    role: 'strategist' as const,
    type: 'strategist' as const,
    name: null,
    instructions: '',
    workTypes: [],
    knowledge: false,
    company: false,
    evidence: [],
  }
  const terms = { priceVersion: 2, eurPerUsd: catalog.eurPerUsd }
  const peer = linkedAgents(buyer.link, client)
  const operation = AgentRunId.parse(randomUUID())
  const run = peer.run(operation, 300, profile, terms)
  const before = await wallet(org)
  assert.equal(await run.open(), 'connect_refused')
  assert.deepEqual(await wallet(org), before)
  await admin.query(
    `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
       VALUES($1,'connect','openrouter',$2,ARRAY['agent'],ARRAY['wallet','connect','app','export'],'agent-test',$3,1,billing.now_ms())`,
    [epoch, account, 'c'.repeat(64)],
  )
  const input = { role: 'user' as const, content: 'Check the task' }
  const rejectedId = AgentRunId.parse(randomUUID())
  const rejected = peer.run(rejectedId, 100, profile, terms)
  assert.equal(await rejected.open(), 'ready')
  const refreshed = (await db.entry(agentModels.state)).catalog!
  const changed = refreshed.models.find((m) => m.model === model.model)!
  changed.price = { ...changed.price, outputUsdPer1M: '999', steps: [] }
  let sends = 0
  app = createRelay({
    config: modelConfig,
    db,
    store: connectLinks.relayStore(db),
    supplier: supplierAccount(
      modelConfig,
      () => {
        sends++
        return Promise.reject(new ProviderResponse(404))
      },
      () => Promise.resolve(refreshed),
    ),
  }).app
  assert.equal(await rejected.turn(1, [input], () => Promise.resolve(true)), 'model_price')
  app = restart()
  assert.deepEqual(await client.part({ action: 'fetch', operation: rejectedId, part: 1 }), {
    state: 'failed',
    reason: 'model_price',
    free: true,
  })
  // An installation up to 0.0.6 asks without `reasons` and refuses an unknown field in the reply.
  const envelope = {
    link: buyer.link,
    installation: buyer.installation,
    epoch: buyer.epoch,
    key: buyer.key.keyHash,
    nonce: randomUUID(),
    at: Date.now(),
    call: { action: 'fetch', operation: rejectedId, part: 1 },
  }
  const former = await app.request('/v1/link', {
    method: 'POST',
    body: JSON.stringify({ envelope, signature: signed(buyer.key, contexts.call, envelope) }),
  })
  assert.deepEqual(SignedReply.parse(await former.json()).reply.body, { state: 'failed', free: true })
  assert.equal((await rejected.close())?.chargedCents, 0)
  assert.equal(sends, 1)
  assert.deepEqual(await wallet(org), before)
  assert.deepEqual(await Promise.all([run.open(), run.open()]), ['ready', 'ready'])
  assert.equal((await wallet(org)).reserved, before.reserved + 300)
  const turn = { action: 'agent-turn' as const, operation, profile, round: 1, messages: [input] }
  assert.equal(LinkCall.safeParse({ ...turn, tools: [] }).success, false)
  const first = await client.agentTurn(turn)
  assert.ok(first.state === 'answered')
  assert.deepEqual(AgentAnswer.parse(JSON.parse(first.answer)).toolCalls, [tool])
  const assistant = { role: 'assistant' as const, content: 'Next', toolCalls: [tool] }
  const result = { role: 'tool' as const, toolCallId: tool.id, content: 'Ready' }
  const history = [input, assistant, result]
  for (const messages of [
    [input, { ...assistant, content: 'Fake' }, result],
    [{ ...input, content: 'Changed' }, assistant, result],
    [input, assistant, { ...result, toolCallId: 'other' }],
  ])
    assert.deepEqual(await client.agentTurn({ ...turn, round: 2, messages }), {
      state: 'refused',
      reason: 'invalid',
    })
  assert.deepEqual(await a.client.part({ action: 'fetch', operation, part: 1 }), {
    state: 'refused',
    reason: 'unknown',
  })
  assert.equal(calls.length, 1)
  disconnect = true
  const second = await run.turn(2, history, () => Promise.resolve(true))
  assert.ok(typeof second !== 'string' && second.outcome.ok)
  assert.equal(second.outcome.text, 'Next')
  assert.equal(calls.length, 2)
  assert.match(calls[0]!, /"role":"system"/)
  assert.match(calls[0]!, /"data_collection":"deny"/)
  assert.match(calls[0]!, /"zdr":true/)
  const small = peer.run(AgentRunId.parse(randomUUID()), 1, profile, terms)
  assert.equal(await small.open(), 'ready')
  assert.equal(
    await small.turn(1, [{ ...input, content: '文'.repeat(60000) }], () => Promise.resolve(true)),
    'budget',
  )
  assert.equal((await small.close())?.chargedCents, 0)
  await admin.query(
    "UPDATE billing.supplier_agreement SET revoked_at=billing.now_ms() WHERE reference='agent-test'",
  )
  assert.ok((await client.status()).rights.every(({ right }) => right.product !== 'agent'))
  assert.deepEqual(
    await client.agentTurn({ ...turn, round: 3, messages: [...history, assistant, result] }),
    { state: 'refused', reason: 'blocked' },
  )
  const [closed, recovered] = await Promise.all([run.close(), peer.close(operation)])
  assert.deepEqual(closed, recovered)
  assert.partialDeepStrictEqual(closed, { rounds: 2, inputTokens: 160, chargedCents: 1 })
  assert.equal(calls.length, 2)
  assert.deepEqual(await wallet(org), { ...before, balance: before.balance - 1 })
  assert.equal(
    await value<number>(
      admin,
      `count(*)::int FROM billing.ledger_event e JOIN billing.connect_sale s ON s.id=e.source_id
      WHERE s.operation_id=$1 AND e.kind='reserve'`,
      [operation],
    ),
    1,
  )
}
