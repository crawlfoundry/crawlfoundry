import { z } from 'zod'
import { ActivityGroup } from '../activity.ts'
import { BillingReport } from '../billing-report.ts'
import { ExportFormat } from '../exports.ts'
import { SpendResult, SpendTool, SpendingGroup } from '../spending-report.ts'
import {
  Amount,
  Day,
  Id,
  Instant,
  compareInput,
  intervalInput,
  livePeriodInput,
  searchTerm,
} from './common.ts'
import { BudgetLeft } from './purchases.ts'
import { Word } from './sites.ts'

// The organization for programs: money, activity and people. A connection reads what
// belongs to its own websites. The balance, the limits and the invoices of the whole
// organization only when it may buy.

const text = z.string()
const count = z.int().min(0)
const website = z.string().trim().min(1).max(253).optional().describe('Domain or ID of one website.')

// Money ------------------------------------------------------------------------------

export const BalanceInput = z.strictObject({})
export const Balance = z.strictObject({
  // Prepaid balance of the organization. Null together with a reason, or when it has none.
  available: Amount.nullable(),
  // Held back for work in progress.
  reserved: Amount.nullable(),
})
export const LimitsInput = z.strictObject({})
const Limit = z.strictObject({
  unit: z.enum(['cents', 'jobs', 'pages']),
  period: z.enum(['daily', 'monthly', 'lifetime', 'parallel']),
  maximum: count,
  used: count,
})
export const Limits = z.strictObject({
  items: z.array(Limit.extend({ website: Word.nullable() })),
  customers: z.array(Limit.extend({ customer: Id })),
})
const Sum = z.strictObject({
  jobs: count,
  // From the prepaid balance.
  charged: Amount.nullable(),
  // Billed by the data provider to the operator's own account, in US dollars. Null: nothing,
  // or the money came from a balance or went through Connect.
  providerUsd: z.number().positive().nullable(),
})
export type Sum = z.infer<typeof Sum>
export const SpendingInput = z.strictObject({
  ...livePeriodInput,
  ...compareInput,
  ...intervalInput,
  group: SpendingGroup.optional().describe('Group by tool (default), site, current customer or result.'),
  tool: SpendTool.optional(),
  website,
})
export const Spending = z.strictObject({
  // What this connection may still spend without asking. Null: every purchase asks a person.
  budget: BudgetLeft.nullable(),
  total: Sum,
  previous: Sum.nullable(),
  // The largest first.
  parts: z.array(Sum.extend({ key: Word, website: Word.nullable(), previous: Sum.nullable() })),
  // Parts beyond the first 50.
  more: count,
  // Only with an interval.
  course: z.array(Sum.extend({ from: Day, to: Day })).nullable(),
})
export const PurchaseListInput = z.strictObject({
  ...livePeriodInput,
  tool: SpendTool.optional(),
  result: SpendResult.optional(),
  website,
})
const Starter = z.enum(['person', 'agent', 'connection', 'schedule'])
// Who or what started it. Never an e-mail address.
export const StartedBy = z.strictObject({
  kind: Starter,
  name: text.nullable(),
  // Only for a connection, which name names: the person whose access it uses.
  person: text.nullable().optional(),
})
export type StartedBy = z.infer<typeof StartedBy>
export const PurchaseList = z.strictObject({
  items: z.array(
    z.strictObject({
      id: Id,
      tool: SpendTool.nullable(),
      website: Word.nullable(),
      startedAt: Instant,
      endedAt: Instant.nullable(),
      result: SpendResult,
      size: z.strictObject({ unit: z.enum(['pages', 'keywords', 'rows']), count }).nullable(),
      by: StartedBy.nullable(),
      charged: Amount.nullable(),
      reserved: Amount.nullable(),
      providerUsd: z.number().min(0).nullable(),
    }),
  ),
})
export const CustomerMonth = z.strictObject({
  customer: BillingReport.shape.customer,
  month: BillingReport.shape.month,
  markupBps: BillingReport.shape.markupBps,
  baseCents: BillingReport.shape.baseCents,
  totalCents: BillingReport.shape.totalCents,
  undeliveredCents: BillingReport.shape.undeliveredCents,
  items: BillingReport.shape.lines,
})
export const InvoiceListInput = z.strictObject({})
export const InvoiceList = z.strictObject({
  items: z.array(
    z.strictObject({
      id: Id,
      // Null when the payment provider issues the document.
      number: text.nullable(),
      kind: z.enum(['invoice', 'correction', 'amendment', 'merchant']),
      issuedAt: Instant,
      net: z.int(),
      tax: z.int(),
      gross: z.int(),
      currency: z.literal('EUR'),
    }),
  ),
})
const format = ExportFormat.optional().describe('csv if left out.')
export const SpendingExportInput = PurchaseListInput.extend({ format })

// Activity and people --------------------------------------------------------------------

const activity = {
  ...livePeriodInput,
  website,
  search: searchTerm(100).optional().describe('Part of a name or domain.'),
}
export const DaysInput = z.strictObject(activity)
export const Days = z.strictObject({
  // Days with entries only, the newest first.
  items: z.array(
    z.strictObject({
      date: Day,
      changes: count,
      tasks: count,
      jobs: count,
      failed: count,
    }),
  ),
})
export const TimelineInput = z.strictObject({
  ...activity,
  kind: ActivityGroup.optional().describe(
    'changes, tasks of the Action Center, or jobs such as crawls and measurements.',
  ),
  by: Starter.optional(),
})
export const TimelineList = z.strictObject({
  items: z.array(
    z.strictObject({
      id: Id,
      at: Instant,
      kind: ActivityGroup,
      event: Word,
      website: Word.nullable(),
      // Of a task, as actions_get takes it.
      number: count.nullable(),
      status: Word.nullable(),
      by: StartedBy,
    }),
  ),
})
export const MemberListInput = z.strictObject({ website })
export const MemberList = z.strictObject({
  items: z.array(
    z.strictObject({
      // Takes a task with the field assignee of actions_save.
      id: Id,
      name: text.nullable(),
      role: z.enum(['owner', 'admin', 'member']),
      // What a member may do in its websites.
      level: z.enum(['manage', 'edit', 'read', 'customer']),
      websites: z.array(Word),
    }),
  ),
})
export const ActivityExportInput = DaysInput.extend({
  kind: TimelineInput.shape.kind,
  format,
})
