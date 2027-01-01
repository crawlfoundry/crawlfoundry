import { z } from 'zod'
import { WorkspaceId } from '../access.ts'
import { Run, RunId, RunKind, RunNext, RunState } from '../runs.ts'
import { AgentArea, ConnectionId, Id, Instant, searchTerm } from './common.ts'

// Everything that takes a while, for programs: crawls, orders, measurements, questions to AI
// systems, agents. The same rows as the page Jobs (runs.ts), with readable times.

// A run the examples name. tests/capabilities/automation.ts creates it.
export const runSample = 'a0000000-0000-4000-8000-000000000121'

const count = z.int().min(0)
const row = {
  id: RunId,
  kind: RunKind,
  agentId: Id.optional(),
  // Read the result with the tools of this area.
  area: AgentArea,
  state: RunState,
  subject: z.string().nullable(),
  // Pages, keywords, answers or points. Null while nobody knows.
  parts: z.strictObject({ done: count, total: count }).nullable(),
  // Null while it runs or without buying rights.
  chargedCents: count.nullable(),
  // The code of what went wrong.
  reason: z.string().nullable(),
  // wait: ask again after afterSeconds. order_missing: order only the missing part again.
  next: z.strictObject({ action: RunNext, afterSeconds: z.int().positive().nullable() }),
  // Only where positions that vanished suddenly are measured once more. together is what both cost,
  // at most this much while it runs, null without buying rights.
  secondMeasurement: z
    .strictObject({ runId: RunId, state: RunState, togetherCents: count.nullable() })
    .optional(),
  createdAt: Instant,
  finishedAt: Instant.nullable(),
}
export const RunRow = z.strictObject(row)
export type RunRow = z.infer<typeof RunRow>
export const RunDetail = z.strictObject({
  ...row,
  siteId: Id.nullable(),
  // The number the app shows, such as crawl 12.
  number: z.int().positive().nullable(),
  origin: Run.shape.origin,
  // The schedule that started it.
  scheduleId: Id.nullable(),
  // The program that started it in the name of a person.
  startedBy: z.string().nullable(),
  // Euro cents, null without buying rights. Reserved until the run ends.
  maximumCents: count.nullable(),
  reservedCents: count.nullable(),
  // Only with buying rights and a direct supplier invoice.
  supplierUsd: Run.shape.cost.shape.supplierUsd,
  cancellable: z.boolean(),
  // Stopped, while what was already sent is still collected.
  stopping: z.boolean(),
  result: z.strictObject({
    auditId: Id.nullable(),
    documentId: Id.nullable(),
    taskId: Id.nullable(),
  }),
})
export type RunDetail = z.infer<typeof RunDetail>

export const longestRunWait = 25
export const RunById = z.strictObject({
  runId: RunId,
  waitSeconds: z
    .int()
    .min(0)
    .max(longestRunWait)
    .optional()
    .describe('Answer as soon as it ends, at the latest after this time.'),
})
const Started = Instant.refine((at) => Date.parse(at) >= 0)
export const RunListInput = z.strictObject({
  agentId: Id.optional(),
  connectionId: ConnectionId.toLowerCase()
    .optional()
    .describe('Only runs started by this connection. Use the ID from /me. Requires sites read.'),
  origin: Run.shape.origin.optional(),
  mine: Run.shape.mine.optional().describe('Filter by responsibility of the connected user.'),
  kinds: z
    .array(RunKind)
    .min(1)
    .max(RunKind.options.length)
    .optional()
    .describe(
      'metrics and serp: keywords. tracking: rankings. area: local rankings. marketLinks: backlinks.',
    ),
  runStates: z.array(RunState).min(1).max(RunState.options.length).optional(),
  scheduleId: Id.optional().describe('Only runs of this schedule.'),
  search: searchTerm(100).optional().describe('Words of the subject.'),
  startedFrom: Started.optional(),
  startedBefore: Started.optional(),
})
export const RunList = z.strictObject({ items: z.array(RunRow) })
export const OrganizationRunListInput = RunListInput.extend({
  siteIds: z.array(WorkspaceId).min(1).max(200).optional().describe('Only these websites.'),
})
export const OrganizationRunList = z.strictObject({
  items: z.array(z.strictObject({ siteId: Id.nullable(), ...row })),
})
export const CancelRun = z.strictObject({ runId: RunId })
