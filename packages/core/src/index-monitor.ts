import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { publicInspectionPage, type Inspection } from '@crawlfoundry/contracts/google'
import {
  IndexCheck,
  type IndexCheckResult,
  IndexCommand,
  IndexExport,
  IndexExportQuery,
  IndexPageDetail,
  IndexPageList,
  IndexPageQuery,
  IndexPageRequest,
  IndexSource,
  IndexState,
  IndexStatus,
} from '@crawlfoundry/contracts/index-monitor'
import type { SourceFailure } from '@crawlfoundry/contracts/sources'
import { google as accounts, indexMonitor, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import type { GoogleAccounts } from './google.ts'
import { indexObservation, indexStatus } from './index-status.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { problem } from './sources.ts'

// What Google said about one address. The canonical counts only if Google chose another one.
function reading(row: Inspection) {
  const status = indexStatus(row)
  return status
    ? {
        state: IndexStatus.options.indexOf(status) + 1,
        crawledAt: row.crawledAt,
        canonical: row.googleCanonical === row.url ? null : row.googleCanonical,
      }
    : null
}
// A property that vanished from the account needs a person. A fault of Google does not.
const issues: Partial<Record<SourceFailure, indexMonitor.Issue>> = {
  quota: 'quota',
  access: 'access',
  mismatch: 'property',
}

// Of the accounts only what the watch asks for. A given clock is for tests.
export function indexMonitors(
  db: Database,
  google: Pick<GoogleAccounts, 'access' | 'background'>,
  time?: { now?: (() => number) | undefined },
) {
  const clock = time?.now
  const query = async <T>(value: Promise<T | null>) => {
    const found = await value
    if (!found) throw new Fault('not_found')
    return found
  }
  function state(actor: Principal, site: WorkspaceId, raw: IndexSource) {
    const { source } = IndexSource.parse(raw)
    return moduleQuery('googleSearch', db, actor, site, IndexState, async (tx, s) => ({
      workspaceId: s.site,
      source,
      ...(await query(indexMonitor.state(tx, s, source))),
    }))
  }
  function pages(actor: Principal, site: WorkspaceId, raw: IndexPageQuery) {
    const input = IndexPageQuery.parse(raw)
    return moduleQuery('googleSearch', db, actor, site, IndexPageList, async (tx, s) => ({
      workspaceId: s.site,
      ...(await query(indexMonitor.pages(tx, s, input))),
    }))
  }
  function page(actor: Principal, site: WorkspaceId, raw: IndexPageRequest) {
    const input = IndexPageRequest.parse(raw)
    return moduleQuery('googleSearch', db, actor, site, IndexPageDetail, async (tx, s) => ({
      workspaceId: s.site,
      ...(await query(indexMonitor.page(tx, s, input))),
    }))
  }
  function rows(actor: Principal, site: WorkspaceId, raw: IndexExportQuery) {
    const input = IndexExportQuery.parse(raw)
    return moduleQuery('googleSearch', db, actor, site, IndexExport, async (tx, s) => ({
      workspaceId: s.site,
      ...(await query(indexMonitor.rows(tx, s, input))),
    }))
  }
  async function command(actor: Principal, site: WorkspaceId, raw: IndexCommand) {
    const input = IndexCommand.parse(raw)
    await moduleCommand('googleSearch', db, actor, site, async (tx, s) => {
      if ((await indexMonitor.command(tx, s, input)) === 'conflict') throw new Fault('conflict')
    })
    return state(actor, site, { source: input.source })
  }

  async function check(actor: Principal, site: WorkspaceId, raw: IndexCheck): Promise<IndexCheckResult> {
    const { source, paths } = IndexCheck.parse(raw)
    const { before, client } = await google.access(actor, site, source)
    const urls = paths.map((value) => publicInspectionPage(value, before.domain, before.target))
    const known = urls.filter((url) => url !== null)
    if (known.length !== urls.length) return { ok: false, issue: 'mismatch' }
    if (new Set(known).size !== known.length) return { ok: false, issue: 'invalid' }
    const reserved = await moduleCommand('googleSearch', db, actor, site, (tx, s) =>
      indexMonitor.reserve(tx, s, source, before.stamp, known.length),
    )
    if (reserved === 'gone') throw new Fault('forbidden')
    if (reserved === 'quota') return { ok: false, issue: 'quota' }
    let answers: (Inspection | SourceFailure)[]
    try {
      answers = await (await client()).inspectEach(before.target, before.domain, known)
    } catch (error) {
      answers = [problem(error)]
    }
    const items = answers.flatMap((inspection) => {
      const result = typeof inspection === 'string' ? null : reading(inspection)
      const status = result && IndexStatus.options[result.state - 1]
      return result && status && typeof inspection !== 'string'
        ? [{ status, inspection, ...result, path: new URL(inspection.url).pathname }]
        : []
    })
    await moduleCommand('googleSearch', db, actor, site, async (tx, s) => {
      const readings = items.map(({ path, state, crawledAt, canonical, inspection }) => ({
        ...{ path, state, crawledAt, canonical, observation: indexObservation(inspection) },
      }))
      const live = readings.length
        ? await indexMonitor.save(tx, s, source, before.stamp, readings)
        : (await accounts.inspectionAuthority(tx, s, source)).stamp === before.stamp
      if (!live) throw new Fault('forbidden')
    })
    if (!items.length)
      return { ok: false, issue: answers.find((row) => typeof row === 'string') ?? 'invalid' }
    return {
      ok: true,
      at: clock?.() ?? Date.now(),
      items: items.map(({ status, inspection }) => ({ status, inspection })),
    }
  }

  // Clicks and impressions of the last 28 days decide which pages come first.
  async function readSearch(signal: AbortSignal) {
    const ticket = await indexMonitor.takeSearch(db, clock?.())
    if (!ticket) return false
    try {
      const client = await google.background(ticket, () => live(signal, ticket))
      const found = await client.pageClicks(
        ticket.target,
        ticket.identity.domain,
        clock?.() ?? Date.now(),
      )
      if (!signal.aborted) await indexMonitor.finishSearch(db, ticket, found, clock?.())
    } catch {
      // The next attempt is already planned. A property that is gone shows with the next check.
    }
    return true
  }
  async function readBatch(signal: AbortSignal) {
    const batch = await indexMonitor.takeBatch(db, clock?.())
    if (!batch) return false
    const base = (batch.target.startsWith('http://') ? 'http://' : 'https://') + batch.identity.domain
    let answers: (Inspection | SourceFailure)[] = []
    let failure: SourceFailure | undefined
    try {
      const client = await google.background(batch, () => live(signal, batch))
      answers = await client.inspectEach(
        batch.target,
        batch.identity.domain,
        batch.pages.map((page) => base + page.path),
      )
      failure = answers.find((row) => row === 'quota' || row === 'access')
    } catch (error) {
      failure = problem(error)
    }
    // A stopped process stores nothing. The lease ends by itself and the pages stay due.
    if (signal.aborted) return false
    // Only an answer of its own counts against a page. A stopped batch leaves the rest due.
    const items = batch.pages.flatMap(({ id }, i) => {
      const answer = answers[i]
      if (!answer || answer === 'quota' || answer === 'access') return []
      return [{ id, ...(typeof answer === 'string' ? {} : reading(answer)) }]
    })
    await indexMonitor.finishBatch(
      db,
      batch,
      items,
      failure ? (issues[failure] ?? 'unavailable') : null,
      clock?.(),
    )
    return true
  }
  async function live(signal: AbortSignal, ticket: indexMonitor.Ticket & { lease?: string }) {
    return !signal.aborted && (await indexMonitor.active(db, ticket)) && !signal.aborted
  }
  // One step of the background. False when nothing is due.
  async function work(signal: AbortSignal) {
    if (signal.aborted) return false
    return (await readSearch(signal)) || (await readBatch(signal))
  }
  return { state, pages, page, rows, command, check, work }
}
export type IndexMonitors = ReturnType<typeof indexMonitors>
