import type { UrlId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  LinkSuggestionId,
  LinkSuggestions,
  LinksForText,
  LinksQuery,
  TextLinks,
  type LinkSuggestion,
} from '@crawlfoundry/contracts/agent/content'
import {
  findPhrase,
  linkTargets,
  linkTitle,
  quoteAt,
  readablePath,
  textBlocks,
  textLink,
  words,
} from '@crawlfoundry/contracts/content-signals'
import { content, type Database, type Principal, type Scope, type Tx } from '@crawlfoundry/database'
import { brief, decided, findPage, inventory, pagePath, type Inventory, type Page } from './content.ts'
import { Fault } from './access.ts'
import { moduleQuery } from './modules.ts'

// Where a link between two own pages makes sense. The words of the link come from real
// search queries of the target page. Without such readings only shared words of titles
// and paths are left, as in the app.

const perPage = 20
// Pages worth another link when nobody names one, and how many ideas each of them gets.
const [topTargets, perTarget] = [20, 5]
const queriesOf = 10
// Found for a query on more pages than this, it says nothing about two of them.
const sharedPages = 10

type Query = NonNullable<LinkSuggestion['query']>
type Idea = Pick<LinkSuggestion, 'anchor' | 'anchorFrom' | 'reason' | 'words' | 'query'>
type Finder = {
  queries: (page: Page) => { query: Query; words: string[]; found: Set<string> }[]
  wordsOf: (page: Page) => Set<string>
  generic: (terms: string[]) => boolean
}
const once = <K, V>(make: (key: K) => V) => {
  const known = new Map<K, V>()
  return (key: K) => {
    if (!known.has(key)) known.set(key, make(key))
    return known.get(key)!
  }
}
export function finder(site: Inventory): Finder {
  const wordsOf = once(
    (page: Page) =>
      new Set(words([page.facts?.title, readablePath(page.path), page.description].join(' '))),
  )
  const queries = once((page: Page) =>
    site.search
      .values(page.path)
      .matches.filter(({ query }) => query.impressions > 0)
      .sort((a, b) => b.query.impressions - a.query.impressions)
      .slice(0, queriesOf)
      .map(({ query, others }) => ({
        query: {
          query: query.name,
          clicks: query.clicks,
          impressions: query.impressions,
          position: query.position,
        },
        words: words(query.name),
        found: new Set(others),
      })),
  )
  // Words such as the brand stand on nearly every page and lead nowhere.
  let places: Map<string, Page[]> | undefined
  const pagesWith = (term: string) => {
    if (!places) {
      places = new Map()
      for (const page of site.pages)
        for (const word of wordsOf(page)) {
          const known = places.get(word)
          if (known) known.push(page)
          else places.set(word, [page])
        }
    }
    return places.get(term) ?? []
  }
  const common = once((phrase: string) => {
    const terms = phrase.split(' ')
    const [fewest = []] = terms.map(pagesWith).sort((a, b) => a.length - b.length)
    const limit = Math.max(5, site.pages.length / 10)
    return (
      fewest.length > limit &&
      fewest.filter((page) => terms.every((term) => wordsOf(page).has(term))).length > limit
    )
  })
  return { queries, wordsOf, generic: (terms) => common(terms.join(' ')) }
}
const usable = (page: Page) => linkTitle(page) !== null && (page.path === '/' || page.incoming > 0)

function idea(find: Finder, source: Page, target: Page): Idea | undefined {
  const base = { anchorFrom: 'query' as const }
  const shown = find
    .queries(target)
    .find(({ found }) => found.has(source.path) && found.size < sharedPages)
  if (shown)
    return {
      ...base,
      anchor: shown.query.query,
      reason: 'same_query',
      words: shown.words.slice(0, 20),
      query: shown.query,
    }
  const text = find.wordsOf(source)
  const named = find
    .queries(target)
    .find(
      (row) => row.words.length && row.words.every((word) => text.has(word)) && !find.generic(row.words),
    )
  return (
    named && {
      ...base,
      anchor: named.query.query,
      reason: 'query_in_source',
      words: named.words.slice(0, 20),
      query: named.query,
    }
  )
}
const ideaFor = (find: Finder, source: Page, target: Page): Idea =>
  idea(find, source, target) ?? {
    anchor: target.facts?.title ?? target.path,
    anchorFrom: 'title',
    reason: 'shared_words',
    words: [],
    query: null,
  }
const strength = { same_query: 0, query_in_source: 1, shared_words: 2 }
type Pair = { source: Page; target: Page; idea: Idea }

// Suggestions around one page. linked holds the IDs of the pages already linked that way.
function around(
  site: Inventory,
  find: Finder,
  page: Page,
  linked: Set<UrlId>,
  incoming: boolean,
): Pair[] {
  const title = linkTitle(page)
  // Nobody should link to a page that is broken, hidden or points elsewhere.
  if (incoming && title === null) return []
  const pair = (other: Page) =>
    incoming ? { source: other, target: page } : { source: page, target: other }
  const found = new Map<UrlId, Pair>()
  for (const other of site.pages) {
    if (other === page || linked.has(other.urlId) || !usable(other)) continue
    const { source, target } = pair(other)
    const best = idea(find, source, target)
    if (best) found.set(other.urlId, { source, target, idea: best })
  }
  for (const { candidate, anchor, shared } of linkTargets(page, site.pages, linked, incoming))
    if (!found.has(candidate.urlId))
      found.set(candidate.urlId, {
        ...pair(candidate),
        idea: {
          anchor,
          anchorFrom: 'title',
          reason: 'shared_words',
          words: shared.slice(0, 20),
          query: null,
        },
      })
  return [...found.values()].sort(
    (a, b) =>
      strength[a.idea.reason] - strength[b.idea.reason] ||
      (b.idea.query?.impressions ?? 0) - (a.idea.query?.impressions ?? 0) ||
      b.idea.words.length - a.idea.words.length ||
      a.source.path.localeCompare(b.source.path) ||
      a.target.path.localeCompare(b.target.path),
  )
}

const pairKey = (source: number, target: number) => source + ' ' + target
async function linkPairs(tx: Tx, s: Scope, site: Inventory, pages: Page[]) {
  const known = new Set<string>()
  const { audit } = site.basis
  const ordinals = [...new Set(pages.map(({ ordinal }) => ordinal))]
  if (audit && site.linked)
    for (let i = 0; i < ordinals.length; i += 50)
      for (const [source, target] of await content.links(
        tx,
        s,
        audit.auditId,
        ordinals.slice(i, i + 50),
      ))
        known.add(pairKey(source, target))
  return known
}
const linkedWith = (site: Inventory, pairs: Set<string>, page: Page, incoming: boolean) =>
  new Set(
    site.pages.flatMap(({ ordinal, urlId }) =>
      pairs.has(incoming ? pairKey(ordinal, page.ordinal) : pairKey(page.ordinal, ordinal))
        ? [urlId]
        : [],
    ),
  )
const suggestionId = ({ source, target }: Pick<Pair, 'source' | 'target'>) =>
  LinkSuggestionId.parse(source.urlId + '~' + target.urlId)

// Suggestions by ID while they are open. One that is decided or already a link is refused.
export async function openLinks(tx: Tx, s: Scope, site: Inventory, ids: LinkSuggestionId[]) {
  const pages = new Map<string, Page>(site.pages.map((page) => [page.urlId, page]))
  const named = ids.map((id) => {
    const [source, target] = id.split('~').map((page) => pages.get(page))
    if (!source || !target) throw new Fault('not_found')
    return { id, source, target }
  })
  const decisions = await decided(tx, s, 'link')
  const known = await linkPairs(
    tx,
    s,
    site,
    named.map(({ source }) => source),
  )
  const find = finder(site)
  return named.map(({ id, source, target }, i) => {
    if (
      source === target ||
      decisions.has(source.path + ' ' + target.path) ||
      known.has(pairKey(source.ordinal, target.ordinal))
    )
      throw new Fault('invalid_request', { fields: [{ path: `ids.${i}`, issue: 'not_open' }] })
    return { id, source, target, idea: ideaFor(find, source, target) }
  })
}

export function linkSuggestions(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: LinksQuery,
) {
  const query = LinksQuery.parse(input)
  const incoming = query.direction === 'incoming'
  return moduleQuery('content', db, actor, workspace, LinkSuggestions, async (tx, s) => {
    const site = await inventory(tx, s)
    const page = query.page && findPage(site, query.page)
    if (query.page && !page) return undefined
    const decisions = await decided(tx, s, 'link')
    const find = finder(site)
    const answer = (items: LinkSuggestion[], total: number) => ({ ...site.basis, total, items })
    const show = (
      { source, target, idea }: Pair,
      extra: Pick<LinkSuggestion, 'found' | 'decision' | 'state'>,
    ) => ({
      suggestionId: suggestionId({ source, target }),
      source: brief(source),
      target: brief(target),
      ...idea,
      ...extra,
    })
    if (query.state !== 'open') {
      const rows = [...decisions.values()]
        .filter(({ decision }) => decision === query.state)
        .sort((a, b) => b.decidedAt - a.decidedAt || a.source.localeCompare(b.source))
        .flatMap((decision) => {
          const [source, target] = [site.byPath.get(decision.source), site.byPath.get(decision.target)]
          const wanted = !page || (incoming ? target : source) === page
          return source && target && wanted ? [{ source, target, decision }] : []
        })
      const items = rows.slice(query.offset, query.offset + query.limit)
      const pairs = await linkPairs(
        tx,
        s,
        site,
        items.map(({ source }) => source),
      )
      return answer(
        items.map(({ source, target, decision }) =>
          show(
            {
              source,
              target,
              idea: ideaFor(find, source, target),
            },
            {
              state: query.state,
              decision: {
                reason: decision.reason,
                at: decision.decidedAt,
                by: decision.decidedBy,
              },
              // A link counts only in an audit that ran after the decision.
              found:
                query.state === 'done' &&
                site.linked &&
                (site.basis.audit?.checkedAt ?? 0) > decision.decidedAt
                  ? pairs.has(pairKey(source.ordinal, target.ordinal))
                  : null,
            },
          ),
        ),
        rows.length,
      )
    }
    // Pages just behind the first results gain most from another link.
    const wanted = page
      ? [page]
      : site.pages
          .flatMap((row) => {
            const reading = site.search.values(row.path).row
            const position = reading?.position ?? 0
            return linkTitle(row) !== null && reading && position >= 4 && position <= 20
              ? [{ row, impressions: reading.impressions }]
              : []
          })
          .sort((a, b) => b.impressions - a.impressions || a.row.path.localeCompare(b.row.path))
          .slice(0, topTargets)
          .map(({ row }) => row)
    const pairs = await linkPairs(tx, s, site, wanted)
    // Without the stored links nobody can tell which ones exist already.
    const rows = (site.linked ? wanted : []).flatMap((row) =>
      around(site, find, row, linkedWith(site, pairs, row, incoming), incoming)
        .filter(({ source, target }) => !decisions.has(source.path + ' ' + target.path))
        .slice(0, page ? perPage : perTarget),
    )
    return answer(
      rows
        .slice(query.offset, query.offset + query.limit)
        .map((pair) => show(pair, { state: 'open', decision: null, found: null })),
      rows.length,
    )
  })
}

// A page nobody has published yet, so the shared rules can place it among the others.
export function draftPage(site: Inventory, title: string, own = '/'): Page {
  return {
    ...{ urlId: (site.byPath.get(own)?.urlId ?? '') as UrlId, ordinal: -1, path: own, url: '' },
    ...{ status: null, incoming: 0, outgoing: 0, issues: [], description: null, graph: null },
    facts: { titles: 1, title, noindex: false, canonicals: 0 },
  }
}
// Title without the name of the website behind it.
const headline = (title: string) => title.split(/\s+[|–—·]\s+|\s+-\s+/u)[0]!.trim()

type Placed = {
  page: Page
  query: Query | null
  terms: string[]
  at: { key: string; anchor: string; place: TextLinks['outgoing'][number]['place'] }
  reason: TextLinks['outgoing'][number]['reason']
}
export function outgoingLinks(site: Inventory, find: Finder, text: string, own?: string) {
  const blocks = textBlocks(text)
  // Existing links keep their length, so places still fit, but offer no words.
  const free = blocks.map((block) =>
    block.replace(/!?\[[^\]\n]{0,300}\]\([^\s)]{1,1000}\)/gu, (link) => ' '.repeat(link.length)),
  )
  const linked = new Set<string>()
  for (const [, , address] of text.matchAll(textLink)) {
    const url = URL.parse(address!, site.origin)
    if (url) linked.add(pagePath(site, url.href))
  }
  const said = new Set(free.flatMap((block) => words(block)))
  const locate = once((phrase: string) => {
    if (!words(phrase).every((word) => said.has(word))) return undefined
    for (const [index, block] of free.entries()) {
      const at = findPhrase(block, phrase)
      if (at)
        return {
          key: index + ' ' + at.start,
          anchor: blocks[index]!.slice(at.start, at.end),
          place: { paragraph: index + 1, quote: quoteAt(blocks[index]!, at.start) },
        }
    }
    return undefined
  })
  const rows = site.pages.flatMap((page): Placed[] => {
    if (page.path === own || linked.has(page.path) || !usable(page)) return []
    for (const { query, words: terms, found } of find.queries(page)) {
      // One word alone counts only where a single page stands for it.
      if (find.generic(terms) || (terms.length < 2 && (found.size || (terms[0]?.length ?? 0) < 5)))
        continue
      const at = locate(query.query)
      if (at) return [{ page, query, terms, at, reason: 'query_in_text' }]
    }
    const title = headline(page.facts?.title ?? '')
    const terms = words(title)
    const at = terms.length > 1 && !find.generic(terms) ? locate(title) : undefined
    return at ? [{ page, query: null, terms, at, reason: 'title_in_text' }] : []
  })
  const used = new Set<string>()
  return rows
    .sort(
      (a, b) =>
        (b.query?.impressions ?? 0) - (a.query?.impressions ?? 0) ||
        a.page.path.localeCompare(b.page.path),
    )
    .filter(({ at }) => !used.has(at.key) && used.add(at.key))
    .slice(0, perPage)
    .map(({ page, query, terms, at, reason }) => ({
      target: brief(page),
      anchor: at.anchor,
      words: terms.slice(0, 20),
      query,
      reason,
      place: at.place,
    }))
}

// Links for a text nobody has published yet. Nothing is stored.
export function linksForText(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: LinksForText,
) {
  const { text, title, url } = LinksForText.parse(input)
  return moduleQuery('content', db, actor, workspace, TextLinks, async (tx, s) => {
    const site = await inventory(tx, s)
    const own = url === undefined ? undefined : pagePath(site, url)
    if (own?.startsWith('//'))
      throw new Fault('invalid_request', { fields: [{ path: 'url', issue: 'invalid_value' }] })
    const find = finder(site)
    const known = own === undefined ? undefined : site.byPath.get(own)
    const linked = known
      ? linkedWith(site, await linkPairs(tx, s, site, [known]), known, true)
      : new Set<UrlId>()
    const subject = title ? new Set(words(title)) : undefined
    const incoming = new Map<UrlId, TextLinks['incoming'][number]>()
    if (subject && title) {
      for (const page of site.pages) {
        if (page === known || linked.has(page.urlId) || !usable(page)) continue
        const match = find
          .queries(page)
          .find(
            ({ words: terms }) =>
              terms.length > 1 && terms.every((term) => subject.has(term)) && !find.generic(terms),
          )
        if (match)
          incoming.set(page.urlId, {
            source: brief(page),
            words: match.words.slice(0, 20),
            query: match.query,
            reason: 'same_query',
          })
      }
      for (const { candidate, shared } of linkTargets(
        draftPage(site, title, own),
        site.pages,
        linked,
        true,
      ))
        if (!incoming.has(candidate.urlId))
          incoming.set(candidate.urlId, {
            source: brief(candidate),
            words: shared.slice(0, 20),
            query: null,
            reason: 'shared_words',
          })
    }
    return {
      ...site.basis,
      outgoing: outgoingLinks(site, find, text, own),
      incoming: [...incoming.values()]
        .sort(
          (a, b) =>
            strength[a.reason] - strength[b.reason] ||
            (b.query?.impressions ?? 0) - (a.query?.impressions ?? 0) ||
            a.source.url.localeCompare(b.source.url),
        )
        .slice(0, perPage),
    }
  })
}
