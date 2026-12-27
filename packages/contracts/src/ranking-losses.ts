import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Phrase } from './keywords.ts'
import { DiagnosisCause, RankingDiagnosis } from './ranking-diagnosis.ts'
import { Baseline, Period, RankingQuery, RankingRow } from './ranking-table.ts'

// The keywords that lost places in a period, with the strongest possible reason of each
// (docs/rankings-read.md). The same comparison as the column "change" and the count of losers.

const count = z.int().min(0).max(10_000_000_000)
export const lossPageSize = 12
export const lossPageLimit = 50

// top10: left the first ten. gone: no longer found. drop: at least ten places.
export const LossKind = z.enum(['top10', 'gone', 'drop'])
export type LossKind = z.infer<typeof LossKind>
export const LossSort = z.enum(['loss', 'phrase', 'volume'])
export type LossSort = z.infer<typeof LossSort>

export const LossQuery = RankingQuery.extend({
  baseline: Baseline.default('previous'),
  kind: LossKind.optional(),
  sort: LossSort.default('loss'),
  desc: z.boolean().default(true),
  page: z.int().min(1).max(10000).default(1),
  pageSize: z.int().min(1).max(lossPageLimit).default(lossPageSize),
})
export type LossQuery = z.infer<typeof LossQuery>

export const RankingLoss = RankingRow.pick({
  id: true,
  phrase: true,
  device: true,
  location: true,
  market: true,
  language: true,
  position: true,
  depth: true,
  baseline: true,
  volume: true,
  volumeSource: true,
  sparkline: true,
  version: true,
}).extend({
  // Lost places. A keyword that is gone counts to the first place nobody looked at.
  loss: z.int().min(1).max(100),
  // Other keywords of the selection read the same, so the words alone do not name it.
  twin: z.boolean(),
  // The strongest entry of its diagnosis. Null: the stored data shows none.
  cause: DiagnosisCause.nullable(),
})
export type RankingLoss = z.infer<typeof RankingLoss>
export const RankingLosses = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  baseline: Baseline,
  page: z.int().min(1),
  pageSize: z.int().min(1).max(lossPageLimit),
  total: count,
  // Losses of each kind under the other filters.
  kinds: z.strictObject({ all: count, top10: count, gone: count, drop: count }),
  // Keywords measured on both sides. Without one nothing can be compared.
  compared: count,
  // Losses a second measurement still has to confirm. They are not listed.
  unconfirmed: count,
  items: z.array(RankingLoss).max(lossPageLimit),
})
export type RankingLosses = z.infer<typeof RankingLosses>

// One of them by its words. The place tells several with the same words apart.
export const LossPlace = RankingRow.pick({ market: true, language: true, location: true })
export type LossPlace = z.infer<typeof LossPlace>
export const LossDetailQuery = RankingQuery.extend({
  baseline: Baseline.default('previous'),
  phrase: Phrase,
  place: LossPlace.optional(),
})
export type LossDetailQuery = z.infer<typeof LossDetailQuery>
// Opens the pages that rank ahead next to the own one, free of charge (serp-benchmarks.ts).
// url: the own page, needed while it does not rank. id null: no stored result page.
export const CompareAhead = z.strictObject({ url: z.url().max(2048).optional() })
export type CompareAhead = z.infer<typeof CompareAhead>
export const AheadStarted = z.strictObject({ id: z.uuid().nullable() })
export type AheadStarted = z.infer<typeof AheadStarted>
export const LossDetail = z.strictObject({
  workspaceId: WorkspaceId,
  row: RankingRow,
  twin: z.boolean(),
  diagnosis: RankingDiagnosis,
})
export type LossDetail = z.infer<typeof LossDetail>
