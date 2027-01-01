import {
  indexable,
  pageLinkLimit,
  repeatedLinkLimit,
  repeatedLinkMinimum,
  repeatedLinkShare,
  type LinkFacts,
  type PageRecord,
  type RepeatedLinkState,
} from '@crawlfoundry/contracts/evidence'
import {
  ProofPath,
  alternateProofLimit,
  proofLimit,
  type AssetProof,
  type PageRelations,
} from '@crawlfoundry/contracts/page-relations'
import { keyPrefix } from '@crawlfoundry/contracts/site-hosts'
import { foldWhitespace } from '@crawlfoundry/contracts/whitespace'
import { alternateKey } from './alternates.ts'
import type { CrawlGraph } from './crawl-graph.ts'
import { digest } from './digest.ts'

type TextValues = readonly (string | undefined)[]
function fingerprint(values: TextValues) {
  if (values.length !== 1) return
  const text = foldWhitespace((values[0] ?? '').normalize('NFC').trim())
  return text ? digest(text) : undefined
}

// Parser signals never become part of the persisted observations.
export function pageSignals(titles: TextValues, descriptions: TextValues, headings: TextValues) {
  return {
    title: fingerprint(titles),
    description: fingerprint(descriptions),
    h1: fingerprint(headings),
    content: undefined as string | undefined,
    errorTemplate: undefined as string | undefined,
    profile: undefined as string | undefined,
    pairs: 0,
    alternates: new Map<string, Set<string>>() as Map<string, Set<string>> | null,
    // A language alternate on another origin or outside the crawl scope.
    outside: false,
    assets: [] as AssetProof[],
    // Same-host pagination is confirmed against a reciprocal declaration.
    next: undefined as string | undefined,
    prev: undefined as string | undefined,
    // Captured addresses, including partial lists. Legacy cut lists are null.
    links: null as string[] | null,
    // Addresses that occur only in navigation or footer,
    // and the nofollow occurrences per address. Plain arrays for the journal.
    layout: [] as string[],
    nofollow: [] as [string, number][],
    // Rule set 10. Requestable external link targets for the run's status check.
    external: [] as string[],
    // Rule set 12. Plain http addresses of the site the page links (httpLinkLimit).
    http: [] as string[],
  }
}
export type PageSignals = ReturnType<typeof pageSignals>
// A requested path and the number of HTTP redirects until it reached a page.
export type Redirect = { path: string; hops: number }

const fields = ['title', 'description', 'h1', 'content'] as const
type Field = (typeof fields)[number]
type Group = { count: number; paths: string[] }
type Groups = Map<string, Group>
function groupKey(field: Field, hash: string, context: string) {
  return field + ':' + (field === 'content' ? '' : context) + ':' + hash
}

function duplicates(
  path: string,
  input: PageSignals,
  groups: Groups,
  result: PageRelations,
  context: string,
) {
  // Prefer one example per field before adding other matches.
  const examples = new Map<string, Field[]>()
  const first = new Set<string>()
  for (const field of fields) {
    const hash = input[field]
    const group = hash && groups.get(groupKey(field, hash, context))
    if (!group || group.count < 2) continue
    result[field] = group.count - 1
    let selected = false
    for (const peer of group.paths) {
      if (peer === path) continue
      if (!selected) first.add(peer)
      selected = true
      const matches = examples.get(peer) ?? []
      matches.push(field)
      examples.set(peer, matches)
    }
  }
  if (examples.size) {
    const peers = [...new Set([...first, ...examples.keys()])].slice(0, proofLimit)
    result.peers = peers.map((path) => ({ path, fields: examples.get(path)! }))
  }
}

function status(target: PageRecord, requested: string) {
  if (target.path !== requested) return 'redirect'
  // An empty answer (204) is no page to point at either.
  if (target.status !== 200) return 'broken'
  if (target.facts?.noindex) return 'noindex'
  return 'ok'
}

// A canonical has at most one successor. Cache each suffix, including unknown ends.
function canonicalResults(
  lookup: (requested: string) => PageRecord | undefined,
  resolve: (path: string) => string,
) {
  type Result = Pick<PageRelations, 'canonical' | 'canonicalChain'>
  const cache = new Map<string, Result>()
  function preceding(result: Result): Result {
    if (!result.canonical) return result
    return result.canonical === 'ok'
      ? { canonicalChain: 'chain' }
      : { ...result, canonicalChain: 'chain' }
  }
  return (start: string) => {
    const seen = new Set<string>()
    let current = start
    let result: Result = {}
    while (true) {
      const known = cache.get(current)
      if (known) {
        result = preceding(known)
        break
      }
      if (seen.has(current)) {
        result = { canonicalChain: 'cycle' }
        break
      }
      const next = lookup(current)?.facts?.technical?.canonicalPath
      if (!next) break
      seen.add(current)
      const requested = resolve(keyPrefix(current) + next)
      const target = lookup(requested)
      if (!target) break
      const state = status(target, requested)
      if (state !== 'ok') {
        result = { canonical: state }
        break
      }
      const declared = target.facts?.technical?.canonical
      if (declared !== 'internal') {
        if (declared === 'self' || declared === 'none') result = { canonical: 'ok' }
        break
      }
      current = requested
    }
    for (const path of [...seen].reverse()) {
      cache.set(path, result)
      result = preceding(result)
    }
    return cache.get(start) ?? {}
  }
}

type Variants = Map<string, Map<string, Set<string>>>

function languageState(
  outcome: ReturnType<typeof status> | 'open',
  code: string,
  comparable: boolean,
  absent: boolean,
) {
  if (outcome !== 'ok') return outcome
  if (!comparable || code === 'x-default') return 'open'
  return absent ? 'missing' : 'ok'
}

function returnLink(
  own: Set<string>,
  names: Set<string>,
  returns: Map<string, Set<string>> | undefined,
  path: string,
  outcome: ReturnType<typeof status> | 'open',
) {
  if (!returns || names.size === Number(names.has('x-default'))) return
  if (outcome !== 'ok' && outcome !== 'noindex') return
  const back = returns.get(path)
  // A page that does not name its own language still proves a return link that is missing entirely.
  if (!own.size) return back?.size ? undefined : false
  if (!back || back.size < own.size) return false
  for (const code of own) if (!back.has(code)) return false
  return true
}

function languages(
  path: string,
  variants: Variants,
  incomplete: ReadonlySet<string>,
  lookup: (requested: string) => PageRecord | undefined,
  result: PageRelations,
) {
  const links = variants.get(path)
  if (!links?.size) return
  const examples: NonNullable<PageRelations['alternates']> = []
  let checked = 0,
    missing = 0,
    invalid = 0,
    open = 0,
    canonicalized = 0
  const own = new Set(links.get(path))
  own.delete('x-default')
  for (const [requested, names] of links) {
    const safe = ProofPath.safeParse(requested).success
    if (requested === path) {
      if (safe) for (const lang of names) examples.push({ path: requested, lang, state: 'self' })
      continue
    }
    const target = lookup(requested)
    const outcome = target ? status(target, requested) : 'open'
    const returns =
      incomplete.has(requested) || incomplete.has(path) ? undefined : variants.get(requested)
    const matches = returnLink(own, names, returns, path, outcome)
    const comparable = matches !== undefined
    const absent = matches === false
    if (comparable) checked++
    if (absent) missing++
    const declared = target?.facts?.technical?.canonical
    if (outcome === 'ok' && (declared === 'internal' || declared === 'external')) canonicalized++
    if (declared === 'unresolved' || declared === 'multiple') result.unverified = true
    if (outcome === 'open' || (outcome === 'ok' && !comparable)) open++
    else if (outcome !== 'ok') invalid++
    if (safe)
      for (const lang of names)
        examples.push({
          path: requested,
          lang,
          state: languageState(outcome, lang, comparable, absent),
          ...(lang !== 'x-default' && absent && outcome === 'noindex'
            ? { missingReturn: true as const }
            : {}),
        })
  }
  if (checked) result.hreflang = { checked, missing }
  if (invalid) result.invalidTargets = invalid
  if (canonicalized) result.canonicalTargets = canonicalized
  if (open) {
    result.openTargets = open
    result.unverified = true
  }
  // Failures first, then unmeasured destinations, then correct pairs and the page itself.
  const rank = (state: string) => (state === 'self' ? 3 : state === 'ok' ? 2 : state === 'open' ? 1 : 0)
  if (examples.length)
    result.alternates = examples
      .sort((a, b) => rank(a.state) - rank(b.state))
      .slice(0, alternateProofLimit)
}

function redirection(requests: readonly Redirect[] | undefined, result: PageRelations) {
  if (!requests?.length) return
  const chains = requests.filter((item) => item.hops > 1).length
  if (chains) result.chains = chains
  const examples = requests
    .filter((item) => ProofPath.safeParse(item.path).success)
    .toSorted((a, b) => b.hops - a.hops)
    .slice(0, proofLimit)
  if (examples.length) result.redirects = examples.map(({ path, hops }) => ({ path, hops }))
}

function resolvedLanguages(
  list: Map<string, Set<string>>,
  hosts: ReadonlyMap<string, string>,
  visited: ReadonlyMap<string, number>,
  resolve: (path: string) => string,
) {
  const links = new Map<string, Set<string>>()
  for (const [url, codes] of list) {
    if (url.startsWith('!')) continue
    const local = hosts.get(url) ?? url
    const alias = local.startsWith('@') ? local : resolve(local)
    const requested = visited.has(alias) ? alias : local
    const previous = links.get(requested)
    if (previous) for (const code of codes) previous.add(code)
    else links.set(requested, new Set(codes))
  }
  return links
}

export function applyPageRelations(
  pages: PageRecord[],
  signals: ReadonlyMap<string, PageSignals>,
  visited: ReadonlyMap<string, number>,
  resolve: (path: string) => string,
  graph: CrawlGraph,
  redirects: ReadonlyMap<string, readonly Redirect[]> = new Map(),
  // False when unchecked pages may link to the checked ones. Incoming counts stay unset.
  whole = true,
  // Rule set 10. Requested paths whose redirect failed in this run.
  looped: ReadonlySet<string> = new Set(),
) {
  const groups: Groups = new Map()
  const contexts = new Map<string, string>()
  function paginated(path: string, input: PageSignals) {
    const prefix = keyPrefix(path)
    const local = path.slice(prefix.length)
    return (
      (input.next && input.next !== local && signals.get(prefix + input.next)?.prev === local) ||
      (input.prev && input.prev !== local && signals.get(prefix + input.prev)?.next === local)
    )
  }
  const variants: Variants = new Map()
  const incomplete = new Set<string>()
  const lookup = (requested: string) => {
    const ordinal = visited.get(requested)
    return ordinal === undefined ? undefined : pages[ordinal]
  }
  const canonical = canonicalResults(lookup, resolve)
  const hosts = new Map<string, string>()
  for (const key of visited.keys()) if (key.startsWith('//')) hosts.set(alternateKey(key), key)
  for (const { path, facts } of pages) {
    const input = signals.get(path)
    if (!facts || !input) continue
    const safe = ProofPath.safeParse(path).success
    const context =
      (facts.technical?.lang ?? '') + (paginated(path, input) ? ':' + (input.content ?? path) : '')
    contexts.set(path, context)
    for (const key of indexable(facts) ? fields : []) {
      const hash = input[key]
      if (!hash) continue
      const id = groupKey(key, hash, context)
      const group = groups.get(id) ?? { count: 0, paths: [] as string[] }
      group.count++
      // Include a spare example for the page whose own path is removed.
      if (safe && group.paths.length <= proofLimit) group.paths.push(path)
      groups.set(id, group)
    }
    if (facts.technical?.incompleteAlternates) incomplete.add(path)
    if (input.alternates)
      variants.set(path, resolvedLanguages(input.alternates, hosts, visited, resolve))
  }
  const clipped = { title: new Map<string, number>(), description: new Map<string, number>() }
  // Keep the equality of long texts across languages without storing their hashes.
  function groupClipped(
    facts: NonNullable<PageRecord['facts']>,
    input: PageSignals,
    result: PageRelations,
  ) {
    for (const field of ['title', 'description'] as const) {
      const text = facts[field]
      const hash = input[field]
      if (!result[field] || !text || !hash || facts.technical?.[`${field}Chars`] === [...text].length)
        continue
      const seen = clipped[field]
      const id = seen.get(hash) ?? seen.size + 1
      seen.set(hash, id)
      result[`${field}Group`] = id
    }
  }
  for (const { path, facts } of pages) {
    const input = signals.get(path)
    if (!facts || !input) continue
    const result: PageRelations = {}
    if (indexable(facts)) duplicates(path, input, groups, result, contexts.get(path)!)
    groupClipped(facts, input, result)
    if (facts.technical?.canonicalPath) Object.assign(result, canonical(path))
    languages(path, variants, incomplete, lookup, result)
    if (!input.alternates || input.outside || facts.technical?.incompleteAlternates)
      result.unverified = true
    if (input.assets.length) result.assets = input.assets
    redirection(redirects.get(path), result)
    if (Object.keys(result).length) facts.relations = result
  }
  linkGraph(pages, graph, visited, whole, looped)
}

const graphFields = [
  'targetsChecked',
  'other',
  'broken',
  'redirected',
  'noindex',
  'canonical',
  'incoming',
  'incomingMinimum',
  'repeated',
  'loops',
  'navigationOnly',
] as const
// Rule set 5. Compares each distinct link address with the measured page it
// reached. Assigns a new object, so a checkpoint copy never changes the page.
// The other page a link leads to. A blocked slash variant can still be an incoming link.
// Nothing is inferred about its HTTP status.
function linkedPage(
  pages: PageRecord[],
  visited: ReadonlyMap<string, number>,
  source: number,
  path: string,
  ordinal: number | undefined,
) {
  let linked = ordinal
  if (ordinal !== undefined) linked = pages[ordinal] && ordinal
  else if (path !== '/' && !path.includes('?'))
    linked = visited.get(path.endsWith('/') ? path.slice(0, -1) : path + '/')
  return linked === source ? undefined : linked
}

// Rule set 6. A repeated link (see LinkFacts) counts once, on the first page in
// crawl order that carries it, so a footer link is one finding, not one per page.
function linkGraph(
  pages: PageRecord[],
  graph: CrawlGraph,
  visited: ReadonlyMap<string, number>,
  whole: boolean,
  looped: ReadonlySet<string>,
) {
  const incoming = new Uint32Array(pages.length)
  const fromContent = new Uint32Array(pages.length)
  const { rows } = graph
  const complete =
    whole &&
    pages.every(
      (page, index) => !page.facts || (rows.has(index) && page.facts.links?.body !== undefined),
    )
  const threshold = Math.max(repeatedLinkMinimum, Math.ceil(rows.size * repeatedLinkShare))
  graph.prepare(threshold)
  const counts = new Map<number, Omit<LinkFacts, 'body' | 'incoming'>>()
  function recordSources(source: number, reached: Set<number>, content: Set<number>) {
    const distance = pages[source]?.facts?.depth
    for (const ordinal of reached) {
      incoming[ordinal] = (incoming[ordinal] ?? 0) + 1
      const target = pages[ordinal]?.facts
      if (distance !== undefined && target && target.depth === undefined) {
        target.depth = Math.min(100, distance + 1)
        pending.push(ordinal)
      }
    }
    for (const ordinal of content) fromContent[ordinal] = (fromContent[ordinal] ?? 0) + 1
  }
  function countTargets(source: number, row: Int32Array) {
    const reached = new Set<number>()
    let checked = true
    const content = new Set<number>()
    const repeated: NonNullable<LinkFacts['repeated']> = []
    let loops = 0,
      broken = 0,
      redirected = 0,
      noindex = 0,
      canonical = 0,
      nofollow = 0
    for (const { path: requested, count, shared } of graph.links(source, row, threshold)) {
      const ordinal = visited.get(requested)
      const target = ordinal === undefined ? undefined : pages[ordinal]
      const known = ordinal !== undefined && ordinal !== source && !!target
      if (!target || shared < 0) checked = false
      const linked = linkedPage(pages, visited, source, requested, ordinal)
      if (linked !== undefined) {
        reached.add(linked)
        if (count > 0) content.add(linked)
      }
      if (shared !== -1) nofollow += Math.abs(count) - 1
      if (shared < 0) continue
      if (ordinal === undefined && looped.has(requested)) loops++
      const states: RepeatedLinkState[] = []
      if (Math.abs(count) > 1) states.push('nofollow')
      if (target && target.path !== requested) {
        redirected++
        states.push('redirect')
      }
      if (known && target.status >= 400) {
        broken++
        states.push('broken')
      } else if (known) {
        if (target.facts?.noindex) {
          noindex++
          states.push('noindex')
        }
        const declared = target.facts?.technical?.canonical
        if (declared === 'internal' || declared === 'external') {
          canonical++
          states.push('canonical')
        }
      }
      if (shared > 1 && states.length && ProofPath.safeParse(requested).success)
        repeated.push({ path: requested, pages: shared, states })
    }
    recordSources(source, reached, content)
    counts.set(source, {
      ...(reached.size ? { other: true as const } : {}),
      ...(checked && reached.size ? { targetsChecked: true as const } : {}),
      ...(loops ? { loops: Math.min(loops, pageLinkLimit) } : {}),
      ...(broken ? { broken } : {}),
      ...(redirected ? { redirected } : {}),
      ...(noindex ? { noindex } : {}),
      ...(canonical ? { canonical } : {}),
      ...(nofollow ? { nofollow: Math.min(nofollow, pageLinkLimit) } : {}),
      ...(repeated.length
        ? {
            repeated: repeated.toSorted((a, b) => b.pages - a.pages).slice(0, repeatedLinkLimit),
          }
        : {}),
    })
  }
  // Traverse from the real start first, then count sources on disconnected islands.
  const home = visited.get('/')
  const pending = home !== undefined && pages[home]?.facts?.depth === 0 ? [home] : []
  for (const source of pending) {
    const row = rows.get(source)
    if (row) countTargets(source, row)
  }
  for (const [source, row] of rows) if (!counts.has(source)) countTargets(source, row)
  for (const [ordinal, page] of pages.entries()) {
    if (!page.facts) continue
    const base: LinkFacts = { ...page.facts.links }
    for (const field of graphFields) delete base[field]
    // A complete list replaces the parser's nofollow count with the run's count.
    if (counts.has(ordinal)) delete base.nofollow
    const links: LinkFacts = {
      ...base,
      ...counts.get(ordinal),
      ...(complete && ordinal > 0 ? { incoming: incoming[ordinal] ?? 0 } : {}),
      ...(!complete && ordinal > 0 ? { incomingMinimum: incoming[ordinal] ?? 0 } : {}),
      // Rule set 10. Every measured link to the page sits in navigation or footer.
      ...(complete && ordinal > 0 && incoming[ordinal] && !fromContent[ordinal]
        ? { navigationOnly: true as const }
        : {}),
    }
    if (page.facts.links || Object.keys(links).length) page.facts.links = links
  }
}
