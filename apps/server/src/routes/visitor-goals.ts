import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  GoalAddress,
  GoalAnswer,
  GoalChanges,
  GoalEvents,
  GoalQuery,
} from '@crawlfoundry/contracts/visitor-goals'
import { goalEvents, saveGoals, visitorGoalReport } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

const Span = GoalAddress.pick({ span: true })
// The page with the goals of a website, and which events count as one.
export function visitorGoalRoutes({ db, actor }: Services) {
  const place = '/api/v1/workspaces/:workspaceId/goals'
  return new Hono()
    .get(
      place,
      validator('query', (raw) => input(GoalAddress, raw)),
      async (c) => {
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        const { span, ...rest } = c.req.valid('query')
        const query = input(GoalQuery, { ...rest, span: Number(span) })
        return respond(
          c,
          GoalAnswer,
          await visitorGoalReport(db, await actor(c.req.raw), site, query),
          200,
        )
      },
    )
    .get(
      `${place}/events`,
      validator('query', (raw) => input(Span, raw)),
      async (c) => {
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        const { span } = input(GoalQuery, { span: Number(c.req.valid('query').span) })
        return respond(c, GoalEvents, await goalEvents(db, await actor(c.req.raw), site, span), 200)
      },
    )
    .post(
      place,
      validator('json', (raw) => input(GoalChanges, raw)),
      async (c) => {
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        return respond(
          c,
          GoalEvents,
          await saveGoals(db, await actor(c.req.raw), site, c.req.valid('json')),
          200,
        )
      },
    )
}
export type VisitorGoalApi = ApplyGlobalResponse<
  ReturnType<typeof visitorGoalRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
