import {
  CrawlData,
  type ExternalFacts,
  type ExternalProof,
  type HttpFacts,
} from '@crawlfoundry/contracts/evidence'
import {
  externalRangeLimit,
  ExternalState,
  externalTargetLimit,
  type ExternalTargets,
} from '@crawlfoundry/contracts/external-links'
import { ExternalUrl } from '@crawlfoundry/contracts/fetch'
import { proofLimit } from '@crawlfoundry/contracts/page-relations'
import { check } from './rules.ts'

// Rule set 10. The measured outcome of one external link target. 'unverified': the
// target was not requested or gave no usable answer (bot protection, rate limit,
// timeout, refused address). Only 'broken' and 'redirect' become findings.
export type ExternalResult = {
  state: 'ok' | 'broken' | 'redirect' | 'unverified'
  reason?: ExternalProof['reason']
  measuredAt?: number
  status?: number | undefined
}
const rank: Record<ExternalProof['state'], number> = {
  broken: 0,
  redirect: 1,
  environment: 2,
  insecure: 3,
  unverified: 4,
}
// The stored proof of a requested address: origin and path, never the query.
function proofUrl(url: string) {
  const parsed = URL.parse(url)
  const value = parsed && parsed.origin + parsed.pathname
  return value && ExternalUrl.safeParse(value).success ? value : undefined
}
// Writes the check results into the external facts of each page and derives its
// issues again. A page keeps its parser counts. `targets` lists the requestable
// addresses of each report page in order (see collect). Targets without a result
// count as unverified, so `checked` and `unverified` together never exceed `links`.
export function applyExternal(
  details: CrawlData,
  targets: readonly (readonly string[])[],
  results: ReadonlyMap<string, ExternalResult>,
): CrawlData {
  const pages = details.pages.map((page, index) => {
    const facts = page.facts
    const prior = facts?.external
    if (!facts || !prior) return page
    let checked = 0,
      broken = 0,
      redirected = 0
    let oldestMeasurement: number | undefined
    const proof: ExternalProof[] = [...(prior.proof ?? [])]
    for (const url of targets[index] ?? []) {
      const result = results.get(url)
      if (!result) continue
      if (result.state !== 'unverified') {
        checked++
        if (result.measuredAt !== undefined)
          oldestMeasurement = Math.min(oldestMeasurement ?? Infinity, result.measuredAt)
      } else if (!result.reason) continue
      if (result.state === 'ok') continue
      if (result.state === 'broken') broken++
      else if (result.state === 'redirect') redirected++
      const value = proofUrl(url)
      if (value)
        proof.push({
          url: value,
          state: result.state,
          ...(result.reason && { reason: result.reason }),
          ...(result.measuredAt !== undefined && { measuredAt: result.measuredAt }),
          ...(result.status !== undefined && { status: result.status }),
        })
    }
    const unverified = prior.links - checked
    const kept = proof.toSorted((a, b) => rank[a.state] - rank[b.state]).slice(0, proofLimit)
    const external: ExternalFacts = {
      links: prior.links,
      checked,
      ...(oldestMeasurement !== undefined && { oldestMeasurement }),
      ...(broken ? { broken } : {}),
      ...(redirected ? { redirected } : {}),
      ...(unverified > 0 ? { unverified } : {}),
      ...(prior.insecure ? { insecure: prior.insecure } : {}),
      ...(prior.environment ? { environment: prior.environment } : {}),
      ...(prior.empty ? { empty: prior.empty } : {}),
      ...(kept.length ? { proof: kept } : {}),
    }
    const next = { ...facts, external }
    return { ...page, facts: next, issues: check(next, details.ruleVersion) }
  })
  return CrawlData.parse({ ...details, pages })
}
// The full list of a run for storage. Variants that differ only in their query share one
// address, which keeps the worst answer. A result without an answer counts as unverified.
export function externalTargets(
  targets: readonly (readonly string[])[],
  results: ReadonlyMap<string, ExternalResult>,
): ExternalTargets {
  const order = (state: ExternalState) => ExternalState.options.indexOf(state)
  const found = new Map<
    string,
    { state: number; status: number | null; pages: number; last: number; ranges: number[] }
  >()
  let room = externalRangeLimit
  for (const [page, urls] of targets.entries())
    for (const url of urls) {
      const parsed = URL.parse(url)
      if (!parsed) continue
      const address = parsed.origin + parsed.pathname
      const result = results.get(url)
      const state = order(result?.state ?? 'unchecked')
      const status = result?.status ?? null
      const entry = found.get(address)
      if (!entry) {
        if (found.size >= externalTargetLimit) continue
        found.set(address, { state, status, pages: 1, last: page, ranges: room > 0 ? [page, page] : [] })
        room--
        continue
      }
      if (state < entry.state) Object.assign(entry, { state, status })
      if (entry.last === page) continue
      entry.last = page
      entry.pages++
      if (entry.ranges.at(-1) === page - 1) entry.ranges[entry.ranges.length - 1] = page
      else if (room > 0) {
        entry.ranges.push(page, page)
        room--
      }
    }
  return [...found].map(([url, { state, status, pages, ranges }]) => [url, state, status, pages, ranges])
}
// Rule set 12. Writes the http probe outcome (host-rules.ts) into the facts of each probed page (by report index) and
// derives its issues again. Other pages stay unchanged.
export function applyHttp(details: CrawlData, results: ReadonlyMap<number, HttpFacts>): CrawlData {
  if (!results.size) return details
  const pages = details.pages.map((page, index) => {
    const result = results.get(index)
    if (!result || !page.facts) return page
    const facts = { ...page.facts, http: result }
    return { ...page, facts, issues: check(facts, details.ruleVersion) }
  })
  return CrawlData.parse({ ...details, pages })
}
