import { sameMarket } from '@crawlfoundry/contracts/documents'
import type { Position } from '@crawlfoundry/contracts/keywords'
import type { CampaignMatrix, RankCampaign, RankHistory } from '@crawlfoundry/contracts/rank-campaigns'
import { rankChange } from './keyword-library-data.ts'

export const campaignHeader = [
  'keyword',
  'scheduled_at',
  'checked_at',
  'position',
  'url',
  'change',
  'depth',
  'engine',
  'market',
  'language',
  'device',
  'location',
]
type Run = RankHistory['runs'][number]
type Item = CampaignMatrix['items'][number]

// The history lists the newest run first. The period includes a run scheduled exactly at its start.
export function periodRuns(runs: Run[], start: number) {
  return runs.filter((run) => run.scheduledAt >= start)
}

// A matrix page must belong to this workspace, campaign, window, keyword set, market and depth.
export function validMatrix(
  { id, keywords, market, depth }: Pick<RankCampaign, 'id' | 'keywords' | 'market' | 'depth'>,
  phrases: RankHistory['phrases'],
  ids: readonly string[],
  workspaceId: string,
  data: CampaignMatrix,
) {
  const rows = new Set(data.items.map((item) => item.row.id))
  return (
    data.workspaceId === workspaceId &&
    data.id === id &&
    data.orders.length === ids.length &&
    data.orders.every((key, i) => ids[i] === key) &&
    rows.size === data.items.length &&
    rows.size === phrases.filter(Boolean).length &&
    data.items.every(
      ({ row, points }) =>
        sameMarket(market, row) &&
        phrases[keywords.indexOf(row.id)] === row.phrase &&
        points.every((point) => !point || (point.depth === depth && point.source === 'provider')),
    )
  )
}

// One line per keyword and scheduled run, oldest run first. A run without a reading stays empty
// and never counts as a loss. Only a reading within the checked depth can state "not found".
export function campaignRows(
  { keywords, market, depth }: Pick<RankCampaign, 'keywords' | 'market' | 'depth'>,
  runs: Pick<Run, 'scheduledAt'>[],
  points: Map<string, (Position | null)[]>,
  items: Item[],
  notFound: (depth: number) => string,
) {
  const rows = new Map(items.map((item) => [item.row.id, item.row]))
  const lines: (string | number | null)[][] = [campaignHeader]
  for (const key of keywords) {
    const row = rows.get(key)
    const series = points.get(key)
    if (!row || !series) continue
    runs.forEach(({ scheduledAt }, i) => {
      const point = series[i] ?? null
      const previous = series[i - 1] ?? null
      lines.push([
        row.phrase,
        new Date(scheduledAt).toISOString(),
        point ? new Date(point.observedAt).toISOString() : null,
        point ? (point.organic ?? notFound(point.depth)) : null,
        point?.url ?? null,
        point && previous ? rankChange({ position: point, previous }) : null,
        depth,
        market.engine,
        market.market,
        market.language,
        market.device,
        market.location,
      ])
    })
  }
  return lines
}
