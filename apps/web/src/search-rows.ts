import {
  type RecentSearches,
  SearchKind,
  type SearchHit,
  type SearchResults,
} from '@crawlfoundry/contracts/search'
import type { SymbolName } from '@crawlfoundry/ui'
import type { Page, Route, Search } from './context.ts'
import { normalizeDomainInput } from './domain-input.ts'
import type { Label, Locale } from './messages.ts'
import { fit, meant, type Place } from './search-places.ts'
import { areaOpen } from './site-areas.ts'

type Words = Pick<Page, 't' | 'site' | 'data'>
export type SearchRow = {
  key: string
  icon: SymbolName
  name: string
  // What tells rows of one name apart, such as a position or a state.
  detail?: string | undefined
  route: Route
  search: Search
  // An object of the website. Opened once, it is offered again.
  hit?: SearchHit
  // What the keyword research starts with. Nothing is looked up before a click there.
  seed?: string
}
export type SearchGroup = { name: Label; rows: SearchRow[] }

export const kindNames = {
  keyword: 'seekKeywords',
  page: 'seekPages',
  task: 'seekTasks',
  report: 'seekReports',
} as const satisfies Record<SearchKind, Label>
const taskStates = {
  open: 'open',
  declined: 'acRemoved',
  waiting: 'waiting',
  done: 'acDone',
  expired: 'expired',
  fixed: 'fixed',
  still_present: 'still_present',
  not_checked: 'not_checked',
  not_comparable: 'not_comparable',
  improved: 'acDataImproved',
  unchanged: 'acDataUnchanged',
  worse: 'acDataWorse',
} as const satisfies Record<Extract<SearchHit, { kind: 'task' }>['state'], Label>

export const wordsOf = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean)
const named = (words: string[], ...names: (string | null | undefined)[]) => {
  const all = names.join(' ').toLowerCase()
  return words.every((word) => all.includes(word))
}
// The name in pieces. Every second piece is what was typed.
export function marked(name: string, words: string[]) {
  if (!words.length) return [name]
  // The longest first, so a short word never cuts a longer one.
  const parts = words
    .toSorted((a, b) => b.length - a.length)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return name.split(new RegExp('(' + parts.join('|') + ')', 'iu'))
}
export const looksAsked = (text: string) =>
  /\?$/.test(text) ||
  /^(was|wie|wer|wo|wann|warum|wieso|welche[rs]?|wieviel|zeig|vergleich|erklär|what|how|who|where|when|why|which|show|compare|explain)\s+\S/i.test(
    text,
  )

type Found = { row: SearchRow; far: number }
const near = (a: Found, b: Found) => a.far - b.far
const leads = ({ route, search }: SearchRow) => route + JSON.stringify(search)

// What the browser knows itself and shows with the first letter: the places of the app and the
// websites. The kind that fits best stands first, and one kind never fills the list alone.
export function local(
  page: Words,
  places: Record<'seekAreas' | 'seekSettings' | 'seekChecks', Place[]>,
  text: string,
) {
  const typed = meant(text)
  const words = wordsOf(text)
  const sites = page.data.sites
    .filter((s) => named(words, s.domain, s.displayName, s.organization))
    .map((s): Found => ({
      row: {
        ...{ key: 'site' + s.workspaceId, icon: 'globe', name: s.domain, detail: s.organization },
        ...{ route: '/uebersicht', search: { site: s.workspaceId } },
      },
      far: s.domain.startsWith(words[0] ?? '') ? 0.5 : 1.5,
    }))
  const kinds = [
    ...Object.entries(places).map(([name, rows]) => ({
      name: name as Label,
      most: name === 'seekSettings' ? 2 : 3,
      found: rows.flatMap((row): Found[] => {
        const far = fit(typed, row)
        return far === undefined ? [] : [{ row, far }]
      }),
    })),
    { name: 'seekSites' as Label, most: 2, found: sites },
  ].map(({ name, most, found }) => ({
    name,
    found: found
      .toSorted(near)
      // Two names of one page are one way.
      .filter(({ row }, i, all) => all.findIndex((other) => leads(other.row) === leads(row)) === i)
      .slice(0, most),
  }))
  const best = kinds
    .flatMap(({ found }) => found)
    .toSorted(near)
    .slice(0, ownRows)
  return kinds
    .map(({ name, found }) => ({ name, found: found.filter((entry) => best.includes(entry)) }))
    .filter(({ found }) => found.length)
    .toSorted((a, b) => (a.found[0]?.far ?? 0) - (b.found[0]?.far ?? 0))
    .map(({ name, found }): SearchGroup => ({ name, rows: found.map(({ row }) => row) }))
}

// What helps when nothing was found: look the words up as a keyword or the name as a domain.
export function onwards({ t, site }: Words, text: string): SearchRow[] {
  const here = { site: site.workspaceId }
  const domain = normalizeDomainInput(text)
  if (domain)
    return areaOpen(site, '/domain')
      ? [
          {
            ...{ key: 'goDomain', icon: 'globe', name: t('seekDomain', { domain }) },
            ...{ detail: t('domainOverview'), route: '/domain', search: { ...here, term: domain } },
          },
        ]
      : []
  return areaOpen(site, '/keywords')
    ? [
        {
          ...{ key: 'goKeyword', icon: 'search', name: t('seekKeyword', { text }) },
          ...{ route: '/keywords', search: here, seed: text },
        },
      ]
    : []
}

export function hitRow({ t, site }: Words, hit: SearchHit): SearchRow {
  const here = { site: site.workspaceId }
  const base = { key: hit.kind + hit.id, name: hit.name, hit }
  switch (hit.kind) {
    case 'keyword':
      return {
        ...{ ...base, icon: 'trend', route: '/keyword' },
        search: { ...here, term: hit.id, origin: 'database' },
        detail: hit.position === null ? undefined : t('seekPosition', { n: hit.position }),
      }
    case 'page':
      return {
        ...{ ...base, icon: 'pages', route: '/content', search: { ...here, url: hit.id } },
        detail: hit.title ?? undefined,
      }
    case 'task':
      return {
        ...{ ...base, icon: 'jobs', route: '/action', search: { ...here, task: hit.id } },
        detail: t(taskStates[hit.state]),
      }
    case 'report':
      return {
        ...{ ...base, icon: 'chart', route: '/berichte', search: { ...here, entry: hit.id } },
        detail: t(hit.state === 'draft' ? 'rpDraft' : 'rpReady'),
      }
  }
}
// What the server found. While the answer to the next letter is under way the last one stays,
// without the rows the new text no longer names.
export function remote(page: Words, found: SearchResults | undefined, words?: string[]): SearchGroup[] {
  if (!found) return []
  return SearchKind.options.map((kind) => ({
    name: kindNames[kind],
    rows: (found[kind] ?? [])
      .map((hit) => hitRow(page, hit))
      .filter((row) => !words || named(words, row.name, row.detail)),
  }))
}
// At most nine rows below the question, so the list never scrolls. The own ones keep their place
// when the answer of the server arrives. Its groups take turns for what is left.
const mostRows = 9
const ownRows = 5
export function arrange(own: SearchGroup[], answered: SearchGroup[], text: string) {
  const typed = text.toLowerCase()
  const far = ({ rows }: SearchGroup) => {
    const name = rows[0]?.name.toLowerCase()
    return name === typed ? 0 : name?.startsWith(typed) ? 1 : 2
  }
  const found = answered.toSorted((a, b) => far(a) - far(b))
  let left = mostRows - own.reduce((sum, { rows }) => sum + rows.length, 0)
  const sizes = found.map(() => 0)
  for (let round = 0; round < 4; round++)
    for (const [i, { rows }] of found.entries())
      if (left > 0 && rows[round]) {
        sizes[i] = round + 1
        left--
      }
  return [
    ...own,
    ...found.map((group, i) => ({ ...group, rows: group.rows.slice(0, sizes[i]) })),
  ].filter(({ rows }) => rows.length)
}

export function recentRows(page: Words & { locale: Locale }, items: RecentSearches['items']) {
  const { t, locale } = page
  const now = new Date()
  const today = new Date(now).setHours(0, 0, 0, 0)
  const yesterday = new Date(today).setDate(now.getDate() - 1)
  const day = (at: number) =>
    at >= today
      ? t('vaToday')
      : at >= yesterday
        ? t('vaYesterday')
        : new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(at)
  return items.slice(0, 4).map(({ hit, openedAt }) => ({ ...hitRow(page, hit), detail: day(openedAt) }))
}
