import { z } from 'zod'
import { Identity, WorkspaceId, OrganizationId, OperationId, PackageId } from './access.ts'
import { Activity } from './organization.ts'
import { OperationState } from './audit.ts'
import { Measurement, OrderState } from './keyword-orders.ts'

export const ActivityFilter = z.enum(['all', 'organization', 'audit', 'work', 'keywords'])
export type ActivityFilter = z.infer<typeof ActivityFilter>
const SiteEvent = Activity.pick({ at: true, id: true }).extend({
  workspaceId: WorkspaceId,
  actor: Identity.shape.name.nullable(),
})
const Row = z.discriminatedUnion('kind', [
  Activity.extend({ kind: z.literal('organization'), workspaceId: WorkspaceId.nullable() }),
  SiteEvent.extend({
    kind: z.literal('audit'),
    id: OperationId,
    state: OperationState,
    recheck: z.boolean(),
  }),
  SiteEvent.extend({ kind: z.literal('task'), id: PackageId }),
  SiteEvent.extend({
    kind: z.literal('decision'),
    id: PackageId,
    decision: z.enum(['applied', 'declined']),
  }),
  SiteEvent.extend({
    kind: z.literal('keywords'),
    measurement: Measurement,
    state: OrderState,
    simulated: z.boolean(),
  }),
])
export type ActivityRow = z.infer<typeof Row>
export const TimelineCursor = Activity.pick({ at: true, id: true }).extend({
  workspaceId: WorkspaceId.nullable(),
  kind: z.enum(['organization', 'audit', 'task', 'decision', 'keywords']),
})
export type TimelineCursor = z.infer<typeof TimelineCursor>
export const TimelineRequest = z.strictObject({
  category: ActivityFilter,
  workspaceId: WorkspaceId.optional(),
  term: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .refine((v) => v.isWellFormed() && !/[\p{Cc}]/u.test(v))
    .optional(),
  before: TimelineCursor.optional(),
})
export type TimelineRequest = z.infer<typeof TimelineRequest>
export const Timeline = z.strictObject({
  organizationId: OrganizationId,
  rows: z.array(Row).max(40),
  total: z.int().nonnegative(),
  more: z.boolean(),
})
export type Timeline = z.infer<typeof Timeline>
