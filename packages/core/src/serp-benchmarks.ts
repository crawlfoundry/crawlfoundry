import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  Measure,
  PageKind,
  type BenchmarkBasis,
  type BenchmarkInput,
  type BenchmarksInput,
} from '@crawlfoundry/contracts/agent/serp-benchmarks'
import {
  authorityOf,
  linkRow,
  profileBodies,
  readFigures,
} from '@crawlfoundry/contracts/competitor-figures'
import { median } from '@crawlfoundry/contracts/domain-field'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import {
  domainProfile,
  keywordSerps,
  serpBenchmarks as store,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { today } from './backlinks-analysis.ts'
import { Fault, noCrawler } from './fault.ts'
import { namedKeyword } from './keyword-insights.ts'
import { ownPage } from './keywords.ts'
import { withinPageBudget } from './page-parser.ts'
import { mayPass, openPage, refusal } from './link-checks.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { addressIssue, briefAddress } from './page-address.ts'
import { stem } from './content-facts.ts'
import { commonTopics, missingTopics, pageProfile } from './page-profile.ts'
import { lookupHits, type LookupHit } from './serp-lookups.ts'

// The own page against the first ten results of a stored result page. The web server orders it,
// the worker opens the pages through the protected fetch service (serp_benchmarks.sql).

const wrong = (path: string, issue: string) =>
  new Fault('invalid_request', { fields: [{ path, issue }] })
type Hit = Omit<LookupHit, 'title' | 'own'>
// The newest stored results of the page, whatever it belongs to.
async function source(tx: Tx, s: Scope, { lookupId, keywordId }: BenchmarkInput) {
  if (lookupId) {
    const { at, position, url, hits } = await lookupHits(tx, s, lookupId)
    return { lookup: lookupId, keyword: null, at, position, url, hits: hits as Hit[] }
  }
  const id = await namedKeyword(tx, s, keywordId!)
  if (!id) throw new Fault('not_found')
  const [day] = await keywordSerps.days(tx, s, id, { limit: 1, top: 10 })
  return day && { ...day, lookup: null, keyword: id }
}
// Undefined: this keyword has no stored result page.
export function startBenchmark(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: BenchmarkInput,
) {
  if (!input.lookupId === !input.keywordId) throw wrong('lookupId', 'one_of_lookupId_keywordId')
  const Started = z.custom<{ id: string; known: boolean } | undefined>()
  return moduleCommand('keywords', db, actor, site, async (tx, s) => {
    const page = await source(tx, s, input)
    if (!page?.hits.length) return Started.parse(undefined)
    // Without an own page the results stand alone, for a page that is still to be written.
    const url =
      input.url === undefined ? (page.url?.replace(/^http:/, 'https:') ?? null) : named(input.url)
    if (url && !ownPage(marketDomain(s.domain), url)) throw wrong('url', 'other_website')
    // Other pages of the own website are no competition.
    const others = page.hits
      .filter(
        ({ position, host }) => position <= 10 && !ownPage(marketDomain(s.domain), 'https://' + host),
      )
      .map(({ position, host, url }) => ({ position, host, url }))
    if (!others.length) throw wrong(input.lookupId ? 'lookupId' : 'keywordId', 'no_other_website')
    const held = url && page.hits.find((hit) => hit.url && pageOf(hit.url) === pageOf(url))
    const ranks = url && page.url && pageOf(page.url) === pageOf(url) ? page.position : null
    const started = await store.start(tx, s, {
      ...{ lookup: page.lookup, keyword: page.keyword, measuredAt: page.at },
      ...{ url, pages: others, again: input.fresh === true },
      // The place belongs to the page that holds it.
      position: (held || undefined)?.position ?? ranks,
    })
    if ('error' in started) {
      const { error } = started
      if (error === 'not_configured') throw noCrawler()
      throw new Fault(error, error === 'rate_limited' ? { retryAfter: 60 } : {})
    }
    return started
  })
}
function named(url: string) {
  const address = briefAddress(url)
  if (!address) throw wrong('url', addressIssue(url))
  return address.origin + address.path
}
const pageOf = (url: string) =>
  url
    .replace(/^https?:\/\/(?:www\.)?/, '')
    .replace(/[?#].*$/, '')
    .replace(/\/$/, '')

const row = ({ location, ...rest }: store.BenchmarkRow) => ({ ...rest, location: location || null })
export type Benchmark = ReturnType<typeof row>
export function serpBenchmarks(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { filter, ...range }: { filter: BenchmarksInput; limit: number; offset: number },
) {
  const Found = z.custom<{ total: number; rows: Benchmark[] }>()
  return moduleQuery('keywords', db, actor, site, Found, async (tx, s) => {
    const { lookupId: lookup = null, keywordId } = filter
    const keyword = keywordId ? await namedKeyword(tx, s, keywordId) : null
    if (keyword === undefined) throw new Fault('not_found')
    const { total, rows } = await store.list(tx, s, { lookup, keyword }, range)
    return { total, rows: rows.map(row) }
  })
}
export type BenchmarkPages = Benchmark & { pages: store.BenchmarkPage[] }
export function serpBenchmark(db: Database, actor: Principal, site: WorkspaceId, id: string) {
  return moduleQuery('keywords', db, actor, site, z.custom<BenchmarkPages>(), async (tx, s) => {
    const found = await store.get(tx, s, id)
    if (!found) throw new Fault('not_found')
    const { pages, ...rest } = found
    return { ...row(rest), pages }
  })
}

// Link data has no market, but a saved list is asked for with one.
const worldwide: Market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  engine: 'google',
}
// The authority of domains, 0 to 100, from saved link data. Buys nothing.
export function domainAuthorities(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  hosts: readonly string[],
) {
  const Found = z.custom<{ known: Map<string, number>; withheld: boolean }>()
  return moduleQuery('backlinks', db, actor, site, Found, async (tx, s) => {
    const known = new Map<string, number>()
    const names = [...new Set(hosts.map(marketDomain))]
    const saved = await domainProfile.documents(tx, s, names, ['linkReport'], today(), 1)
    const ids = [...new Set(saved.map(({ id }) => id))]
    // A program gets only what was bought for it to read, as with every saved list.
    if (actor.kind !== 'session' && ids.length && !(await domainProfile.released(tx, s, ids)))
      return { known, withheld: true }
    for (const host of hosts) {
      const name = marketDomain(host)
      const bodies = profileBodies(saved, name, worldwide)
      const found = authorityOf(linkRow(readFigures(bodies, false))?.rank)
      if (found) known.set(host, found.value)
    }
    return { known, withheld: false }
  })
}

type Figures = Record<Measure, number | null>
// From three pages of one kind their middle says what is usual for it.
const enough = 3
// The own page beside the others, or the others alone. What is usual comes from pages of its kind,
// unless its kind is unknown, too few pages share it or somebody wants all.
export function compareResults(
  pages: readonly store.BenchmarkPage[],
  authority: Map<string, number>,
  wanted?: BenchmarkBasis,
) {
  const figures = ({ host, facts }: store.BenchmarkPage): Figures => ({
    words: facts?.words ?? null,
    headings: facts?.headings ?? null,
    internalLinks: facts?.internalLinks ?? null,
    externalLinks: facts?.externalLinks ?? null,
    authority: authority.get(host) ?? null,
  })
  const ownPage = pages.find(({ place }) => place === 0)
  const others = pages.filter((page) => page !== ownPage)
  const read = others.flatMap(({ facts }) => facts ?? [])
  const kind = ownPage?.facts?.kind ?? 'other'
  const same = (page: store.BenchmarkPage) => page.facts?.kind === kind
  const reason =
    kind === 'other'
      ? ('kind_unknown' as const)
      : !wanted && others.filter(same).length < enough
        ? ('too_few' as const)
        : null
  const basis: BenchmarkBasis = wanted === 'all' || reason ? 'all' : 'same_kind'
  const counted = basis === 'all' ? others : others.filter(same)
  const facts = counted.flatMap((page) => page.facts ?? [])
  const common = commonTopics(facts)
  const covered = (facts: NonNullable<store.BenchmarkPage['facts']>) => new Set(facts.terms.map(stem))
  const ownWords = ownPage?.facts && covered(ownPage.facts)
  const positions = others.flatMap(({ facts, position }) =>
    facts && position !== null ? [{ position, terms: covered(facts) }] : [],
  )
  const missing = (page: store.BenchmarkPage) => page.facts && missingTopics(page.facts, common)
  const topics = (ownPage ? (missing(ownPage) ?? []) : common).slice(0, 20)
  const coverage = [...new Set([...common.slice(0, 20), ...topics])].map(({ word }) => ({
    word,
    own: ownWords?.has(stem(word)) ?? null,
    positions: positions.flatMap((p) => (p.terms.has(stem(word)) ? [p.position] : [])),
  }))
  const described = (page: store.BenchmarkPage) => ({
    page,
    figures: figures(page),
    missingTopics: missing(page)?.length ?? null,
    counts: page !== ownPage && counted.includes(page),
  })
  const own = ownPage ? described(ownPage) : null
  const rows = others.map(described)
  const measures = Measure.options.map((measure) => {
    const values = rows.flatMap((row) => (row.counts ? (row.figures[measure] ?? []) : []))
    const [middle, mine] = [median(values), own?.figures[measure] ?? null]
    return {
      measure,
      own: mine,
      median: middle,
      lowest: values.length ? Math.min(...values) : null,
      highest: values.length ? Math.max(...values) : null,
      gap: middle === null || mine === null ? null : Math.max(0, middle - mine),
    }
  })
  return {
    ...{ own, others: rows, basis },
    // Nobody expects the kind of a page that does not exist.
    basisReason: wanted === 'all' || (!own && !wanted) ? null : reason,
    kinds: PageKind.options.flatMap((kind) => {
      const pages = read.filter((page) => page.kind === kind).length
      return pages ? [{ kind, pages }] : []
    }),
    ...{
      compared: facts.length,
      coverage,
      measures,
      topics,
    },
  }
}

// ---------------------------------------------------------------- reading a page

// Reads the next page that is due and stores its counts. False when none is due.
export async function readBenchmarkPage(
  db: Database,
  fetch: FetchPage,
  signal: AbortSignal,
  at?: number,
) {
  const ticket = signal.aborted ? null : await store.take(db, at)
  if (!ticket) return false
  const address = briefAddress(ticket.url)
  if (!address) {
    await store.finish(db, ticket, { reason: 'address', status: null, facts: null }, false, at)
    return true
  }
  const { origin, reply } = await openPage(fetch, address, {
    ...{ run: ticket.benchmark, signal, permit: () => store.active(db, ticket) },
    ...{ organizationId: ticket.organizationId, workspaceId: ticket.workspaceId },
  })
  const refused = refusal(reply)
  const facts =
    !refused && reply.ok ? withinPageBudget(() => pageProfile(reply.html, origin + reply.path)) : null
  // Without any word its scripts probably write the text, so nothing was counted.
  const found: store.PageFinding = facts?.words
    ? { reason: null, status: 200, facts }
    : { ...(refused ?? { reason: facts ? 'unsupported' : 'oversize', status: 200 }), facts: null }
  await store.finish(db, ticket, found, mayPass(found), at)
  return true
}
