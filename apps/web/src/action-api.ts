import { z } from 'zod'
import { useQueryClient } from '@tanstack/react-query'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { AgentWork, ImpactView, RunsView } from '@crawlfoundry/contracts/agents'
import { read, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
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
// Local copy of TaskBoard (core/tasks). The browser never imports core.
const TaskBoard = z.object({
  workspaceId: WorkspaceId,
  tasks: z.array(AgentWork.extend({ packageId: PackageId })).max(5000),
})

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
  return useSiteQuery(['agents', site.organizationId], async (signal) => ({
    view: await client.agents(signal),
  }))
}

export function useProposers() {
  const client = useActionClient()
  return useSiteQuery(['proposers'], async (signal) => ({ proposers: await client.proposers(signal) }))
}

// Agent work of the board. The server does not attach it to the packages yet,
// so the browser joins it by package.
export function useTaskBoard() {
  const { site } = usePage()
  const { send } = useActionClient()
  return useSiteQuery(['task-board'], async (signal) => {
    const board = await optional(
      read(send('/workspaces/' + site.workspaceId + '/tasks', { signal }), TaskBoard),
    )
    if (board && board.workspaceId !== site.workspaceId) throw new RequestError('proxy')
    return new Map((board?.tasks ?? []).map(({ packageId, ...work }) => [packageId as string, work]))
  })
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
  return useActionClient().commands
}
