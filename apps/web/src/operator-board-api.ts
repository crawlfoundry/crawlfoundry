import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { OperatorBoardApi } from '@crawlfoundry/server/operator-board'
import {
  OperatorBoard,
  OperatorCauses,
  OperatorChanged,
  OperatorFigures,
  OperatorOrganization,
  OperatorQueue,
  OperatorRuns,
  OperatorStopped,
  type OperatorConnectLimit,
  type OperatorRunQuery,
  type OperatorStopSales,
} from '@crawlfoundry/contracts/operator-board'
import type { z } from 'zod'
import { monthRange } from './admin-figures-data.ts'
import { read } from './api.ts'
import { useSessionPage } from './context.ts'

const operator = hc<OperatorBoardApi>('/').api.v1.operator
const board = 'operator-board'
export const dayMs = 86_400_000

function useAccess() {
  const session = useSessionPage().data.identity.session
  const headers = { 'X-Crawl-Session': session }
  return { session, headers, options: (signal: AbortSignal) => ({ headers, init: { signal } }) }
}

// Everything the overview asks for in one answer. The navigation counts with the same one.
export function useBoard() {
  const { session, options } = useAccess()
  return useQuery({
    queryKey: [board, session, 'board'],
    queryFn: ({ signal }) => read(operator.board.$get({}, options(signal)), OperatorBoard),
    refetchInterval: 60_000,
    retry: false,
    gcTime: 0,
  })
}

// The month and the one before it. Only the month itself has to be readable.
export function useFigures(month: string) {
  const { session, options } = useAccess()
  return useQuery({
    queryKey: [board, session, 'figures', month],
    queryFn: async ({ signal }) => {
      const now = Date.now()
      const { from, until, before } = monthRange(month, now)
      const get = (period: { from: number; until: number }) =>
        read(
          operator.figures.$get(
            { query: { from: String(period.from), until: String(period.until) } },
            options(signal),
          ),
          OperatorFigures,
        )
      const [figures, former] = await Promise.all([get({ from, until }), get(before).catch(() => null)])
      return { figures, former, before }
    },
    retry: false,
    gcTime: 0,
  })
}

export function useCauses() {
  const { session, options } = useAccess()
  return useQuery({
    queryKey: [board, session, 'causes'],
    queryFn: ({ signal }) =>
      read(
        operator.causes.$get({ query: { since: String(Date.now() - dayMs) } }, options(signal)),
        OperatorCauses,
      ),
    refetchInterval: 60_000,
    retry: false,
    gcTime: 0,
  })
}

export function useQueue() {
  const { session, options } = useAccess()
  return useQuery({
    queryKey: [board, session, 'queue'],
    queryFn: ({ signal }) => read(operator.queue.$get({}, options(signal)), OperatorQueue),
    refetchInterval: 30_000,
    retry: false,
    gcTime: 0,
  })
}

type Cause = Pick<OperatorCauses['items'][number], 'state' | 'reason'>
export function useCauseRuns({ state, reason }: Cause, since: number) {
  const { session, headers } = useAccess()
  return useInfiniteQuery({
    queryKey: [board, session, 'runs', state, reason, since],
    queryFn: ({ signal, pageParam }) =>
      read(
        operator.runs.$post(
          { json: { state, since, cursor: pageParam, reason: reason ?? 'none' } },
          { headers, init: { signal } },
        ),
        OperatorRuns,
      ),
    initialPageParam: null as OperatorRunQuery['cursor'],
    getNextPageParam: ({ more, items }) => {
      const last = items.at(-1)
      return more && last ? { startedAt: last.startedAt, id: last.id, kind: last.kind } : undefined
    },
    retry: false,
    gcTime: 0,
  })
}

export function useOrganization(organizationId: string) {
  const { session, options } = useAccess()
  return useQuery({
    queryKey: [board, session, 'organization', organizationId],
    queryFn: ({ signal }) =>
      read(
        operator.organizations[':organizationId'].$get({ param: { organizationId } }, options(signal)),
        OperatorOrganization,
      ),
    retry: false,
  })
}

// Every answer changes what the overview counts, so all of it is read again.
export function useBoardActions() {
  const { headers } = useAccess()
  const queries = useQueryClient()
  const refresh = () => queries.invalidateQueries({ queryKey: [board] })
  const settle = async <T>(request: Promise<T>) => {
    const result = await request
    await refresh()
    return result
  }
  return {
    refresh,
    stop: (json: z.input<typeof OperatorStopSales>) =>
      settle(read(operator.sales.stop.$post({ json }, { headers }), OperatorChanged)),
    stopAll: () =>
      settle(
        read(
          operator.sales['stop-all'].$post({ json: { confirmed: true } }, { headers }),
          OperatorStopped,
        ),
      ),
    daily: (enabled: boolean) =>
      settle(read(operator.daily.$post({ json: { enabled } }, { headers }), OperatorChanged)),
    limit: (json: OperatorConnectLimit) =>
      settle(read(operator.connect.limit.$post({ json }, { headers }), OperatorChanged)),
  }
}
