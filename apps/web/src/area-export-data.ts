import type { AreaMeasurement } from '@crawlfoundry/contracts/documents'
import type { AreaStats } from './area-data.ts'

export const areaCsvHeader = [
  'location',
  'phrase',
  'domain',
  'engine',
  'market',
  'language',
  'device',
  'observed_at',
  'depth',
  'point',
  'lat',
  'lon',
  'distance_m',
  'checked',
  'position',
  'url',
] as const

export function areaCsvFileName(body: AreaMeasurement, domain: string) {
  const slug = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}.-]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'area'
  return `local-tracking-${slug(body.market.location)}-${slug(body.phrase)}-${slug(domain)}`
}

// One row per point in the selected band. A missing measurement stays empty and never counts as a loss.
export function areaCsvRows(
  body: AreaMeasurement,
  stats: AreaStats,
  domain: string,
  notFound: (depth: number) => string,
): (string | number | null)[][] {
  const observedAt = new Date(body.observedAt).toISOString()
  const rows: (string | number | null)[][] = [[...areaCsvHeader]]
  for (const point of stats.points) {
    const position =
      point.checked === 0 ? null : point.rank === null ? notFound(point.checked) : point.rank
    rows.push([
      body.market.location,
      body.phrase,
      domain,
      body.market.engine,
      body.market.market,
      body.market.language,
      body.market.device,
      observedAt,
      body.depth,
      point.index + 1,
      point.lat,
      point.lon,
      Math.round(point.metres),
      point.checked,
      position,
      point.url,
    ])
  }
  return rows
}
