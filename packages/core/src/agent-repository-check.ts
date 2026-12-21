import { agentLimits } from '@crawlfoundry/contracts/agents'
import { meteredCall } from './agent-call.ts'
import { canonicalProgram, SandboxStopped } from './agent-sandbox.ts'
import type { ToolContext } from './agent-tools.ts'
import type { ChatOutcome, ChatRequest } from './providers/agent-models.ts'

function canonicalExplanation(model: string, verdict: 'pass' | 'fail'): ChatRequest {
  return {
    model,
    messages: [
      {
        role: 'system',
        content:
          'Suggest one practical next step in at most 300 characters. The static HTML check requires exactly one canonical link in the head with an absolute HTTP(S) target on each selected page. Fail means at least one page did not meet that rule. Never infer indexation, target availability, a URL, a file name or a page count.',
      },
      { role: 'user', content: verdict },
    ],
    tools: [],
    maxOutputTokens: 256,
  }
}

// Only the verdict enters this one model call. No tool loop, task context,
// repository metadata or file contents are available to the model.
export async function assessCanonical(
  sandbox: ToolContext['sandbox'],
  modelName: string,
  call: Pick<
    Parameters<typeof meteredCall>[0],
    'lease' | 'budget' | 'price' | 'meter' | 'model' | 'renew'
  >,
  record: (outcome: ChatOutcome, cost: number) => Promise<void>,
) {
  const result = await sandbox?.(canonicalProgram)
  if (
    result?.status !== 'ok' ||
    (result.output !== 'pass' && result.output !== 'fail') ||
    !(await call.renew())
  )
    throw new SandboxStopped()
  const response = await meteredCall({
    ...call,
    round: 1,
    request: canonicalExplanation(modelName, result.output),
    specChars: 0,
    minOutputTokens: 256,
  })
  if (response === 'unknown') return 'unknown'
  if (response === 'stopped') throw new SandboxStopped()
  if (response === 'budget') return { state: 'budget_exhausted' } as const
  if (typeof response === 'string') return { state: 'failed', failure: response } as const
  const { outcome, cost } = response
  await record(outcome, cost)
  if (!outcome.ok || outcome.toolCalls.length || !outcome.text.trim())
    return { state: 'failed', failure: 'model_unavailable' } as const
  if (!(await call.renew())) throw new SandboxStopped()
  return {
    state: 'completed',
    explanation: outcome.text.trim().slice(0, agentLimits.stepResult),
  } as const
}
