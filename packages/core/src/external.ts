import {
  CrawlData,
  type ExternalFacts,
  type ExternalProof,
  type HttpFacts,
} from '@crawlfoundry/contracts/evidence'
import { ExternalUrl } from '@crawlfoundry/contracts/fetch'
import { proofLimit } from '@crawlfoundry/contracts/page-relations'
import { check } from './rules.ts'

// Rule set 10. The measured outcome of one external link target. 'unverified': the
// target was not requested or gave no usable answer (bot protection, rate limit,
// timeout, refused address). Only 'broken' and 'redirect' become findings.
export type ExternalResult = {
  state: 'ok' | 'broken' | 'redirect' | 'unverified'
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
    const proof: ExternalProof[] = [...(prior.proof ?? [])]
    for (const url of targets[index] ?? []) {
      const result = results.get(url)
      if (!result || result.state === 'unverified') continue
      checked++
      if (result.state === 'ok') continue
      if (result.state === 'broken') broken++
      else redirected++
      const value = proofUrl(url)
      if (value)
        proof.push({
          url: value,
          state: result.state,
          ...(result.status !== undefined && { status: result.status }),
        })
    }
    const unverified = prior.links - checked
    const kept = proof.toSorted((a, b) => rank[a.state] - rank[b.state]).slice(0, proofLimit)
    const external: ExternalFacts = {
      links: prior.links,
      checked,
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
