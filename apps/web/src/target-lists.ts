import { useQuery } from '@tanstack/react-query'
import type { TargetStatus } from '@crawlfoundry/contracts/domain-profile'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { targetKey, type MarketTarget } from '@crawlfoundry/contracts/market-target'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import type { CardStatus } from '@crawlfoundry/contracts/domain-view'
import type { TargetLine } from './domain-view-model.ts'
import { useProfileApi } from './domain-profile-api.ts'

// The lists fetched for one folder, page or host name: their state and what can be fetched.
export type TargetAim = {
  status: CardStatus
  withheld: boolean
  // What the failed order charged, null when nobody knows.
  chargedCents: number | null
  // Absent when there is nothing to fetch.
  line: TargetLine | undefined
}
export function targetCard(m: TargetStatus): CardStatus {
  const base = { date: m.day ?? undefined, due: [] }
  if (m.state === 'running') return { ...base, state: 'running', since: m.since ?? undefined }
  if (m.state === 'failed')
    return {
      ...base,
      state: 'failed',
      since: m.since ?? undefined,
      reason: m.reason ?? 'unknown',
      ...(m.supplier && { supplier: m.supplier }),
    }
  return { ...base, state: !m.day ? 'missing' : m.fresh ? 'ready' : 'stale' }
}
const lineOf = (m: TargetStatus, target: MarketTarget): TargetLine | undefined =>
  m.offered && !m.fresh && m.state !== 'running' ? { module: m.module, target } : undefined
// Without a list, an order or an offer the saved lists of the domain speak for themselves.
export function targetAim(
  modules: readonly TargetStatus[],
  module: TargetLine['module'] | undefined,
  target: MarketTarget | undefined,
): TargetAim | undefined {
  const m = target && modules.find((item) => item.module === module)
  if (!m || (m.state === 'missing' && !m.offered && !m.withheld)) return undefined
  return {
    status: targetCard(m),
    withheld: m.withheld,
    chargedCents: m.chargedCents,
    line: lineOf(m, target),
  }
}
// Everything the button in the head orders. Every link costs the most, and a saved list
// that may not be shown is charged again, so a person ticks both.
export const targetLines = (
  modules: readonly TargetStatus[],
  target: MarketTarget | undefined,
): TargetLine[] =>
  modules.flatMap((m) => {
    const line = target && lineOf(m, target)
    if (!line) return []
    return [m.module === 'targetLinks' || m.withheld ? { ...line, unticked: true } : line]
  })

export function useTargetLists({
  domain,
  market,
  target,
  group,
  enabled,
}: {
  domain: string
  market: Market | undefined
  target: MarketTarget | undefined
  group: 'keywords' | 'backlinks'
  enabled: boolean
}) {
  const { site, generation } = usePage()
  const api = useProfileApi()
  const query = useQuery({
    queryKey: [
      'target-lists',
      generation,
      site.workspaceId,
      site.accessRevision,
      group,
      domain,
      market,
      target && targetKey(target),
    ],
    enabled: enabled && !!target && !!market,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!target || !market) throw new RequestError('conflict')
      const answer = await api.target({ domain, group, market, target }, signal)
      if (answer.workspaceId !== site.workspaceId || answer.domain !== domain)
        throw new RequestError('proxy')
      return answer
    },
    refetchInterval: (q) => (q.state.data?.modules.some((m) => m.state === 'running') ? 5000 : false),
  })
  const modules = query.data?.modules ?? []
  return {
    documents: query.data?.documents ?? [],
    canBuy: !!query.data?.canBuy,
    own: (module: TargetLine['module']) => modules.find((m) => m.module === module)?.own === true,
    aim: (module: TargetLine['module'] | undefined) => targetAim(modules, module, target),
    // Whether the lists of the part have a say here at all.
    used: modules.some((m) => !!targetAim(modules, m.module, target)),
    running: modules.some((m) => m.state === 'running'),
    due: targetLines(modules, target),
    updated: query.dataUpdatedAt,
    loading: query.isPending && query.fetchStatus !== 'idle',
    error: query.error,
    refresh: () => {
      query.refetch().catch(() => undefined)
    },
  }
}
export type TargetLists = ReturnType<typeof useTargetLists>
