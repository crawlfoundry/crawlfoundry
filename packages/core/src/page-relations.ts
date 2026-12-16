import type { LinkFacts, PageRecord } from '@crawlfoundry/contracts/evidence'
import {
  ProofPath,
  proofLimit,
  type AssetProof,
  type PageRelations,
} from '@crawlfoundry/contracts/page-relations'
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
    alternates: new Map<string, string>() as Map<string, string> | null,
    // A language alternate on another origin or outside the crawl scope.
    outside: false,
    assets: [] as AssetProof[],
    // Distinct in-scope link addresses of the page. Null when the list was cut.
    links: null as string[] | null,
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
    open = 0
  for (const [requested, lang] of links) {
    if (requested === path) continue
    const target = lookup(requested)
    const outcome = target ? status(target, requested) : 'open'
    const returns = variants.get(requested)
    const comparable = returns && (outcome === 'ok' || outcome === 'noindex')
    const absent = comparable && !returns.has(path)
    if (comparable) checked++
    if (absent) missing++
    if (outcome === 'ok' && comparable && !absent) continue
    const state = outcome === 'ok' ? (absent ? 'missing' : 'open') : outcome
    if (state === 'open') open++
    else if (state !== 'missing') invalid++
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
  if (open) {
    result.openTargets = open
    result.unverified = true
  }
  // Prefer actual failures over unmeasured destinations.
  if (examples.length)
    result.alternates = examples
      .sort((a, b) => Number(a.state === 'open') - Number(b.state === 'open'))
      .slice(0, proofLimit)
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
      const requested = resolve(canonical)
      const target = lookup(requested)
      if (target) result.canonical = status(target, requested)
    }
    languages(path, variants, lookup, result)
    if (!input.alternates || input.outside) result.unverified = true
    if (input.assets.length) result.assets = input.assets
    redirection(redirects.get(path), result)
    if (Object.keys(result).length) facts.relations = result
  }
  linkGraph(pages, signals, visited, resolve)
}

const graphFields = ['broken', 'redirected', 'noindex', 'canonical', 'incoming'] as const
// Rule set 5. Compares each distinct link address with the measured page it
// reached. Assigns a new object, so a checkpoint copy never changes the page.
function linkGraph(
  pages: PageRecord[],
  signals: ReadonlyMap<string, PageSignals>,
  visited: ReadonlyMap<string, number>,
  resolve: (path: string) => string,
) {
  const incoming = new Uint32Array(pages.length)
  let complete = true
  const counts = new Map<number, Omit<LinkFacts, 'body' | 'incoming'>>()
  for (const [source, page] of pages.entries()) {
    const links = page.facts && signals.get(page.path)?.links
    if (!page.facts) continue
    if (!links) {
      complete = false
      continue
    }
    const reached = new Set<number>()
    let broken = 0,
      redirected = 0,
      noindex = 0,
      canonical = 0
    for (const link of links) {
      const requested = resolve(link)
      const ordinal = visited.get(requested)
      const target = ordinal === undefined ? undefined : pages[ordinal]
      if (ordinal === undefined || ordinal === source || !target) continue
      reached.add(ordinal)
      if (target.status >= 400) {
        broken++
        continue
      }
      if (target.path !== requested) redirected++
      if (target.facts?.noindex) noindex++
      const declared = target.facts?.technical?.canonical
      if (declared === 'internal' || declared === 'external') canonical++
    }
    for (const ordinal of reached) incoming[ordinal] = (incoming[ordinal] ?? 0) + 1
    counts.set(source, {
      ...(broken ? { broken } : {}),
      ...(redirected ? { redirected } : {}),
      ...(noindex ? { noindex } : {}),
      ...(canonical ? { canonical } : {}),
    })
  }
  for (const [ordinal, page] of pages.entries()) {
    if (!page.facts) continue
    const base: LinkFacts = { ...page.facts.links }
    for (const field of graphFields) delete base[field]
    const links: LinkFacts = {
      ...base,
      ...counts.get(ordinal),
      ...(complete && ordinal > 0 ? { incoming: incoming[ordinal] ?? 0 } : {}),
    }
    if (page.facts.links || Object.keys(links).length) page.facts.links = links
  }
}
