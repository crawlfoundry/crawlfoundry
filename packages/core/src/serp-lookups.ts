import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { PastPage, type LookupsInput } from '@crawlfoundry/contracts/agent/serp-lookups'
import { normalize, Results, SerpType } from '@crawlfoundry/contracts/keywords'
import {
  type Database,
  type keywordDiscovery,
  type keywordSerps,
  type Principal,
  type Scope,
  serpLookups as store,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { bestOrganic, ownPage } from './keywords.ts'
import { moduleQuery } from './modules.ts'
import type { LookedUp } from './providers/dataforseo-serps.ts'

// Result pages of any phrase and their course over twelve months. They belong to the website
// and to the phrase, no saved keyword is needed.

const Place = z.strictObject({
  market: z.string(),
  language: z.string(),
  // '' for a course, whose months name no device.
  device: z.string(),
  // '' for the whole country.
  location: z.string(),
})
// What the plan of a purchase says beside its requests, one key for each of them.
export const LookupPlan = z.object({
  place: Place,
  asked: z.int().positive(),
  keys: z.array(z.string()),
  // Of the website when it was bought, to find its own place.
  domain: z.string(),
})
export type LookupPlan = z.infer<typeof LookupPlan>

// Stores what one request delivered, inside the lease of its purchase.
export async function storeLookup(
  tx: Tx,
  task: Pick<keywordDiscovery.Claimed, 'id' | 'workspaceId' | 'plan'>,
  { index, phrase, found }: { index: number; phrase: string; found: LookedUp },
  now: number,
) {
  const { place, asked, keys, domain } = LookupPlan.parse(task.plan)
  const row = {
    phrase,
    normalized: z.string().parse(keys[index]),
    asked,
    depth: found.depth,
    types: found.types,
  }
  if (found.kind === 'page') {
    const best = found.value && bestOrganic(domain, { kind: 'serp', value: found.value })
    const own = { position: best?.organic ?? null, url: best && !best.cut ? best.url : null }
    const page = { ...row, ...own, value: found.value, measuredAt: found.measuredAt ?? now }
    return store.insert(tx, task.workspaceId, task.id, place, { ...page, kind: 'page' }, now)
  }
  const pages = found.months.flatMap(({ at, depth, types, hits }): PastPage | never[] => {
    const best = hits.find(({ host }) => ownPage(domain, 'https://' + host))
    const first = hits.filter(({ position }) => position <= 10)
    const own = { position: best?.position ?? null, url: best?.url ?? null }
    return PastPage.safeParse({ at, depth, types, hits: first, ...own }).data ?? []
  })
  const course = {
    ...row,
    position: pages[0]?.position ?? null,
    url: pages[0]?.url ?? null,
    value: pages.length ? { pages } : null,
    measuredAt: now,
  }
  return store.insert(tx, task.workspaceId, task.id, place, { ...course, kind: 'history' }, now)
}

export const lookupFilter = ({ search, ...rest }: LookupsInput): store.LookupFilter => ({
  ...rest,
  ...(search !== undefined && { q: normalize(search) }),
})
export const lookupRow = ({ location, types, unreadable, ...rest }: store.LookupRow) => ({
  ...(unreadable && { unknown: unreadable }),
  ...rest,
  location: location || null,
  types: z.array(SerpType).parse(types),
})
export type Lookup = ReturnType<typeof lookupRow>
const own = <T>() => z.custom<T>()

export function serpLookups(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { filter, ...range }: { filter: store.LookupFilter; limit: number; offset: number },
) {
  const Found = own<{ total: number; rows: Lookup[]; withheld: boolean }>()
  return moduleQuery('keywords', db, actor, site, Found, async (tx, s) => {
    const { total, rows } = await store.list(tx, s, filter, range)
    return { total, rows: rows.map(lookupRow), withheld: !total && (await store.withheld(tx)) }
  })
}
export type LookupHit = {
  position: number
  url: string | null
  host: string
  title: string | null
  own: boolean
}
// Older lookups can retain the page metadata without any hits.
const StoredResults = Results.or(z.strictObject({ ...Results.shape, results: z.tuple([]) }))
export function resultHits(domain: string, value: unknown) {
  const { results, unknown, searched, questions = [], related = [] } = StoredResults.parse(value)
  const hits = results.flatMap(({ organic, url, title, cut }): LookupHit[] =>
    organic === null
      ? []
      : [
          {
            position: organic,
            url: cut ? null : url,
            host: new URL(url).hostname,
            title,
            own: ownPage(domain, url),
          },
        ],
  )
  return { hits, questions, related, unknown, searched }
}
const nothing = {
  unknown: undefined,
  searched: undefined,
  hits: [] as LookupHit[],
  questions: [] as string[],
  related: [] as string[],
}
async function storedLookup(tx: Tx, s: Scope, id: string) {
  const found = await store.get(tx, s, id)
  if (!found) throw new Fault('not_found')
  const { value, compacted, ...rest } = found
  const page = value === null ? nothing : resultHits(s.domain, value)
  return { row: { ...lookupRow(rest), compacted }, page }
}
export async function lookupHits(tx: Tx, s: Scope, id: string) {
  const { row, page } = await storedLookup(tx, s, id)
  return { ...row, ...page }
}
export function serpLookup(db: Database, actor: Principal, site: WorkspaceId, id: string) {
  const Found = own<
    Lookup & Pick<typeof nothing, 'hits' | 'questions' | 'related'> & { compacted: boolean }
  >()
  return moduleQuery('keywords', db, actor, site, Found, async (tx, s) => {
    const { row, page } = await storedLookup(tx, s, id)
    return { ...row, hits: page.hits, questions: page.questions, related: page.related }
  })
}
// Every page of a filter with all its results, for a file.
export function lookupPages(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { filter, ...range }: { filter: store.LookupFilter; limit: number; offset: number },
) {
  const Found = own<{ total: number; items: (Lookup & { hits: LookupHit[] })[] }>()
  return moduleQuery('keywords', db, actor, site, Found, async (tx, s) => {
    const { total, rows } = await store.list(tx, s, filter, { ...range, values: true })
    const items = rows.map(({ value, ...rest }) => ({
      ...lookupRow(rest),
      hits: value == null ? [] : resultHits(s.domain, value).hits,
    }))
    return { total, items }
  })
}

// One day of a course, as keyword-serps.ts compares them.
export type CourseDay = keywordSerps.Day & {
  // From a purchased course, not measured for this website.
  archive: boolean
}
// Looked-up pages and bought months of a phrase in a period, newest first.
export async function lookupDays(
  tx: Tx,
  s: Scope,
  { place, normalized, ...period }: store.Subject & { from: number; until: number },
): Promise<CourseDay[]> {
  const rows = await store.course(tx, s, place, normalized, period)
  const months = new Map<number, CourseDay>()
  const pages = rows.flatMap(({ kind, at, value }): CourseDay[] => {
    if (kind === 'history') {
      const { pages } = z.object({ pages: z.array(PastPage) }).parse(value)
      for (const { at, depth, position, url, hits } of pages)
        if (at >= period.from && at < period.until && !months.has(at))
          months.set(at, { at, depth, position, url, hits, archive: true })
      return []
    }
    const page = StoredResults.parse(value)
    const { hits } = resultHits(s.domain, page)
    const best = hits.find((hit) => hit.own)
    const { depth } = page
    const own = { position: best?.position ?? null, url: best?.url ?? null }
    const first = hits
      .filter(({ position }) => position <= 10)
      .map(({ position, url, host }) => ({ position, url, host }))
    return [{ at, depth, ...own, hits: first, unknown: page.unknown, archive: false }]
  })
  return [...pages, ...months.values()].sort((a, b) => b.at - a.at)
}
