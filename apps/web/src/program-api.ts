import { hc } from 'hono/client'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Connection,
  ConnectionActivity,
  ConnectionList,
  ConnectionTargets,
  ConnectRequest,
  CreatedConnection,
  EndedConnection,
  type ApproveConnection,
  type ChangeConnection,
  type CreateConnection,
} from '@crawlfoundry/contracts/agent/connections'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { OAuthDecisionResult } from '@crawlfoundry/contracts/oauth'
import type { ConnectionApi } from '@crawlfoundry/server/agent-connections'
import { read } from './api.ts'
import { useSessionPage } from './context.ts'
import { useCommand } from './feature-state.tsx'

const endpoint = hc<ConnectionApi>('/').api.v1
const signed = (session: string) => ({ 'X-Crawl-Session': session })

// The page that confirms a sign-in has no organization yet.
export const connectApi = (session: string) => {
  const headers = signed(session)
  return {
    preview: (request: string, signal: AbortSignal) =>
      read(
        endpoint.oauth.connect.preview.$post({ json: { request } }, { headers, init: { signal } }),
        ConnectRequest,
      ),
    approve: (json: ApproveConnection) =>
      read(endpoint.oauth.connect.approve.$post({ json }, { headers }), OAuthDecisionResult),
  }
}

export function programApi(session: string, organizationId: Organization['organizationId']) {
  const headers = signed(session)
  // Also for commands without a body.
  const bare = { headers: { ...headers, 'Content-Type': 'application/json' } }
  const team = endpoint.organizations[':organizationId'].connections
  const one = team[':connectionId']
  const param = { organizationId }
  const options = (signal: AbortSignal) => ({ headers, init: { signal } })
  const at = (connectionId: string) => ({ ...param, connectionId })
  return {
    targets: (signal: AbortSignal) =>
      read(endpoint['connection-targets'].$get({}, options(signal)), ConnectionTargets),
    list: (signal: AbortSignal) => read(team.$get({ param }, options(signal)), ConnectionList),
    activity: (id: string, signal: AbortSignal) =>
      read(one.activity.$get({ param: at(id) }, options(signal)), ConnectionActivity),
    create: (json: CreateConnection) =>
      read(team.$post({ param, json }, { headers }), CreatedConnection),
    change: (id: string, json: ChangeConnection) =>
      read(one.change.$post({ param: at(id), json }, { headers }), Connection),
    end: (id: string) => read(one.end.$post({ param: at(id) }, bare), EndedConnection),
  }
}

export function usePrograms(organization: Organization) {
  const { data, generation } = useSessionPage()
  const { organizationId } = organization
  return {
    api: programApi(data.identity.session, organizationId),
    key: ['programs', generation, organizationId] as const,
  }
}
// wait: a person is connecting right now, so the page asks more often.
export function useConnections(organization: Organization, wait = false) {
  const { api, key } = usePrograms(organization)
  return useQuery({
    queryKey: [...key, 'list'],
    queryFn: ({ signal }) => api.list(signal),
    gcTime: 0,
    retry: false,
    refetchInterval: wait ? 2500 : 30000,
    refetchIntervalInBackground: wait,
  })
}
export function useTargets(organization: Organization) {
  const { api, key } = usePrograms(organization)
  return useQuery({
    queryKey: [...key, 'targets', organization.accessRevision],
    queryFn: ({ signal }) => api.targets(signal),
    gcTime: 0,
    retry: false,
  })
}
// A command about connections. List, page and budget show the change at once, also after a
// command that stopped halfway.
export function useProgramCommand(scope: string) {
  const cache = useQueryClient()
  const command = useCommand(scope)
  return {
    ...command,
    run: <T>(send: () => Promise<T>, finished?: (value: T) => void) => {
      const refresh = () => {
        cache.invalidateQueries({ queryKey: ['programs'] }).catch(() => undefined)
      }
      command.run(
        () =>
          send().catch((error: unknown) => {
            refresh()
            throw error
          }),
        // First the caller, who may leave the page of a connection that just ended.
        (value) => {
          finished?.(value)
          refresh()
        },
      )
    },
  }
}
