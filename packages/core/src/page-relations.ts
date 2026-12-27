import {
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
import { digest } from './digest.ts'

type TextValues = readonly (string | undefined)[]
function fingerprint(values: TextValues) {
  if (values.length !== 1) return
  const text = values[0]?.normalize('NFC').trim().replace(/\s+/gu, ' ')
  return text ? digest(text) : undefined
}

// Parser signals never become part of the persisted observations.
export function pageSignals(titles: TextValues, descriptions: TextValues, headings: TextValues) {
  return {
    title: fingerprint(titles),
    description: fingerprint(descriptions),
    h1: fingerprint(headings),
    content: undefined as string | undefined,
    profile: undefined as string | undefined,
    alternates: new Map<string, string>() as Map<string, string> | null,
    // A language alternate on another origin or outside the crawl scope.
    outside: false,
    assets: [] as AssetProof[],
    // Distinct in-scope link addresses of the page. Null when the list was cut.
    links: null as string[] | null,
    // Addresses of a complete list that occur only in navigation or footer,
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
function groupKey(field: Field, hash: string) {
  return field + ':' + hash
}

function duplicates(path: string, input: PageSignals, groups: Groups, result: PageRelations) {
  // Prefer one example per field before adding other matches.
  const examples = new Map<string, Field[]>()
  const first = new Set<string>()
  for (const field of fields) {
    const hash = input[field]
    const group = hash && groups.get(groupKey(field, hash))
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
  if (target.status >= 400) return 'broken'
  if (target.facts?.noindex) return 'noindex'
  return 'ok'
}

function languages(
  path: string,
  variants: ReadonlyMap<string, Map<string, string>>,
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
  for (const [requested, lang] of links) {
    if (requested === path) {
      // Rule set 7: the page itself is listed, so the list matches the count.
      if (ProofPath.safeParse(requested).success) examples.push({ path: requested, lang, state: 'self' })
      continue
    }
    const target = lookup(requested)
    const outcome = target ? status(target, requested) : 'open'
    const returns = variants.get(requested)
    const comparable = returns && (outcome === 'ok' || outcome === 'noindex')
    const absent = comparable && !returns.has(path)
    if (comparable) checked++
    if (absent) missing++
    const declared = target?.facts?.technical?.canonical
    if (outcome === 'ok' && (declared === 'internal' || declared === 'external')) canonicalized++
    // Rule set 7 keeps correct pairs as 'ok' instead of leaving them out.
    const state = outcome === 'ok' ? (!comparable ? 'open' : absent ? 'missing' : 'ok') : outcome
    if (state === 'open') open++
    else if (state !== 'missing' && state !== 'ok') invalid++
    if (ProofPath.safeParse(requested).success)
      examples.push({
        path: requested,
        lang,
        state,
        ...(absent && state === 'noindex' ? { missingReturn: true as const } : {}),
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

// Pages with noindex or a canonical link to another URL are expected to repeat
// another page. They neither report nor cause a duplicate.
function indexable(facts: NonNullable<PageRecord['facts']>) {
  const canonical = facts.technical?.canonical
  return !facts.noindex && (canonical === undefined || canonical === 'none' || canonical === 'self')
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

export function applyPageRelations(
  pages: PageRecord[],
  signals: ReadonlyMap<string, PageSignals>,
  visited: ReadonlyMap<string, number>,
  resolve: (path: string) => string,
  redirects: ReadonlyMap<string, readonly Redirect[]> = new Map(),
  // False when unchecked pages may link to the checked ones. Incoming counts stay unset.
  whole = true,
  // Rule set 10. Requested paths whose redirect failed in this run.
  looped: ReadonlySet<string> = new Set(),
) {
  const groups: Groups = new Map()
  const variants = new Map<string, Map<string, string>>()
  const lookup = (requested: string) => {
    const ordinal = visited.get(requested)
    return ordinal === undefined ? undefined : pages[ordinal]
  }
  for (const { path, facts } of pages) {
    const input = signals.get(path)
    if (!facts || !input) continue
    const safe = ProofPath.safeParse(path).success
    for (const key of indexable(facts) ? fields : []) {
      const hash = input[key]
      if (!hash) continue
      const id = groupKey(key, hash)
      const group = groups.get(id) ?? { count: 0, paths: [] as string[] }
      group.count++
      // Include a spare example for the page whose own path is removed.
      if (safe && group.paths.length <= proofLimit) group.paths.push(path)
      groups.set(id, group)
    }
    if (input.alternates) {
      const links = new Map<string, string>()
      for (const [url, lang] of input.alternates) {
        const alias = resolve(url)
        const requested = visited.has(alias) ? alias : url
        if (!links.has(requested)) links.set(requested, lang)
      }
      variants.set(path, links)
    }
  }
  for (const { path, facts } of pages) {
    const input = signals.get(path)
    if (!facts || !input) continue
    const result: PageRelations = {}
    if (indexable(facts)) duplicates(path, input, groups, result)
    const canonical = facts.technical?.canonicalPath
    if (canonical) {
      // A page of another host of the run declares a path of its own host (plan 13a).
      const requested = resolve(keyPrefix(path) + canonical)
      const target = lookup(requested)
      if (target) result.canonical = status(target, requested)
    }
    languages(path, variants, lookup, result)
    if (!input.alternates || input.outside) result.unverified = true
    if (input.assets.length) result.assets = input.assets
    redirection(redirects.get(path), result)
    if (Object.keys(result).length) facts.relations = result
  }
  linkGraph(pages, signals, visited, resolve, whole, looped)
}

const graphFields = [
  'broken',
  'redirected',
  'noindex',
  'canonical',
  'incoming',
  'repeated',
  'loops',
  'navigationOnly',
] as const
type Target = { content: boolean; nofollow: number }
// Distinct requested targets of a complete link list. A target counts as content
// if any address resolving to it occurs outside navigation and footer.
function targets(input: PageSignals, links: readonly string[], resolve: (path: string) => string) {
  const layout = new Set(input.layout)
  const nofollow = new Map(input.nofollow)
  const result = new Map<string, Target>()
  for (const link of links) {
    const requested = resolve(link)
    const target = result.get(requested) ?? { content: false, nofollow: 0 }
    if (!layout.has(link)) target.content = true
    target.nofollow += nofollow.get(link) ?? 0
    result.set(requested, target)
  }
  return result
}

// Rule set 5. Compares each distinct link address with the measured page it
// reached. Assigns a new object, so a checkpoint copy never changes the page.
// Rule set 6. A repeated link (see LinkFacts) counts once, on the first page in
// crawl order that carries it, so a footer link is one finding, not one per page.
function linkGraph(
  pages: PageRecord[],
  signals: ReadonlyMap<string, PageSignals>,
  visited: ReadonlyMap<string, number>,
  resolve: (path: string) => string,
  whole: boolean,
  looped: ReadonlySet<string>,
) {
  const incoming = new Uint32Array(pages.length)
  const fromContent = new Uint32Array(pages.length)
  let complete = whole
  const lists: { source: number; targets: Map<string, Target> }[] = []
  const content = new Map<string, number>()
  for (const [source, page] of pages.entries()) {
    const input = page.facts && signals.get(page.path)
    if (!page.facts) continue
    if (!input?.links) {
      complete = false
      continue
    }
    const found = targets(input, input.links, resolve)
    for (const [requested, target] of found)
      if (target.content) content.set(requested, (content.get(requested) ?? 0) + 1)
    lists.push({ source, targets: found })
  }
  const threshold = Math.max(repeatedLinkMinimum, Math.ceil(lists.length * repeatedLinkShare))
  const repeats = (requested: string, target: Target) =>
    !target.content || (content.get(requested) ?? 0) >= threshold
  // The first page and the number of pages that carry each repeated link.
  const shared = new Map<string, { first: number; pages: number }>()
  for (const { source, targets } of lists)
    for (const [requested, target] of targets) {
      if (!repeats(requested, target)) continue
      const group = shared.get(requested)
      if (group) group.pages++
      else shared.set(requested, { first: source, pages: 1 })
    }
  const counts = new Map<number, Omit<LinkFacts, 'body' | 'incoming'>>()
  function countTargets(source: number, targets: Map<string, Target>) {
    const reached = new Set<number>()
    const content = new Set<number>()
    const repeated: NonNullable<LinkFacts['repeated']> = []
    let loops = 0,
      broken = 0,
      redirected = 0,
      noindex = 0,
      canonical = 0,
      nofollow = 0
    for (const [requested, link] of targets) {
      const ordinal = visited.get(requested)
      const target = ordinal === undefined ? undefined : pages[ordinal]
      const known = ordinal !== undefined && ordinal !== source && !!target
      if (known) reached.add(ordinal)
      if (known && link.content) content.add(ordinal)
      const group = repeats(requested, link) ? shared.get(requested) : undefined
      if (group && group.first !== source) continue
      if (ordinal === undefined && looped.has(requested)) loops++
      const states: RepeatedLinkState[] = []
      nofollow += link.nofollow
      if (link.nofollow) states.push('nofollow')
      if (known && target.status >= 400) {
        broken++
        states.push('broken')
      } else if (known) {
        if (target.path !== requested) {
          redirected++
          states.push('redirect')
        }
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
      if (group && group.pages > 1 && states.length && ProofPath.safeParse(requested).success)
        repeated.push({ path: requested, pages: group.pages, states })
    }
    for (const ordinal of reached) incoming[ordinal] = (incoming[ordinal] ?? 0) + 1
    for (const ordinal of content) fromContent[ordinal] = (fromContent[ordinal] ?? 0) + 1
    counts.set(source, {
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
  for (const { source, targets } of lists) countTargets(source, targets)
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
      // Rule set 10. Every measured link to the page sits in navigation or footer.
      ...(complete && ordinal > 0 && incoming[ordinal] && !fromContent[ordinal]
        ? { navigationOnly: true as const }
        : {}),
    }
    if (page.facts.links || Object.keys(links).length) page.facts.links = links
  }
}
