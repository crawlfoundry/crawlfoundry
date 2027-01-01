import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { linkRow, strongFrom } from '@crawlfoundry/contracts/backlink-check'
import {
  domainKey,
  linkKindOf,
  type BacklinkOrigin,
  type BacklinkTable,
  type BacklinkTableQuery,
  type LinkFlag,
  type LinkState,
} from '@crawlfoundry/contracts/backlinks'
import type { MarketLink } from '@crawlfoundry/contracts/documents'
import { inTarget } from '@crawlfoundry/contracts/market-target'
import type { TargetLink, TargetLinkReportType } from '@crawlfoundry/contracts/target-report'
import type { z } from 'zod'
import {
  anchorKind,
  authorityOf,
  before,
  besides,
  brokenCount,
  brokenPage,
  group,
  linkKey,
  newest,
  singleLinks,
  targetPages,
  thresholds,
  type Beside,
  type Read,
  type Report,
} from './backlinks-analysis.ts'
import type { searchSource, visitSource } from './backlinks-merge.ts'
import {
  bandOf,
  coverageOf,
  exactly,
  leaders,
  paged,
  partRows,
  tally,
  type Tests,
} from './backlinks-paging.ts'

// The four lists of a domain from its saved link data (docs/backlinks.md).

// A list fetched for the asked part of the domain alone.
export type FetchedLinks = {
  id: string
  type: TargetLinkReportType
  date: string
  partial: boolean
  total?: number | undefined
  rows: TargetLink[]
}
// What Search Console and the visitors of the own website know, keyed by registrable domain.
export type OtherSources = {
  search: ReturnType<typeof searchSource>
  visits: ReturnType<typeof visitSource>
  // Domains a page of the list names that the view did not read.
  beyond?: ReadonlySet<string>
}
type TableRead = Read & {
  query: z.output<typeof BacklinkTableQuery>
  workspaceId: WorkspaceId
  fetched?: FetchedLinks[]
  marks?: ReadonlyMap<string, { flag: LinkFlag | null; note: string | null }>
  others?: OtherSources
  // The lists of lost and selected links, read apart for an export in parts.
  apart?: Beside
}
type LinkRow = ReturnType<typeof linkRow>
// Referring domains and anchor texts of one folder or page. The supplier's own lists
// count the whole domain, so these are counted from the saved links of the target.
// A list with one link per domain cannot say how many there are.
function targetDomains(links: LinkRow[], counted: boolean) {
  return [...group(links, (link) => domainKey(link.from) ?? '')].flatMap(([domain, list]) =>
    domain
      ? [
          {
            domain,
            authority: list.reduce<number | null>(
              (best, { domainAuthority: value }) => (value === null ? best : Math.max(best ?? 0, value)),
              null,
            ),
            links: counted ? list.length : null,
            nofollow:
              counted && list.every((link) => link.follow !== null)
                ? list.filter((link) => link.follow === false).length
                : null,
            first: firstOf(list),
            state: 'active' as const,
            spam: null,
            broken: counted ? brokenCount(list) : null,
          },
        ]
      : [],
  )
}
function targetAnchors(links: LinkRow[], domain: string) {
  return [...group(links, (link) => link.anchor ?? '')].map(([anchor, list]) => ({
    anchor: anchor || null,
    kind: anchorKind(anchor || null, domain),
    authority: null,
    broken: null,
    links: list.length,
    domains: new Set(list.map((link) => domainKey(link.from))).size,
    nofollow: list.filter((link) => link.follow === false).length,
    first: firstOf(list),
  }))
}
// The saved links of one domain: how many, to how many targets and the target of the strongest one.
function savedOf(links: LinkRow[]) {
  const [first, ...more] = links
  if (!first) return null
  const strongest = more.reduce(
    (best, link) => ((link.authority ?? -1) > (best.authority ?? -1) ? link : best),
    first,
  )
  return {
    links: links.length,
    target: strongest.to,
    ...(strongest.toCut && { cut: strongest.toCut }),
    targets: new Set(links.map(({ to }) => to)).size,
  }
}
const placeOf = (link: LinkRow) => link.position ?? 'unknown'
const kindsOf = (links: LinkRow[]) => links.flatMap((link) => linkKindOf(link) ?? [])
const firstOf = (links: LinkRow[]) =>
  links.flatMap(({ first }) => (first ? [first] : [])).toSorted()[0] ?? null

// Rows without an authority only pass while nobody asks for one.
const authorityWithin = ({ minAuthority, maxAuthority }: TableRead['query']) =>
  minAuthority === undefined && maxAuthority === undefined
    ? () => true
    : (authority: number | null) =>
        authority !== null && authority >= (minAuthority ?? 0) && authority <= (maxAuthority ?? 100)

type Rows<T = BacklinkTable> = T extends BacklinkTable ? Omit<T, 'listId'> : never
export function readTable(read: TableRead): Rows {
  const { data, at, window, query } = read
  const { target } = query
  const isNew = (first: string | null | undefined) => !!first && first >= window.current.from
  const strongEnough = authorityWithin(query)
  const inParts = !!query.part || !!query.rest
  const head = (
    saved:
      | {
          date: string
          partial: boolean
          total?: number | undefined
          excerpt?: { parts: number; rows: number }
        }
      | undefined,
    rest = 0,
    loaded?: number,
  ) => ({
    workspaceId: read.workspaceId,
    domain: read.domain,
    date: saved?.date ?? null,
    reported: saved?.partial && saved.total !== undefined ? saved.total : null,
    ...(saved?.partial && !target && loaded !== undefined && { partial: true, loaded }),
    ...(saved?.excerpt && {
      excerpt: { ...saved.excerpt, ...(rest && !inParts && { rest: Math.ceil(rest / partRows) }) },
    }),
  })
  // The list fetched for this part, in the wanted order. A complete list of the domain that
  // is at least as new already holds every row of it.
  const fetchedLinks = (...types: TargetLinkReportType[]) => {
    const list = types.flatMap((type) => read.fetched?.find((item) => item.type === type) ?? [])[0]
    const whole = newest(data.links, at)
    if (!list || (whole && !whole.partial && whole.date >= list.date)) return undefined
    return {
      type: list.type,
      about: {
        ...head({ date: list.date, partial: list.partial, total: list.total }),
        loaded: list.rows.length,
        partial: list.partial,
        fetched: { id: list.id, type: list.type },
      },
      rows: list.rows.map((link) => linkRow(link, isNew(link.first) ? 'new' : 'active')),
    }
  }
  const stateOf = (link: MarketLink, lost: boolean) =>
    linkRow(link, lost ? 'lost' : isNew(link.first) ? 'new' : 'active')
  const singles = singleLinks(data, at)
  // The target applies after the lists were compared.
  const savedLinks = () => {
    const { current, date } = singles
    const about = current ?? (date ? { date, partial: true } : undefined)
    // In parts: one page of the long list without the links a newer list knows better, and after
    // them what the other lists name beyond it.
    if (current && inParts && read.apart) {
      const more = besides(read.apart, at, current.date)
      const page = [
        ...current.links.map((link) => ({ link, lost: false })),
        ...current.gone.map((link) => ({ link, lost: true })),
      ].filter(({ link }) => !more.get(linkKey(link))?.newer)
      const from = ((query.rest ?? 1) - 1) * partRows
      const rows = query.rest ? [...more.values()].slice(from, from + partRows) : page
      return { about: head(about), rows: rows.map(({ link, lost }) => stateOf(link, lost)) }
    }
    const rows = singles.links.map(({ link, lost }) => stateOf(link, lost))
    const rest = current?.excerpt ? besides(data, at, current.date).size : 0
    return {
      about: {
        ...head(about, rest, current?.links.length),
        ...(target && { loaded: current?.links.length ?? 0, partial: !!current?.partial }),
      },
      rows: target ? rows.filter((row) => inTarget(row.to, read.domain, target)) : rows,
    }
  }
  const liveLinks = () => {
    const { about, rows } = savedLinks()
    // An entry counts links of several saved pages, so its list never leaves in parts.
    const { excerpt, ...counted } = about
    return {
      about: { ...counted, reported: about.reported ?? excerpt?.rows ?? null },
      rows: rows.filter((row) => row.state !== 'lost'),
    }
  }
  if (query.table === 'domains') {
    const current = newest(data.reports.referrers, at)
    const previous = current && before(data.reports.referrers, current.date)
    const live = new Set(current?.report.rows.map((row) => row.domain))
    const toRow = (row: Report<'referrers'>['rows'][number], state: LinkState) => ({
      domain: row.domain,
      authority: authorityOf(row.rank),
      links: row.links,
      nofollow: row.nofollow ?? null,
      first: row.first ?? null,
      state,
      spam: row.spam ?? null,
      broken: row.broken ?? null,
    })
    const whole = [
      ...(current?.report.rows.map((row) => toRow(row, isNew(row.first) ? 'new' : 'active')) ?? []),
      ...(previous && !previous.partial && !current?.partial
        ? previous.report.rows.filter((row) => !live.has(row.domain)).map((row) => toRow(row, 'lost'))
        : []),
    ]
    // One link per domain leaves the number of links open.
    type Row = Omit<(typeof whole)[number], 'links' | 'state'> & {
      links: number | null
      state: LinkState
      origins?: BacklinkOrigin[]
      visits?: number
      unclear?: true
      saved?: ReturnType<typeof savedOf>
      mark?: { flag: LinkFlag | null; note: string | null }
    }
    const own = target && fetchedLinks('targetReferrers', 'targetLinks')
    const links = own ?? (target && liveLinks())
    const found = group((links ?? savedLinks()).rows, (link) => domainKey(link.from) ?? '')
    const linksOf = (row: Row) => found.get(domainKey(row.domain) ?? row.domain) ?? []
    const named = links ? targetDomains(links.rows, own?.type !== 'targetReferrers') : (whole as Row[])
    // Domains no link data names, from Search Console and the visitors alone.
    const { others } = read
    const known = new Set(named.map((row) => domainKey(row.domain) ?? row.domain))
    const only =
      others && query.others
        ? [...new Set([...others.search.keys(), ...others.visits.keys()])]
            .filter((key) => !known.has(key) && !others.beyond?.has(key))
            .toSorted()
            .map((domain): Row => {
              const file = others.search.get(domain)
              const facts = { authority: null, nofollow: null, spam: null, broken: null }
              const state = 'active'
              return { ...facts, domain, links: file?.pages ?? null, first: file?.first ?? null, state }
            })
        : []
    const from = ((query.rest ?? 1) - 1) * partRows
    const all = (
      query.rest ? only.slice(from, from + partRows) : inParts ? named : [...named, ...only]
    ).map((row): Row => {
      const key = domainKey(row.domain) ?? row.domain
      const active = linksOf(row).filter((link) => link.state !== 'lost')
      const complete =
        !links &&
        current?.date === singles.day &&
        row.state !== 'lost' &&
        row.links === active.length &&
        known.has(key)
      const mark = read.marks?.get(row.domain)
      const file = others?.search.get(key)
      const visit = others?.visits.get(key)
      const later = (day: string | null | undefined) => !!day && !!current && day > current.date
      return {
        ...row,
        ...(!links && { saved: savedOf(linksOf(row)) }),
        broken: row.broken ?? (complete ? brokenCount(active) : null),
        ...(others && {
          origins: [
            ...(known.has(key) ? (['links'] as const) : []),
            ...(file ? (['search'] as const) : []),
            ...(visit ? (['visits'] as const) : []),
          ],
          ...(visit && { visits: visit.visits }),
          ...(row.state === 'lost' && (later(file?.last) || later(visit?.last)) && { unclear: true }),
        }),
        ...(mark && { mark: { flag: mark.flag, note: mark.note } }),
      }
    })
    const { kind, place, origin } = query
    const tests: Tests<Row> = {
      band: (row) => strongEnough(row.authority),
      kind: (row) => !kind || linksOf(row).some((link) => linkKindOf(link) === kind),
      place: (row) => !place || linksOf(row).some((link) => placeOf(link) === place),
      origin: (row) => !origin || !!row.origins?.includes(origin),
      spam: (row) => query.maxSpam === undefined || (row.spam !== null && row.spam <= query.maxSpam),
      mark: (row) =>
        query.mark === undefined ||
        (row.mark?.flag ?? null) === (query.mark === 'open' ? null : query.mark),
    }
    return {
      table: 'domains',
      ...(links ? links.about : head(current, only.length, current?.report.rows.length)),
      ...paged<Row>(
        all,
        query,
        tests,
        (left) => ({
          bands: bandOf(left('band'), (row) => row.authority),
          kinds: tally(left('kind'), (row) => kindsOf(linksOf(row))),
          places: tally(left('place'), (row) => linksOf(row).map(placeOf)),
          ...(others && { origins: tally(left('origin'), (row) => row.origins ?? []) }),
        }),
        {
          all: () => true,
          new: (row) => row.state === 'new',
          lost: (row) => row.state === 'lost',
          // The domains the authority card counts: a lost one is no longer a strong source.
          strong: (row) => row.state !== 'lost' && (row.authority ?? 0) >= strongFrom,
          broken: (row) => row.state !== 'lost' && (row.broken ?? 0) > 0,
          spam: (row) => (row.spam ?? 0) >= thresholds.spam,
        },
        {
          domain: (row) => row.domain,
          authority: (row) => row.authority,
          links: (row) => row.links,
          first: (row) => row.first,
          spam: (row) => row.spam,
          visits: (row) => row.visits ?? null,
        },
        (row) => [row.domain],
        'links',
      ),
    }
  }
  if (query.table === 'links') {
    const own = target && fetchedLinks('targetLinks', 'targetReferrers')
    const { about, rows: all } = own ?? savedLinks()
    type Row = (typeof all)[number]
    const { kind, place } = query
    const { source, text, goal } = exactly(query)
    const tests: Tests<Row> = {
      band: (row) => strongEnough(row.authority),
      kind: (row) => !kind || linkKindOf(row) === kind,
      place: (row) => !place || placeOf(row) === place,
      ...{ source, text, goal },
    }
    return {
      table: 'links',
      ...about,
      ...(query.referrer && { referrer: coverageOf(data, singles, query.referrer, at) }),
      ...paged<Row>(
        all,
        query,
        tests,
        (left) => ({
          bands: bandOf(left('band'), (row) => row.authority),
          kinds: tally(left('kind'), (row) => kindsOf([row])),
          places: tally(left('place'), (row) => [placeOf(row)]),
          targets: leaders(left('goal'), (row) => row.to).map(([to, links]) => ({ to, links })),
          anchors: leaders(left('text'), (row) => row.anchor ?? '').map(([anchor, links]) => ({
            anchor: anchor || null,
            links,
          })),
        }),
        {
          all: () => true,
          new: (row) => row.state === 'new',
          // A list fetched for a part names no lost link, so a bookmark of them shows all.
          ...(!own && { lost: (row: Row) => row.state === 'lost' }),
          follow: (row) => row.follow === true,
          broken: (row) => (row.status ?? 0) >= 400,
        },
        {
          from: (row) => row.from,
          anchor: (row) => row.anchor,
          to: (row) => row.to,
          authority: (row) => row.authority,
          first: (row) => row.first,
          status: (row) => row.status,
        },
        (row) => [row.from, row.to, row.anchor, row.title],
        'authority',
      ),
    }
  }
  if (query.table === 'anchors') {
    const current = newest(data.reports.anchors, at)
    const whole =
      current?.report.rows.map((row) => ({
        anchor: row.anchor,
        kind: anchorKind(row.anchor, read.domain),
        authority: authorityOf(row.rank),
        broken: row.broken ?? null,
        links: row.links,
        domains: row.domains ?? null,
        nofollow: row.nofollow ?? null,
        first: row.first ?? null,
      })) ?? []
    type Row = (typeof whole)[number]
    // The strongest link per domain does not count anchor texts.
    const links = target && (fetchedLinks('targetLinks') ?? liveLinks())
    const rows: Row[] = links ? targetAnchors(links.rows, read.domain) : whole
    return {
      table: 'anchors',
      ...(links ? links.about : head(current, 0, whole.length)),
      ...paged<Row>(
        rows,
        query,
        {},
        undefined,
        {
          all: () => true,
          ...Object.fromEntries(
            (['brand', 'topic', 'url', 'generic', 'empty'] as const).map((kind) => [
              kind,
              (row: Row) => row.kind === kind,
            ]),
          ),
        },
        {
          anchor: (row) => row.anchor,
          links: (row) => row.links,
          domains: (row) => row.domains,
          first: (row) => row.first,
          nofollow: (row) => row.nofollow,
          authority: (row) => row.authority,
        },
        (row) => [row.anchor],
        'links',
      ),
    }
  }
  return pageTable(read)
}

function pageTable(read: TableRead): Rows {
  const { data, at, query } = read
  const { target } = query
  const report = newest(data.reports.linkPages, at)
  const current = report ?? newest(data.links, at)
  const whole = targetPages(data, at)
  type Row = (typeof whole)[number]
  const rows = target ? whole.filter((row) => inTarget(row.url, read.domain, target)) : whole
  return {
    table: 'pages',
    ...(!report && current && { fromLinks: true as const }),
    workspaceId: read.workspaceId,
    domain: read.domain,
    date: current?.date ?? null,
    reported: report?.partial ? (report.total ?? null) : null,
    ...(report?.partial && !target && { partial: true, loaded: whole.length }),
    ...(report?.excerpt && { excerpt: report.excerpt }),
    ...(target && { loaded: whole.length, partial: !!current?.partial }),
    ...paged<Row>(
      rows,
      query,
      {},
      undefined,
      {
        all: () => true,
        broken: brokenPage,
        redirect: (row) => (row.status ?? 0) >= 300 && (row.status ?? 0) < 400,
      },
      {
        url: (row) => row.url,
        links: (row) => row.links,
        domains: (row) => row.domains,
        status: (row) => row.status,
        authority: (row) => row.authority,
      },
      (row) => [row.url],
      'links',
    ),
  }
}
