import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { problemBody } from '@crawlfoundry/contracts/errors'
import { Fault } from '@crawlfoundry/core'
import { toolFailure } from '../../apps/server/src/mcp-errors.ts'
import { errorLabel, missingSource, read } from '../../apps/web/src/api-response.ts'
import { shellMessages } from '../../apps/web/src/shell-messages.ts'

const details = { fields: [{ path: 'crawler', issue: 'not_running' }] }

await test('the app distinguishes a stopped crawler from a missing data source', async () => {
  const body = problemBody('not_configured', randomUUID(), details)
  const response = Response.json(body, { status: 409 })
  await assert.rejects(read(Promise.resolve(response), z.never()), (error: unknown) => {
    assert.equal(missingSource(error), false)
    assert.equal(errorLabel(error), 'crawlerMissing')
    assert.deepEqual(shellMessages.crawlerMissing, [
      'Der Crawler läuft auf diesem Server nicht. Der Betreiber muss ihn starten.',
      'The crawler is not running on this server. The operator has to start it.',
    ])
    return true
  })
})

await test('MCP does not direct a missing crawler to Providers', () => {
  const result = toolFailure(new Fault('not_configured', details), 'check_address')
  assert.deepEqual(result.structuredContent.fields, details.fields)
  const text = result.content.map((part) => part.text).join(' ')
  assert.match(text, /crawler \(not_running\)/)
  assert.doesNotMatch(text, /providers|data source|source of this data/i)
})
