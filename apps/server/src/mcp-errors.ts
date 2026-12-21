import { randomUUID } from 'node:crypto'
import { errorRules, problemBody, shortReference, type Retry } from '@crawlfoundry/contracts/errors'
import { Fault } from '@crawlfoundry/core'
import { logContext } from '@crawlfoundry/core/log'
import { codeFor, logFailure } from './transport.ts'

const advice: Record<Retry, (seconds?: number) => string> = {
  no: () => 'Do not repeat the same call. Change the input or ask the user.',
  now: () => 'You may repeat the call once.',
  later: (seconds = 30) => `Retry after ${seconds} seconds.`,
  reload: () => 'Read the current state again, then decide.',
}

// The one shape of a failed MCP tool call (docs/adr/0013-errors.md). The model
// reads the text line, programs read structuredContent with the same fields
// as an HTTP problem. Server faults are logged under the same request ID.
// Expected outcomes such as a refused purchase are tool results, not errors.
export function toolFailure(error: unknown, tool: string) {
  const code = codeFor(error)
  const rule = errorRules[code]
  const requestId = logContext().requestId ?? randomUUID()
  logFailure('tool', error, { requestId, status: rule.status, code, tool })
  const problem = problemBody(code, requestId, error instanceof Fault ? error.details : {})
  const next = advice[rule.retry](problem.retryAfter)
  return {
    isError: true as const,
    structuredContent: problem,
    content: [
      {
        type: 'text' as const,
        text: `${code}: ${rule.title}. ${next} Reference ${shortReference(requestId)}.`,
      },
    ],
  }
}
