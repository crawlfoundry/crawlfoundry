import { z } from 'zod'
import { OrganizationId, WorkspaceId } from './access.ts'
import { AnalyticsValues } from './monitoring.ts'
import { OrganizationAudits } from './audit-stats.ts'
import { PeriodRequest } from './periods.ts'

// The figures of all websites or clients of an organization over a free period.
const CustomerId = z.uuid().toLowerCase()
export const SiteFiguresQuery = PeriodRequest.omit({ interval: true }).extend({
  by: z.enum(['site', 'customer']).default('site'),
  // none: websites without a client.
  customer: z.union([CustomerId, z.literal('none')]).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  limit: z.int().min(1).max(100).default(50),
  cursor: z
    .string()
    .regex(/^\d{1,6}$/)
    .optional(),
})
export type SiteFiguresQuery = z.input<typeof SiteFiguresQuery>

const number = z.number().nonnegative().nullable()
export const SearchFigures = z.strictObject({
  clicks: number,
  impressions: number,
  ctr: number,
  position: number,
})
export type SearchFigures = z.infer<typeof SearchFigures>
// Visitors of several days or websites cannot be added up, so they are not here.
export const VisitFigures = AnalyticsValues.omit({ visitors: true })
export type VisitFigures = z.infer<typeof VisitFigures>
// Null: not connected, not allowed or not measured. previous needs equally many delivered
// days of every website that counts, so a missing day never reads as a loss.
const compared = <T extends z.ZodType>(values: T) =>
  z.strictObject({ current: values, previous: values.nullable() }).nullable()
const Run = OrganizationAudits.shape.rows.element.shape.latest
export const SiteFigures = z.strictObject({
  organizationId: OrganizationId,
  items: z.array(
    z.strictObject({
      // Null in the list of clients.
      workspaceId: WorkspaceId.nullable(),
      domain: z.string().nullable(),
      // Null: no client yet.
      customer: z.strictObject({ id: CustomerId, name: z.string() }).nullable(),
      websites: z.int().positive(),
      search: compared(SearchFigures),
      visits: compared(VisitFigures),
      // Of a client the website in the worst state.
      audit: z.strictObject({ latest: Run.unwrap(), previous: Run }).nullable(),
    }),
  ),
  total: z.int().nonnegative(),
  nextCursor: z.string().nullable(),
})
export type SiteFigures = z.infer<typeof SiteFigures>
