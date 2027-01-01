import type { z } from 'zod'
import { instant, type Missing } from '@crawlfoundry/contracts/agent/common'
import {
  ComparedDomains,
  CompareDomainsInput,
  DomainItems,
  DomainOnly,
  DomainOverview,
  DomainPeriod,
  DomainsInput,
  DomainStatus,
  DomainSummary,
  DomainSuggestions,
  RecentDomains,
  RecentInput,
  figureNames,
  History,
  HistoryInput,
  Market,
  Opportunities,
  OpportunitiesInput,
  Rankings,
  sample,
} from '@crawlfoundry/contracts/agent/domains'
import { partOf } from '@crawlfoundry/contracts/agent/market'
import type { DomainOverviewAnswer, KeywordRow } from '@crawlfoundry/contracts/domain-insights'
import { difficultyBounds, volumeBounds } from '@crawlfoundry/contracts/domain-view'
import type {
  DomainModules,
  DomainStatus as Status,
  ProfileModule,
} from '@crawlfoundry/contracts/domain-profile'
import type { Market as Place } from '@crawlfoundry/contracts/keywords'
import { sortBy } from '@crawlfoundry/contracts/market-insights'
import { addresses } from '../index.ts'
import { competitorInsightService } from '../competitor-insights.ts'
import { domainInsightService } from '../domain-insights.ts'
import { domainProfileService } from '../domain-profile.ts'
import { siteMarket as defaultMarket, withheldMarket } from '../market-access.ts'
import {
  basis,
  intervalFor,
  keptLists,
  lacking,
  marketOf,
  newest,
  own,
  paging,
  placeOf,
  portion,
  short,
  unlessClosed,
} from './market.ts'
import { periodOf, reach } from './paging.ts'
import { capability, type Call } from './registry.ts'

// Views of one domain and of several side by side (docs/domain-profile.md).

export const { domain: home, domainTab } = addresses.sitePaths
type Asked = {
  domain?: string | undefined
  market?: Place['market'] | undefined
  language?: Place['language'] | undefined
}
export const scope = (call: Call, asked: Asked) => ({
  domain: asked.domain ?? own(call),
  market: marketOf(asked),
})
export const { domain } = sample
export const read = { right: 'read' as const, source: 'purchased' as const }
export const words = 'keywords' as const

export const movesOf = (row: KeywordRow) => ({
  move: row.change?.state ?? null,
  change: row.change?.by ?? null,
})
const bandsOf = (bands: number[] | null) =>
  bands && {
    top3: short(bands[0] ?? 0),
    top10: short(bands[1] ?? 0),
    top20: short(bands[2] ?? 0),
    top50: short(bands[3] ?? 0),
    top100: short(bands[4] ?? 0),
  }
const ranges = (rows: readonly { keywords: number }[], bounds: readonly number[]) =>
  rows.map(({ keywords }, i) => {
    const max = bounds[i] ?? Infinity
    return { min: i ? (bounds[i - 1] ?? 0) + 1 : 0, max: Number.isFinite(max) ? max : null, keywords }
  })
const intentsOf = (rows: z.output<typeof DomainOverviewAnswer>['intents']) =>
  rows.map((row) => ({ ...row, share: portion(row.share) }))
const figuresOf = ({ figures }: Pick<z.output<typeof DomainOverviewAnswer>, 'figures'>) =>
  figures.map(({ key, value, change, from, to }) => ({
    name: figureNames[key],
    value: short(value),
    change: short(change),
    from,
    to,
  }))
export const totals = ['totals', 'history'] as const
export const linkTotals = ['linkTotals', 'linkHistory', 'linkDays'] as const
export function missingPageMoves(
  rows: { up: number | null; down: number | null }[],
  name: 'items' | 'pages',
): Missing[] {
  const fields = (['up', 'down'] as const).flatMap((key) =>
    rows.some((row) => row[key] === null) ? [name + '.' + key] : [],
  )
  return fields.length ? [{ fields, reason: 'not_delivered' }] : []
}
function missingMoves(movements: z.output<typeof DomainOverviewAnswer>['movements']): Missing[] {
  if (!movements) return []
  const fields = Object.entries(movements).flatMap(([key, value]) =>
    value === null ? ['movements.' + key] : [],
  )
  return fields.length ? [{ fields, reason: 'not_delivered' }] : []
}
const emptyFigures = ({ figures }: Pick<z.output<typeof DomainOverviewAnswer>, 'figures'>) =>
  Object.fromEntries(
    figures.map(({ key, value }) => [
      'figures.' + figureNames[key],
      value === null && (['authority', 'domains', 'links'].includes(key) ? linkTotals : totals),
    ]),
  )

// Every part of the domain with its state. Links are left out where the website has none.
async function statusOf(call: Call, domain: string, market: Place) {
  const service = domainProfileService(call.db)
  const { actor, site } = call
  const query = { domain, market }
  const keywords = await service.status(actor, site.id, { ...query, group: 'keywords' })
  const links = await unlessClosed(service.status(actor, site.id, { ...query, group: 'backlinks' }))
  const parts = [...keywords.modules, ...(links?.modules ?? [])]
  const held = new Set(
    (await withheldMarket(call.db, actor, site.id, words, [domain])).map(({ module }) => module),
  )
  const stateOf = ({ state, module }: z.output<typeof Status>['modules'][number]) =>
    state === 'missing' && held.has(module) ? ('not_shared' as const) : state
  const missing: Missing[] = links ? [] : [{ fields: ['parts'], reason: 'no_right' }]
  return {
    parts: parts.map((part) => ({ ...part, part: partOf[part.module], state: stateOf(part) })),
    missing,
  }
}
export const siteMarket = (key: string): Place => {
  const { market, language } = placeOf(key)
  return marketOf({ market, language } as Asked)!
}

export const list = capability({
  id: 'domains.list',
  own: ['strategist'],
  right: read.right,
  paged: true,
  title: { de: 'Domains mit gespeicherten Daten', en: 'Domains with saved data' },
  text: {
    de: 'Alle Domains, zu denen Daten gespeichert sind, mit Tag, Land und Teilen.',
    en: 'All domains with saved data, with day, country and parts.',
  },
  input: DomainsInput,
  output: DomainItems,
  rest: { method: 'GET', path: '/domains' },
  example: {},
  async run(call, { search }) {
    const { db, actor, site } = call
    const { rows, total, nextCursor } = await domainInsightService(db).list(actor, site.id, {
      ...paging(call),
      search,
    })
    return {
      data: {
        items: rows.map((row) => ({
          ...row,
          parts: row.parts.flatMap((name) => partOf[name as ProfileModule] ?? []),
        })),
      },
      total,
      next: nextCursor,
      asOf: newest(rows.map(({ day }) => day)),
      source: read.source,
      missing: await keptLists(call, words),
      link: home,
    }
  },
})
function suggestion({ domain, day, parts, visits, trend }: NonNullable<DomainModules['items']>[number]) {
  return {
    domain,
    day,
    parts: parts.map(({ module, ...rest }) => ({ part: partOf[module], ...rest })),
    visits,
    trend,
  }
}
async function overviewNotes(call: Call, rows: { domain: string; day: string | null }[]) {
  const domains = rows.map((row) => row.domain)
  const held = domains.length
    ? await withheldMarket(call.db, call.actor, call.site.id, words, domains)
    : []
  return {
    asOf: newest(rows.map((r) => r.day)),
    missing: held.length ? [{ fields: ['items'], reason: 'not_shared' as const }] : [],
    source: 'mixed' as const,
    link: home,
  }
}
export const recent = capability({
  id: 'domains.recent',
  right: read.right,
  title: { de: 'Zuletzt angesehene Domains', en: 'Recently viewed domains' },
  text: {
    de: 'Zeigt die letzten 20 Domains, die du auf dieser Website geöffnet hast. Kostenlos.',
    en: 'The last 20 domains you opened on this website, newest first. Free.',
  },
  input: RecentInput,
  output: RecentDomains,
  rest: { method: 'GET', path: '/domains/recent' },
  example: {},
  async run(call, asked) {
    const { db, actor, site } = call
    const market = marketOf(asked) ?? (await defaultMarket(db, actor, site.id))
    const { items } = await domainProfileService(db).recent(actor, site.id, { market })
    return {
      data: { items: items.map((row) => ({ ...suggestion(row), opened: instant(row.opened) })) },
      ...(await overviewNotes(call, items)),
    }
  },
})
export const modules = capability({
  id: 'domains.modules',
  right: read.right,
  title: { de: 'Datenstand vergleichen', en: 'Compare saved data' },
  text: {
    de: 'Zeigt den Stand für bis zu 20 Domains. Den Preis für eine Domain siehst du mit domains_preview.',
    en: 'Saved parts for up to 20 domains. Use domains_preview for the price of one domain.',
  },
  input: CompareDomainsInput,
  output: DomainSuggestions,
  rest: { method: 'GET', path: '/domains/modules' },
  example: { domains: [domain, 'radhaus.example'] },
  async run(call, { domains, ...place }) {
    const { db, actor, site } = call
    const market = marketOf(place) ?? (await defaultMarket(db, actor, site.id))
    const found = await domainProfileService(db).modules(actor, site.id, {
      domains,
      market,
      group: words,
      summaryOnly: true,
    })
    const items = (found.items ?? []).map(suggestion)
    return { data: { items }, ...(await overviewNotes(call, items)) }
  },
})

export const compare = capability({
  id: 'domains.compare',
  own: ['strategist'],
  right: read.right,
  title: { de: 'Domains vergleichen', en: 'Compare domains' },
  text: {
    de: 'Stellt bis zu 20 Domains mit Traffic, Keywords, Wert, Autorität und Links nebeneinander. Nur gespeicherte Daten, kostenlos.',
    en: 'Puts up to 20 domains side by side with traffic, keywords, value, authority and links. Saved data only, free.',
  },
  input: CompareDomainsInput,
  output: ComparedDomains,
  rest: { method: 'GET', path: '/domains/compare' },
  example: { domains: [domain, 'radhaus.example'] },
  async run(call, { domains, ...place }) {
    const { db, actor, site } = call
    const { rows, market } = await competitorInsightService(db).market(actor, site.id, {
      market: marketOf(place),
      domains,
    })
    // A domain without saved key figures may still have a saved keyword or page list. Its
    // figures are then the ones domains_get names.
    const insights = domainInsightService(db)
    const full = await Promise.all(
      rows.map(async (row) => {
        if (row.day || row.linkDay) return row
        const wanted = scope(call, { domain: row.domain, ...place })
        const { parts, figures } = await insights.overview(actor, site.id, wanted)
        const of = (name: string) => figures.find(({ key }) => key === name)?.value ?? null
        const day =
          parts
            .map((part) => part.day)
            .sort()
            .at(-1) ?? null
        return { ...row, day, traffic: of('traffic'), keywords: of('keywords'), valueUsd: of('value') }
      }),
    )
    const known = full.filter((row) => row.day || row.linkDay)
    const middle = (values: (number | null)[]) => {
      const all = values.filter((value) => value !== null).sort((a, b) => a - b)
      const half = all.length / 2
      const [low, high] = [all[Math.ceil(half) - 1], all[Math.floor(half)]]
      return low === undefined || high === undefined ? null : short((low + high) / 2)
    }
    const unknown = full.filter((row) => !known.includes(row)).map((row) => row.domain)
    // Fields a compared domain has no value for, with the parts that would fill them.
    type Field = 'traffic' | 'keywords' | 'valueUsd' | 'authority' | 'domains' | 'links'
    type Modules = readonly ProfileModule[]
    const holes = (of: 'keywords' | 'backlinks', modules: Modules, names: [Field, string][]) => {
      const empty = (field: Field) => known.filter((row) => row[field] === null)
      const open = new Set(names.flatMap(([field]) => empty(field).map((row) => row.domain)))
      const fields = names.map(([field, name]): [string, Modules | false] => [
        'items.' + name,
        empty(field).length > 0 && modules,
      ])
      return lacking(call, of, [...open], Object.fromEntries(fields), false)
    }
    return {
      data: {
        ...placeOf(market),
        median: {
          traffic: middle(known.map((row) => row.traffic)),
          keywords: middle(known.map((row) => row.keywords)),
        },
        items: sortBy(known, (row) => row.traffic, true).map((row) => ({
          domain: row.domain,
          own: row.own,
          day: row.day ?? row.linkDay,
          traffic: short(row.traffic),
          keywords: row.keywords,
          valueUsd: short(row.valueUsd),
          authority: row.authority,
          linkingDomains: row.domains,
          links: row.links,
        })),
        unknown,
      },
      asOf: newest(known.flatMap((row) => [row.day, row.linkDay])),
      source: read.source,
      coverage: { known: known.length, total: rows.length },
      missing: [
        ...(await lacking(
          call,
          words,
          unknown,
          { items: ['totals', 'rivals', 'history', 'linkTotals'] },
          !known.length,
        )),
        ...(await holes(words, totals, [
          ['traffic', 'traffic'],
          ['keywords', 'keywords'],
          ['valueUsd', 'valueUsd'],
        ])),
        ...(await holes('backlinks', linkTotals, [
          ['authority', 'authority'],
          ['domains', 'linkingDomains'],
          ['links', 'links'],
        ])),
      ],
      link: home,
    }
  },
})

export const summary = capability({
  id: 'domains.summary',
  own: ['strategist'],
  right: read.right,
  title: { de: 'Domain im Überblick', en: 'Domain in short' },
  text: {
    de: 'Kopfzahlen, Bewegungen, die größten Chancen und welche Teile gespeichert sind. Der beste Anfang.',
    en: 'Key figures, movements, the largest chances and which parts are saved. The best start.',
  },
  input: DomainOnly,
  output: DomainSummary,
  rest: { method: 'GET', path: '/domains/{domain}' },
  untrusted: ['chances.top.phrase'],
  example: { domain },
  async run(call, asked) {
    const { db, actor, site } = call
    const wanted = scope(call, asked)
    const service = domainInsightService(db)
    const found = await service.overview(actor, site.id, wanted)
    const { zones, rows } = await service.opportunities(actor, site.id, { ...wanted, limit: 3 })
    const { parts, missing } = await statusOf(call, wanted.domain, siteMarket(found.market))
    const eurPerUsd = found.figures.some(({ key, value }) => key === 'value' && value !== null)
      ? await call.purchases?.displayRate(actor, site.id)
      : null
    const near = zones.filter(({ zone }) => zone === 'strike' || zone === 'page2')
    const sum = (key: 'keywords' | 'gain') => near.reduce((all, zone) => all + zone[key], 0)
    return {
      data: {
        domain: found.domain,
        ...placeOf(found.market),
        own: found.domain === own(call),
        ...(eurPerUsd && { eurPerUsd }),
        figures: figuresOf(found),
        movements: found.movements,
        chances: found.keywords.length
          ? {
              keywords: sum('keywords'),
              gain: short(sum('gain')),
              top: rows.map(({ phrase, position, gain }) => ({ phrase, position, gain: short(gain) })),
            }
          : null,
        parts: parts
          .filter(({ part }) => part !== 'keyword_gap')
          .map(({ part, state, day }) => ({ part, state, day })),
      },
      asOf: newest(found.parts.map(({ day }) => day)),
      source: read.source,
      missing: [
        ...missing,
        ...missingMoves(found.movements),
        ...(await lacking(
          call,
          words,
          [wanted.domain],
          {
            ...emptyFigures(found),
            movements: found.movements === null && totals,
            chances: !found.keywords.length && ['ranked'],
          },
          !found.parts.length,
        )),
      ],
      link: home,
    }
  },
})
// Why the pages do not add up to the traffic of their domain.
export const pageSum =
  'traffic of pages is estimated in a list of its own, often from another day. Its sum can differ from the traffic of the domain.'
export const overview = capability({
  id: 'domains.overview',
  own: ['strategist'],
  right: read.right,
  title: { de: 'Übersicht einer Domain', en: 'Overview of a domain' },
  text: {
    de: 'Kopfzahlen mit Veränderung im Zeitraum, Verteilung der Positionen, Suchabsicht und die stärksten Keywords, Seiten und Wettbewerber.',
    en: 'Key figures with their change in the period, spread of positions, search intent and the strongest keywords, pages and competitors.',
  },
  input: DomainPeriod,
  output: DomainOverview,
  rest: { method: 'GET', path: '/domains/{domain}/overview' },
  untrusted: ['keywords.phrase', 'pages.url'],
  example: { domain, period: '3m' },
  async run(call, asked) {
    const span = periodOf(call, asked, '3m', reach.window)
    const wanted = scope(call, asked)
    const found = await domainInsightService(call.db).overview(call.actor, call.site.id, {
      ...wanted,
      period: span.period,
    })
    return {
      data: {
        domain: found.domain,
        ...placeOf(found.market),
        parts: basis(found.parts),
        figures: figuresOf(found),
        bands: bandsOf(found.bands),
        movements: found.movements,
        intents: intentsOf(found.intents),
        keywords: found.keywords.slice(0, 5).map((row) => ({
          phrase: row.phrase,
          position: row.position,
          change: row.change?.by ?? null,
          volume: row.volume,
          traffic: short(row.traffic),
        })),
        pages: found.pages
          .slice(0, 5)
          .map(({ url, keywords, traffic }) => ({ url, keywords, traffic: short(traffic) })),
        rivals: found.rivals
          .slice(0, 5)
          .map(({ domain, shared, traffic }) => ({ domain, shared, traffic: short(traffic) })),
        note: found.pages.length ? pageSum : null,
      },
      period: span,
      asOf: newest(found.parts.map(({ day }) => day)),
      source: read.source,
      missing: [
        ...missingMoves(found.movements),
        ...(await lacking(
          call,
          words,
          [wanted.domain],
          {
            ...emptyFigures(found),
            movements: found.movements === null && totals,
            bands: found.bands === null && ['totals', 'ranked'],
            keywords: !found.keywords.length && ['ranked'],
            pages: !found.pages.length && ['pages', 'ranked'],
            rivals: !found.rivals.length && ['rivals'],
          },
          !found.parts.length,
        )),
      ],
      link: home,
    }
  },
})
export const status = capability({
  id: 'domains.status',
  own: ['strategist'],
  right: read.right,
  title: { de: 'Datenstand einer Domain', en: 'State of the data of a domain' },
  text: {
    de: 'Welche Teile gespeichert, veraltet, unterwegs oder gescheitert sind. Vor einem Abruf lesen.',
    en: 'Which parts are saved, out of date, on their way or failed. Read it before you fetch anything.',
  },
  input: DomainOnly,
  output: DomainStatus,
  rest: { method: 'GET', path: '/domains/{domain}/status' },
  example: { domain },
  async run(call, asked) {
    const wanted = scope(call, asked)
    const { market } = await domainInsightService(call.db).changes(call.actor, call.site.id, {
      ...{ ...wanted, from: '2000-01-01', to: '2000-01-02', limit: 1 },
    })
    const { parts, missing } = await statusOf(call, wanted.domain, siteMarket(market))
    return {
      data: {
        domain: wanted.domain,
        ...placeOf(market),
        parts: parts.map(({ orderId, ...part }) => ({
          part: part.part,
          rival: part.rival,
          state: part.state,
          day: part.day,
          fresh: part.fresh,
          partial: part.partial,
          rows: part.rows,
          total: part.total,
          reason: part.reason,
          runId: orderId,
        })),
      },
      missing,
      asOf: newest(parts.map(({ day }) => day)),
      coverage: { known: parts.filter(({ day }) => day).length, total: parts.length },
      link: home,
    }
  },
})

export const chanceQuery = (call: Call, { volumeMin, zone, withoutBrand, ...asked }: ChanceInput) => ({
  ...scope(call, asked),
  zone,
  minVolume: volumeMin,
  withoutBrand,
})
type ChanceInput = z.output<typeof OpportunitiesInput>
export const opportunities = capability({
  id: 'domains.opportunities',
  own: ['strategist'],
  right: read.right,
  paged: true,
  usual: 15,
  title: { de: 'Chancen einer Domain', en: 'Chances of a domain' },
  text: {
    de: 'Keywords knapp hinter den besten Plätzen, nach möglichem Gewinn an Besuchen. Dazu Traffic, den Ergebniselemente wegnehmen.',
    en: 'Keywords just behind the best places, by the visits they could gain. Also the traffic that result page elements take away.',
  },
  input: OpportunitiesInput,
  output: Opportunities,
  rest: { method: 'GET', path: '/domains/{domain}/opportunities' },
  untrusted: ['items.phrase', 'items.url'],
  example: { domain, zone: 'strike' },
  async run(call, asked) {
    const found = await domainInsightService(call.db).opportunities(call.actor, call.site.id, {
      ...chanceQuery(call, asked),
      ...paging(call),
    })
    const { risk, brand } = found
    return {
      data: {
        domain: found.domain,
        ...placeOf(found.market),
        zones: found.zones.map((zone) => ({
          ...zone,
          traffic: short(zone.traffic),
          gain: short(zone.gain),
        })),
        risk: {
          keywords: risk.keywords,
          traffic: short(risk.traffic),
          lost: short(risk.lost),
          share: portion(risk.share),
          types: risk.types.map((type) => ({ ...type, lost: short(type.lost) })),
        },
        // Three digits, so that a tiny share does not read as none.
        brand: { ...brand, share: brand.share === null ? null : Number(brand.share.toPrecision(3)) },
        authorityGap: found.authorityGap,
        items: found.rows.map((row) => ({
          phrase: row.phrase,
          position: row.position,
          url: row.url,
          volume: row.volume,
          difficulty: row.difficulty,
          intent: row.intent,
          traffic: short(row.traffic),
          gain: short(row.gain),
          authorityGap: row.authorityGap,
        })),
      },
      total: found.total,
      next: found.nextCursor,
      asOf: newest(found.parts.map(({ day }) => day)),
      source: read.source,
      missing: await lacking(
        call,
        words,
        [found.domain],
        { items: !found.parts.length && ['ranked'] },
        !found.parts.length,
      ),
      link: domainTab('opportunities'),
    }
  },
})
export const rankings = capability({
  id: 'domains.rankings',
  own: ['strategist'],
  right: read.right,
  title: { de: 'Rankings einer Domain', en: 'Rankings of a domain' },
  text: {
    de: 'Verteilung der Keywords nach Position, Schwierigkeit, Suchvolumen, Suchabsicht und Ergebniselementen, dazu die Seiten mit der größten Bewegung.',
    en: 'Spread of the keywords by position, difficulty, search volume, search intent and result elements, and the pages that moved the most.',
  },
  input: DomainOnly,
  output: Rankings,
  rest: { method: 'GET', path: '/domains/{domain}/rankings' },
  untrusted: ['pages.url'],
  example: { domain },
  async run(call, asked) {
    const found = await domainInsightService(call.db).rankings(
      call.actor,
      call.site.id,
      scope(call, asked),
    )
    const { bands, concentration } = found
    const pages = found.pages.filter(({ up, down }) => up || down).slice(0, 5)
    return {
      data: {
        domain: found.domain,
        ...placeOf(found.market),
        parts: basis(found.parts),
        bands: {
          keywords: bandsOf(bands.keywords),
          volume: bandsOf(bands.volume),
          traffic: bandsOf(bands.traffic),
        },
        movements: found.movements,
        difficulty: ranges(found.difficulty, difficultyBounds),
        volume: ranges(found.volume, volumeBounds),
        intents: intentsOf(found.intents),
        serp: found.serp.map((row) => ({
          ...row,
          traffic: short(row.traffic),
          share: portion(row.share),
        })),
        concentration: concentration && {
          top1: portion(concentration.top1),
          top3: portion(concentration.top3),
          top10: portion(concentration.top10),
        },
        pages: pages.map(({ url, traffic, up, down }) => ({ url, traffic: short(traffic), up, down })),
      },
      asOf: newest(found.parts.map(({ day }) => day)),
      source: read.source,
      missing: [
        ...missingPageMoves(pages, 'pages'),
        ...missingMoves(found.movements),
        ...(await lacking(
          call,
          words,
          [found.domain],
          {
            'bands.keywords': bands.keywords === null && ['totals', 'ranked'],
            movements: found.movements === null && totals,
            intents: !found.intents.length && ['ranked'],
            concentration: concentration === null && ['pages', 'ranked'],
          },
          !found.parts.length,
        )),
      ],
      link: domainTab('rankings'),
    }
  },
})
export const market = capability({
  id: 'domains.market',
  own: ['strategist'],
  right: read.right,
  title: { de: 'Marktumfeld einer Domain', en: 'Market of a domain' },
  text: {
    de: 'Rang und Abstand zum Mittelfeld der Wettbewerber bei Traffic, Keywords, Autorität und Links.',
    en: 'Rank and distance to the middle of the competitors for traffic, keywords, authority and links.',
  },
  input: DomainOnly,
  output: Market,
  rest: { method: 'GET', path: '/domains/{domain}/market' },
  example: { domain },
  async run(call, asked) {
    const found = await domainInsightService(call.db).market(
      call.actor,
      call.site.id,
      scope(call, asked),
    )
    const { standing } = found
    const place = ({ own, median, rank, of }: (typeof standing)['traffic']) => ({
      own: short(own),
      median: short(median),
      rank,
      of,
    })
    return {
      data: {
        domain: found.domain,
        ...placeOf(found.market),
        parts: basis(found.parts),
        source: found.source,
        field: found.field.map(({ domains, traffic, ...row }) => ({
          ...row,
          traffic: short(traffic),
          linkingDomains: domains,
        })),
        standing: {
          keywords: place(standing.keywords),
          traffic: place(standing.traffic),
          authority: place(standing.authority),
          linkingDomains: place(standing.domains),
        },
        gaps: found.gaps,
      },
      asOf: newest(found.parts.map(({ day }) => day)),
      source: read.source,
      missing: await lacking(
        call,
        words,
        found.field.map((row) => row.domain),
        {
          'field.traffic': found.field.some((row) => row.traffic === null) && totals,
          'field.linkingDomains': found.field.some((row) => row.domains === null) && linkTotals,
          gaps: !found.gaps.length && ['gap'],
        },
        found.field.every(
          (row) => row.traffic === null && row.keywords === null && row.domains === null,
        ),
      ),
      link: domainTab('market'),
    }
  },
})
export const historyQuery = (call: Call, { interval, ...asked }: z.output<typeof HistoryInput>) => {
  const { period } = periodOf(call, asked, interval === 'day' ? '1m' : '12m', reach.window)
  if (interval === 'day') intervalFor(period, 'day')
  return { ...scope(call, asked), period, interval: interval ?? 'month' }
}
export const history = capability({
  id: 'domains.history',
  own: ['strategist'],
  right: read.right,
  title: { de: 'Verlauf einer Domain', en: 'History of a domain' },
  text: {
    de: 'Traffic, Keywords, Wert, Anteil der besten Plätze und Links je Monat, Vorjahresvergleich, neue und verlorene Links.',
    en: 'Traffic, keywords, value, share of the best places and links per month, comparison with the year before, new and lost links.',
  },
  input: HistoryInput,
  output: History,
  rest: { method: 'GET', path: '/domains/{domain}/history' },
  example: { domain, period: '12m' },
  async run(call, asked) {
    const query = historyQuery(call, asked)
    const found = await domainInsightService(call.db).history(call.actor, call.site.id, query)
    return {
      data: {
        domain: found.domain,
        ...placeOf(found.market),
        parts: basis(found.parts),
        search: found.search.map((row) => ({
          month: row.day,
          traffic: short(row.traffic),
          keywords: row.keywords,
          valueUsd: short(row.valueUsd),
          top3: portion(row.top3),
          top10: portion(row.top10),
          gained: row.gained,
          lost: row.lost,
          paidTraffic: short(row.paidTraffic),
        })),
        links: found.links.map(({ day, domains, links, authority }) => ({
          day,
          linkingDomains: domains,
          links,
          authority,
        })),
        moves: found.moves,
        yearOverYear: found.yearOverYear.map(({ month, now, before }) => ({
          month,
          now: short(now),
          before: short(before),
        })),
      },
      period: { period: query.period, interval: query.interval },
      asOf: newest(found.parts.map(({ day }) => day)),
      source: read.source,
      missing: await lacking(
        call,
        words,
        [found.domain],
        {
          search: !found.search.length && ['history'],
          links: !found.links.length && (query.interval === 'day' ? ['linkDays'] : ['linkHistory']),
          moves: found.moves === null && ['linkChanges'],
        },
        !found.search.length && !found.links.length,
      ),
      link: domainTab('history'),
    }
  },
})
