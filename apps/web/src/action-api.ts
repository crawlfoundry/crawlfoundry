import { z } from 'zod'
import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { OrganizationId, type PackageId } from '@crawlfoundry/contracts/access'
import {
  AgentModelsControl,
  AgentModelsView,
  type SetModelSelection,
} from '@crawlfoundry/contracts/agent-model-catalog'
import { type AgentWork, Environment, ImpactView, RunsView } from '@crawlfoundry/contracts/agents'
import { workListLimit } from '@crawlfoundry/contracts/evidence'
import { type FreeTask, TaskBoard } from '@crawlfoundry/contracts/task-work'
import { read, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { withAgentWork } from './action-data.ts'
import { actionClient, optional } from './action-client.ts'
import { reasonOf } from './agent-reasons.ts'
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

// Tasks and runs one answer holds.
const runsPart = 50

export function useActionClient() {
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
const reason = z.string().max(60).nullable()
const Readiness = z.object({
  organizationId: OrganizationId,
  // The first obstacle of the whole team, and that of each agent.
  reason: reason.optional(),
  checks: z.array(z.object({ agentId: z.string(), reason })).optional(),
  source: z.object({
    kind: z.string().max(40),
    options: z.array(z.object({ kind: z.string().max(40), blockedBy: Reasons })).max(10),
  }),
  place: z.object({
    kind: Environment,
    blockedBy: Reasons,
    lastSeenAt: z.int().positive().nullish(),
    slots: z.int().nonnegative().optional(),
    busy: z.int().nonnegative().optional(),
  }),
})
// What still keeps the agents from working. Null from a server without the route.
export type Readiness = z.infer<typeof Readiness>
export function useReadiness(enabled = true) {
  const { site } = usePage()
  const { send } = useActionClient()
  const query = useSiteQuery(
    ['agent-readiness', site.organizationId],
    async (signal) => {
      const path = '/organizations/' + site.organizationId + '/agents/readiness'
      const readiness = await optional(read(send(path, { signal, organization: true }), Readiness))
      if (readiness && readiness.organizationId !== site.organizationId) throw new RequestError('proxy')
      return { readiness }
    },
    enabled,
  )
  // What keeps the team back is often settled elsewhere: at the provider, on the computer or
  // by itself. The notice then leaves without a reload of the page.
  const blocked = query.isError || !!reasonOf(query.data?.readiness)
  const { refetch } = query
  useEffect(() => {
    if (!enabled || !blocked) return
    const check = () => {
      refetch().catch(() => undefined)
    }
    const timer = setInterval(check, 30_000)
    window.addEventListener('focus', check)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [enabled, blocked, refetch])
  return query
}

// The models the team may use. Null from a server without a list.
export function useAgentModels(enabled = true, waiting = false) {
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
    ({ models }) => waiting && !models,
  )
}

// Whether the team starts by itself. Asked only by those who may confirm it.
export function useAgentSchedule(enabled = true) {
  const { site } = usePage()
  const client = useActionClient()
  return useSiteQuery(
    ['agent-schedule', site.organizationId],
    (signal) => client.schedule(signal),
    enabled,
  )
}

export function useProposers() {
  const client = useActionClient()
  return useSiteQuery(['proposers'], async (signal) => ({ proposers: await client.proposers(signal) }))
}

// Agent work of the board, joined by package, and the tasks without evidence. The server
// hands out a long plan in parts. The counts of the lanes need all of them.
export function useTaskBoard() {
  const { site } = usePage()
  const { send } = useActionClient()
  const query = useSiteQuery(['task-board'], async (signal) => {
    const work = new Map<string, AgentWork>()
    const free = new Map<string, FreeTask>()
    for (let offset = 0; ; offset += workListLimit) {
      const path = '/workspaces/' + site.workspaceId + '/tasks' + (offset ? '?offset=' + offset : '')
      const board = await optional(read(send(path, { signal }), TaskBoard))
      if (board && board.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      const before = free.size + work.size
      for (const { packageId, ...row } of board?.tasks ?? []) work.set(packageId, row)
      for (const task of board?.free ?? []) free.set(task.packageId, task)
      // A part without anything new ends the list, whatever the server says.
      if (!board?.more || free.size + work.size === before) break
    }
    return { work, free: withAgentWork([...free.values()], work) }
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

// The latest runs, with every further part the ones before them. The week counts the whole
// website and comes with each part, so only the first one tells it.
export function useAgentRuns(parts = 1) {
  const { site } = usePage()
  const { send } = useActionClient()
  return useSiteQuery(['agent-runs', { part: 'runs', parts }], async (signal) => {
    const load = async (cursor?: string) => {
      const query = new URLSearchParams({ limit: String(runsPart), ...(cursor ? { cursor } : {}) })
      const path = '/workspaces/' + site.workspaceId + '/runs?' + query.toString()
      const part = await optional(read(send(path, { signal }), RunsView))
      if (part && part.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      return part
    }
    const view = await load()
    if (!view) return { view, more: false, failed: undefined }
    const runs = new Map(view.runs.map((run) => [run.runId, run]))
    let next = view.nextCursor
    for (let part = 1; next && part < parts; part++) {
      try {
        const older = await load(next)
        for (const run of older?.runs ?? []) runs.set(run.runId, run)
        next = older?.nextCursor
      } catch (failed) {
        if (signal.aborted) throw failed
        // The runs that are here stay.
        return { view: { ...view, runs: [...runs.values()] }, more: true, failed }
      }
    }
    return { view: { ...view, runs: [...runs.values()] }, more: !!next, failed: undefined }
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
  const { commands, agents, detail, send } = useActionClient()
  return {
    ...commands,
    // The task as it is now, for a decision about what the page still shows.
    detail: (packageId: PackageId) => detail(packageId, new AbortController().signal),
    // The saved team, read again after a command that changed several agents.
    agents: () => agents(new AbortController().signal),
    allowStorage: async () => {
      const path = '/operator/agent-models'
      const { rules, selfhost } = await read(send(path), AgentModelsControl)
      if (selfhost && !rules.allowStorage) {
        const body = { ...rules, allowStorage: true }
        await read(send(path, { method: 'PUT', body }), AgentModelsControl)
      }
      await cache.invalidateQueries({ queryKey: ['feature'] })
      await cache.invalidateQueries({ queryKey: ['operator-models'] })
    },
    selectModels: async (body: SetModelSelection) => {
      const path = '/organizations/' + site.organizationId + '/agent-models'
      await read(send(path, { method: 'PUT', body, organization: true }), AgentModelsView)
      await cache.invalidateQueries({ queryKey: ['feature'] })
    },
  }
}
