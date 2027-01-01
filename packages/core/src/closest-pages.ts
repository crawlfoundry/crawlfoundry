import type { contentComparison } from '@crawlfoundry/database'
import { linkable, readablePath, words } from '@crawlfoundry/contracts/content-signals'
import { PagePath } from '@crawlfoundry/contracts/fetch'
import type { Own, Topic } from '@crawlfoundry/contracts/content-comparison'
import { clearly, price, share } from './comparison-fit.ts'
import { labText } from './passages.ts'
import { terms } from './passage-rank.ts'
import { finder } from './content-links.ts'
import { fold } from './keyword-discovery-text.ts'
import { siteUrl, type Inventory } from './content.ts'

// Own pages about the words of the keyword, the closest first. Endings and compounds count,
// as in "Hochbeet" and "Hochbeete". Words on nearly every page lead nowhere.
const folded = (value: string) => fold(value).split(' ').filter(Boolean)
const sameTopic = (a: string, b: string) => {
  const [short, long] = a.length < b.length ? [a, b] : [b, a]
  return short === long || (short.length >= 5 && long.startsWith(short))
}
function rankedPages(site: Inventory, keyword: string, own: string | undefined, find = finder(site)) {
  const wanted = words(keyword)
    .filter((word) => word.length > 2 && !find.generic([word]))
    .map(fold)
  return site.pages
    .flatMap((page) => {
      if (page.path === own || !linkable(page)) return []
      const said = [...find.wordsOf(page)].flatMap(folded)
      const queries = find.queries(page)
      const asked = queries.flatMap((row) => row.words.flatMap(folded))
      const [inPage = 0, inSearch = 0] = [said, asked].map(
        (known) => wanted.filter((word) => known.some((other) => sameTopic(word, other))).length,
      )
      if (!inPage && !inSearch) return []
      const title = page.facts?.title ?? null
      const query = queries.find((row) => row.words.length && !find.generic(row.words))
      const anchor = query?.query.query ?? title ?? pageName(page.path)
      return [{ page, rank: inPage * 2 + inSearch, target: { url: page.url, title, anchor } }]
    })
    .sort(
      (a, b) =>
        b.rank - a.rank || b.page.incoming - a.page.incoming || a.page.path.localeCompare(b.page.path),
    )
}

export function relatedPages(site: Inventory, keyword: string, own: string | undefined) {
  return rankedPages(site, keyword, own)
    .slice(0, 5)
    .map(({ target }) => target)
}
// The last part of an address in words, where a page has no title.
const pageName = (path: string) =>
  words(readablePath(path).split('/').filter(Boolean).at(-1) ?? '').join(' ') || path

// A page that only lists prices seldom names the subject again.
const pricePage = (path: string) =>
  /\/(?:preise?|preisliste|kosten|tarife?|pricing|prices?|price-list)(?:\.\p{L}+)?\/?$/iu.test(path)

type Match = Extract<Own, { url: string }>
export type OwnHints = { chosen?: string | null; results?: readonly string[]; cited?: readonly string[] }
export type ClosestPage = Pick<Match, 'url' | 'how'> & {
  rank: number
  has: string[]
  lacks: string[]
}

function reasons(wanted: string[], text: string) {
  const known = folded(text)
  const has = wanted.filter((word) => known.some((other) => sameTopic(fold(word), other)))
  return { has, lacks: wanted.filter((word) => !has.includes(word)) }
}

const meaningful = (phrase: string) =>
  [...new Set(words(phrase))]
    .filter((word) => word.length > 2 && word.length <= 100 && terms(word).length)
    .slice(0, 80)

export function closestPages(
  site: Inventory,
  phrase: string,
  own?: OwnHints | string | null,
): ClosestPage[] {
  const hints = typeof own === 'string' ? { chosen: own } : own
  const find = finder(site)
  const wanted = meaningful(phrase).filter((word) => !find.generic([word]))
  const candidates = new Map<string, ClosestPage>()
  const host = (url: URL) => url.hostname.replace(/^www\./, '')
  const origin = new URL(site.origin)
  const add = (value: string, how: Match['how']) => {
    if (!/^https:\/\//iu.test(value) && !/^\/(?!\/)/u.test(value)) return
    const url = URL.parse(value, origin.href)
    if (
      !url ||
      url.protocol !== 'https:' ||
      host(url) !== host(origin) ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !PagePath.safeParse(url.pathname).success ||
      candidates.has(url.href) ||
      candidates.size >= 3
    )
      return
    const page = site.byPath.get(url.pathname)
    const text = [page?.facts?.title, page?.description, readablePath(url.pathname)].join(' ')
    candidates.set(url.href, { url: url.href, how, rank: candidates.size + 1, ...reasons(wanted, text) })
  }
  if (hints?.chosen) {
    add(hints.chosen, 'chosen')
    return [...candidates.values()]
  }
  for (const url of [...(hints?.results ?? []), ...(hints?.cited ?? [])]) add(url, 'search')
  const query = words(phrase)
  const landings = site.search.landings().flatMap(({ path, matches }) => {
    const [best] = matches
      .filter(({ query: q }) => {
        const known = new Set(words(q.name))
        return q.impressions > 0 && query.length && query.every((word) => known.has(word))
      })
      .sort((a, b) => b.query.impressions - a.query.impressions)
    return best ? [{ url: siteUrl(site, path), impressions: best.query.impressions }] : []
  })
  for (const { url } of landings.sort(
    (a, b) => b.impressions - a.impressions || a.url.localeCompare(b.url),
  ))
    add(url, 'search')
  if (candidates.size < 3)
    for (const { page } of rankedPages(site, phrase, undefined, find))
      if (reasons(wanted, [...find.wordsOf(page)].join(' ')).has.length) add(page.url, 'words')
  if (price.test(phrase)) addPrices()
  return [...candidates.values()]

  // The price page next to the closest page, for example in the same language. It takes the last
  // place of a page that only shares words.
  function addPrices() {
    const [closest] = candidates.values()
    const near = (path: string) => {
      const [folder] = path.split('/').slice(1, -1)
      return folder === (closest && new URL(closest.url).pathname.split('/')[1]) ? 1 : 0
    }
    const [page] = site.pages
      .filter((item) => pricePage(item.path) && linkable(item))
      .sort(
        (a, b) => near(b.path) - near(a.path) || b.incoming - a.incoming || a.path.localeCompare(b.path),
      )
    const last = [...candidates.values()].at(-1)
    if (!page || candidates.has(page.url)) return
    if (candidates.size === 3 && last?.how === 'words') candidates.delete(last.url)
    add(page.url, 'words')
  }
}

export function chooseOwn(
  phrase: string,
  pages: readonly contentComparison.WorkPage[],
  topics: readonly Topic[],
  candidates?: readonly ClosestPage[],
  chosen?: string | null,
  hasInventory = false,
): Own {
  const own = pages.filter((page) => page.role === 'own')
  const nearest: { url: string; has: string[]; lacks: string[]; rank: number }[] = []
  const matches: { match: Match; hits: number; rank: number }[] = []
  let blocked = false
  for (const page of own) {
    if (chosen && page.url !== chosen && URL.parse(chosen)?.href !== page.url) continue
    const candidate = candidates?.find((item) => item.url === page.url)
    if (candidates && !candidate && !chosen) continue
    const how = chosen
      ? ('chosen' as const)
      : (candidate?.how ?? (page.place ? ('search' as const) : ('words' as const)))
    const { url, place, facts } = page
    if (page.state !== 'ready' || !page.passages?.length) {
      blocked = true
      continue
    }
    const wanted = candidate ? [...candidate.has, ...candidate.lacks] : meaningful(phrase)
    const title =
      labText(facts?.title ?? '')
        .slice(0, 500)
        .toWellFormed() || null
    const text = [
      title,
      ...(facts?.headings ?? []).map(labText),
      readablePath(new URL(url).pathname),
    ].join(' ')
    const why = reasons(wanted, text)
    const hits = topics.filter((topic) =>
      topic.cells.some((cell) => cell.source === page.id && 'quote' in cell),
    )
    const rank = candidate?.rank ?? page.place ?? 11
    if (page.whole) nearest.push({ url, ...why, rank })
    else blocked = true
    // One shared word leads to "Is SEO dead?" for a question about SEO tools.
    const prices = hits.length > 0 && price.test(phrase) && pricePage(new URL(url).pathname)
    if (how !== 'words' || prices || share(phrase, text) >= clearly)
      matches.push({ match: { url, place, title, how }, hits: hits.length, rank })
  }
  const winner = matches.sort((a, b) => b.hits - a.hits || a.rank - b.rank)[0]
  if (winner) return winner.match
  const reason = blocked || chosen ? 'blocked' : hasInventory || own.length ? 'no_match' : 'no_crawl'
  return {
    reason,
    nearest: nearest
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 3)
      .map(({ url, has, lacks }) => ({ url, has, lacks })),
  }
}
