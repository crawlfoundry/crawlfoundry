import {
  Comparison,
  ContentRankings,
  ComparisonQuery,
  KeywordId,
  Filter,
  ImportKeywords,
  ModifyKeywords,
  AddReading,
  MutationResult,
  normalize,
  KeywordLookup,
  KeywordMatches,
  KeywordResultsQuery,
  KeywordResults,
  Library,
  Detail,
  type Keyword,
  type Reading,
  type ReadingInput,
} from '@crawlfoundry/contracts/keywords'
import { UrlInput } from '@crawlfoundry/contracts/reader'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  keywords,
  evidence,
  auditQueries,
  changed,
  settings,
  modules,
  type Database,
  type Principal,
  type Tx,
  type Scope,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

export function library(db: Database, actor: Principal, id: WorkspaceId, query: Filter) {
  return moduleQuery('keywords', db, actor, id, Library, (tx, s) =>
    keywords.library(tx, s, Filter.parse(query)),
  )
}
export function lookupKeywords(db: Database, actor: Principal, id: WorkspaceId, input: KeywordLookup) {
  const query = KeywordLookup.parse(input)
  return moduleQuery('keywords', db, actor, id, KeywordMatches, async (tx, s) => {
    const entries = await keywords.existing(tx, s, query, query.phrases)
    const matches = new Map(entries.map((k) => [normalize(k.phrase), k.id]))
    return {
      workspaceId: s.site,
      ids: query.phrases.map((phrase) => matches.get(normalize(phrase)) ?? null),
    }
  })
}
export async function contentRankings(db: Database, actor: Principal, input: UrlInput) {
  const target = UrlInput.parse(input)
  const { workspaceId, auditId, urlId } = target
  let expiresAt = 0
  const result = await moduleQuery(
    ['content', 'keywords'],
    db,
    actor,
    workspaceId,
    ContentRankings,
    async (tx, s) => {
      const [run] = await auditQueries.runIndex(tx, s, auditId)
      if (!run || run.summary.source === 'sample') throw new Fault('not_found')
      if (!run.available || run.expiresAt <= Date.now()) throw new Fault('detail_expired')
      expiresAt = run.expiresAt
      const page = (await evidence.detail(tx, s, auditId, urlId))?.pages[0]
      if (!page || page.urlId !== urlId) return undefined
      const { origin } = await evidence.origin(tx, s)
      const url = new URL(page.path, origin ?? 'https://' + s.domain)
      if (url.hostname !== s.domain) throw new Fault('conflict')
      return { ...target, ...(await keywords.rankingsForPage(tx, s, url.href)) }
    },
  )
  if (expiresAt <= Date.now()) throw new Fault('detail_expired')
  return result
}
export function keyword(db: Database, actor: Principal, id: WorkspaceId, term: KeywordId) {
  return moduleQuery('keywords', db, actor, id, Detail, (tx, s) =>
    keywords.detail(tx, s, KeywordId.parse(term)),
  )
}

export function keywordResults(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  query: KeywordResultsQuery,
) {
  return moduleQuery('keywords', db, actor, id, KeywordResults, (tx, s) =>
    keywords.results(tx, s, KeywordResultsQuery.parse(query)),
  )
}

function include(entry: Keyword, list: string) {
  if (entry.lists.includes(list)) return false
  if (entry.lists.length >= 20) throw new Fault('limit_reached')
  entry.lists.push(list)
  return true
}
function track(entry: Keyword, enabled: boolean) {
  if (entry.tracked === enabled) return false
  entry.tracked = enabled
  return true
}
function apply(entry: Keyword, change: ModifyKeywords['change']) {
  switch (change.type) {
    case 'add':
      return include(entry, change.list)
    case 'remove': {
      if (!entry.lists.includes(change.list)) return false
      entry.lists = entry.lists.filter((l) => l !== change.list)
      return true
    }
    case 'track':
      return track(entry, change.enabled)
    case 'delete':
      return false
  }
}

export function bestOrganic(domain: string, reading: Reading) {
  if (reading.kind !== 'serp') return undefined
  return reading.value.results.find((hit) => {
    if (hit.organic === null) return false
    const host = new URL(hit.url).hostname
    return host === domain || host.endsWith('.' + domain)
  })
}
async function measure(tx: Tx, s: Scope, id: KeywordId, reading: ReadingInput, now: number) {
  if (reading.observedAt > now) throw new Fault('invalid_request')
  if (
    reading.kind === 'metrics' &&
    reading.value.trend.some((month) => Date.parse(month.month) > reading.observedAt)
  )
    throw new Fault('invalid_request')
  const result = await keywords.record(tx, s, id, reading, bestOrganic(s.domain, reading))
  if (result === 'conflict') throw new Fault('conflict')
  return result === 'stored'
}
async function save(tx: Tx, s: Scope, term: Keyword, now: number) {
  if (!(await keywords.replace(tx, s, term, now))) throw new Fault('conflict')
}
async function complete(tx: Tx, s: Scope, ids: KeywordId[], count: number) {
  await modules.ensure(tx, s, 'keywords')
  if (count) await changed(tx, s.site)
  return MutationResult.parse({ workspaceId: s.site, ids, changed: count, costCents: 0 })
}

export function importKeywords(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: ImportKeywords,
) {
  const request = ImportKeywords.parse(input)
  return moduleCommand('keywords', db, actor, workspace, async (tx, s) => {
    const now = Date.now()
    const current = await keywords.existing(
      tx,
      s,
      request,
      request.entries.map((e) => e.phrase),
    )
    const lookup = new Map(current.map((k) => [normalize(k.phrase), k]))
    let count = 0
    const ids = []
    for (const entry of request.entries) {
      const term = lookup.get(normalize(entry.phrase))
      const id = term?.id ?? (await keywords.add(tx, s, request, entry, now))
      ids.push(id)
      let dirty = !term
      if (term) {
        if (request.list && include(term, request.list)) dirty = true
        if (request.tracked && track(term, true)) dirty = true
        if (!term.topic && entry.topic) {
          term.topic = entry.topic
          dirty = true
        }
      }
      if (entry.metrics && (await measure(tx, s, id, entry.metrics, now))) dirty = true
      if (dirty) {
        if (term) await save(tx, s, term, now)
        count++
      }
    }
    return complete(tx, s, ids, count)
  })
}
export function modifyKeywords(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: ModifyKeywords,
) {
  const { targets, change } = ModifyKeywords.parse(input)
  return moduleCommand('keywords', db, actor, workspace, async (tx, s) => {
    const ids = targets.map((t) => t.id)
    const rows = await keywords.selected(tx, s, ids)
    if (rows.length !== targets.length) throw new Fault('not_found')
    if (rows.some((row) => targets.find((t) => t.id === row.id)?.version !== row.version))
      throw new Fault('conflict')
    let count = 0
    if (change.type === 'delete') {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      if (!(await keywords.remove(tx, s, ids))) throw new Fault('conflict')
      count = ids.length
    } else {
      const now = Date.now()
      for (const row of rows) {
        if (!apply(row, change)) continue
        await save(tx, s, row, now)
        count++
      }
    }
    return complete(tx, s, ids, count)
  })
}
export function addReading(db: Database, actor: Principal, workspace: WorkspaceId, input: AddReading) {
  const { id, reading } = AddReading.parse(input)
  return moduleCommand('keywords', db, actor, workspace, async (tx, s) => {
    const [entry] = await keywords.selected(tx, s, [id])
    if (!entry) throw new Fault('not_found')
    const now = Date.now()
    const stored = await measure(tx, s, id, reading, now)
    if (stored) await save(tx, s, entry, now)
    return complete(tx, s, [id], stored ? 1 : 0)
  })
}

export function comparison(db: Database, actor: Principal, id: WorkspaceId, input: ComparisonQuery) {
  const query = ComparisonQuery.parse(input)
  return moduleQuery(['competition', 'keywords'], db, actor, id, Comparison, async (tx, s) => {
    if (query.domains.includes(s.domain)) throw new Fault('invalid_request')
    const domains = [s.domain, ...query.domains]
    const { rows, total } = await keywords.snapshots(tx, s, query)
    const suggestions = new Map<string, number>()
    function project(reading: (typeof rows)[number]['readings'][number]) {
      const { observedAt, source, value } = reading
      const hits = domains.map((domain) => bestOrganic(domain, reading))
      return {
        observedAt,
        source,
        depth: value.depth,
        ranks: hits.map((hit) => hit?.organic ?? null),
        urls: hits.map((hit) => hit?.url ?? null),
        absolute: hits.map((hit) => hit?.absolute ?? null),
      }
    }
    const result = rows.map(({ readings, stats, ...term }) => {
      const [latest, prior] = readings
      if (!latest) throw new Fault('conflict')
      const hosts = new Set<string>()
      const current = project(latest)
      for (const hit of latest.value.results) {
        if (hit.organic === null) continue
        const host = new URL(hit.url).hostname
        if (!domains.some((d) => host === d || host.endsWith('.' + d))) hosts.add(host)
      }
      for (const host of hosts) suggestions.set(host, (suggestions.get(host) ?? 0) + 1)
      return { ...term, ...(stats && { stats }), latest: current, prior: prior ? project(prior) : null }
    })
    return {
      workspaceId: s.site,
      domains,
      rows: result,
      total,
      suggestions: [...suggestions]
        .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
        .slice(0, 12)
        .map(([domain]) => {
          // Use the same subdomain rule as an explicit competitor comparison.
          const counts = { domain, keywords: 0, shared: 0, ahead: 0, behind: 0 }
          for (const [index, entry] of rows.entries()) {
            const latest = entry.readings[0]
            if (!latest) continue
            const other = bestOrganic(domain, latest)?.organic
            if (!other) continue
            counts.keywords++
            const mine = result[index]?.latest.ranks[0]
            if (!mine) continue
            counts.shared++
            if (mine < other) counts.ahead++
            if (mine > other) counts.behind++
          }
          return counts
        })
        .sort((a, b) => b.keywords - a.keywords || a.domain.localeCompare(b.domain)),
    }
  })
}
