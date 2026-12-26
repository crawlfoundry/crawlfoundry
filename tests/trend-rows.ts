import { randomUUID } from 'node:crypto'
import type { Client } from 'pg'
import type { TrendMonth } from '@crawlfoundry/contracts/agent/search-trends'
import { seasonOf } from '../packages/core/src/search-season.ts'

// Four years of monthly searches up to the last month, as a purchase stores them.
export function trendMonths(volume: (month: number, year: number) => number): TrendMonth[] {
  const last = new Date().getUTCFullYear() * 12 + new Date().getUTCMonth() - 1
  return Array.from({ length: 48 }, (_, n) => {
    const index = last - 47 + n
    const [year, month] = [Math.floor(index / 12), (index % 12) + 1]
    return { month: `${year}-${String(month).padStart(2, '0')}`, volume: volume(month, year) }
  })
}
export async function storeTrend(
  admin: Client,
  workspace: string,
  phrase: string,
  volume: (month: number, year: number) => number,
  { id = randomUUID(), at = Date.now() - 3_600_000, market = 'DE', language = 'de' } = {},
) {
  const months = trendMonths(volume)
  const { average, yearChange, season, strong, index, starts, peak, ends } = seasonOf(months)
  await admin.query(
    `INSERT INTO data.search_trend(id,workspace_id,order_id,phrase,normalized,market,language,measured_at,
       months,average,year_change,season,strong,index,starts,peak,ends)
     VALUES($1,$2,$3,$4,lower($4),$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [
      ...[id, workspace, randomUUID(), phrase, market, language, at, JSON.stringify(months)],
      ...[average, yearChange, season, strong, index, starts, peak, ends],
    ],
  )
  return id
}
