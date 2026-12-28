import { z } from 'zod'
import { Day } from './analytics.ts'
import { DashboardSpan, PeriodSeries, RealTime, TrafficReport, Vitals } from './monitoring.ts'
import { SourceId, TrackingChanges, TrackingOffer, VisitorQuery, VitalPageQuery } from './sources.ts'

const scope = z.strictObject({ source: SourceId, offer: TrackingOffer })
const measuredAt = z.int().positive().max(8_640_000_000_000_000)
export const TrackingQuery = z.discriminatedUnion('mode', [
  // A settings view may check availability without disclosing any website.
  z.strictObject({ mode: z.literal('offer') }),
  z.strictObject({ mode: z.literal('close'), source: SourceId }),
  z.strictObject({
    mode: z.literal('pause'),
    source: SourceId,
    domain: TrackingOffer.shape.domain,
    version: z.int().positive(),
    paused: z.boolean(),
  }),
  scope.extend({ mode: z.literal('start') }),
  scope.extend({ mode: z.literal('check') }),
  scope.extend({ mode: z.literal('report') }),
  scope.extend({ mode: z.literal('live'), offset: VisitorQuery.shape.offset }),
  scope.extend({ mode: z.literal('period'), through: Day, measuredAt, span: DashboardSpan }),
  scope.extend({ mode: z.literal('vitals'), measuredAt, page: VitalPageQuery.shape.page }),
  scope.extend({ mode: z.literal('changes'), after: z.int().nonnegative() }),
])
export type TrackingQuery = z.infer<typeof TrackingQuery>
export const TrackingReply = z.discriminatedUnion('mode', [
  TrackingOffer.omit({ domain: true }).extend({ mode: z.literal('offer') }),
  z.strictObject({ mode: z.literal('close'), closed: z.boolean() }),
  z.strictObject({ mode: z.literal('pause'), applied: z.boolean() }),
  z.strictObject({
    mode: z.literal(['start', 'check']),
    websiteId: SourceId,
    proof: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({ mode: z.literal('report'), data: TrafficReport }),
  z.strictObject({ mode: z.literal('period'), data: PeriodSeries.options[0] }),
  z.strictObject({ mode: z.literal('live'), data: RealTime.nullable() }),
  z.strictObject({ mode: z.literal('vitals'), data: Vitals.nullable() }),
  z.strictObject({ mode: z.literal('changes'), data: TrackingChanges }),
])
export type TrackingReply = z.infer<typeof TrackingReply>
