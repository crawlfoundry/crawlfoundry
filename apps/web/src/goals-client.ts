import { hc } from 'hono/client'
import type { VisitorGoalApi } from '@crawlfoundry/server/visitor-goals'
import {
  GoalAnswer,
  GoalEvents,
  type GoalAddress,
  type GoalChanges,
} from '@crawlfoundry/contracts/visitor-goals'
import type { z } from 'zod'
import { read, write } from './api-response.ts'

export type GoalView = z.infer<typeof GoalAddress>

// How visits lead to goals, and what counts as one.
export function goalsClient(headers: Record<string, string>, param: { workspaceId: string }) {
  const { goals } = hc<VisitorGoalApi>('/', { headers }).api.v1.workspaces[':workspaceId']
  return {
    goals: (query: GoalView, signal: AbortSignal) =>
      read(goals.$get({ param, query }, { init: { signal } }), GoalAnswer),
    goalEvents: (span: GoalView['span'], signal: AbortSignal) =>
      read(goals.events.$get({ param, query: { span } }, { init: { signal } }), GoalEvents),
    saveGoals: (json: GoalChanges) => write(goals.$post({ param, json }), GoalEvents),
  }
}
