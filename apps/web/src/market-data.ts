import {
  DomainSnapshot,
  MarketLinks,
  sameMarket,
  sameSnapshotScope,
  type DocumentInfo,
  type SnapshotInfo,
} from '@crawlfoundry/contracts/documents'
import { DomainKeyword, MarketLink } from '@crawlfoundry/contracts/documents'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { normalize, type Market } from '@crawlfoundry/contracts/keywords'
import { records, RowError, numberOrNull } from './delimited.ts'

export type MarketBody = DomainSnapshot | MarketLinks
export type MarketKind = MarketBody['kind']
export type MarketTarget = { kind: MarketKind; domain: string; market: Market }
export const marketColumns = {
  domainSnapshot: [
    'keyword',
    'position',
    'url',
    'absolute',
    'volume',
    'difficulty',
    'branded',
    'paid_position',
    'paid_url',
    'traffic',
    'ai',
    'snippet',
    'local',
  ],
  marketLinks: [
    'from',
    'to',
    'anchor',
    'follow',
    'first',
    'lost',
    'platform',
    'status',
    'authority_name',
    'authority_value',
    'authority_max',
  ],
}
export const marketLimit = 1900000
export function globalLinks(info: SnapshotInfo) {
  return info.delivery === 'purchase' && info.globalLinks === true && info.depth === undefined
}
export function inScope(info: SnapshotInfo, target: MarketTarget, from: string, to: string) {
  return (
    marketDomain(info.domain) === marketDomain(target.domain) &&
    (sameMarket(info.market, target.market) || (target.kind === 'marketLinks' && globalLinks(info))) &&
    info.date >= from &&
    info.date <= to
  )
}
export function earlier(items: DocumentInfo[], body: MarketBody) {
  if (body.partial) return
  return items.find(
    ({ snapshot: s }) => s && s.date < body.date && !s.partial && sameSnapshotScope(s, body),
  )
}
function flag(text: string | undefined) {
  if (!text) return
  if (text === 'true' || text === '1') return true
  if (text === 'false' || text === '0') return false
  return text
}
function placement(position?: string, url?: string, absolute?: string) {
  if (position === '-' && !url && !absolute) return []
  if (!position && !url && !absolute) return
  return [{ position: numberOrNull(position), url, absolute: numberOrNull(absolute) ?? undefined }]
}
function keyword(row: Record<string, string>) {
  const stats =
    row.volume || row.difficulty
      ? {
          volume: numberOrNull(row.volume),
          difficulty: numberOrNull(row.difficulty),
          competition: null,
          intent: null,
          cpc: null,
          trend: [],
        }
      : undefined
  return DomainKeyword.safeParse({
    phrase: row.keyword,
    organic: placement(row.position, row.url, row.absolute),
    paid: placement(row.paid_position, row.paid_url),
    stats,
    branded: flag(row.branded),
    traffic: row.traffic ? (decimal(row.traffic) ?? Number.NaN) : undefined,
    features:
      row.ai || row.snippet || row.local
        ? { ai: row.ai || undefined, snippet: row.snippet || undefined, local: row.local || undefined }
        : undefined,
  })
}
function decimal(value?: string) {
  return value && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : undefined
}
function link(row: Record<string, string>) {
  return MarketLink.safeParse({
    from: row.from,
    to: row.to,
    anchor: row.anchor || null,
    follow: flag(row.follow) ?? null,
    first: row.first || null,
    lost: row.lost || null,
    platform: row.platform || undefined,
    authority:
      row.authority_name || row.authority_value || row.authority_max
        ? {
            name: row.authority_name,
            value: decimal(row.authority_value),
            max: decimal(row.authority_max),
          }
        : undefined,
    status: numberOrNull(row.status) ?? undefined,
  })
}
export function parseMarket(
  text: string,
  target: MarketTarget,
  meta: Pick<SnapshotInfo, 'date' | 'partial' | 'origin' | 'source' | 'depth'>,
) {
  const { kind } = target
  if (new TextEncoder().encode(text).length > marketLimit) throw new RowError(1)
  const input = text.trimStart()
  let raw: unknown
  if (input.startsWith('{')) raw = JSON.parse(input)
  else {
    const values = records(
      input,
      marketColumns[kind],
      kind === 'marketLinks' ? ['from', 'to'] : ['keyword'],
      2000,
    )
    const { depth, ...details } = meta
    const data = { ...target, ...details }
    const names = new Set<string>()
    if (kind === 'domainSnapshot') {
      const rows = values.map((row, i) => {
        const parsed = keyword(row)
        if (!parsed.success) throw new RowError(i + 2)
        const key = normalize(parsed.data.phrase)
        if (
          names.has(key) ||
          [...(parsed.data.organic ?? []), ...(parsed.data.paid ?? [])].some(
            (r) => r.position > (depth ?? 0),
          )
        )
          throw new RowError(i + 2)
        names.add(key)
        return parsed.data
      })
      raw = { ...data, depth, rows }
    } else {
      const links = values.map((row, i) => {
        const parsed = link(row)
        if (!parsed.success) throw new RowError(i + 2)
        const { to, first, lost } = parsed.data
        const host = new URL(to).hostname
        if (
          (host !== target.domain && !host.endsWith('.' + target.domain)) ||
          (first && first > meta.date) ||
          (lost && lost > meta.date)
        )
          throw new RowError(i + 2)
        return parsed.data
      })
      raw = { ...data, links }
    }
  }
  const parsed = (kind === 'domainSnapshot' ? DomainSnapshot : MarketLinks).safeParse(raw)
  if (!parsed.success) throw new RowError(1)
  const data = parsed.data
  if (
    data.globalLinks ||
    marketDomain(data.domain) !== marketDomain(target.domain) ||
    !sameMarket(data.market, target.market)
  )
    return null
  return data
}
