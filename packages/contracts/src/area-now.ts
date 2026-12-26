import { z } from 'zod'
import { Cents, Revision, WorkspaceId } from './access.ts'
import {
  areaMaxKeywords,
  AreaDeviceList,
  AreaKeywordList,
  AreaQuote,
  AreaSchedule,
  AreaScheduleId,
} from './area-measurement.ts'
import { DocumentId } from './document-id.ts'
import { AreaRunReport } from './local-business.ts'
import { DecimalAmount } from './order-money.ts'

// Measuring a stored grid from the map it is shown on.

const count = z.int().nonnegative()
const instant = z.int().positive()

export const AskAreaNow = z.strictObject({ document: DocumentId })
export const AreaRunNow = AreaRunReport.extend({
  // Measured right away, outside the schedule.
  once: z.boolean(),
  // Accepted or running. Nothing else of this grid can be measured meanwhile.
  open: z.boolean(),
  keywords: AreaKeywordList,
  devices: AreaDeviceList,
  units: count,
  done: count,
  startsAt: instant.nullable(),
  finishedAt: instant.nullable(),
  // The most it may cost, as confirmed.
  quotedPerRunCents: Cents.nullable(),
  quotedExternalUsd: DecimalAmount.nullable(),
  measurements: z.array(DocumentId).max(areaMaxKeywords * 2),
})
export type AreaRunNow = z.infer<typeof AreaRunNow>
export const AreaNow = z.strictObject({
  workspaceId: WorkspaceId,
  // Absent when no stored grid belongs to the measurement, as after an import.
  grid: AreaSchedule.nullable(),
  run: AreaRunNow.nullable(),
})
export type AreaNow = z.infer<typeof AreaNow>

// Confirms exactly the price that was shown. It is checked again before anything is accepted.
const { priceVersion, maximumCents, totalCents, externalUsd, totalExternalUsd } = AreaQuote.shape
export const MeasureShown = z.strictObject({
  id: AreaScheduleId,
  version: Revision,
  keywords: AreaKeywordList,
  devices: AreaDeviceList,
  offerId: z.uuid().toLowerCase(),
  priceVersion: priceVersion.unwrap(),
  maximumCents: maximumCents.unwrap(),
  totalCents: totalCents.unwrap(),
  externalUsd,
  totalExternalUsd,
  confirmed: z.literal(true),
})
export type MeasureShown = z.infer<typeof MeasureShown>
