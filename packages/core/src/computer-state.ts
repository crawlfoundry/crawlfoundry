import type { AgentReadiness } from '@crawlfoundry/contracts/agents'
import type { ComputerState } from '@crawlfoundry/contracts/computer'
import type { computers } from '@crawlfoundry/database'

type Record = NonNullable<computers.ComputerRecord['computer']>
export const computerSubscriptions = (env: NodeJS.ProcessEnv) => env.CF_COMPUTER_SUBSCRIPTION !== '0'
export const silentMs = 180_000
export function computerState(c: Record, subscription: boolean, now: number): ComputerState {
  if (now - c.lastSeenAt > silentMs) return 'silent'
  if (c.problem) return c.problem
  if (c.version === null || c.signIn.state === 'unknown') return 'loading'
  if (c.signIn.state === 'out') return 'signed_out'
  if (c.signIn.method !== 'key' && !subscription) return 'preview'
  return c.working ? 'working' : 'ready'
}

// What keeps the whole team waiting. After a stop to protect the sign-in nothing
// starts until somebody signs in again or updates the package.
const blocks = {
  loading: 'device_signed_out',
  signed_out: 'device_signed_out',
  limit: 'device_limit',
  outdated: 'device_outdated',
  preview: 'device_preview',
  error: 'device_error',
  silent: 'device_lost',
  blocked: 'device_blocked',
  ready: null,
  working: null,
} as const satisfies {
  [state in ComputerState]: AgentReadiness['place']['blockedBy'][number] | null
}
export const computerBlock = (state: ComputerState) => blocks[state]
