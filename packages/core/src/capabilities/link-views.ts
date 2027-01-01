import type { z } from 'zod'
import { sorted, type Interval } from '@crawlfoundry/contracts/agent/common'
import {
  Anchors,
  Composition,
  DomainsInput,
  LinkChanges,
  LinkChangesInput,
  LinkedPages,
  LinkHistory,
  LinkHistoryInput,
  LinkingDomains,
  Links,
  LinkSummary,
  listSorts,
  ProfileInput,
  sample,
  Sources,
  SourcesInput,
  TableInput,
  SingleLinksInput,
  UnlinkedInput,
  UnlinkedPages,
} from '@crawlfoundry/contracts/agent/backlinks'
import { partOf } from '@crawlfoundry/contracts/agent/market'
import {
  BacklinkMergedQuery,
  BacklinkTableQuery,
  sameBacklinkList,
  tableFilters,
  type BacklinkModule,
  type BacklinkPoint,
  type BacklinkTable,
  type BacklinkTableName,
  type BacklinkView,
} from '@crawlfoundry/contracts/backlinks'
import type { ProfileModule } from '@crawlfoundry/contracts/domain-profile'
import { LinkChangeQuery, UnlinkedPageQuery } from '@crawlfoundry/contracts/link-insights'
import { readTarget } from '@crawlfoundry/contracts/market-target'
import { addresses } from '../index.ts'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import { backlinkService } from '../backlinks.ts'
import { Fault } from '../fault.ts'
import { linkInsightService } from '../link-insights.ts'
import { programInput } from './transport.ts'
import { wrong } from './execute.ts'
import {
  comparedLists,
  daysOf,
  intervalFor,
  lacking,
  newest,
  own,
  paging,
  range,
  sortIn,
  thin,
  time,
} from './market.ts'
import { pages } from './paging.ts'
import { capability, type Call } from './registry.ts'

// The link profile of a domain and its lists (docs/backlinks.md).

export const link = addresses.sitePaths.backlinks
export const bought = 'purchased' as const
export const group = 'backlinks' as const
export const { domain } = sample

// ---------------------------------------------------------------- the profile
const spans = { '7d': 7, '1m': 30, '3m': 90, '6m': 180, '12m': 365, '16m': 480 } as const
type Profile = Omit<z.output<typeof ProfileInput>, 'interval'>
// Without a day of its own the profile ends with the last saved list. A period ends the day before
// its reading, so that list still belongs to it.
const profileOf = (call: Call, { domain, period = '3m', at = shiftDay(call.through, 1) }: Profile) => ({
  domain: domain ?? own(call),
  span: spans[period],
  ...(at < call.today && { at }),
})
const partsOf = (view: Pick<BacklinkView, 'modules'>) =>
  (Object.entries(view.modules) as [BacklinkModule, string][]).map(([module, day]) => ({
    part: partOf[module],
    day,
  }))
const framed = (view: Pick<BacklinkView, 'domain' | 'modules' | 'period' | 'previous'>) => ({
  period: { period: view.period, compare: view.previous },
  asOf: newest(Object.values(view.modules)),
  source: bought,
  link,
})
const totalsOf = (totals: BacklinkView['totals']) =>
  totals && {
    linkingDomains: totals.domains,
    links: totals.links,
    authority: totals.authority,
    day: totals.date,
    nofollow: totals.nofollow,
    nofollowDomains: totals.nofollowDomains ?? null,
    broken: totals.broken,
    brokenPages: totals.brokenPages,
    spam: totals.spam,
  }
// What came and went: the daily series, else the same two lists as in the view changes.
type Moved = Pick<BacklinkView, 'domain' | 'changes' | 'period'>
async function changesOf(call: Call, { domain, changes, period }: Moved) {
  if (changes) return { ...changes.current, from: changes.since ?? period.from, to: period.to }
  const { counts, earlier, later } = await linkInsightService(call.db).changes(
    ...([call.actor, call.site.id] as const),
    { domain, of: 'domains' },
    shiftDay(period.to, 1),
  )
  return counts && earlier && later
    ? {
        ...{ from: earlier.day, to: later.day },
        ...{ newDomains: counts.new, lostDomains: counts.lost, newLinks: null, lostLinks: null },
      }
    : null
}
const figureModules = ['linkTotals', 'linkHistory', 'linkDays'] as const
export const summary = capability({
  id: 'backlinks.overview',
  right: 'read',
  title: { de: 'Backlinks im Überblick', en: 'Backlinks in short' },
  text: {
    de: 'Verlinkende Domains, Links, Autorität, Zugänge und Verluste, Bewertung und was als Nächstes hilft.',
    en: 'Linking domains, links, authority, gains and losses, score and what helps next.',
  },
  input: ProfileInput,
  output: LinkSummary,
  rest: { method: 'GET', path: '/backlinks/overview' },
  example: { domain, period: '3m' },
  async run(call, asked) {
    const view = await linkInsightService(call.db).overview(
      call.actor,
      call.site.id,
      profileOf(call, asked),
    )
    const { score } = view
    const parts = partsOf(view)
    const changes = await changesOf(call, view)
    const shown = (rows: typeof view.strongest) =>
      rows.slice(0, 5).map(({ domain, authority, links, first, broken }) => ({
        domain,
        authority,
        links,
        first,
        broken,
      }))
    return {
      data: {
        domain: view.domain,
        own: view.own,
        totals: totalsOf(view.totals),
        before: totalsOf(view.before),
        changes,
        score: score && {
          total: score.total,
          ...score.parts,
          change: score.change,
          next: score.action,
        },
        steps: view.steps.filter(({ count }) => count).map(({ id, count }) => ({ id, count })),
        strongest: shown(view.strongest),
        recent: shown(view.recent),
        lost: shown(view.lost),
        parts,
      },
      ...framed(view),
      missing: [
        ...(view.totals && !view.before
          ? [{ fields: ['before'], reason: 'no_comparison' as const }]
          : []),
        ...(await lacking(
          call,
          group,
          [view.domain],
          {
            totals: !view.totals && figureModules,
            changes: !changes && ['linkDays', 'linkChanges'],
            strongest: !view.strongest.length && ['referrers'],
            score: !score && [...figureModules, 'referrers'],
          },
          !parts.length,
        )),
      ],
    }
  },
})
const sum = (a: number | null, b: number | null) => (a === null ? b : a + (b ?? 0))
const joined = (before: BacklinkPoint, next: BacklinkPoint): BacklinkPoint => ({
  ...next,
  newDomains: sum(before.newDomains, next.newDomains),
  lostDomains: sum(before.lostDomains, next.lostDomains),
  newLinks: sum(before.newLinks, next.newLinks),
  lostLinks: sum(before.lostLinks, next.lostLinks),
})
export const history = capability({
  id: 'backlinks.history',
  right: 'read',
  title: { de: 'Verlauf der Backlinks', en: 'History of the backlinks' },
  text: {
    de: 'Verlinkende Domains, Links und Autorität über die Zeit, mit neuen und verlorenen.',
    en: 'Linking domains, links and authority over time, with new and lost ones.',
  },
  input: LinkHistoryInput,
  output: LinkHistory,
  rest: { method: 'GET', path: '/backlinks/history' },
  example: { domain, period: '12m', interval: 'month' },
  async run(call, { interval: wanted, ...asked }) {
    const view = await backlinkService(call.db).view(
      call.actor,
      call.site.id,
      profileOf(call, { ...asked, period: asked.period ?? '12m' }),
    )
    const chosen = intervalFor(view.period, wanted)
    // Months come whole from the monthly history, days from the daily series.
    const course = chosen === 'month' ? (view.months ?? view.course) : view.course
    const interval: Interval | null = course && (course.unit === 'month' ? 'month' : chosen)
    const points = thin(
      (course?.points ?? []).map(({ date, ...point }) => ({ ...point, date, day: date })),
      interval ?? 'day',
      (before, next) => ({ ...joined(before, next), day: next.day }),
    )
    return {
      data: {
        domain: view.domain,
        interval,
        points: points.map((point) => ({
          day: point.day,
          linkingDomains: point.domains,
          links: point.links,
          authority: point.authority,
          newDomains: point.newDomains,
          lostDomains: point.lostDomains,
          newLinks: point.newLinks,
          lostLinks: point.lostLinks,
        })),
        rivals: view.rivals.map(({ date, points, ...rival }) => ({
          ...rival,
          day: date,
          points: points.map((point) => ({
            day: point.date,
            linkingDomains: point.domains,
            links: point.links ?? null,
            authority: point.authority ?? null,
          })),
        })),
      },
      ...framed(view),
      missing: await lacking(
        call,
        group,
        [view.domain],
        { points: !points.length && ['linkHistory', 'linkDays'] },
        !points.length,
      ),
    }
  },
})
export const composition = capability({
  id: 'backlinks.composition',
  right: 'read',
  title: { de: 'Zusammensetzung der Backlinks', en: 'Make-up of the backlinks' },
  text: {
    de: 'Linktexte, Arten, Stellen, Autorität, Herkunft und Auffälligkeiten der Links.',
    en: 'Anchor texts, types, places, authority, origin and anything odd about the links.',
  },
  input: ProfileInput,
  output: Composition,
  rest: { method: 'GET', path: '/backlinks/composition' },
  untrusted: [
    'anchors.top.anchor',
    'links.attributes.name',
    'links.types.name',
    'links.places.name',
    'origin.platforms.name',
  ],
  example: { domain },
  async run(call, asked) {
    const view = await backlinkService(call.db).view(call.actor, call.site.id, profileOf(call, asked))
    const { anchors, features, authority, origin, signals } = view
    return {
      data: {
        domain: view.domain,
        anchors: anchors && {
          distinct: anchors.distinct,
          groups: anchors.groups,
          top: anchors.leaders,
          risk: anchors.risk,
        },
        links: features && {
          total: features.links,
          attributes: features.attributes,
          types: features.types,
          places: features.locations,
        },
        authority: authority && {
          median: authority.median,
          buckets: authority.buckets,
          unrated: authority.unrated,
        },
        origin: origin && {
          tlds: origin.tlds.slice(0, 10),
          countries: origin.countries.slice(0, 10),
          platforms: origin.platforms.slice(0, 10),
        },
        health: {
          spam: signals.spam,
          spamDomains: signals.spamDomains,
          follow: signals.follow,
          brokenLinks: signals.brokenLinks,
          brokenPages: signals.brokenPages,
          redirects: signals.redirects,
          ips: signals.ips,
          subnets: signals.subnets,
        },
      },
      ...framed(view),
      missing: await lacking(
        call,
        group,
        [view.domain],
        {
          anchors: !anchors && ['anchors'],
          links: !features && ['links', 'linkTotals'],
          authority: !authority && ['referrers'],
          origin: !origin && ['linkTotals', 'referrers'],
        },
        !Object.keys(view.modules).length,
      ),
    }
  },
})

// ---------------------------------------------------------------- the four lists
export type Asked = z.output<typeof SingleLinksInput> & z.output<typeof DomainsInput>
// A page of the domain, or a folder with a slash at the end.
function targetOf(domain: string, to: string | undefined) {
  if (!to) return undefined
  const text = to.startsWith('/') ? domain + to : to
  const found = readTarget(text, /\/(?:[?#]|$)/.test(text) ? 'folder' : 'page')
  if (!found || found.refused || found.domain !== domain) throw wrong('target', 'invalid_value')
  return found.target?.scope === 'host' ? undefined : found.target
}
export const tableQuery =
  (table: BacklinkTableName) =>
  (call: Call, { filter = 'all', sort, ...asked }: Asked) => {
    const domain = asked.domain ?? own(call)
    const target = targetOf(domain, asked.target)
    if (!tableFilters(table, target).includes(filter))
      throw wrong('filter', 'invalid_value', tableFilters(table, target))
    const order = sort && sorted(sort)
    if ((asked.origin ?? asked.allSources) && (domain !== own(call) || target || asked.at))
      throw wrong(asked.origin ? 'origin' : 'allSources', 'invalid_value')
    return programInput(BacklinkTableQuery, {
      ...{ domain, span: spans[asked.span ?? '3m'], table, filter, target },
      ...(asked.at && { at: asked.at }),
      text: asked.search ?? '',
      ...(order && { sort: sortIn(listSorts[table], order.by), descending: order.desc }),
      referrer: asked.referrer,
      anchor: asked.anchor === '' ? null : asked.anchor,
      minAuthority: asked.authorityMin,
      maxAuthority: asked.authorityMax,
      kind: asked.linkKind,
      place: asked.place,
      origin: asked.origin,
      others: asked.allSources,
      maxSpam: asked.spamMax,
      mark: asked.flag,
    })
  }
const modulesOf = {
  domains: ['referrers'],
  links: ['links'],
  anchors: ['anchors', 'links'],
  pages: ['linkPages', 'links'],
} as const satisfies Record<BacklinkTableName, readonly ProfileModule[]>
// A saved list names fewer links than the overview counts, and lost ones stay in it. Without a
// word both numbers read like a contradiction.
function noteOf({ table, counts, overview }: BacklinkTable, asked: Asked) {
  const { target, authorityMin, authorityMax, spamMax, flag, referrer, anchor } = asked
  const { linkKind, place, origin, allSources } = asked
  const narrowed = [target, authorityMin, authorityMax, spamMax, flag, referrer, anchor]
  if ([...narrowed, linkKind, place, origin, allSources].some((value) => value !== undefined))
    return null
  const [all = 0, lost = 0] = [counts.all, counts.lost]
  const live = all - lost
  const [name, known, here] = {
    domains: ['linking domains', overview?.domains, live] as const,
    links: ['links', overview?.links, live] as const,
    anchors: ['', undefined, 0] as const,
    pages: ['broken pages', overview?.brokenPages, counts.broken ?? 0] as const,
  }[table]
  const notes = [
    ...(lost ? [`These ${all} ${name} include ${lost} lost, ${live} still link.`] : []),
    ...(overview && known != null && known !== here
      ? [
          `backlinks_get counts ${known} ${name} (${overview.date}) from all known links, this saved list names ${here}.`,
        ]
      : []),
  ]
  return notes.join(' ') || null
}
const groupsOf = ({ groups }: BacklinkTable) => ({
  ...{ authority: groups?.bands ?? [], linkKinds: groups?.kinds ?? {}, places: groups?.places ?? {} },
})
type Row<T extends BacklinkTableName> = Extract<BacklinkTable, { table: T }>['rows'][number]
async function rowsOf<T extends BacklinkTableName>(call: Call, table: T, asked: Asked) {
  const query = tableQuery(table)(call, asked)
  const service = backlinkService(call.db)
  let found!: BacklinkTable
  const { items, total, next } = await pages(
    call.page,
    100,
    async (page) => {
      const batch = await service.table(call.actor, call.site.id, { ...query, page, size: 100 })
      if (found && !sameBacklinkList(found, batch)) throw new Fault('conflict')
      found = batch
      return { items: found.rows as Row<T>[], total: found.total }
    },
    100,
  )
  return {
    items,
    found,
    head: {
      listId: found.listId,
      domain: found.domain,
      day: found.date,
      reported: found.reported,
      ...(found.table === 'links' && found.referrer && { referrer: found.referrer }),
      counts: found.counts,
      note: noteOf(found, asked),
    },
    frame: {
      total,
      next,
      asOf: time(found.date),
      source: bought,
      missing: [
        ...(await lacking(
          call,
          group,
          [found.domain],
          { items: !found.date && modulesOf[table] },
          !found.date,
        )),
        ...(found.denied
          ? [
              {
                fields: [table === 'domains' ? 'items.visits' : 'items.redirectTo'],
                reason: 'no_right' as const,
              },
            ]
          : []),
      ],
      link,
    },
  }
}
export const domains = capability({
  id: 'backlinks.domains',
  right: 'read',
  paged: true,
  brief: ['domain', 'state', 'authority', 'links', 'first', 'target', 'flag'],
  title: { de: 'Verlinkende Domains', en: 'Linking domains' },
  text: {
    de: 'Domains, die verlinken, mit Autorität, Links, Spamwert, Zielseite und eigener Bewertung. savedLinks null heißt: ihre Links sind noch nicht geholt.',
    en: 'Domains that link, with authority, links, spam value, target page and what somebody decided about them. savedLinks null: their links were not fetched yet.',
  },
  input: DomainsInput,
  output: LinkingDomains,
  rest: { method: 'GET', path: '/backlinks/domains' },
  untrusted: ['items.note', 'items.target'],
  example: { domain, filter: 'all', sort: '-authority' },
  async run(call, asked) {
    const { items, found, head, frame } = await rowsOf(call, 'domains', asked)
    return {
      data: {
        ...head,
        groups: { ...groupsOf(found), origins: found.groups?.origins ?? null },
        items: items.map((row) => ({
          domain: row.domain,
          state: row.state,
          authority: row.authority,
          links: row.links,
          nofollow: row.nofollow,
          spam: row.spam,
          first: row.first,
          savedLinks: row.saved?.links ?? null,
          broken: row.broken,
          target: row.saved?.target ?? null,
          targets: row.saved?.targets ?? null,
          origins: row.origins ?? null,
          visits: row.visits ?? null,
          flag: row.mark?.flag ?? null,
          note: row.mark?.note ?? null,
        })),
      },
      ...frame,
    }
  },
})
export const links = capability({
  id: 'backlinks.links',
  right: 'read',
  paged: true,
  usual: 15,
  brief: ['from', 'to', 'anchor', 'state', 'first', 'follow', 'authority'],
  title: { de: 'Einzelne Links', en: 'Single links' },
  text: {
    de: 'Einzelne Links mit Quelle, Ziel, Linktext, Follow und Status der Zielseite.',
    en: 'Single links with source, target, anchor text, follow and the status of the target page.',
  },
  input: SingleLinksInput,
  output: Links,
  rest: { method: 'GET', path: '/backlinks/links' },
  untrusted: [
    ...['items.from', 'items.anchor', 'items.to', 'items.type', 'items.place'],
    'items.redirectTo',
    ...['groups.targets.to', 'groups.anchors.anchor'],
  ],
  example: { domain, filter: 'follow' },
  async run(call, asked) {
    const { items, found, head, frame } = await rowsOf(call, 'links', asked)
    // A tool names the first one only: long addresses would take the place of links.
    const first = <T>(rows: T[] = []) => (call.channel === 'mcp' ? rows.slice(0, 1) : rows)
    return {
      data: {
        ...head,
        groups: {
          ...groupsOf(found),
          targets: first(found.groups?.targets),
          anchors: first(found.groups?.anchors),
        },
        items: items.map((row) => ({
          from: row.from,
          to: row.to,
          anchor: row.anchor,
          ...(row.redirectTo && { redirectTo: row.redirectTo }),
          state: row.state,
          follow: row.follow,
          authority: row.domainAuthority ?? row.authority,
          status: row.status,
          first: row.first,
          seen: row.seen,
          type: row.type,
          place: row.position,
          country: row.country,
          spam: row.spam,
        })),
      },
      ...frame,
    }
  },
})
export const anchors = capability({
  id: 'backlinks.anchors',
  right: 'read',
  paged: true,
  brief: ['anchor', 'kind', 'links', 'domains'],
  title: { de: 'Linktexte', en: 'Anchor texts' },
  text: {
    de: 'Linktexte mit Art, Zahl der Links und verlinkenden Domains.',
    en: 'Anchor texts with kind, number of links and linking domains.',
  },
  input: TableInput,
  output: Anchors,
  rest: { method: 'GET', path: '/backlinks/anchors' },
  untrusted: ['items.anchor'],
  example: { domain },
  async run(call, asked) {
    const { items, head, frame } = await rowsOf(call, 'anchors', asked)
    return { data: { ...head, items }, ...frame }
  },
})
export const linkedPages = capability({
  id: 'backlinks.pages',
  right: 'read',
  paged: true,
  brief: ['url', 'links', 'domains', 'status'],
  title: { de: 'Verlinkte Seiten', en: 'Linked pages' },
  text: {
    de: 'Verlinkte Seiten der Domain mit Links, Domains und Status. filter broken zeigt Links ins Leere.',
    en: 'Linked pages of the domain with links, domains and status. filter broken shows links that lead nowhere.',
  },
  input: TableInput,
  output: LinkedPages,
  rest: { method: 'GET', path: '/backlinks/pages' },
  untrusted: ['items.url', 'items.redirectTo'],
  example: { domain },
  async run(call, asked) {
    const { items, head, frame } = await rowsOf(call, 'pages', asked)
    return { data: { ...head, items }, ...frame }
  },
})
export const changeQuery = (
  call: Call,
  { authorityMin, of, state, ...asked }: z.output<typeof LinkChangesInput>,
) =>
  programInput(LinkChangeQuery, {
    ...{ domain: asked.domain ?? own(call), of, state },
    ...daysOf(call, asked),
    authority: range('authority', authorityMin, undefined),
  })
export const changes = capability({
  id: 'backlinks.changes',
  right: 'read',
  paged: true,
  usual: 15,
  brief: ['state', 'domain', 'from', 'to', 'first', 'authority'],
  title: { de: 'Neue und verlorene Links', en: 'New and lost links' },
  text: {
    de: 'Domains oder Links, die zwischen zwei gespeicherten Listen hinzukamen oder verschwanden, ohne Zeitraum zwischen den letzten beiden vollständigen. Bei Domains stehen from und to für einen gespeicherten Link. proof sagt, ob das belegt ist. Unbekannt heißt nicht unverändert.',
    en: 'Domains or links that came or went between two saved lists, without a period between the last two complete ones. For domains, from and to are one saved link of theirs. proof tells whether that is certain. Unknown is not unchanged.',
  },
  input: LinkChangesInput,
  output: LinkChanges,
  rest: { method: 'GET', path: '/backlinks/changes' },
  untrusted: ['items.from', 'items.anchor', 'items.to'],
  example: { domain, of: 'domains', period: '3m' },
  async run(call, asked) {
    const query = changeQuery(call, asked)
    const found = await linkInsightService(call.db).changes(call.actor, call.site.id, {
      ...query,
      ...paging(call),
    })
    const { period, gap } = comparedLists(found, ['items', 'counts'])
    return {
      data: {
        domain: found.domain,
        of: found.of,
        earlier: found.earlier,
        later: found.later,
        proof: found.unknown ?? ('proven' as const),
        counts: found.counts,
        items: found.rows,
      },
      ...(period && { period }),
      total: found.total,
      next: found.nextCursor,
      asOf: time(found.later?.day),
      source: bought,
      missing: [
        ...gap,
        ...(await lacking(
          call,
          group,
          [found.domain],
          { items: !found.later && modulesOf[found.of] },
          !found.later,
        )),
      ],
      link,
    }
  },
})
export const sourceQuery = (_: Call, { filter, search, sort }: z.output<typeof SourcesInput>) => {
  const order = sort && sorted(sort)
  return programInput(BacklinkMergedQuery, {
    ...{ filter, text: search },
    ...(order && { sort: sortIn(listSorts.sources, order.by), descending: order.desc }),
  })
}
export const sources = capability({
  id: 'backlinks.sources',
  right: 'read',
  paged: true,
  brief: ['domain', 'state', 'origins', 'authority', 'links'],
  title: { de: 'Alle Quellen zusammen', en: 'All sources together' },
  text: {
    de: 'Verlinkende Domains der Website aus Marktdaten, Search Console und eigenen Besuchern, jede einmal.',
    en: 'Linking domains of the website from market data, Search Console and own visitors, each once.',
  },
  input: SourcesInput,
  output: Sources,
  rest: { method: 'GET', path: '/backlinks/sources' },
  example: { filter: 'all' },
  async run(call, asked) {
    const query = sourceQuery(call, asked)
    const service = backlinkService(call.db)
    let found!: Awaited<ReturnType<typeof service.merged>>
    const { items, total, next } = await pages(
      call.page,
      100,
      async (page) => {
        found = await service.merged(call.actor, call.site.id, { ...query, page, size: 100 })
        return { items: found.rows, total: found.total }
      },
      100,
    )
    const { links, search, visits } = found.sources
    const market = await lacking(
      call,
      group,
      [own(call)],
      { 'sources.links': !links.date && ['referrers'] },
      !found.total,
    )
    return {
      data: {
        sources: {
          links: { day: links.date, domains: links.domains },
          search: { day: search.date, domains: search.domains },
          visits: { from: visits.from, to: visits.to, domains: visits.domains },
        },
        counts: found.counts,
        items: items.map((row) => ({
          domain: row.domain,
          state: row.state,
          origins: row.origins,
          authority: row.authority,
          links: row.links,
          visits: row.visits,
          first: row.first,
          last: row.last,
        })),
      },
      total,
      next,
      asOf: newest([links.date, search.date, visits.to]),
      source: 'mixed',
      missing: [
        ...market,
        ...(search.date ? [] : [{ fields: ['sources.search'], reason: 'not_measured' as const }]),
        ...(visits.denied || !visits.connected
          ? [
              {
                fields: ['sources.visits'],
                reason: visits.denied ? ('no_right' as const) : ('not_connected' as const),
              },
            ]
          : []),
      ],
      link,
    }
  },
})
export const unlinkedQuery = (
  _: Call,
  { span = '1m', search, clicksMin, sort }: z.output<typeof UnlinkedInput>,
) => {
  const order = sort && sorted(sort)
  return programInput(UnlinkedPageQuery, {
    ...{ span: spans[span], search, minClicks: clicksMin },
    ...(order && {
      sort: sortIn(listSorts.unlinked, order.by),
      direction: order.desc ? 'desc' : 'asc',
    }),
  })
}
const why = {
  searchConsole: 'not_connected',
  searchPeriod: 'not_measured',
  searchRight: 'no_right',
} as const
export const unlinked = capability({
  id: 'backlinks.unlinked_pages',
  right: 'read',
  paged: true,
  title: { de: 'Seiten ohne Links', en: 'Pages without links' },
  text: {
    de: 'Seiten der Website mit Klicks aus Google, auf die keine andere Domain verlinkt. Braucht das Leserecht für die Search Console.',
    en: 'Pages of the website with clicks from Google that no other domain links to. Needs the right to read the Search Console.',
  },
  input: UnlinkedInput,
  output: UnlinkedPages,
  rest: { method: 'GET', path: '/backlinks/unlinked-pages' },
  untrusted: ['items.url'],
  example: { span: '1m' },
  async run(call, asked) {
    const found = await linkInsightService(call.db).unlinkedPages(call.actor, call.site.id, {
      ...unlinkedQuery(call, asked),
      ...paging(call),
    })
    const search = found.missing.find((name) => name !== 'links')
    return {
      data: {
        linkDay: found.linkDay,
        partial: found.partial,
        items: found.rows.map(({ page, clicks, impressions }) => ({ url: page, clicks, impressions })),
      },
      ...(found.period && { period: { period: found.period } }),
      total: found.total,
      next: found.nextCursor,
      asOf: time(found.linkDay),
      source: 'mixed',
      missing: [
        ...(search ? [{ fields: ['items'], reason: why[search] }] : []),
        ...(await lacking(
          call,
          group,
          [own(call)],
          { linkDay: !found.linkDay && ['links'] },
          !found.linkDay,
        )),
      ],
      link,
    }
  },
})
