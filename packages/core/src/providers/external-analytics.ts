import { aiService } from '@crawlfoundry/contracts/ai-services'
import { Day, type Window } from '@crawlfoundry/contracts/analytics'
import { PagePath } from '@crawlfoundry/contracts/fetch'
import type { AnalyticsValues, Rankings } from '@crawlfoundry/contracts/monitoring'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { sameWebsite } from '@crawlfoundry/contracts/sources'
import { ProviderError } from '../sources.ts'
import { filledDays, missing } from './periods.ts'

type Group = keyof Rankings
export type Breakdown = Map<string, number>

export function periodDays(period: Window, rows: [string, AnalyticsValues][], empty = missing) {
  const values = new Map(rows)
  if (
    values.size !== rows.length ||
    rows.some(([key]) => key < period.from || key > period.to || !Day.safeParse(key).success)
  )
    throw new ProviderError('invalid')
  return filledDays(period, (day) => values.get(day) ?? empty)
}

// Only store public paths, never query strings, titles, visitor IDs or tracking tags.
function cleanPath(raw: string, domain: string, token: string) {
  if (!/^(?:\/|https?:\/\/)/i.test(raw) || /[\\\p{Cc}]/u.test(raw)) return
  const url = URL.parse(raw, 'https://' + domain)
  if (
    !url ||
    !/^https?:$/.test(url.protocol) ||
    url.username ||
    url.password ||
    !sameWebsite(url.hostname, domain)
  )
    return
  const path = PagePath.max(500).safeParse(url.pathname).data
  if (!path) return
  const decoded = decodeURIComponent(path)
  if (decoded.includes(token) || /\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(decoded)) return
  return path
}

export function label(group: Group, value: unknown, domain: string, token: string): string | undefined {
  if (typeof value !== 'string' || value.includes(token)) return
  const raw = value.trim()
  if (group === 'page' || group === 'entry' || group === 'exit') return cleanPath(raw, domain, token)
  if (group === 'country') return /^[a-z]{2,3}$/i.test(raw) ? raw.toUpperCase() : undefined
  if (group === 'language') {
    const code = /\(([a-z]{2,3}(?:-[a-z]{2})?)\)$/i.exec(raw)?.[1] ?? raw
    return /^[a-z]{2,3}(?:-[a-z]{2})?$/i.test(code) ? code.toLowerCase() : undefined
  }
  if (group === 'referrer') {
    if (/^direct(?: \/ none)?$/i.test(raw)) return 'Direct'
    const url = URL.parse(raw.includes('://') ? raw : 'https://' + raw)
    if (url && /^https?:$/.test(url.protocol) && !url.username && !url.password) {
      const host = WebsiteDomain.safeParse(url.hostname).data
      if (host) return host
    }
    // A source can be an arbitrary campaign parameter. Only keep known service names.
    if (
      !aiService(raw) &&
      !/^(google|bing|duckduckgo|yahoo|ecosia|baidu|yandex|facebook|instagram|linkedin|pinterest|twitter|reddit|youtube|tiktok|brave|github|newsletter|email|x)$/i.test(
        raw,
      )
    )
      return
  }
  return /^[\p{L}][\p{L}\p{N}.+&() _-]{0,79}$/u.test(raw) && !/\d{8}|[a-z0-9]{32}/i.test(raw)
    ? raw
    : undefined
}

export function breakdown(
  key: Group,
  rows: [unknown, number | null][],
  domain: string,
  token: string,
  additive: boolean,
) {
  const output: Breakdown = new Map()
  const ambiguous = new Set<string>()
  for (const [raw, value] of rows) {
    if (value === null) continue
    const name = label(key, raw, domain, token)
    if (!name || ambiguous.has(name)) continue
    const previous = output.get(name)
    // Visitors and visits can overlap when stripping URL parameters merges rows.
    if (previous !== undefined && !additive) {
      output.delete(name)
      ambiguous.add(name)
    } else output.set(name, (previous ?? 0) + value)
  }
  return output
}
