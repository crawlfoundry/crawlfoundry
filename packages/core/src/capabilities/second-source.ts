import type { Missing } from '@crawlfoundry/contracts/agent/common'
import { sample as links, SecondLinks, SecondLinksInput } from '@crawlfoundry/contracts/agent/backlinks'
import {
  sample as domains,
  SecondDomain,
  SecondDomainInput,
} from '@crawlfoundry/contracts/agent/domains'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { addresses, agentContext } from '../index.ts'
import { domainInsightService } from '../domain-insights.ts'
import { linkDataService } from '../link-insights.ts'
import { wrong } from './execute.ts'
import { own } from './market.ts'
import { fitted } from './paging.ts'
import { capability, connecting, type Call } from './registry.ts'

// What the second supplier of SEO data adds (docs/adr/0022-data-suppliers.md). Without the consent of
// the operator its values stay in the app, and the answer says so.

type Row = { id: string; volume: number | null }
// Whether figures are missing in the answer because the second supplier has them. open: some
// keywords have no figures. rows: the keywords of the answer, all of the website if left out.
export async function secondHeld(
  { db, actor, site, leading }: Pick<Call, 'db' | 'actor' | 'site' | 'leading'>,
  open: boolean,
  rows?: readonly Row[],
) {
  if (!(await leading('keywordMetrics')) || rows?.length === 0) return false
  const ids = rows?.map(({ id }) => id) ?? null
  const held = await agentContext.withheldSecond(db, actor, site.id, ids)
  const empty = rows && new Set(rows.flatMap(({ id, volume }) => (volume === null ? [id] : [])))
  return held.some(({ id, leads }) => leads || (empty ? empty.has(id) : open))
}

// Why the lists of the second supplier are null.
function lacking<P extends string>(
  connected: boolean,
  missing: readonly P[],
  withheld: readonly P[],
  names: Record<P, string>,
): Missing[] {
  const fields = (parts: readonly P[]) => parts.map((part) => names[part])
  if (!connected && missing.length) return [{ fields: fields(missing), reason: 'not_configured' }]
  const closed = missing.filter((part) => withheld.includes(part))
  const open = missing.filter((part) => !withheld.includes(part))
  return [
    ...(closed.length
      ? [{ fields: fields(closed), reason: 'not_shared' as const, next: connecting.second }]
      : []),
    ...(open.length ? [{ fields: fields(open), reason: 'not_measured' as const }] : []),
  ]
}
const latest = (parts: readonly ({ observedAt: number } | null)[]) =>
  Math.max(0, ...parts.map((part) => part?.observedAt ?? 0)) || null
const known = { source: 'purchased', origin: 'seranking' } as const

const domainFields = {
  overview: 'totals',
  keywords: 'keywords',
  competitors: 'rivals',
  history: 'history',
} as const
export const secondDomain = capability({
  id: 'domains.second_source',
  own: ['strategist'],
  right: 'read',
  title: { de: 'Domaindaten der zweiten Quelle', en: 'Domain data of the second source' },
  text: {
    de: 'Was der zweite Datenanbieter zu einer Domain in einem Land gespeichert hat: Keywords, Traffic, Wettbewerber und Verlauf. Nie mit den Werten der anderen Ansichten verrechnen.',
    en: 'What the second data supplier brought about a domain in one country: keywords, traffic, rivals and history. Never mix it with the figures of the other views.',
  },
  input: SecondDomainInput,
  output: SecondDomain,
  rest: { method: 'GET', path: '/domains/{domain}/second-source' },
  untrusted: ['keywords.rows.keyword', 'keywords.rows.url', 'rivals.rows.domain'],
  example: { domain: domains.domain, market: 'DE' },
  async run(call, { domain = own(call), market }) {
    const connected = (await call.leading('domainSnapshot')) !== undefined
    const service = domainInsightService(call.db)
    const query = { domain, market }
    const { data, withheld } = await service.suppliedShared(call.actor, call.site.id, query)
    const { overview, keywords, competitors, history } = data
    const parts = { overview, keywords, competitors, history }
    const missing = (['overview', 'keywords', 'competitors', 'history'] as const).filter(
      (part) => !parts[part],
    )
    return {
      data: fitted(call.channel, 'usual', 100, (rows) => ({
        ...query,
        totals: overview && { measuredAt: instant(overview.observedAt), ...overview.value },
        keywords: keywords && {
          measuredAt: instant(keywords.observedAt),
          total: keywords.value.length,
          skipped: keywords.skipped,
          rows: keywords.value.slice(0, rows),
        },
        rivals: competitors && {
          measuredAt: instant(competitors.observedAt),
          total: competitors.value.length,
          skipped: competitors.skipped,
          rows: competitors.value.slice(0, Math.min(rows, 50)),
        },
        history: history && {
          measuredAt: instant(history.observedAt),
          skipped: history.skipped,
          months: history.value,
        },
      })),
      ...(missing.length < 4 && known),
      asOf: latest(Object.values(parts)),
      missing: lacking(connected, missing, withheld, domainFields),
      link: addresses.sitePaths.domain,
    }
  },
})

const linkFields = {
  summary: 'totals',
  links: 'links',
  domains: 'domains',
  anchors: 'anchors',
  history: 'history',
} as const
export const secondLinks = capability({
  id: 'backlinks.second_source',
  right: 'read',
  title: { de: 'Backlinks der zweiten Quelle', en: 'Backlinks of the second source' },
  text: {
    de: 'Was der zweite Datenanbieter zu den Links einer Domain gespeichert hat. inlinkRank ist seine eigene Skala.',
    en: 'What the second data supplier brought about the links of a domain. inlinkRank is on its own scale.',
  },
  input: SecondLinksInput,
  output: SecondLinks,
  rest: { method: 'GET', path: '/backlinks/second-source' },
  untrusted: [
    'links.rows.from',
    'links.rows.to',
    'links.rows.anchor',
    'links.rows.title',
    'anchors.rows.anchor',
  ],
  example: { domain: links.domain, part: 'links' },
  async run(call, { domain = own(call), part, skip }) {
    if (skip && !part) throw wrong('part', 'required')
    const connected = (await call.leading('marketLinks')) !== undefined
    const { data, withheld } = await linkDataService(call.db).shared(call.actor, call.site.id, {
      domain,
      limit: part ? 50 : 5,
      ...(skip && { cursor: String(skip) }),
    })
    const list = <T, R>(
      name: Exclude<keyof typeof linkFields, 'summary'>,
      found:
        | (Pick<
            NonNullable<typeof data.history>,
            'observedAt' | 'total' | 'skipped' | 'nextCursor' | 'listId'
          > & {
            rows: T[]
          })
        | null,
      row: (value: T) => R,
    ) =>
      found && (!part || part === name)
        ? {
            listId: found.listId,
            measuredAt: instant(found.observedAt),
            total: found.total,
            skipped: found.skipped,
            rows: found.rows.map(row),
            next: found.nextCursor === null ? null : Number(found.nextCursor),
          }
        : null
    const { summary } = data
    const missing = data.missing.filter((name) => !part || name === part || name === 'summary')
    const shown = [summary, data.links, data.domains, data.anchors, data.history]
    return {
      data: {
        domain,
        scale: summary || data.links ? ('seranking' as const) : null,
        totals: summary && {
          measuredAt: instant(summary.observedAt),
          links: summary.backlinks,
          linkingDomains: summary.refdomains,
          inlinkRank: summary.inlink_rank,
        },
        links: list('links', data.links, ({ inlink_rank, alsoFirst = false, ...link }) => ({
          ...link,
          ...{ inlinkRank: inlink_rank, alsoFirst },
        })),
        domains: list('domains', data.domains, ({ refdomain, backlinks, firstSeen }) => ({
          domain: refdomain,
          links: backlinks,
          firstSeen,
        })),
        anchors: list('anchors', data.anchors, ({ anchor, backlinks }) => ({
          anchor,
          links: backlinks,
        })),
        history: list('history', data.history, ({ date, ...day }) => ({ day: date, ...day })),
      },
      ...(shown.some(Boolean) && known),
      asOf: latest(shown),
      missing: lacking(
        connected || (call.actor.kind === 'chat' && withheld.length > 0),
        missing,
        withheld,
        linkFields,
      ),
      link: addresses.sitePaths.backlinks,
    }
  },
})
