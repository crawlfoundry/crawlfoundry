import { z } from 'zod'
import { PackageId, WorkspaceId } from './access.ts'
import { StepKind } from './agents.ts'
import { NotificationEvent, ScheduleId } from './automation.ts'
import { RequestLevel } from './access-requests.ts'
import { Run } from './runs.ts'

// What happened since the last question and what waits for a person, for programs nobody can call back.
const instant = z.int().nonnegative()
const sites = z.array(WorkspaceId).min(1).max(200).optional()
const event = { at: instant, id: z.string() }

export const UpdateEvent = z.discriminatedUnion('kind', [
  // A run that ended, whatever its result.
  z.strictObject({ kind: z.literal('run'), ...event, workspaceId: WorkspaceId.nullable(), run: Run }),
  z.strictObject({
    kind: z.literal('task'),
    ...event,
    workspaceId: WorkspaceId,
    taskId: PackageId,
    number: z.int().positive(),
    step: StepKind,
    summary: z.string(),
    mine: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('notification'),
    ...event,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
    event: NotificationEvent,
    title: z.string(),
    message: z.string(),
  }),
  // open: somebody asks this person. Otherwise the answer to an own request.
  z.strictObject({
    kind: z.literal('approval'),
    ...event,
    workspaceId: WorkspaceId.nullable(),
    requestId: z.uuid(),
    ask: z.enum(['access', 'spending']),
    state: z.enum(['open', 'approved', 'declined']),
    amountCents: z.int().positive().nullable(),
    reason: z.string().nullable(),
    person: z.string(),
    mine: z.boolean(),
  }),
])
export type UpdateEvent = z.infer<typeof UpdateEvent>
export const UpdateKind = z.enum(['run', 'task', 'notification', 'approval'])
export type UpdateKind = z.infer<typeof UpdateKind>

export const UpdatesQuery = z.strictObject({
  sites,
  kinds: z.array(UpdateKind).min(1).max(4).optional(),
  // From the last answer. Without one the last 24 hours.
  cursor: z
    .string()
    .regex(/^\d{1,15}\.[0-9a-z:-]{0,80}$/)
    .optional(),
  limit: z.int().min(1).max(200).default(50),
})
export type UpdatesQuery = z.input<typeof UpdatesQuery>
export const updatesPollSeconds = 30
export const UpdatePage = z.strictObject({
  // Oldest first.
  items: z.array(UpdateEvent),
  // Always the place to go on from, also when nothing is new.
  cursor: z.string(),
  // Ask again at once, otherwise after pollAfterSeconds.
  more: z.boolean(),
  pollAfterSeconds: z.literal(updatesPollSeconds),
})
export type UpdatePage = z.infer<typeof UpdatePage>

// purchase: more budget. result: a finished change or a question of an agent. recipient: a new address
// for reports. profile: a proposed company profile. access: a website, a client or everything.
export const ApprovalKind = z.enum(['purchase', 'result', 'recipient', 'profile', 'access'])
export type ApprovalKind = z.infer<typeof ApprovalKind>
export const Approval = z.strictObject({
  id: z.string().min(1).max(254),
  kind: ApprovalKind,
  workspaceId: WorkspaceId.nullable(),
  // The summary of a change, a domain, a client or an address. What a program wants to buy, as
  // its preview names it. Null: everything, or only an amount.
  title: z.string().nullable(),
  // Number of a program's purchase in the address of its page.
  number: z.int().positive().nullable().default(null),
  taskId: PackageId.nullable().default(null),
  level: RequestLevel.nullable().default(null),
  // Null for a purchase without a limit.
  amountCents: z.int().positive().nullable().default(null),
  // In the words of whoever asks. A purchase without words names why the budget does not cover it.
  reason: z.string().nullable().default(null),
  // Who asks, or who answers an own request.
  person: z.string().nullable().default(null),
  // Asked by this person or in their name.
  mine: z.boolean(),
  // This person may decide it.
  decides: z.boolean(),
  since: instant,
  expiresAt: instant.nullable().default(null),
})
export type Approval = z.infer<typeof Approval>
export const ApprovalsQuery = z.strictObject({
  sites,
  kinds: z.array(ApprovalKind).min(1).max(5).optional(),
  mine: z.boolean().optional(),
  limit: z.int().min(1).max(200).default(50),
  cursor: z
    .string()
    .regex(/^\d{1,15}\..{1,254}$/)
    .optional(),
})
export type ApprovalsQuery = z.input<typeof ApprovalsQuery>
export const ApprovalPage = z.strictObject({
  items: z.array(Approval),
  nextCursor: z.string().nullable(),
  total: z.int().nonnegative(),
})
export type ApprovalPage = z.infer<typeof ApprovalPage>
