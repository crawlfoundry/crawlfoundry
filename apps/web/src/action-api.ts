import { z } from 'zod'
import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { OrganizationId, type PackageId } from '@crawlfoundry/contracts/access'
import { AgentModelsView, type SetModelSelection } from '@crawlfoundry/contracts/agent-model-catalog'
import { Environment, ImpactView, RunsView } from '@crawlfoundry/contracts/agents'
import { TaskBoard } from '@crawlfoundry/contracts/task-work'
import { read, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { withAgentWork } from './action-data.ts'
import { actionClient, optional } from './action-client.ts'
export { Missing } from './action-client.ts'

const Basics = z.object({
  version: z.string().max(200),
  topics: z
    .array(
      z.object({
        topic: z.string().max(200),
        title: z.string().max(300),
        summary: z.string().max(2000).optional(),
        ruleCount: z.int().nonnegative(),
      }),
    )
    .max(200),
})
export type Basics = z.infer<typeof Basics>

function useActionClient() {
  const { data, site } = usePage()
  const org = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const cache = useQueryClient()
  return actionClient(data.identity.session, site, org?.accessRevision, () =>
    cache.invalidateQueries({ queryKey: ['feature'] }),
  )
}

export function useAgents() {
  const { site } = usePage()
  const client = useActionClient()
  return useSiteQuery(
    ['agents', site.organizationId],
    async (signal) => ({ view: await client.agents(signal) }),
    true,
    ({ view }) => !!view?.agents.some((agent) => agent.stopping),
  )
}

// Local copy of the readiness answer (agents/readiness). Reasons stay open text,
// so a newer server may name more of them.
const Reasons = z.array(z.string().max(60)).max(20)
const Readiness = z.object({
  organizationId: OrganizationId,
  source: z.object({
    kind: z.string().max(40),
    options: z.array(z.object({ kind: z.string().max(40), blockedBy: Reasons })).max(10),
  }),
  place: z.object({ kind: Environment, blockedBy: Reasons }),
})
// What still keeps the agents from working. Null from a server without the route.
export type Readiness = z.infer<typeof Readiness>
export function useReadiness(enabled = true) {
  const { site } = usePage()
  const { send } = useActionClient()
  return useSiteQuery(
    ['agent-readiness', site.organizationId],
    async (signal) => {
      const path = '/organizations/' + site.organizationId + '/agents/readiness'
      const readiness = await optional(read(send(path, { signal, organization: true }), Readiness))
      if (readiness && readiness.organizationId !== site.organizationId) throw new RequestError('proxy')
      return { readiness }
    },
    enabled,
  )
}

// The models the team may use. Null from a server without a list.
export function useAgentModels(enabled = true) {
  const { site } = usePage()
  const { send } = useActionClient()
  return useSiteQuery(
    ['agent-models', site.organizationId],
    async (signal) => {
      const path = '/organizations/' + site.organizationId + '/agent-models'
      const models = await optional(read(send(path, { signal, organization: true }), AgentModelsView))
      if (models && models.organizationId !== site.organizationId) throw new RequestError('proxy')
      return { models }
    },
    enabled,
  )
}

// Whether the team starts by itself. Asked only by those who may confirm it.
export function useAgentSchedule() {
  const { site } = usePage()
  const client = useActionClient()
  return useSiteQuery(['agent-schedule', site.organizationId], (signal) => client.schedule(signal))
}

export function useProposers() {
  const client = useActionClient()
  return useSiteQuery(['proposers'], async (signal) => ({ proposers: await client.proposers(signal) }))
}

// Agent work of the board, joined by package, and the tasks without evidence.
export function useTaskBoard() {
  const { site } = usePage()
  const { send } = useActionClient()
  const query = useSiteQuery(['task-board'], async (signal) => {
    const board = await optional(
      read(send('/workspaces/' + site.workspaceId + '/tasks', { signal }), TaskBoard),
    )
    if (board && board.workspaceId !== site.workspaceId) throw new RequestError('proxy')
    const work = new Map(
      (board?.tasks ?? []).map(({ packageId, ...work }) => [packageId as string, work]),
    )
    return { work, free: withAgentWork(board?.free ?? [], work) }
  })
  // A started agent works in the background, so its card follows by itself.
  const working = [...(query.data?.work.values() ?? [])].some((work) => work.lane === 'working')
  const { refetch } = query
  useEffect(() => {
    if (!working) return
    const timer = setInterval(() => {
      refetch().catch(() => undefined)
    }, 10_000)
    return () => clearInterval(timer)
  }, [working, refetch])
  return query
}
export function useTaskDetail(packageId: PackageId | undefined) {
  const client = useActionClient()
  return useSiteQuery(
    ['task', packageId],
    async (signal) => ({ detail: packageId ? await client.detail(packageId, signal) : null }),
    !!packageId,
  )
}

export function useImpact() {
  const { site } = usePage()
  const { send } = useActionClient()
  return useSiteQuery(['impact'], async (signal) => {
    const view = await optional(
      read(send('/workspaces/' + site.workspaceId + '/impact', { signal }), ImpactView),
    )
    if (view && view.workspaceId !== site.workspaceId) throw new RequestError('proxy')
    return { view }
  })
}

export function useAgentRuns() {
  const { site } = usePage()
  const { send } = useActionClient()
  return useSiteQuery(['agent-runs'], async (signal) => {
    const view = await optional(
      read(send('/workspaces/' + site.workspaceId + '/runs', { signal }), RunsView),
    )
    if (view && view.workspaceId !== site.workspaceId) throw new RequestError('proxy')
    return { view }
  })
}

export function useBasics(enabled = true) {
  const { send } = useActionClient()
  return useSiteQuery(
    ['knowledge-basics'],
    async (signal) => ({
      basics: await optional(read(send('/knowledge/basics', { signal }), Basics)),
    }),
    enabled,
  )
}

export function useAgentCommands() {
  const { site } = usePage()
  const cache = useQueryClient()
  const { commands, agents, send } = useActionClient()
  return {
    ...commands,
    // The saved team, read again after a command that changed several agents.
    agents: () => agents(new AbortController().signal),
    selectModels: async (body: SetModelSelection) => {
      const path = '/organizations/' + site.organizationId + '/agent-models'
      await read(send(path, { method: 'PUT', body, organization: true }), AgentModelsView)
      await cache.invalidateQueries({ queryKey: ['feature'] })
    },
  }
}
