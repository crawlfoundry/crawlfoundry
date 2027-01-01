import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { ConnectCloudApi, ConnectInstallationApi } from '@crawlfoundry/server/connect'
import {
  ConnectOrders,
  ConnectResult,
  ConnectView,
  type ConnectAction,
} from '@crawlfoundry/contracts/connect-installation'
import {
  ConnectedInstallations,
  InstallationOrigin,
  LinkOutcome,
  PairOutcome,
  PairRequest,
  Ticket,
  type LinkChange,
  type PairDecision,
} from '@crawlfoundry/contracts/connect-link'
import { errorLabel, read } from './api.ts'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'

const local = hc<ConnectInstallationApi>('/').api.v1.operator.connect
const cloud = hc<ConnectCloudApi>('/').api.v1
const headersOf = (session: string) => ({ 'X-Crawl-Session': session })

export function useConnectView() {
  const { data } = useSessionPage()
  const { session } = data.identity
  const queryKey = ['operator-connect', session]
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      read(local.$get({}, { init: { signal }, headers: headersOf(session) }), ConnectView),
    // The service that sells has no such address and is asked only once.
    refetchInterval: (current) => (current.state.data ? 30000 : false),
    retry: false,
  })
  return { session, queryKey, query }
}

// While a request waits for the payer, the page polls for confirmation.
export function useConnect() {
  const { session, queryKey, query } = useConnectView()
  const queries = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState<Label>()
  const send = async (json: ConnectAction) => {
    const result = await read(local.$post({ json }, { headers: headersOf(session) }), ConnectResult)
    queries.setQueryData(queryKey, result.view)
    await Promise.all([
      queries.invalidateQueries({ queryKey: ['operator-providers', session] }),
      queries.invalidateQueries({ queryKey: ['operator-setup-sources', session] }),
    ])
    return result
  }
  async function act(action: ConnectAction) {
    setBusy(true)
    setIssue(undefined)
    try {
      const result = await send(action)
      if (result.issue) setIssue(`cnIssue_${result.issue}`)
      return result
    } catch (error) {
      setIssue(errorLabel(error))
      return undefined
    } finally {
      setBusy(false)
    }
  }
  const waiting = !!query.data?.attempt
  const collect = useQuery({
    queryKey: ['operator-connect-collect', session],
    queryFn: async () => {
      const { issue: refused } = await send({ action: 'collect' })
      if (refused) setIssue(`cnIssue_${refused}`)
      return refused
    },
    enabled: waiting,
    refetchInterval: 3000,
    retry: false,
    gcTime: 0,
  })
  // Back from the top-up page, or while nothing is sold: asks until it buys again.
  const link = query.data?.link
  const stopped = link?.state === 'active' ? link.stopped : null
  useQuery({
    queryKey: ['operator-connect-refresh', session],
    queryFn: async () => {
      const json = { action: 'refresh' } as const
      const { view } = await read(local.$post({ json }, { headers: headersOf(session) }), ConnectResult)
      // An answer that was overtaken by a change never brings the older state back.
      queries.setQueryData<ConnectView>(queryKey, (known) =>
        known && known.at > view.at ? known : view,
      )
      return view.at
    },
    enabled: ['sales', 'balance', 'debt', 'held'].includes(stopped ?? ''),
    refetchInterval: 15000,
    retry: false,
    gcTime: 0,
  })
  const failed = collect.error
  useEffect(() => {
    if (failed) setIssue(errorLabel(failed))
  }, [failed])
  // Only the address the server checked is opened.
  // For buttons. `act` shows its own failure.
  const run = (action: ConnectAction) => {
    act(action)
      .then((result) => {
        if (action.action === 'start' && result?.view.attempt && !result.issue)
          location.assign(result.view.attempt.url)
      })
      .catch(() => undefined)
  }
  const start = () => run({ action: 'start' })
  return { query, view: query.data, busy, issue, act, run, start, clear: () => setIssue(undefined) }
}
export type Connect = ReturnType<typeof useConnect>

const orders = (session: string, before: number | null, signal?: AbortSignal) =>
  read(
    local.orders.$post(
      { json: { before } },
      { headers: headersOf(session), ...(signal && { init: { signal } }) },
    ),
    ConnectOrders,
  )
export function useConnectOrders(at: number | undefined) {
  const { data } = useSessionPage()
  const { session } = data.identity
  return useQuery({
    queryKey: ['operator-connect-orders', session, at],
    queryFn: ({ signal }) => orders(session, null, signal),
    placeholderData: (previous) => previous,
    retry: false,
  })
}
// Every purchase, page by page. A page may repeat the purchases of one instant.
export async function allConnectOrders(session: string) {
  const found = new Map<string, ConnectOrders['items'][number]>()
  let before: number | null = null
  for (;;) {
    const { items }: ConnectOrders = await orders(session, before)
    const fresh = items.filter((item) => !found.has(item.id))
    for (const item of fresh) found.set(item.id, item)
    const last = items.at(-1)
    if (!last || !fresh.length) return [...found.values()]
    before = last.acceptedAt + 1
  }
}

export function connectCloudApi(session: string) {
  const headers = headersOf(session)
  const team = cloud.organizations[':organizationId']
  return {
    request: (id: string, signal: AbortSignal) =>
      read(
        cloud['connect-requests'][':id'].$get({ param: { id } }, { headers, init: { signal } }),
        PairRequest,
      ),
    decide: (organizationId: string, id: string, json: PairDecision) =>
      read(
        team['connect-requests'][':id'].$post({ param: { organizationId, id }, json }, { headers }),
        PairOutcome,
      ),
    list: (organizationId: string, signal: AbortSignal) =>
      read(
        team.installations.$get({ param: { organizationId } }, { headers, init: { signal } }),
        ConnectedInstallations,
      ),
    origin: (organizationId: string, id: string, signal: AbortSignal) =>
      read(
        team.installations[':id'].origin.$get(
          { param: { organizationId, id } },
          { headers, init: { signal } },
        ),
        InstallationOrigin,
      ),
    change: (organizationId: string, id: string, json: LinkChange) =>
      read(
        team.installations[':id'].$post({ param: { organizationId, id }, json }, { headers }),
        LinkOutcome,
      ),
    ticket: (organizationId: string, monthlyLimit: number) =>
      read(
        team.installations.$post({ param: { organizationId }, json: { monthlyLimit } }, { headers }),
        Ticket,
      ),
  }
}
