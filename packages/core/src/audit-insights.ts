import { z } from 'zod'
import { AuditInput } from '@crawlfoundry/contracts/audit'
import {
  AuditInsightQuery,
  AuditInsights,
  DuplicateRule,
  RunSelection,
  UrlSelection,
} from '@crawlfoundry/contracts/audit-insights'
import {
  auditQueries,
  auditReader,
  auditInsights,
  auditStats,
  auditTree,
  type Principal,
  type Database,
  type Tx,
  type Scope,
} from '@crawlfoundry/database'
import type { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import { workspaceQuery, Fault, requireAccess } from './access.ts'
import { auditPriorities } from './audit-priorities.ts'
import { depthWindow, project, topology } from './audit-network.ts'
import { comparableRuns, isWhole, type Run } from './audit-run.ts'
import { auditStructure, folderOf } from './audit-structure.ts'

// Positions of the pages below one top folder, "/" for pages outside a folder. The homepage,
// always the first page, belongs to none of them (auditStructure).
export async function inFolder(tx: Tx, s: Scope, id: AuditId, checked: number, folder: string) {
  const ordinals = Array.from({ length: checked }, (_, ordinal) => ordinal)
  const places = await auditReader.addressesOf(tx, s, id, ordinals)
  return new Set([...places].flatMap(([n, { path }]) => (n && folderOf(path) === folder ? [n] : [])))
}

type Network = Awaited<ReturnType<typeof topology>>
// One page with its click path and the same address in the comparable earlier runs.
export async function readPage(tx: Tx, s: Scope, run: Run, focus: UrlId) {
  const query = { part: 'page' as const, focus }
  const { auditId } = run.summary
  const stored = (await auditInsights.inventory(tx, s, auditId, query))?.rows[0]
  if (!stored) return undefined
  const host = (await auditReader.pageHosts(tx, s, auditId, [focus])).get(focus)
  const network: Network = await topology(tx, s, auditId, [stored.ordinal], stored.ordinal)
  const route = await auditInsights.route(tx, s, auditId, network?.route(stored.ordinal) ?? [])
  const prior = []
  let expiresAt = run.expiresAt
  for (const old of await comparableRuns(tx, s, run)) {
    const earlier = await auditInsights.inventory(tx, s, old.summary.auditId, query)
    if (!earlier) continue
    const previous = earlier.rows[0]
    const page = previous ? { ...project(previous, null), ...host } : null
    const differing =
      previous &&
      DuplicateRule.options.filter(
        (rule) => previous.issues.includes(rule) !== stored.issues.includes(rule),
      )
    if (page && differing?.length) {
      const [changes] = await auditStats.changedPages(tx, s, old.summary.auditId, auditId, focus)
      const comparedDuplicates = differing.filter(
        (rule) => changes?.new.includes(rule) || changes?.fixed.includes(rule),
      )
      prior.push({ run: old.summary, page: { ...page, comparedDuplicates } })
    } else prior.push({ run: old.summary, page })
    expiresAt = Math.min(expiresAt, old.expiresAt)
  }
  return { expiresAt, page: { ...project(stored, network), ...host }, route, prior }
}

export async function getAuditInsights(
  db: Database,
  actor: Principal,
  target: AuditInput,
  params: AuditInsightQuery,
) {
  requireAccess(actor)
  const { workspaceId, auditId } = AuditInput.parse(target)
  const query = AuditInsightQuery.parse(params)
  if (query.part === 'priorities') {
    const reader = actor.kind === 'session' ? actor : undefined
    const { before, items, expiresAt } = await auditPriorities(
      ...([db, actor, workspaceId, auditId, reader] as const),
      query.kind,
    )
    return AuditInsights.parse({
      workspaceId,
      auditId,
      expiresAt,
      part: query.part,
      before: before?.auditId ?? null,
      items,
    })
  }
  if (query.part === 'structure') {
    const reader = actor.kind === 'session' ? actor : undefined
    const structure = await auditStructure(db, actor, workspaceId, auditId, reader)
    return AuditInsights.parse({ workspaceId, auditId, part: query.part, ...structure })
  }
  const result = await workspaceQuery(db, actor, workspaceId, AuditInsights, async (tx, s) => {
    const [run] = await auditQueries.runIndex(tx, s, auditId)
    if (!run) return undefined
    if (!run.available) throw new Fault('detail_expired')
    const base = { workspaceId, auditId, expiresAt: run.expiresAt }

    const depthDistribution = async (query: Extract<AuditInsightQuery, { part: 'depth' }>) => {
      const checked = run.summary.pagesChecked
      const network = checked && checked <= 10000 ? await topology(tx, s, auditId, null) : null
      if (!network) return { ...base, part: query.part, distribution: null }
      const within = query.folder ? await inFolder(tx, s, auditId, checked, query.folder) : undefined
      const whole = isWhole(run.summary)
      const { rows, ...stats } = depthWindow(network, checked, query, whole, 20, within)
      if (!rows.length && Number(query.page ?? 1) > 1) return undefined
      const paths = rows.length
        ? await auditInsights.route(
            tx,
            s,
            auditId,
            rows.map((row) => row.ordinal),
          )
        : []
      const endpoints = []
      for (const [index, { graph }] of rows.entries()) {
        const endpoint = paths?.[index]
        if (!endpoint) return undefined
        endpoints.push({ ...endpoint, ...graph })
      }
      return { ...base, part: query.part, distribution: { ...stats, rows: endpoints } }
    }

    const compareRuns = async (
      query: Extract<AuditInsightQuery, { part: 'selection' | 'linkChanges' }>,
    ) => {
      const [earlier] = await auditQueries.runIndex(tx, s, query.before)
      if (!earlier) return undefined
      if (!earlier.available) throw new Fault('detail_expired')
      if (earlier.summary.checkedAt >= run.summary.checkedAt) throw new Fault('invalid_request')
      // A reduced run keeps no single links to compare.
      if (
        query.part === 'linkChanges' &&
        (earlier.retention === 'reduced' || run.retention === 'reduced')
      )
        throw new Fault('detail_expired')
      if (query.part === 'selection') {
        const before = earlier.summary,
          after = run.summary
        if (
          before.source !== 'export' ||
          after.source !== 'export' ||
          before.pagesChecked > 25 ||
          after.pagesChecked > 25
        )
          throw new Fault('invalid_request')
        const rows = await auditInsights.selection(tx, s, query.before, auditId)
        const set = (id: string) =>
          new Map(rows.filter((r) => r.auditId === id).map(({ urlId, path }) => [path, { urlId, path }]))
        const first = set(query.before),
          last = set(auditId)
        if (first.size !== before.pagesChecked || last.size !== after.pagesChecked)
          throw new Fault('detail_expired')
        const earlierOnly = [...first.values()].filter((r) => !last.has(r.path))
        const laterOnly = [...last.values()].filter((r) => !first.has(r.path))
        return {
          ...base,
          expiresAt: Math.min(run.expiresAt, earlier.expiresAt),
          part: query.part,
          before,
          after,
          common: first.size - earlierOnly.length,
          earlierOnly,
          laterOnly,
        }
      }
      const window = await auditInsights.linkChanges(tx, s, auditId, query)
      if (!window || (!window.rows.length && Number(query.page ?? 1) > 1)) return undefined
      return {
        ...base,
        expiresAt: Math.min(run.expiresAt, earlier.expiresAt),
        part: query.part,
        before: earlier.summary,
        after: run.summary,
        ...window,
      }
    }

    const inventory = async (query: Extract<AuditInsightQuery, { part: 'inventory' }>) => {
      // Pages without linking or linked pages need the single links.
      if (
        run.retention === 'reduced' &&
        (query.criterion === 'no_sources' || query.criterion === 'no_targets')
      )
        throw new Fault('detail_expired')
      const window = await auditInsights.inventory(tx, s, auditId, query)
      if (!window || (!window.rows.length && Number(query.page ?? 1) > 1)) return undefined
      const network =
        query.graph === 'yes'
          ? await topology(
              tx,
              s,
              auditId,
              window.rows.map((row) => row.ordinal),
            )
          : null
      const ids = window.rows.map((row) => row.urlId)
      const hosts = await auditReader.pageHosts(tx, s, auditId, ids)
      const rows = window.rows.map((row) => ({ ...project(row, network), ...hosts.get(row.urlId) }))
      return { ...base, part: query.part, total: window.total, stats: window.stats, rows }
    }

    switch (query.part) {
      case 'titles': {
        const ids = UrlSelection.parse(query.ids.split(','))
        const rows = await auditInsights.titles(tx, s, auditId, ids)
        if (!rows || rows.length !== ids.length || rows.some((row, i) => row.urlId !== ids[i]))
          return undefined
        return { ...base, part: query.part, rows }
      }
      case 'runs': {
        const ids = RunSelection.parse(query.ids.split(','))
        if (!ids.includes(auditId)) throw new Fault('invalid_request')
        const runs = await auditInsights.runs(tx, s, ids)
        if (runs.length !== ids.length) return undefined
        return { ...base, part: query.part, runs }
      }
      case 'overview': {
        const totals = await auditInsights.overview(tx, s, auditId)
        if (!totals) return undefined
        const prior = (await comparableRuns(tx, s, run)).map((r) => r.summary)
        return { ...base, part: query.part, totals, prior }
      }
      case 'depth':
        return depthDistribution(query)
      case 'selection':
      case 'linkChanges':
        return compareRuns(query)
      case 'directories': {
        const window = await auditInsights.directories(tx, s, auditId, query)
        if (!window || (!window.rows.length && Number(query.page ?? 1) > 1)) return undefined
        return { ...base, part: query.part, ...window }
      }
      case 'tree': {
        const folder = query.folder ?? '/'
        const window = await auditTree.tree(tx, s, auditId, folder, run.summary.source !== 'export')
        if (!window || (folder !== '/' && !window.pages)) return undefined
        return { ...base, part: query.part, ...window }
      }
      case 'links': {
        if (run.retention === 'reduced') throw new Fault('detail_expired')
        const window = await auditInsights.links(tx, s, auditId, query)
        if (!window || (!window.rows.length && Number(query.page ?? 1) > 1)) return undefined
        return { ...base, part: query.part, ...window }
      }
      case 'page': {
        const page = await readPage(tx, s, run, query.focus)
        return page && { ...base, part: query.part, ...page }
      }
      case 'inventory':
        return inventory(query)
    }
  })
  // Do not return an old projection after the site was reassigned or compacted
  // while a large query was waiting on the database.
  await workspaceQuery(db, actor, workspaceId, z.literal(true), async (tx, s) => {
    const also =
      result.part === 'page'
        ? result.prior.map((p) => p.run.auditId)
        : result.part === 'linkChanges' || result.part === 'selection'
          ? [result.before.auditId]
          : []
    for (const id of [auditId, ...also]) {
      const [run] = await auditQueries.runIndex(tx, s, id)
      if (!run) return undefined
      if (!run.available) throw new Fault('detail_expired')
    }
    return true as const
  })
  return result
}
