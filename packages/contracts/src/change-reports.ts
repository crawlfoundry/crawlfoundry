import { z } from 'zod'
import { PackageId, WorkspaceId } from './access.ts'
import { agentLimits } from './agent-configuration.ts'
import { ImpactState } from './agents.ts'
import { IndexStatus } from './index-monitor.ts'
import { PingIssue, PingState } from './index-ping.ts'

// The way of a change from the Action Center: live, reported to search engines, seen by Google,
// measured. Six weeks hold the 28 days of a measurement and the days Google delivers late.
export const reportDays = 42
// Later the search engines have found a change on their own.
export const worthReportingDays = 14

const at = z.int().positive()
const count = z.int().nonnegative()
export const ChangedPage = z.strictObject({
  path: z.string(),
  // The report since the change went live.
  report: z.strictObject({ at, state: PingState, reason: PingIssue.nullable() }).nullable(),
  // What Google said since the change went live. fetched: it came after the change, so it knows the
  // new version. Null: nobody asked since.
  google: z
    .strictObject({
      status: IndexStatus,
      checkedAt: at,
      crawledAt: at.nullable(),
      fetched: z.boolean(),
    })
    .nullable(),
  // The connected property covers the address.
  checkable: z.boolean(),
})
export type ChangedPage = z.infer<typeof ChangedPage>
// late: not reported while it still helped.
export const ReportStep = z.enum(['open', 'reported', 'failed', 'late'])
export type ReportStep = z.infer<typeof ReportStep>
// not_indexed: at least one page. waiting: Google still knows an older version of some page.
export const GoogleStep = z.enum(['unchecked', 'waiting', 'indexed', 'not_indexed'])
export type GoogleStep = z.infer<typeof GoogleStep>
export const ChangeReport = z.strictObject({
  id: PackageId,
  liveAt: at,
  report: ReportStep,
  // The last report that completed it.
  reportedAt: at.nullable(),
  google: GoogleStep,
  // The last visit of Google that completed it.
  arrivedAt: at.nullable(),
  counts: z.strictObject({ pages: count, open: count, fetched: count, notIndexed: count }),
  impact: z.strictObject({
    state: ImpactState,
    // Delivered days after the change. Clicks are an average per day, so windows compare.
    days: count,
    before: z.number().nonnegative().nullable(),
    after: z.number().nonnegative().nullable(),
    // Share, 0.12 is 12 percent more. Null without clicks before.
    change: z.number().nullable(),
  }),
  pages: z.array(ChangedPage).max(agentLimits.impactPages),
})
export type ChangeReport = z.infer<typeof ChangeReport>
export const ChangeReports = z.strictObject({
  workspaceId: WorkspaceId,
  at,
  // proven: the key file of the website was found, so a report can be sent.
  mayReport: z.boolean(),
  proven: z.boolean(),
  // Null: no Search Console is connected.
  google: z
    .strictObject({
      source: z.uuid(),
      // What stands before a path when Google is asked about it.
      origin: z.string(),
      mayCheck: z.boolean(),
      // Checks of the last 24 hours. Google counts them for the whole property.
      used: count,
      limit: count,
    })
    .nullable(),
  summary: z.strictObject({
    changes: count,
    pages: count,
    // Pages worth reporting, and the changes they belong to.
    open: count,
    openChanges: count,
    // Changes whose pages Google fetched and holds in the index, and how many days that took.
    arrived: count,
    arrivalDays: z.strictObject({ from: count, to: count }).nullable(),
    unchecked: count,
    // Finished measurements, no page twice.
    measured: count,
    clicks: z.strictObject({ before: count, after: count }).nullable(),
  }),
  // The newest change first.
  changes: z.array(ChangeReport),
})
export type ChangeReports = z.infer<typeof ChangeReports>
