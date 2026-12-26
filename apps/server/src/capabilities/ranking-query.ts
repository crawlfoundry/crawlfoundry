import { instant } from '@crawlfoundry/contracts/agent/common'
import type { RankColumns, RankFilter } from '@crawlfoundry/contracts/agent/rankings'
import { ExportQuery, rankingPageLimit, RankingQuery } from '@crawlfoundry/contracts/rankings'
import { addresses, findKeyword } from '@crawlfoundry/core'
import { programInput } from '../transport.ts'
import { omit } from './measuring.ts'
import { pages } from './paging.ts'
import type { Call } from './registry.ts'

export const link = addresses.sitePaths.rankings
export const time = (at: number | null | undefined) => (at ? instant(at) : null)
export const newest = (times: (number | null)[]) => Math.max(0, ...times.map((at) => at ?? 0)) || null

// One keyword, by its ID or its phrase.
export const named = ({ db, actor, site }: Call, reference: string) =>
  findKeyword(db, actor, site.id, reference)

type Spoken = {
  filter?: RankFilter | undefined
  measured?: RankColumns | undefined
  baseline?: 'previous' | 'start' | undefined
}
type Period = RankingQuery['period']
// The same choice as in the app: a week shows what the last measurement changed, longer periods
// what changed since they began.
export const against = ({ from, to }: Period, baseline: Spoken['baseline']) =>
  baseline ?? (Date.parse(to) - Date.parse(from) < 7 * 86_400_000 ? 'previous' : 'start')
// As in the app the watched keywords count. A position bought once for another one is research.
export const ids = ({ keywordIds, ...filter }: RankFilter = {}) => ({
  ...(keywordIds ? { ids: keywordIds } : { tracked: true }),
  ...filter,
})
// The words of the tools as the query of the table in the app.
export const query = (period: Period, filter: RankFilter | undefined) =>
  programInput(RankingQuery, { period, filter: ids(filter) })
const bounds = (min?: number, max?: number) =>
  min === undefined && max === undefined
    ? undefined
    : { ...(min !== undefined && { min }), ...(max !== undefined && { max }) }
export function tableQuery(period: Period, { filter, measured = {}, baseline }: Spoken) {
  const { state, positionMin, positionMax, volumeMin, volumeMax, changeMin, changeMax, ...same } =
    measured
  const asked = {
    ...same,
    period,
    filter: ids(filter),
    baseline: against(period, baseline),
    measurement: state,
    position: bounds(positionMin, positionMax),
    volume: bounds(volumeMin, volumeMax),
    change: bounds(changeMin, changeMax),
  }
  return omit(programInput(ExportQuery, asked), 'sort', 'desc')
}
// The lists of the service come in pages of 10, 25, 50 or 100 rows.
type Size = 10 | 25 | 50 | 100
const sizes: number[] = [10, 25, 50, 100]
export function inPages<T>(
  page: Call['page'],
  load: (page: number, pageSize: Size) => Promise<{ items: T[]; total: number }>,
) {
  const least = sizes.includes(page.limit) ? page.limit : rankingPageLimit
  return pages(page, rankingPageLimit, (number, size) => load(number, size as Size), least, 10_000)
}
