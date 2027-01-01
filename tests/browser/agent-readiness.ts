import { AgentReadiness } from '@crawlfoundry/contracts/agents'

// The client also understands partial answers from older servers.
export function readiness(
  organizationId: string,
  state: {
    reason?: string | null
    checks?: { agentId: string; reason: string | null }[]
    key?: string[]
    service?: string[]
    lastSeenAt?: number
    slots?: number
    busy?: number
  } = {},
) {
  const { reason = null, checks, key = [], service = [], slots, busy } = state
  const checkedAt = Date.now()
  const silent = service.includes('service_silent') || reason === 'service_silent'
  return AgentReadiness.parse({
    organizationId,
    checkedAt,
    reason,
    checks,
    ready: !reason && !key.length && !service.length,
    source: {
      kind: 'own_key',
      recommended: 'own_key',
      revision: 0,
      canChange: false,
      options: [{ kind: 'own_key', ready: !key.length, blockedBy: key }],
    },
    place: {
      kind: 'crawlfoundry',
      revision: 0,
      state: silent ? 'silent' : 'running',
      lastSeenAt: state.lastSeenAt ?? (silent ? checkedAt - 1_200_000 : checkedAt),
      slots,
      busy,
      ready: !silent && !service.length,
      blockedBy: service,
    },
  })
}
