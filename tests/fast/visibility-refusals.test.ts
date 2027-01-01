import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { Prompt } from '@crawlfoundry/contracts/documents'
import { z } from 'zod'
import { createVisibilityRegistry } from '../../packages/core/src/providers/visibility.ts'
import { priceReply } from '../dataforseo-rates.ts'

const samplePrompt = Prompt.parse({
  ...{ kind: 'prompt', text: 'Welche Buchhaltungssoftware passt?', market: 'DE', language: 'de' },
  ...{ brand: 'Buchstern', tracked: true },
})
const scope = {
  site: WorkspaceId.parse(randomUUID()),
  org: OrganizationId.parse(randomUUID()),
  customer: randomUUID(),
}

await test('an empty DataForSEO account is told apart from other refusals', async () => {
  let balance = 10
  let refusal: { whole?: number; task?: number } = {}
  const registry = createVisibilityRegistry({
    transports: {
      google_ai_mode: (req) => {
        if (req.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply(balance))
        const [data] = z.tuple([z.object({ tag: z.uuid() })]).parse(JSON.parse(req.body!))
        const task = { id: 'task', data, status_code: refusal.task, cost: 0, result: null }
        return Promise.resolve(
          JSON.stringify(
            refusal.whole
              ? { status_code: refusal.whole, cost: 0, tasks_count: 0, tasks_error: 0, tasks: null }
              : { status_code: 20000, tasks: [task] },
          ),
        )
      },
    },
  })
  registry.configure(
    { dataforseo: { login: 'dfs@example.com', password: 'test-password', eurPerUsd: '1' } },
    { reserve: () => Promise.resolve('ok'), settle: () => Promise.resolve(true) },
  )
  const ask = async () => {
    const permit = () => Promise.resolve(true)
    const answer = await registry.ask('google_ai_mode', samplePrompt, randomUUID(), permit, scope)
    assert.equal(answer.kind, 'failed')
    assert.equal(answer.confirmedUnbilled, true)
    return answer.issue
  }
  for (const [task, issue] of [
    [40200, 'balance'],
    [40210, 'balance'],
    [40203, 'provider_limit'],
    [40501, 'unavailable'],
  ] as const) {
    refusal = { task }
    assert.equal(await ask(), issue)
  }
  refusal = { whole: 40200 }
  assert.equal(await ask(), 'balance')
  // The free look at the account before the order already knows.
  balance = 0
  assert.equal(await ask(), 'balance')
})
