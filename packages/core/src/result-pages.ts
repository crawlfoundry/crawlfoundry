import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DiscoveryIssue } from '@crawlfoundry/contracts/keyword-discovery'
import { type KeywordId, normalize, Results, SerpType } from '@crawlfoundry/contracts/keywords'
import {
  type ConfirmResults,
  resultPageRows,
  type ResultCourse,
  type ResultOrder,
  type ResultOrderKind,
  type ResultPage,
  type ResultPages,
  type ResultPagesQuery,
  type ResultQuote,
  type ResultSubject,
  type ResultWish,
} from '@crawlfoundry/contracts/result-pages'
import { csvRow } from '@crawlfoundry/contracts/spreadsheet'
import {
  type Database,
  keywordDiscovery,
  keywordInsights,
  marketPlaces,
  type Principal,
  type Scope,
  serpLookups as store,
  settings,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { dataOrders } from './data-orders.ts'
import type { DiscoveryDeps } from './keyword-discovery.ts'
import { courseOf, measurements } from './keyword-serps.ts'
import { moduleQuery } from './modules.ts'
import { release } from './purchase-release.ts'
import { offered } from './purchases/data.ts'
import { columns, type LookupLine } from './serp-lookup-exports.ts'
import { lookupWish } from './serp-lookup-orders.ts'
import { LookupPlan, lookupHits, lookupRow, resultHits } from './serp-lookups.ts'
import { trashService } from './trash.ts'

// Result pages of any phrase for a person in the app. The data, the prices and the orders are
// those of the programs (serp-lookups.ts, data-orders.ts).

const own = <T>() => z.custom<T>()
const year = 365 * 86400000
type Named = Omit<ResultSubject, 'phrase'> & { phrase: string }
export const subjectOf = ({
  phrase,
  market,
  language,
  device,
  location,
}: ResultSubject): store.Subject => ({
  normalized: normalize(phrase),
  place: { market, language, device, location: location ?? '' },
})
const placed = (row: { market: string; language: string; device: string; location: string | null }) =>
  ({
    market: row.market,
    language: row.language,
    device: row.device,
    location: row.location || null,
  }) as Omit<Named, 'phrase'>

// The phrases whose page is on its way, or whose course.
const OpenPlan = LookupPlan.extend({ requests: z.array(z.object({ phrase: z.string() })) })
async function onWay(tx: Tx, s: Scope, kind: ResultOrderKind = 'serps') {
  const open = await keywordDiscovery.openPlans(tx, s, kind, OpenPlan)
  return open.flatMap(({ plan: { place, requests } }) =>
    requests.map(({ phrase }) => ({ phrase, normalized: normalize(phrase), place })),
  )
}
// Adds the German name of the town.
async function withTowns<T extends { location: string | null }>(tx: Tx, rows: T[]) {
  const names = await marketPlaces.germanNames(tx, [
    ...new Set(rows.flatMap(({ location }) => location ?? [])),
  ])
  return rows.map((row) => ({ ...row, town: names.get(row.location ?? '') ?? null }))
}
export const townOf = async (tx: Tx, subject: ResultSubject) =>
  (await withTowns(tx, [subject]))[0]?.town ?? null
const keyOf = ({ normalized, place }: store.Subject) =>
  JSON.stringify([normalized, place.market, place.language, place.device, place.location])

export function resultPages(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { search, page }: ResultPagesQuery,
): Promise<ResultPages> {
  const range = { saved: true, limit: resultPageRows, offset: (page - 1) * resultPageRows }
  return moduleQuery('keywords', db, actor, site, own<ResultPages>(), async (tx, s) => {
    const q = normalize(search)
    const { total, rows } = await store.list(tx, s, { newest: true, ...(q && { q }) }, range)
    const known = new Set(rows.map((row) => keyOf(subjectOf(lookupRow(row) as Named))))
    const running = new Map((await onWay(tx, s)).map((open) => [keyOf(open), open]))
    return {
      workspaceId: site,
      total,
      rows: await withTowns(
        tx,
        rows.map(({ phrase, at, position, depth, unreadable, expired, saved_at, value, ...row }) => {
          const reading = saved_at == null ? null : savedPage(s.domain, saved_at, value)
          const unknown = reading ? reading.unknown : unreadable
          return {
            phrase,
            ...placed(row),
            measuredAt: reading?.at ?? at,
            ...(!reading && expired && { expired }),
            position: reading ? reading.position : position,
            depth: reading?.depth ?? depth,
            ...(unknown && { unknown }),
          }
        }),
      ),
      running: await withTowns(
        tx,
        [...running]
          .filter(([key, { normalized }]) => page === 1 && !known.has(key) && normalized.includes(q))
          .map(([, { phrase, place }]) => ({ phrase, ...placed(place) })),
      ),
    }
  })
}

function savedPage(domain: string, at: number, raw: unknown) {
  const value = Results.parse(raw)
  const found = resultHits(domain, value)
  const best = found.hits.find((hit) => hit.own)
  return { ...found, at, position: best?.position ?? null, depth: value.depth, types: value.types ?? [] }
}
const nothing = {
  hits: [],
  questions: [] as string[],
  related: [] as string[],
  unknown: undefined,
  searched: undefined,
}
// The newest stored page: looked up, or measured as a saved keyword.
export async function newestPage(tx: Tx, s: Scope, subject: store.Subject, id: KeywordId | undefined) {
  const { rows } = await store.list(
    tx,
    s,
    { normalized: subject.normalized, ...subject.place },
    { limit: 1, offset: 0 },
  )
  const looked = rows[0]
  const reading = id && (await keywordInsights.page(tx, s, id))
  if (looked && !(reading && reading.at > looked.at)) {
    const { compacted, ...found } = await lookupHits(tx, s, looked.id)
    return { ...found, source: 'serp_lookup', lookup: looked.id, expired: compacted }
  }
  if (reading) {
    const page = savedPage(s.domain, reading.at, reading.value)
    return { ...page, source: reading.source, lookup: null, expired: false as const }
  }
  // The full page of a keyword is deleted after a while, its place stays.
  const [point] = id ? await keywordInsights.positions(tx, s, id, { limit: 1 }) : []
  if (!point) return null
  const { at, position, depth } = point
  return { ...nothing, at, position, depth, types: [], lookup: null, expired: true as const }
}
export function resultPage(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: ResultSubject,
): Promise<ResultPage> {
  const subject = subjectOf(input)
  return moduleQuery('keywords', db, actor, site, own<ResultPage>(), async (tx, s) => {
    const id = await store.savedAs(tx, s, subject)
    const found = await newestPage(tx, s, subject, id)
    const until = Date.now() + 1
    const course = await measurements(
      tx,
      s,
      { id: id ?? null, ...subject },
      { from: until - year, until, interval: 'month' },
    )
    const wanted = keyOf(subject)
    return {
      workspaceId: site,
      subject: input,
      town: await townOf(tx, input),
      keywordId: id ?? null,
      lookupId: found?.lookup ?? null,
      measuredAt: found?.at ?? null,
      position: found?.position ?? null,
      depth: found?.depth ?? 0,
      expired: found?.expired ?? false,
      types: z.array(SerpType).parse(found?.types ?? []),
      results: found?.hits ?? [],
      ...(found?.unknown && { unknown: found.unknown }),
      ...(found?.searched && { searched: found.searched }),
      questions: found?.questions ?? [],
      related: found?.related ?? [],
      course: course.map(({ at, position }) => ({ at, position })).toReversed(),
      running: (await onWay(tx, s)).some((open) => keyOf(open) === wanted),
    }
  })
}

export function resultCourse(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: ResultSubject,
): Promise<ResultCourse> {
  const subject = subjectOf(input)
  const { normalized, place } = subject
  return moduleQuery('keywords', db, actor, site, own<ResultCourse>(), async (tx, s) => {
    const id = (await store.savedAs(tx, s, subject)) ?? null
    const found = await courseOf(tx, s, { ...subject, id, phrase: input.phrase }, 12)
    // A bought course belongs to the country, whatever the device or town.
    const running = (await onWay(tx, s, 'serp_history')).some(
      (open) =>
        open.normalized === normalized &&
        open.place.market === place.market &&
        open.place.language === place.language,
    )
    return {
      ...{ workspaceId: site, subject: input, town: await townOf(tx, input), keywordId: id },
      ...{ months: found.months, sites: found.sites, running },
    }
  })
}
// One line per website, one column per month.
export async function courseCsv(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: ResultSubject,
) {
  await release(db, { actor, owner: { site } }, 'serps')
  const { months, sites } = await resultCourse(db, actor, site, input)
  return [
    '\uFEFF' + csvRow(['phrase', 'website', ...months.map(({ month }) => month)]),
    ...sites.map(({ host, positions }) =>
      csvRow([
        input.phrase,
        host,
        ...positions.map((rank, i) => rank ?? (months[i]?.unknown ? 'unknown' : null)),
      ]),
    ),
  ]
}

// The stored measurements of these phrases. Removing a phrase removes all of them, otherwise
// the one before would take its place.
async function* stored(tx: Tx, s: Scope, subjects: ResultSubject[]) {
  for (const subject of subjects) {
    const { normalized, place } = subjectOf(subject)
    const { rows } = await store.list(tx, s, { normalized, ...place }, { limit: 500, offset: 0 })
    yield rows
  }
}
export async function removeResults(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  subjects: ResultSubject[],
) {
  const ids = await moduleQuery('keywords', db, actor, site, z.array(z.uuid()), async (tx, s) => {
    const found: string[] = []
    for await (const rows of stored(tx, s, subjects)) found.push(...rows.map(({ id }) => id))
    return found
  })
  if (!ids.length) throw new Fault('not_found')
  const trash = trashService(db)
  const entries: string[] = []
  for (let i = 0; i < ids.length; i += 100) {
    const items = ids.slice(i, i + 100)
    const done = await trash.put(actor, site, { kind: 'research.serp', items })
    entries.push(...done.map(({ id }) => id))
  }
  return { workspaceId: site, entries }
}
export async function restoreResults(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  entries: string[],
) {
  const trash = trashService(db)
  for (let i = 0; i < entries.length; i += 100)
    await trash.restore(actor, site, { ids: entries.slice(i, i + 100) })
  return { workspaceId: site, entries: [] }
}
// The newest page of each phrase with all its results, one line per result.
export async function resultsCsv(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  subjects: ResultSubject[],
) {
  await release(db, { actor, owner: { site } }, 'serps')
  const lines = await moduleQuery('keywords', db, actor, site, own<LookupLine[]>(), async (tx, s) => {
    const found: LookupLine[] = []
    for (const input of subjects) {
      const subject = subjectOf(input)
      const id = await store.savedAs(tx, s, subject)
      const page = await newestPage(tx, s, subject, id)
      if (!page) continue
      const { hits, at, position, depth, types } = page
      const line = {
        ...{ id: page.lookup ?? '', keyword: id ?? null, ...input, at, asked: depth, depth },
        ...(page.unknown && { unknown: page.unknown }),
        ...{ position, url: null, types: z.array(SerpType).parse(types) },
      }
      found.push(...(hits.length ? hits.map((hit) => ({ ...line, hit })) : [{ ...line, hit: null }]))
    }
    return found
  })
  return [
    '\uFEFF' + csvRow(columns.map(({ key }) => key)),
    ...lines.map((line) => csvRow(columns.map(({ value }) => value(line)))),
  ]
}

const Delivered = z.object({ delivered: z.int().min(0).catch(0) }).catch({ delivered: 0 })
export function resultOrders(db: Database, deps: DiscoveryDeps) {
  async function quote(actor: Principal, site: WorkspaceId, wish: ResultWish): Promise<ResultQuote> {
    const found = await offered({ db, actor, site }, deps, lookupWish(wish))
    const { payer, availableCents, running, reused, order, items, maximumCents, expiresAt } = found
    return {
      workspaceId: site,
      payer,
      availableCents,
      current: {
        count: reused.count,
        oldestAt: reused.times.length ? Math.min(...reused.times) : null,
      },
      running: running.length,
      offer: order && {
        ...{ id: order.id, priceVersion: order.priceVersion, maximumCents, expiresAt },
        lines: items.map(({ item, quantity, unitPrice, cents }) => ({
          ...{ item: item as 'result_page', quantity, unitPrice, cents },
        })),
        supplier:
          found.supplierUsd === null || !found.eurPerUsd
            ? null
            : { maximumUsd: found.supplierUsd, eurPerUsd: found.eurPerUsd },
        limit: found.limit ?? null,
        blocked: found.blocked ?? null,
      },
    }
  }
  async function confirm(
    actor: Principal,
    site: WorkspaceId,
    key: string,
    { kind, ...consent }: ConfirmResults,
  ) {
    const { id } = await dataOrders(db, deps).confirm(actor, site, kind, key, consent)
    return order(actor, site, id)
  }
  function order(actor: Principal, site: WorkspaceId, id: string): Promise<ResultOrder> {
    return moduleQuery('keywords', db, actor, site, own<ResultOrder>(), async (tx, s) => {
      const task = await keywordDiscovery.task(tx, site, id)
      if (task?.kind !== 'serps' && task?.kind !== 'serp_history') throw new Fault('not_found')
      const { kind, state, charged_cents: charged, plan, progress, issue } = task
      // Whoever only reads the website sees what was found, not what it cost.
      const { canBuy } = await settings.preferences(tx, s)
      return {
        ...{ workspaceId: site, id: task.id, kind, state },
        requested: LookupPlan.parse(plan).keys.length,
        delivered: Delivered.parse(progress).delivered,
        chargedCents: canBuy && plan.channel === 'cloud' ? charged : null,
        issue: DiscoveryIssue.nullable().parse(issue),
        ...task.account_issue,
      }
    })
  }
  return { quote, confirm, order }
}
export type ResultOrders = ReturnType<typeof resultOrders>
