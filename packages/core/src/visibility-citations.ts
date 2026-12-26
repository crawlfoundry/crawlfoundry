import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  CitationDetail,
  CitationDetailQuery,
  CitationExport,
  citationExportLimit,
  CitationExportQuery,
  CitationQuery,
  VisibilityCitations,
} from '@crawlfoundry/contracts/visibility-citations'
import {
  domainProfile,
  visibilityCitations as citations,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { moduleQuery } from './modules.ts'
import { comparison, points, thinned } from './visibility-figures.ts'
import { knownSites, openPeriod, rivalsOf } from './visibility-summary.ts'

type Listed = Awaited<ReturnType<typeof citations.list>>
const compare = (found: Listed) =>
  comparison({ all: found.pairs, common: found.common, before: found.before })
const rowsOf = (found: Listed) => {
  const ready = compare(found).state === 'ready'
  return found.rows.map(({ moved, ...row }) => ({ ...row, change: ready ? points(moved) : null }))
}

export async function citationPage(tx: Tx, s: Scope, input: CitationQuery) {
  const { period, origin: wanted, campaign, page, size, ...query } = CitationQuery.parse(input)
  const { reader, origin, head, placed } = await openPeriod(tx, s, period, wanted, campaign)
  const { rivals, reason, offer } = await rivalsOf(tx, s)
  const found = origin
    ? await citations.list(
        tx,
        s,
        reader,
        { ...query, origin, known: knownSites(s, rivals) },
        { limit: size, offset: (page - 1) * size },
      )
    : null
  const ready = !!found && compare(found).state === 'ready'
  const group = (owner: string) => {
    const row = found?.groups[owner]
    return { answers: row?.answers ?? 0, change: ready ? points(row?.moved ?? 0) : null }
  }
  const measured = (found?.points ?? []).map(placed).sort((a, b) => a.at - b.at)
  return {
    ...head,
    reason,
    offer,
    measurements: measured.length,
    comparison: found ? compare(found) : ({ state: 'none' } as const),
    answers: found?.answers ?? 0,
    answered: found?.answered ?? 0,
    sources: found?.sources ?? [],
    groups: { own: group('own'), rival: group('rival'), other: group('other') },
    points: thinned(measured),
    counts: {
      own: found?.counts.own ?? 0,
      rival: found?.counts.rival ?? 0,
      other: found?.counts.other ?? 0,
    },
    total: found?.total ?? 0,
    page,
    size,
    rows: found ? rowsOf(found) : [],
    asOf: found?.as_of ?? null,
  }
}

export function readCitations(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: CitationQuery,
) {
  return moduleQuery('visibility', db, actor, workspace, VisibilityCitations, (tx, s) =>
    citationPage(tx, s, input),
  )
}

export function readCitationQuestions(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: CitationDetailQuery,
) {
  const { period, origin: wanted, campaign, item, ...query } = CitationDetailQuery.parse(input)
  return moduleQuery('visibility', db, actor, workspace, CitationDetail, async (tx, s) => {
    const { reader, origin } = await openPeriod(tx, s, period, wanted, campaign)
    if (!origin) return undefined
    const known = knownSites(s, (await rivalsOf(tx, s)).rivals)
    const { total, rows } = await citations.questions(tx, s, reader, { ...query, origin, known }, item)
    const newest = rows.reduce<(typeof rows)[number] | undefined>(
      (a, b) => (a && a.last >= b.last ? a : b),
      undefined,
    )
    if (!newest) return undefined
    return {
      workspaceId: s.site,
      item,
      url: query.view === 'pages' ? await citations.address(tx, s, newest.answer, item) : null,
      total,
      questions: rows,
    }
  })
}

const checkSize = 5000
// The whole list for a file. The server knows every answer behind it and checks all of them: if one
// may not leave Crawl Foundry, the answer says so and holds no row.
export function exportCitations(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: CitationExportQuery,
) {
  const { period: wantedPeriod, origin: wanted, campaign, ...query } = CitationExportQuery.parse(input)
  return moduleQuery('visibility', db, actor, workspace, CitationExport, async (tx, s) => {
    const { reader, origin, head } = await openPeriod(tx, s, wantedPeriod, wanted, campaign)
    const { period } = head
    if (!origin)
      return { workspaceId: s.site, period, origin, allowed: true, answers: 0, sources: [], rows: [] }
    const known = knownSites(s, (await rivalsOf(tx, s)).rivals)
    const found = await citations.list(
      tx,
      s,
      reader,
      { ...query, origin, known },
      { limit: citationExportLimit, offset: 0, ids: true },
    )
    // A shortened file would pass for the whole list.
    if (found.total > citationExportLimit) throw new Fault('limit_reached')
    let allowed = true
    for (let from = 0; allowed && from < found.ids.length; from += checkSize) {
      const ids = found.ids.slice(from, from + checkSize)
      allowed = (await domainProfile.exportDecision(tx, s, { kind: 'visibility', ids })).allowed
    }
    return {
      workspaceId: s.site,
      period,
      origin,
      allowed,
      answers: found.answers,
      sources: found.sources.filter((row) => !query.source || row.id === query.source),
      rows: allowed ? rowsOf(found) : [],
    }
  })
}
