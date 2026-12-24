// The operator learns about a deferred AI plan, without any customer data.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Database } from '@crawlfoundry/database'
import { visibilityService } from '@crawlfoundry/core'
import { logOutput } from '@crawlfoundry/core/log'

const config = { openai: { apiKey: 'simulated-key-for-test', simulated: true } }

// The pass asks three times: expired runs, due price versions, one plan.
async function pass(claimed: string | null) {
  const replies: unknown[] = [0, [], claimed]
  const stub: Pick<Database, 'entry'> = { entry: <T>() => Promise.resolve(replies.shift() as T) }
  const lines: Record<string, unknown>[] = []
  const write = logOutput.write
  logOutput.write = (line) => void lines.push(JSON.parse(line) as Record<string, unknown>)
  try {
    await visibilityService(stub as Database, config).runDue(new AbortController().signal)
  } finally {
    logOutput.write = write
  }
  assert.equal(replies.length, 0)
  return lines.map(({ level, event, code }) => ({ level, event, code }))
}

await test('only a deferral that needs the operator is logged', async () => {
  for (const code of ['conflict', 'quota'])
    assert.deepEqual(await pass(code), [{ level: 'warn', event: 'visibility.plan_deferred', code }])
  for (const quiet of ['balance', 'limit', 'busy', null]) assert.deepEqual(await pass(quiet), [])
})
