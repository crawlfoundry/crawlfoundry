import { z } from 'zod'
import { Fetched, type FetchFailure, type RedirectCause } from '@crawlfoundry/contracts/fetch'
import type { PageSignals } from './page-relations.ts'
import type { analyze } from './rules.ts'

export type Analysis = ReturnType<typeof analyze>
type Failure = z.infer<typeof FetchFailure>
// One fetch outcome per requested path. Fetching yields facts, the crawl decides
// only from them. An analysis exists for an in-scope 200 page seen for the first
// time, 'oversize' when its markup exceeded the parser budget. `at` (UTC ms), `ms`
// and `tries` describe the final request and feed the per-page request log.
// `resources` are the counts measure returned, kept for a replay.
export type Observation =
  | {
      ok: false
      reason: Failure
      // The robots.txt could not be read, so it proves no rule for this path.
      unreadable?: true
      redirectCause?: RedirectCause | undefined
    }
  | {
      ok: true
      path: string
      status: number
      redirects: number
      analysis?: Analysis | 'oversize' | undefined
      at?: number
      ms?: number
      tries?: number
      resources?: unknown
    }
// `limited`: the sitemaps were cut or partly unreadable. `ignored`: listed
// entries that no request may check, such as foreign or unsafe URLs. `files`:
// declared or child sitemap files that could not be read, with example paths.
export type SitemapFiles = {
  files?: number | undefined
  filePaths?: string[] | undefined
  otherScheme?: number | undefined
  languages?: [path: string, lang: string, target: string][] | undefined
  languageCut?: boolean | undefined
}
export type SitemapResult =
  | ({
      paths: ReadonlySet<string>
      limited: boolean
      ignored?: number | undefined
      // The last change per path. Only the watch of the Google index uses it, a journal does not.
      dates?: ReadonlyMap<string, number> | undefined
    } & SitemapFiles)
  | { denied: true }
export type StoredSitemap =
  ({ paths: string[]; limited: boolean; ignored?: number | undefined } & SitemapFiles) | { denied: true }
export const storedSitemap = (extra: SitemapResult): StoredSitemap =>
  'denied' in extra
    ? extra
    : {
        paths: [...extra.paths],
        limited: extra.limited,
        ignored: extra.ignored,
        ...(extra.otherScheme && { otherScheme: extra.otherScheme }),
        ...(extra.languages && { languages: extra.languages }),
        ...(extra.languageCut && { languageCut: true }),
        ...(extra.files ? { files: extra.files, filePaths: extra.filePaths?.slice(0, 4) } : {}),
      }
// Absolute counts at a durable position, before switching modes on fallback.
const ThrottleState = z.strictObject({
  paused: z.int().min(0).max(86_400_000),
  throttled: z.int().min(0).max(1_000_000),
  phasePaused: z.int().min(0).max(86_400_000),
})
export type ThrottleState = z.infer<typeof ThrottleState>
// The queue counts feed the progress display. Older entries lack throttle data.
export type JournalEntry = { v: number; throttle?: ThrottleState } & (
  | { path: string; observation: unknown; checked: number; planned: number }
  | { sitemap: StoredSitemap; fallback?: true }
)
export type Journal = {
  // Entries of an earlier attempt of the same effect, in fetch order. Checked on use.
  replay: readonly unknown[]
  // When present, replay is only the first batch. An empty batch ends replay.
  read?: (seq: number) => Promise<readonly unknown[]>
  // Persists one entry at its position. Idempotent per position.
  record: (seq: number, entry: JournalEntry) => Promise<boolean>
}
export const journalAbove = 25
export function checkpointDue(pages: number, saved: number, limit: number) {
  if (pages <= saved) return false
  if (limit > journalAbove) return pages === 1
  return pages === 1 || pages % 5 === 0 || pages >= limit
}

const encodeSignals = (signals: PageSignals) => ({
  ...signals,
  alternates: signals.alternates
    ? [...signals.alternates].map(([key, codes]) => [key, [...codes].join(' ')])
    : null,
})
export function encode(observation: Observation): unknown {
  if (!observation.ok || !observation.analysis || observation.analysis === 'oversize') return observation
  const { analysis } = observation
  return { ...observation, analysis: { ...analysis, signals: encodeSignals(analysis.signals) } }
}
// Entries come from the bound worker's own table. Shape checks keep a damaged
// row from entering the run. CrawlData.parse validates the final report again.
export function decode(value: unknown): Observation | undefined {
  if (!value || typeof value !== 'object' || !('ok' in value)) return undefined
  if (value.ok === false) {
    const refusal = Fetched.options[1].safeParse(value)
    if (!refusal.success || refusal.data.reason === 'throttled') return undefined
    const { reason, unreadable, redirectCause } = refusal.data
    return { ok: false, reason, ...(unreadable && { unreadable }), redirectCause }
  }
  if (
    value.ok !== true ||
    !('path' in value) ||
    typeof value.path !== 'string' ||
    !('status' in value) ||
    !Number.isInteger(value.status) ||
    !('redirects' in value) ||
    !Number.isInteger(value.redirects)
  )
    return undefined
  const entry = value as Observation & { ok: true }
  const analysis: unknown = 'analysis' in value ? value.analysis : undefined
  if (analysis === undefined || analysis === 'oversize') return entry
  if (
    !analysis ||
    typeof analysis !== 'object' ||
    !('links' in analysis && Array.isArray(analysis.links)) ||
    !('issues' in analysis && Array.isArray(analysis.issues)) ||
    !('facts' in analysis && typeof analysis.facts === 'object') ||
    !('signals' in analysis && typeof analysis.signals === 'object' && analysis.signals)
  )
    return undefined
  const signals = analysis.signals
  const alternates: unknown = 'alternates' in signals ? signals.alternates : null
  if (
    alternates !== null &&
    (!Array.isArray(alternates) ||
      alternates.some(
        (entry: unknown) =>
          !Array.isArray(entry) || typeof entry[0] !== 'string' || typeof entry[1] !== 'string',
      ))
  )
    return undefined
  return {
    ...entry,
    analysis: {
      ...(analysis as Analysis),
      signals: {
        ...(signals as PageSignals),
        alternates: alternates
          ? new Map(
              (alternates as [string, string][]).map(
                ([key, codes]) => [key, new Set(codes.split(' '))] as const,
              ),
            )
          : null,
      },
    },
  }
}

// A stored entry with an unknown shape ends the replay like a rule change.
export function journalEntry(value: unknown): JournalEntry | undefined {
  if (!value || typeof value !== 'object' || !('v' in value) || typeof value.v !== 'number')
    return undefined
  if ('throttle' in value && !ThrottleState.safeParse(value.throttle).success) return undefined
  if ('sitemap' in value)
    return value.sitemap && typeof value.sitemap === 'object' ? (value as JournalEntry) : undefined
  return 'path' in value &&
    typeof value.path === 'string' &&
    'checked' in value &&
    Number.isInteger(value.checked) &&
    'planned' in value &&
    Number.isInteger(value.planned) &&
    'observation' in value
    ? (value as JournalEntry)
    : undefined
}
