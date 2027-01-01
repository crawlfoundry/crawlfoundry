import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { PagePath } from './fetch.ts'
import { WebsiteDomain } from './settings.ts'
import { shortText } from './documents.ts'
import { SearchRowFailure, Day, RowComparison, Window, SearchValue } from './analytics.ts'
import {
  AnalyticsProvider,
  AnalyticsValues,
  RealTime,
  ReportData,
  VitalMetric,
  Vitals,
  DashboardSpan,
  PeriodBinding,
  SavedPeriod,
  PeriodSeries,
} from './monitoring.ts'

export const SourceFeature = z.enum(['monitoring', 'googleSearch'])
export type SourceFeature = z.infer<typeof SourceFeature>
export const Provider = AnalyticsProvider.or(z.literal('gsc'))
export type Provider = z.infer<typeof Provider>
export { sourceFailureFamily } from './analytics.ts'
export const SourceFailure = SearchRowFailure
export type SourceFailure = z.infer<typeof SourceFailure>
export const SourceId = z.uuid().toLowerCase()
const target = shortText(500)
const address = z
  .url()
  .max(512)
  .refine((raw) => {
    const u = URL.parse(raw)
    return (
      u?.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.port &&
      !u.search &&
      !u.hash &&
      WebsiteDomain.safeParse(u.hostname).success &&
      /^\/[\w./-]*$/.test(u.pathname) &&
      !u.pathname.includes('//')
    )
  })
const token = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[!-~]+$/)
const account = z.uuid()
export const Login = z.discriminatedUnion('provider', [
  z.strictObject({
    provider: z.literal('umami'),
    auth: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('linked') }),
      z.strictObject({ kind: z.literal('cloud'), token }),
      z.strictObject({
        kind: z.literal('server'),
        address,
        username: shortText(250),
        password: z.string().min(1).max(1024),
      }),
    ]),
  }),
  z.strictObject({ provider: z.literal('matomo'), address, token }),
  z.strictObject({ provider: z.literal('plausible'), address: address.optional(), token }),
  z.strictObject({
    provider: z.literal('cloudflare'),
    token,
    account: z
      .string()
      .regex(/^[0-9a-f]{32}$/i)
      .optional(),
  }),
  z.strictObject({ provider: z.literal('ga4'), account }),
  z.strictObject({ provider: z.literal('gsc'), account }),
])
export type Login = z.infer<typeof Login>
export function sameWebsite(website: string | null, domain: string) {
  return website === domain
}
export const Destination = z.strictObject({ id: target, name: target, domain: WebsiteDomain.nullable() })
export type Destination = z.infer<typeof Destination>
export const Candidates = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), items: z.array(Destination).max(1000) }),
  z.strictObject({ ok: z.literal(false), issue: SourceFailure }),
])
export type Candidates = z.infer<typeof Candidates>
// The confirmation pins where the measurement is stored. The local installation
// chooses its authenticated link, never a caller-provided destination or website ID.
export const TrackingOffer = z.strictObject({
  domain: WebsiteDomain,
  origin: z
    .url({ protocol: /^https$/ })
    .max(300)
    .refine((value) => {
      const url = URL.parse(value)
      return url?.origin === value && !url.port && WebsiteDomain.safeParse(url.hostname).success
    }),
  location: shortText(80).min(2),
})
export type TrackingOffer = z.infer<typeof TrackingOffer>
export const Attach = z.strictObject({
  request: z.uuid(),
  input: z.union([
    z.strictObject({ provider: z.literal('tracking'), connect: TrackingOffer.optional() }),
    z.strictObject({ provider: z.literal('tracking'), restore: SourceId }),
    // Replacing the access keeps the numbers of the source.
    z.strictObject({ login: Login, target, replace: SourceId.optional() }),
  ]),
})
export type Attach = z.infer<typeof Attach>
export const Disconnect = z.strictObject({ feature: SourceFeature, id: SourceId })
export type Disconnect = z.infer<typeof Disconnect>
export const Refresh = Disconnect.extend({ automatic: z.boolean() })
export type Refresh = z.infer<typeof Refresh>
const ms = z.int().positive()
export const UpdateRequest = z.strictObject({
  feature: SourceFeature,
  key: PeriodBinding,
  fetchedAt: ms,
})
export type UpdateRequest = z.infer<typeof UpdateRequest>
export const UpdateReceipt = UpdateRequest.extend({
  workspaceId: WorkspaceId,
  state: z.enum(['updated', 'deferred', 'failed']),
  issue: SourceFailure.nullable(),
}).refine((row) => (row.state === 'failed') === (row.issue !== null))
export type UpdateReceipt = z.infer<typeof UpdateReceipt>
export const DailyChange = z.discriminatedUnion('action', [
  Disconnect.extend({ action: z.literal('status') }),
  Disconnect.extend({ action: z.enum(['enable', 'pause']), version: z.uuid().nullable() }),
])
export type DailyChange = z.infer<typeof DailyChange>
export const DailyState = Disconnect.extend({
  workspaceId: WorkspaceId,
  version: z.uuid().nullable(),
  utcMinute: z.int().min(0).max(1439),
  mode: z.enum(['off', 'on', 'blocked']),
  nextAt: ms.nullable(),
  startedAt: ms.nullable(),
  scheduledAt: ms.nullable(),
  finishedAt: ms.nullable(),
  interrupted: z.boolean(),
  failure: SourceFailure.nullable(),
}).refine(
  (row) =>
    (row.nextAt !== null) === (row.mode === 'on') &&
    (!row.failure || row.finishedAt !== null) &&
    (row.mode === 'off' || row.version !== null) &&
    (row.startedAt === null) === (row.scheduledAt === null),
)
export type DailyState = z.infer<typeof DailyState>
export const Connection = z
  .strictObject({
    id: SourceId,
    provider: Provider,
    target,
    label: target,
    restored: z.boolean(),
    createdAt: ms,
    attemptedAt: ms.nullable(),
    fetchedAt: ms.nullable(),
    receivedAt: ms.nullable(),
    loading: z.boolean(),
    failure: SourceFailure.nullable(),
    snapshot: ReportData.nullable(),
  })
  .refine(
    (value) =>
      !value.snapshot ||
      (value.provider === 'gsc' ? value.snapshot.kind === 'search' : value.snapshot.kind === 'traffic'),
  )
export type Connection = z.infer<typeof Connection>
export const SourceState = z
  .strictObject({
    workspaceId: WorkspaceId,
    feature: SourceFeature,
    canManage: z.boolean(),
    canRefresh: z.boolean().optional(),
    providers: z.array(Provider).max(7),
    linkedSite: z.uuid().optional(),
    linkedOnly: z.literal(true).optional(),
    connect: TrackingOffer.optional(),
    source: Connection.nullable(),
    install: z
      .strictObject({
        url: z.url(),
        proof: z.string().regex(/^[a-f0-9]{64}$/),
        local: z.boolean(),
        websiteId: SourceId.optional(),
      })
      .nullable(),
  })
  .refine(
    (state) => !state.source || (state.source.provider === 'gsc') === (state.feature === 'googleSearch'),
  )
export type SourceState = z.infer<typeof SourceState>
export const ConnectResult = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), state: SourceState }),
  z.strictObject({ ok: z.literal(false), issue: SourceFailure }),
])
export type ConnectResult = z.infer<typeof ConnectResult>
export const PeriodSelection = z.strictObject({
  group: z.enum(['query', 'page', 'queryPage']),
  index: z.int().min(0).max(4999),
  snapshotAt: ms,
  saved: SavedPeriod.optional(),
})
export type PeriodSelection = z.infer<typeof PeriodSelection>
export const PeriodRequest = z
  .strictObject({
    feature: SourceFeature,
    key: PeriodBinding,
    span: DashboardSpan,
    refresh: z.boolean(),
    selection: PeriodSelection.optional(),
    compare: RowComparison.optional(),
  })
  .refine((v) => !v.selection || v.compare !== 'year', { path: ['compare'] })
  .refine(
    (row) =>
      !row.selection ||
      (row.feature === 'googleSearch' &&
        (!row.selection.saved || row.selection.saved.span === row.span)),
  )
export type PeriodRequest = z.infer<typeof PeriodRequest>
const ComparisonResult = z.union([
  z.strictObject({ reason: z.literal('no_comparison'), availableFrom: Day.nullable() }),
  z.strictObject({
    period: Window,
    values: z.union([AnalyticsValues, SearchValue.safeExtend({ ctr: z.number().nullable() })]),
  }),
])
export const PeriodResult = z
  .strictObject({
    workspaceId: WorkspaceId,
    feature: SourceFeature,
    key: PeriodBinding,
    span: DashboardSpan,
    selection: PeriodSelection.nullable(),
    comparison: ComparisonResult.optional(),
    fetchedAt: ms.nullable(),
    stale: z.boolean(),
    issue: SourceFailure.nullable(),
    series: PeriodSeries.nullable(),
  })
  .refine(
    (row) =>
      (row.fetchedAt === null) === (row.series === null) &&
      (!row.series || (row.series.kind === 'search') === (row.feature === 'googleSearch')),
  )
export type PeriodResult = z.infer<typeof PeriodResult>

export const VisitorQuery = z.strictObject({
  id: SourceId,
  fetchedAt: ms,
  offset: z.int().min(-840).max(840).multipleOf(15),
})
export type VisitorQuery = z.infer<typeof VisitorQuery>
export const VisitorResult = z.strictObject({
  workspaceId: WorkspaceId,
  id: SourceId,
  fetchedAt: ms,
  checkedAt: ms,
  live: RealTime.nullable(),
})
export type VisitorResult = z.infer<typeof VisitorResult>
export const CheckQuery = Disconnect
export type CheckQuery = z.infer<typeof CheckQuery>
export const CheckResult = z.strictObject({
  auditProof: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  workspaceId: WorkspaceId,
  id: SourceId,
  checkedAt: ms,
  status: z.enum(['script', 'google', 'installed', 'missing', 'duplicate', 'permission', 'unavailable']),
})
export type CheckResult = z.infer<typeof CheckResult>
export const VitalPageQuery = z.strictObject({ id: SourceId, fetchedAt: ms, page: PagePath.max(500) })
export type VitalPageQuery = z.infer<typeof VitalPageQuery>
export const VitalPageResult = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), vitals: Vitals.nullable() }),
  z.strictObject({ ok: z.literal(false), issue: SourceFailure }),
])
export type VitalPageResult = z.infer<typeof VitalPageResult>
export const RecordedVitalsQuery = VitalPageQuery.pick({ id: true, fetchedAt: true })
export type RecordedVitalsQuery = z.infer<typeof RecordedVitalsQuery>
export const RecordedVitals = RecordedVitalsQuery.extend({
  workspaceId: WorkspaceId,
  pages: z
    .array(
      z.strictObject({
        path: VitalPageQuery.shape.page,
        readings: z.record(
          VitalMetric,
          z.strictObject({
            p75: z.number().nonnegative().nullable(),
            count: z.int().nonnegative().nullable(),
          }),
        ),
      }),
    )
    .max(100)
    .refine((rows) => new Set(rows.map((row) => row.path)).size === rows.length),
})
export type RecordedVitals = z.infer<typeof RecordedVitals>
export const BehaviorQuery = z.strictObject({ id: SourceId, page: PagePath.max(500).nullable() })
export type BehaviorQuery = z.infer<typeof BehaviorQuery>
export const Interaction = z.strictObject({
  event: z.enum(['view', '25', '50', '75', '100', 'click', 'rage', 'dead', 'cell']),
  target: z.string().max(500),
  count: z.int().positive(),
})
export type Interaction = z.infer<typeof Interaction>
// A replay carries absolute daily totals. Advance the cursor only in the same
// transaction that has accepted every row from this range.
export const TrackingChanges = z
  .strictObject({
    after: z.int().nonnegative(),
    next: z.int().nonnegative(),
    more: z.boolean(),
    receivedAt: ms.nullable(),
    rows: z.array(Interaction.extend({ day: z.int().nonnegative(), path: PagePath.max(500) })).max(500),
  })
  .refine(({ after, next, rows, more }) => next > after || (after === next && !rows.length && !more))
export type TrackingChanges = z.infer<typeof TrackingChanges>
const Observations = z.int().positive().nullable()
const PageActivity = z.strictObject({
  path: PagePath,
  views: z.int().positive(),
  scroll75: Observations,
  clicks: Observations,
  dead: Observations,
  rage: Observations,
})
export const Behavior = z
  .strictObject({
    pages: z.array(PagePath).max(100),
    events: z.array(Interaction).max(450),
    summaries: z.array(PageActivity).max(100).optional(),
    partial: z.boolean().optional(),
    syncing: z.literal(true).optional(),
    dailyLimit: z.literal(true).optional(),
    period: z.strictObject({ from: z.iso.date(), to: z.iso.date() }).optional(),
  })
  .refine(
    (data) =>
      !data.summaries ||
      (data.summaries.length === data.pages.length &&
        data.summaries.every((row, i) => row.path === data.pages[i])),
  )
export type Behavior = z.infer<typeof Behavior>
