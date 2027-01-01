import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { CourseUnknown } from '@crawlfoundry/contracts/agent/serp-lookups'
import { slotOf, type HistoryInterval } from '@crawlfoundry/contracts/keyword-insights'
import { BulkFilter, KeywordId, normalize, type SerpType } from '@crawlfoundry/contracts/keywords'

import {
  keywordInsights,
  keywordSerps as store,
  serpLookups,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { ownPage } from './keywords.ts'
import { moduleQuery } from './modules.ts'
import { type CourseDay, lookupDays } from './serp-lookups.ts'

// What stored result pages say: who stands there, what changed and which domains lead.
// Nothing here asks a search engine.

const dayLength = 86400000
const dayStart = (day: string) => Date.parse(day + 'T00:00:00Z')
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10)
type Selection = { filter?: BulkFilter | undefined; limit: number; offset: number }

export function serpPages(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { filter = {}, ...query }: Selection & { type?: SerpType | undefined },
) {
  return moduleQuery('keywords', db, actor, site, store.Listed, (tx, s) =>
    store.list(tx, s, { ...query, filter: BulkFilter.parse(filter) }),
  )
}
export function serpRivals(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { filter = {}, ...query }: Selection,
) {
  return moduleQuery('keywords', db, actor, site, store.Rivals, (tx, s) =>
    store.rivals(tx, s, { ...query, filter: BulkFilter.parse(filter) }),
  )
}

const Named = z.object({ id: KeywordId, phrase: z.string() })
async function named(tx: Tx, s: Scope, id: KeywordId) {
  const phrase = await keywordInsights.name(tx, s, id)
  if (phrase === undefined) throw new Fault('not_found')
  return { id, phrase }
}

// Two addresses of one page count as the same result. A cut address stands for its host.
const pageKey = ({ url, host }: { url: string | null; host: string }) =>
  (url ?? host)
    .replace(/^https?:\/\/(www\.)?/i, '')
    .replace(/\/$/, '')
    .toLowerCase()
const Entry = z.object({
  url: z.string().nullable(),
  host: z.string(),
  own: z.boolean(),
  position: z.int().nullable(),
  previous: z.int().nullable(),
})
export const SerpChanges = Named.extend({
  // Null: there is no second page to compare with.
  at: z.int().nullable(),
  previousAt: z.int().nullable(),
  // Places compared, the smaller depth of both pages.
  depth: z.int().nullable(),
  // Positions measured in the period whose pages are deleted.
  expired: z.boolean(),
  // Two pages with the same results on the same places, and the days of the last two that differ.
  still: z.boolean(),
  moved: z.object({ from: z.string(), to: z.string() }).nullable(),
  rows: z.array(Entry),
})
export type SerpChanges = z.infer<typeof SerpChanges>
// The newest page up to `to` against the newest up to `from`, without days the last two.
export function serpChanges(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { id, from, to }: { id: KeywordId; from?: string | undefined; to?: string | undefined },
) {
  return moduleQuery('keywords', db, actor, site, SerpChanges, async (tx, s) => {
    const until = (day: string | undefined) =>
      day === undefined ? undefined : dayStart(day) + dayLength
    const read = (end: number | undefined) => store.days(tx, s, id, { until: end, limit: 60, top: 100 })
    const newest = await read(until(to))
    const page = newest.find(hasPage)
    const older = from === undefined ? newest.filter((day) => day !== page) : await read(until(from))
    const before = older.find((day) => hasPage(day) && page && day.at < page.at)
    const result = {
      ...(await named(tx, s, id)),
      at: page?.at ?? null,
      previousAt: before?.at ?? null,
      depth: page && before ? Math.min(page.depth, before.depth) : null,
      expired: newest.length > 0 && !(page && before) && newest.some((day) => !hasPage(day)),
      still: false,
      moved: null as SerpChanges['moved'],
      rows: [] as z.infer<typeof Entry>[],
    }
    if (!page || !before) return result
    result.rows = against(page, before, s.domain)
    result.still = !page.unknown?.length && !before.unknown?.length && !moves(result.rows)
    if (!result.still) return result
    const earlier = [before, ...older.filter((day) => hasPage(day) && day.at < before.at)]
    const at = earlier.findIndex((day, i) => {
      const next = earlier[i + 1]
      return next && moves(against(day, next, s.domain))
    })
    const [later, first] = at < 0 ? [] : [earlier[at], earlier[at + 1]]
    if (later && first) result.moved = { from: dayOf(first.at), to: dayOf(later.at) }
    return result
  })
}
const hasPage = (day: store.Day & { archive?: boolean }) =>
  !!(day.hits.length || day.unknown?.length || (day.archive && day.depth))
const moves = (rows: readonly z.infer<typeof Entry>[]) =>
  rows.some(({ position, previous }) => position !== previous)
// Every result of two pages with its place on both, as deep as the smaller one goes.
function against(page: store.Day, before: store.Day, domain: string) {
  const depth = Math.min(page.depth, before.depth)
  const rows = new Map<string, z.infer<typeof Entry>>()
  const place = (day: store.Day, field: 'position' | 'previous') => {
    for (const { url, host, position } of day.hits) {
      const key = pageKey({ url, host })
      const own = ownPage(domain, 'https://' + host)
      const row = rows.get(key) ?? { url, host, own, position: null, previous: null }
      if (position <= depth) rows.set(key, { ...row, [field]: row[field] ?? position })
    }
  }
  place(page, 'position')
  place(before, 'previous')
  const known = [...rows.values()].filter(
    (row) =>
      (row.position !== null || !page.unknown?.length) &&
      (row.previous !== null || !before.unknown?.length),
  )
  return known.sort(
    (a, b) => (a.position ?? 200) - (b.position ?? 200) || (a.previous ?? 200) - (b.previous ?? 200),
  )
}

const share = (a: ReadonlySet<string>, b: ReadonlySet<string>) => {
  const both = [...a].filter((host) => b.has(host)).length
  return both / (a.size + b.size - both)
}
export const SerpHistory = z.object({
  // Null: the phrase is no saved keyword.
  id: KeywordId.nullable(),
  phrase: z.string(),
  // 0 to 100: how many of the first ten domains stay from one page to the next.
  stability: z.int().min(0).max(100).nullable(),
  // Newest first. No domains: only the place is still stored.
  pages: z.array(
    z.object({
      at: z.int(),
      position: z.int().nullable(),
      depth: z.int(),
      // From a purchased course, not measured for this website.
      archive: z.boolean(),
      unknown: CourseUnknown,
      hosts: z.array(z.string()),
      entered: z.array(z.string()),
      left: z.array(z.string()),
    }),
  ),
  // Domains among the first ten, the most frequent first.
  hosts: z.array(
    z.object({
      host: z.string(),
      own: z.boolean(),
      pages: z.int(),
      best: z.int(),
      position: z.int().nullable(),
    }),
  ),
})
export type SerpHistory = z.infer<typeof SerpHistory>
// The measurements of a phrase in a period, the newest of each day, week or month, newest first.
export async function measurements(
  tx: Tx,
  s: Scope,
  { id, ...subject }: serpLookups.Subject & { id: KeywordId | null },
  { interval, ...range }: { from: number; until: number; interval: HistoryInterval },
) {
  const saved = id ? await store.days(tx, s, id, { ...range, limit: 550, top: 10 }) : []
  const found = await lookupDays(tx, s, { ...subject, ...range })
  // A page measured for this website counts before one from a purchased course.
  const known = [...saved.map((day): CourseDay => ({ ...day, archive: false })), ...found]
  const measured = known.sort((a, b) => Number(a.archive) - Number(b.archive) || b.at - a.at)
  const slots = new Map(measured.toReversed().map((day) => [slotOf(day.at, interval), day]))
  return [...slots.values()].sort((a, b) => b.at - a.at)
}
// Of a saved keyword, or of any phrase in one place.
type Subject = { id: KeywordId } | { phrase: string; place: serpLookups.LookupPlace }
async function subjectOf(tx: Tx, s: Scope, subject: Subject) {
  if ('id' in subject) {
    const found = await serpLookups.subjectOf(tx, s, subject.id)
    if (!found) throw new Fault('not_found')
    return { id: subject.id, ...found }
  }
  const { phrase, place } = subject
  const of = { phrase, normalized: normalize(phrase), place }
  return { id: (await serpLookups.savedAs(tx, s, of)) ?? null, ...of }
}
// An archive counts unreadable ranks in its depth, but stores only known hits.
function gaps(day: CourseDay | undefined): { unknown?: number[] } {
  if (!day) return {}
  const unknown = day.archive
    ? Array.from({ length: Math.min(10, day.depth) }, (_, i) => i + 1).filter(
        (rank) => !day.hits.some((hit) => hit.position === rank),
      )
    : day.unknown?.filter((rank) => rank <= 10)
  return unknown?.length ? { unknown } : {}
}

// Where each website stood on the first page of a phrase, month by month.
export const SerpCourse = z.object({
  // Null: the phrase is no saved keyword.
  id: KeywordId.nullable(),
  phrase: z.string(),
  // Calendar months, oldest first. at null: no page of this month is stored.
  months: z.array(
    z.object({
      month: z.string(),
      at: z.int().nullable(),
      archive: z.boolean(),
      unknown: CourseUnknown,
    }),
  ),
  // Only the own website can have a place beyond the first ten.
  sites: z.array(
    z.object({ host: z.string(), own: z.boolean(), positions: z.array(z.int().nullable()) }),
  ),
})
export type SerpCourse = z.infer<typeof SerpCourse>
const courseSites = 30
// The first day of the calendar month that lies this many months back.
const monthStart = (now: number, back: number) => {
  const today = new Date(now)
  return Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back, 1)
}
export async function courseOf(
  tx: Tx,
  s: Scope,
  subject: serpLookups.Subject & { id: KeywordId | null; phrase: string },
  count: number,
  now = Date.now(),
): Promise<SerpCourse> {
  const starts = Array.from({ length: count }, (_, i) => monthStart(now, count - 1 - i))
  const range = { from: starts[0] ?? now, until: now + 1 }
  const { id, phrase, normalized, place } = subject
  const found = await measurements(tx, s, { id, normalized, place }, { ...range, interval: 'month' })
  const days = starts.map((start, i) =>
    found.find(({ at }) => at >= start && at < (starts[i + 1] ?? range.until)),
  )
  const sites = new Map<string, (number | null)[]>()
  const own = days.map((day) => day?.position ?? null)
  for (const [i, day] of days.entries())
    for (const { host: name, position } of day?.hits ?? []) {
      const host = name.replace(/^www\./, '')
      if (ownPage(s.domain, 'https://' + host)) continue
      const row = sites.get(host) ?? days.map(() => null)
      row[i] = Math.min(row[i] ?? position, position)
      sites.set(host, row)
    }
  // The newest month with a place decides, then the older ones.
  const rank = (row: (number | null)[]) => row.toReversed().map((position) => position ?? 101)
  const ranked = [...sites].map(([host, positions]) => ({ host, positions, order: rank(positions) }))
  ranked.sort((a, b) => {
    const i = a.order.findIndex((position, i) => position !== b.order[i])
    return (a.order[i] ?? 0) - (b.order[i] ?? 0) || a.host.localeCompare(b.host)
  })
  return {
    ...{ id, phrase },
    months: starts.map((start, i) => ({
      month: new Date(start).toISOString().slice(0, 7),
      at: days[i]?.at ?? null,
      archive: days[i]?.archive ?? false,
      ...gaps(days[i]),
    })),
    sites: found.length
      ? [
          { host: s.domain, own: true, positions: own },
          ...ranked
            .slice(0, courseSites - 1)
            .map(({ host, positions }) => ({ host, own: false, positions })),
        ]
      : [],
  }
}
export function serpCourse(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { months, ...subject }: Subject & { months: number },
) {
  return moduleQuery('keywords', db, actor, site, SerpCourse, async (tx, s) =>
    courseOf(tx, s, await subjectOf(tx, s, subject), months),
  )
}
export function serpHistory(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { from, to, interval, ...subject }: Subject & { from: string; to: string; interval: HistoryInterval },
) {
  return moduleQuery('keywords', db, actor, site, SerpHistory, async (tx, s) => {
    const { id, phrase, normalized, place } = await subjectOf(tx, s, subject)
    const range = { from: dayStart(from), until: dayStart(to) + dayLength }
    const chosen = await measurements(tx, s, { id, normalized, place }, { ...range, interval })
    const hostsOf = (day: store.Day) => new Set(day.hits.map(({ host }) => host))
    const shares: number[] = []
    const pages = chosen.map((day, i) => {
      const hosts = hostsOf(day)
      const before = chosen.slice(i + 1).find(hasPage)
      const older = before && hosts.size ? hostsOf(before) : undefined
      const missing = gaps(day)
      const prior = gaps(before)
      if (older && !missing.unknown && !prior.unknown) shares.push(share(hosts, older))
      const { at, position, depth, archive } = day
      return {
        ...{ at, position, depth, archive },
        ...missing,
        hosts: [...hosts],
        entered: older && !prior.unknown ? [...hosts].filter((host) => !older.has(host)) : [],
        left: older && !missing.unknown ? [...older].filter((host) => !hosts.has(host)) : [],
      }
    })
    const seen = new Map<string, { pages: number; best: number }>()
    for (const day of chosen)
      for (const host of hostsOf(day)) {
        const best = Math.min(...day.hits.flatMap((hit) => (hit.host === host ? hit.position : [])))
        const known = seen.get(host)
        seen.set(host, { pages: (known?.pages ?? 0) + 1, best: Math.min(known?.best ?? best, best) })
      }
    const newest = chosen.find(hasPage)
    return {
      id,
      phrase,
      stability: shares.length
        ? Math.round((shares.reduce((sum, value) => sum + value, 0) / shares.length) * 100)
        : null,
      pages,
      hosts: [...seen]
        .map(([host, value]) => ({
          host,
          own: ownPage(s.domain, 'https://' + host),
          ...value,
          position: newest?.hits.find((hit) => hit.host === host)?.position ?? null,
        }))
        .sort((a, b) => b.pages - a.pages || a.best - b.best || a.host.localeCompare(b.host)),
    }
  })
}
