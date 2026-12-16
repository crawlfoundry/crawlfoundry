import type { LinkInsight, PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { normalize, Phrase } from '@crawlfoundry/contracts/keywords'
import type { Idea } from './keyword-research-data.ts'

type Evidence = NonNullable<Idea['audit']>[number]
const generic =
  /^(?:hier(?: klicken)?|weiter(?:lesen)?|mehr(?: erfahren| lesen)?|zurück|startseite|menü|impressum|datenschutz|kontakt|home|menu|more|read more|learn more|click here|contact|privacy policy)$/iu

// Keep the wording and provenance. A link's subject is its destination, not the linking page.
export function auditIdeas(pages: PageInsight[], links: LinkInsight[], focus?: string) {
  const targets = new Map(
    pages
      .filter((page) => page.facts && !page.facts.noindex && (!focus || page.urlId === focus))
      .map((page) => [page.urlId, page]),
  )
  const found = new Map<string, Idea & { audit: Evidence[] }>()
  function add(text: string, evidence: Evidence) {
    const phrase = Phrase.safeParse(text).data
    if (!phrase || !/\p{L}/u.test(phrase) || generic.test(phrase) || /https?:\/\/|@|^\//iu.test(phrase))
      return
    const key = normalize(phrase)
    const prior = found.get(key)
    if (prior) {
      if (!prior.audit.some((a) => a.path === evidence.path && a.kind === evidence.kind))
        prior.audit.push(evidence)
    } else {
      found.set(key, {
        id: 'audit/' + key,
        phrase,
        source: 'audit',
        topic: evidence.path,
        audit: [evidence],
      })
    }
  }
  for (const { facts, path } of targets.values()) {
    if (facts?.titles !== 1 || !facts.title) continue
    const [main] = facts.title.split(/\s*[|•]\s*|\s+[–—-]\s+/u)
    if (main) add(main, { kind: 'krAuditTitle', path, text: facts.title })
  }
  const sources = new Map(pages.map((page) => [page.urlId, page.path]))
  for (const { source, target, anchor, emptyAnchor } of links) {
    if (
      !anchor ||
      emptyAnchor ||
      sources.get(source.urlId) !== source.path ||
      targets.get(target.urlId)?.path !== target.path
    )
      continue
    add(anchor, { kind: 'krAuditLink', path: target.path, from: source.path, text: anchor })
  }
  return [...found.values()]
}

function matchingTerms(rows: Idea[], phrase: string, related: boolean) {
  const needle = normalize(phrase)
  if (!needle) return rows
  if (!related) return rows.filter((row) => normalize(row.phrase) === needle)
  const words = needle.split(/[\s-]+/u).filter(Boolean)
  return rows.filter((row) => {
    const text = normalize(row.phrase)
    return (
      text.includes(needle) ||
      (words.length > 1 && words.every((word) => text.includes(word))) ||
      row.audit?.some((item) => normalize(item.text) === needle)
    )
  })
}

export function auditPaths(rows: Idea[], phrase: string) {
  return [
    ...new Set(
      matchingTerms(rows, phrase, true).flatMap((idea) => idea.audit?.map((e) => e.path) ?? []),
    ),
  ]
}

export function auditMatches(rows: Idea[], phrase: string, related: boolean) {
  const direct = matchingTerms(rows, phrase, related)
  if (!related || !phrase || !direct.length) return direct
  const pages = new Map<string, string>()
  for (const row of direct) for (const { path } of row.audit ?? []) pages.set(path, row.phrase)
  const matches = new Set(direct)
  for (const row of rows) {
    if (matches.has(row)) continue
    const paths = row.audit?.filter((item) => pages.has(item.path)) ?? []
    const page = paths[0]?.path
    const via = page && pages.get(page)
    if (page && via)
      direct.push({
        ...row,
        topic: page,
        shared: { via, page, count: new Set(paths.map((item) => item.path)).size },
      })
  }
  return direct
}
