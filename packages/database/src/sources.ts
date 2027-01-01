import { Connections } from '@crawlfoundry/contracts/connections'
import { sql } from 'drizzle-orm'
import { files } from './history.ts'
import { z } from 'zod'
import {
  Connection,
  SourceId,
  Provider,
  Behavior,
  type SourceFeature,
  type SourceFailure,
  type Refresh,
  type PeriodRequest,
  type UpdateRequest,
  PeriodResult,
  type Disconnect,
  type Interaction,
  type BehaviorQuery,
  type VitalPageQuery,
  VitalPageResult,
  type RecordedVitalsQuery,
  RecordedVitals,
} from '@crawlfoundry/contracts/sources'
import { Day } from '@crawlfoundry/contracts/analytics'
import {
  dashboardStart,
  SearchAiDays,
  PeriodBinding,
  type PeriodSeries,
  type ReportData,
} from '@crawlfoundry/contracts/monitoring'
import { GoalChoice, type GoalCourse } from '@crawlfoundry/contracts/visitor-goals'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

export async function labels(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT data.connection_labels(${s.site}) AS value`)
  return Connections.shape.sites.parse(result.rows[0]?.value)
}
export async function status(tx: Tx, s: Scope, feature: SourceFeature) {
  const result = await tx.execute(sql`SELECT data.source_status(${s.site},${feature}) AS source`)
  return Connection.nullable().parse(result.rows[0]?.source)
}
export async function request(tx: Tx, s: Scope, feature: SourceFeature, fingerprint: string) {
  const result = await tx.execute(
    sql`SELECT data.connection_request(${s.site},${feature},${fingerprint}) AS id`,
  )
  return SourceId.or(z.literal('removed')).nullable().parse(result.rows[0]?.id)
}
export async function restoreTracking(tx: Tx, s: Scope, id: string, stamp?: string) {
  const result = await tx.execute(
    sql`SELECT data.restore_tracking(${s.site},${id},${s.domain},${stamp ?? null}) AS ticket`,
  )
  return z
    .union([z.literal('active'), z.string().regex(/^[0-9a-f]{64}$/)])
    .nullable()
    .parse(result.rows[0]?.ticket)
}
export async function attach(
  tx: Tx,
  s: Scope,
  feature: SourceFeature,
  record: {
    id: string
    provider: Provider
    target: string
    label: string
    sealed: string | null
    fingerprint: string
    replace?: string
  },
) {
  const result = await tx.execute(
    // The same source with a new access. Google replaces the source, because it is bound anew.
    record.replace === record.id
      ? sql`SELECT data.renew_source(${s.site},${feature},${record.id},${record.provider},${record.target},${record.label},${record.sealed}) AS id`
      : record.replace
        ? sql`SELECT data.reconnect_google(${s.site},${feature},${record.replace},${record.id},${record.provider},${record.target},${record.label},${record.sealed},${record.fingerprint}) AS id`
        : sql`SELECT data.attach_source(${s.site},${feature},${record.id},${record.provider},${record.target},${record.label},${record.sealed},${record.fingerprint}) AS id`,
  )
  return SourceId.nullable().parse(result.rows[0]?.id)
}
const Claimed = z.strictObject({
  lease: z.uuid(),
  provider: Provider,
  target: z.string(),
  sealed: z.string().nullable(),
})
const VisitorTicket = Claimed.omit({ lease: true }).extend({
  stamp: z.string().length(64),
  fetchedAt: z.int().positive().nullable(),
})
export async function visitorTicket(tx: Tx, s: Scope, feature: SourceFeature, id: string) {
  const row = await tx.execute(sql`SELECT data.visitor_ticket(${s.site},${feature},${id}) AS ticket`)
  return VisitorTicket.nullable().parse(row.rows[0]?.ticket)
}
export async function claim(tx: Tx, s: Scope, input: Refresh) {
  const result = await tx.execute(
    sql`SELECT data.claim_source(${s.site},${input.feature},${input.id},${input.automatic}) AS lease`,
  )
  return Claimed.extend({ searchAiDays: SearchAiDays.nullish() }).nullable().parse(result.rows[0]?.lease)
}
export async function refreshTarget(tx: Tx, s: Scope, input: UpdateRequest) {
  if (!files.includes('report_refresh.sql')) return null
  const result = await tx.execute(
    sql`SELECT data.refresh_target(${s.site},${input.feature},${input.key},${input.fetchedAt}) AS id`,
  )
  return SourceId.nullable().parse(result.rows[0]?.id)
}
export async function refreshAuthority(tx: Tx, s: Scope, input: Disconnect, lease: string) {
  const result = await tx.execute(
    sql`SELECT data.refresh_authority(${s.site},${input.feature},${input.id},${lease}) AS stamp`,
  )
  return z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable()
    .parse(result.rows[0]?.stamp)
}
const PeriodClaim = Claimed.extend({
  id: SourceId,
  stamp: z.string().regex(/^[0-9a-f]{64}$/),
  match: z.strictObject({
    query: z.string().min(1).max(1024).optional(),
    page: z.string().min(1).max(1024).optional(),
  }),
  through: Day,
  measuredAt: z.int().positive(),
  // What counts as a goal, for a source that knows events. Absent before visitor_goals.sql.
  goals: GoalChoice.nullish(),
}).or(z.enum(['cached', 'quota']))
const periodArgs = (s: Scope, q: PeriodRequest) =>
  sql`${s.site},${q.feature},${q.key},${q.span},${JSON.stringify(q.selection ?? {})}::jsonb`
export async function savedPeriod(tx: Tx, s: Scope, q: PeriodRequest): Promise<PeriodResult | null> {
  const result = await tx.execute(sql`SELECT data.read_period(${periodArgs(s, q)}) AS value`)
  const saved = PeriodResult.nullable().parse(result.rows[0]?.value)
  if (!saved?.series) return saved
  // Entries saved for calendar months share keys with fixed days. An explicit
  // read must hide incompatible totals while a matching refresh is pending.
  const { from, to } = saved.series.current.period
  if (Date.parse(from) === dashboardStart(Date.parse(to), q.span)) return saved
  return {
    ...saved,
    series: null,
    fetchedAt: null,
    stale: false,
    issue: saved.issue,
  }
}
// The indicators of the website. They name the saved periods of each source.
export async function indicators(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT data.site_indicators(${s.site}) AS value`)
  return result.rows[0]?.value
}
export async function claimPeriod(tx: Tx, s: Scope, q: PeriodRequest) {
  const result = await tx.execute(sql`SELECT data.claim_period(${periodArgs(s, q)}) AS value`)
  return PeriodClaim.nullable().parse(result.rows[0]?.value)
}
export async function continuePeriod(tx: Tx, s: Scope, q: PeriodRequest, lease: string, stamp: string) {
  const result = await tx.execute(
    sql`SELECT data.continue_period(${periodArgs(s, q)},${lease},${stamp}) AS ok`,
  )
  return result.rows[0]?.ok === true
}
// The course of the goals is stored beside the period and never part of its answers.
export type ReceivedPeriod = { series: PeriodSeries; course?: GoalCourse | undefined }
export const periodDocument = ({ series, course }: ReceivedPeriod) =>
  JSON.stringify({ ...series, ...(course && { course }) })
export async function publishPeriod(
  tx: Tx,
  s: Scope,
  q: PeriodRequest,
  lease: string,
  stamp: string,
  received: ReceivedPeriod | SourceFailure,
) {
  const result = await tx.execute(sql`SELECT data.publish_period(${periodArgs(s, q)},${lease},${stamp},
    ${typeof received === 'string' ? null : periodDocument(received)}::jsonb,${typeof received === 'string' ? received : null}) AS ok`)
  return result.rows[0]?.ok === true
}

// The daily clicks of the locally measured keywords, saved beside the periods of the source.
const LocalClaim = Claimed.extend({
  id: SourceId,
  stamp: z.string().regex(/^[0-9a-f]{64}$/),
  key: PeriodBinding,
  through: Day,
  terms: z.array(z.string().min(1)).min(1).max(100),
})
export type LocalClaim = z.infer<typeof LocalClaim>
const localPeriod = (s: Scope, claim: LocalClaim) =>
  sql`${s.site},'googleSearch',${claim.key},365,'{"group":"local"}'::jsonb,${claim.lease},${claim.stamp}`
export async function claimLocalClicks(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT data.claim_local_clicks(${s.site}) AS value`)
  return LocalClaim.or(z.enum(['cached', 'quota']))
    .nullable()
    .parse(result.rows[0]?.value)
}
export async function continueLocalClicks(tx: Tx, s: Scope, claim: LocalClaim) {
  const result = await tx.execute(sql`SELECT data.continue_period(${localPeriod(s, claim)}) AS ok`)
  return result.rows[0]?.ok === true
}
type TermDays = { from: string; to: string; terms: { term: string; days: number[][] }[] }
// A saved period holds at most 512 KiB of text. The last terms go first and stay marked as asked.
const mostBytes = 440 * 1024
export async function publishLocalClicks(
  tx: Tx,
  s: Scope,
  claim: LocalClaim,
  received: TermDays | SourceFailure,
) {
  const [text, issue] =
    typeof received === 'string' ? [null, received] : [localDocument(claim, received), null]
  const result = await tx.execute(
    sql`SELECT data.publish_period(${localPeriod(s, claim)},${text}::jsonb,${issue}) AS ok`,
  )
  return result.rows[0]?.ok === true
}
function localDocument({ through, terms: asked }: LocalClaim, { from, to, terms }: TermDays) {
  let size = 0
  const kept = terms.filter(({ term, days }) => {
    // PostgreSQL writes a space after every comma.
    const text = JSON.stringify([term, days])
    size += Buffer.byteLength(text) + text.split(',').length
    return size <= mostBytes
  })
  const values = Object.fromEntries(kept.map(({ term, days }) => [term, days]))
  const current = { period: { from, to: through } }
  return JSON.stringify({ kind: 'search', current, from, to, asked, terms: values })
}

export async function recordedVitals(tx: Tx, s: Scope, query: RecordedVitalsQuery) {
  const { id, fetchedAt } = query
  const result = await tx.execute(
    sql`SELECT data.recorded_vitals(${s.site},${id},${fetchedAt}) AS pages`,
  )
  const pages = result.rows[0]?.pages
  return pages == null ? null : RecordedVitals.parse({ workspaceId: s.site, id, fetchedAt, pages })
}

const PageLease = Claimed.extend({
  provider: z.enum(['tracking', 'umami']),
  measuredThrough: z.int().positive(),
})
export async function claimVitals(tx: Tx, s: Scope, input: VitalPageQuery) {
  const { id, fetchedAt, page } = input
  const result = await tx.execute(
    sql`SELECT data.claim_vital_page(${s.site},${id},${fetchedAt},${page}) AS claim`,
  )
  return PageLease.or(VitalPageResult).nullable().parse(result.rows[0]?.claim)
}
export async function publishVitals(
  tx: Tx,
  s: Scope,
  input: VitalPageQuery,
  lease: string,
  value: VitalPageResult,
) {
  const { id, fetchedAt, page } = input
  const result = await tx.execute(
    sql`SELECT data.publish_vital_page(${s.site},${id},${fetchedAt},${page},${lease},${JSON.stringify(value)}::jsonb) AS ok`,
  )
  return result.rows[0]?.ok === true
}
export async function publish(
  tx: Tx,
  s: Scope,
  input: Disconnect,
  lease: string,
  update: { report: ReportData } | { issue: SourceFailure },
) {
  const result = await tx.execute(
    sql`SELECT data.publish_measurement(${s.site},${input.feature},${input.id},${lease},${'report' in update ? JSON.stringify(update.report) : null}::jsonb,${'issue' in update ? update.issue : null}) AS ok`,
  )
  return result.rows[0]?.ok === true
}
export async function detach(tx: Tx, s: Scope, input: Disconnect) {
  const result = await tx.execute(
    sql`SELECT data.detach_source(${s.site},${input.feature},${input.id}) AS ok`,
  )
  return result.rows[0]?.ok === true
}
export async function accepts(tx: Tx, id: string, host: string) {
  const result = await tx.execute(sql`SELECT data.accepts_visit(${id},${host}) AS ok`)
  return result.rows[0]?.ok === true
}
export async function collect(tx: Tx, id: string, host: string, path: string, events: Interaction[]) {
  const result = await tx.execute(
    sql`SELECT data.collect_visit(${id},${host},${path},${JSON.stringify(events)}::jsonb) AS ok`,
  )
  return result.rows[0]?.ok === true
}
export async function behavior(tx: Tx, s: Scope, input: BehaviorQuery) {
  const result = await tx.execute(
    sql`SELECT data.behavior_stats(${s.site},${input.id},${input.page}) AS events`,
  )
  const value = result.rows[0]?.events
  return value ? Behavior.parse(value) : undefined
}
