import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ProviderKind } from '@crawlfoundry/contracts/provider-settings'
import { logOutput } from '@crawlfoundry/core/log'
import { providerHub } from '@crawlfoundry/core/provider-settings'
import type { Database, Tx } from '@crawlfoundry/database'
import { readChat } from '../../packages/core/src/providers/agent-models.ts'

await test('an unreadable answer keeps only an independent supplier receipt and never estimates its USD', () => {
  const id = 'gen-private'
  const hash = createHash('sha256').update(id).digest('hex')
  const unreadable = readChat({ id, choices: [{ prompt: 'private' }], usage: { cost: 1.2e-13 } })
  assert.deepEqual(unreadable, {
    ok: false,
    confirmedUnbilled: false,
    receipt: { provider: 'openrouter', hash, usd: '0.00000000000012' },
  })
  const counted = readChat({
    id,
    choices: [{ message: {} }],
    usage: { prompt_tokens: 2, completion_tokens: 3 },
  })
  assert.deepEqual(counted.receipt, { provider: 'openrouter', hash, usd: null })
  const invalid = readChat({ id: 'invalid private input', usage: { cost: -1 } })
  assert.deepEqual(invalid.receipt, { provider: 'openrouter', hash: null, usd: null })
})

await test('model usage needs a price or both token counts', () => {
  const read = (usage: unknown) => {
    const reply = readChat({ choices: [{ message: {} }], usage })
    assert.ok(reply.ok)
    return reply.usage
  }
  assert.equal(read(undefined), null)
  assert.equal(read({}), null)
  assert.equal(read({ prompt_tokens: 8 }), null)
  assert.equal(read({ completion_tokens: 3 }), null)
  assert.equal(read({ cost: 0 })?.costUsd, '0')
  assert.equal(read({ prompt_tokens: 8, completion_tokens: 0 })?.inputTokens, 8)
})

await test('the agent opens only OpenRouter and reads the price channel without a supplier password', async (t) => {
  // Every attempted decryption of these invalid values emits a warning.
  const rows = ProviderKind.options.map((kind) => ({
    kind,
    sealed: 'unreadable',
    version: 1,
    grantId: randomUUID(),
    priceVersion: 1,
    validUntil: Date.now() + 86_400_000,
    settings: {
      login: 'test@example.org',
      eurPerUsd: '1',
      keywords: true,
      domainRows: null,
      linkRows: null,
      aiSearch: false,
      dailyLimitCents: 0,
      monthlyLimitCents: 0,
    },
  }))
  // The agent asks only for the rows, everyone else also for the resting account.
  const answer = { value: rows, rows, resting: [] }
  const reply = { rows: [answer] } as never
  const reader: Pick<Tx, 'execute'> = { execute: () => reply }
  const stub: Pick<Database, 'entry'> = { entry: (run) => run(reader as Tx) }
  const db = stub as Database
  const opened: string[] = []
  t.mock.method(logOutput, 'write', (line: string) => {
    const warning = JSON.parse(line) as { event: string; kind: string }
    assert.equal(warning.event, 'provider_setting.unreadable')
    opened.push(warning.kind)
  })
  const providerKey = randomBytes(32)
  const agent = providerHub(db, { providerKey, task: 'agent' })
  await agent.refresh()
  assert.deepEqual(opened, ['openrouter'])
  assert.equal(agent.profile().dataforseo?.opened, false)
  assert.ok(agent.keywordProfile()?.channel)
  assert.deepEqual(agent.profile().ai, {})

  // The market service also reads the suggestion source, but no key of an AI model.
  opened.length = 0
  await providerHub(db, { providerKey }).refresh()
  assert.deepEqual(opened, ['dataforseo', 'seranking', 'autocomplete'])
})
