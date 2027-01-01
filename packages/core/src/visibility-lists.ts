import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import { SharedExploration } from '@crawlfoundry/contracts/visibility'
import { NamedRivals } from '@crawlfoundry/contracts/visibility-export'
import type { AnswerPeriod } from '@crawlfoundry/contracts/visibility-summary'
import {
  documents,
  visibilityBrand,
  visibilityQuestions,
  visibilityRuns,
  visibilityResults,
  visibilitySummary,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { keywordOfQuestion } from './question-links.ts'
import { moduleQuery } from './modules.ts'
import { displayedExploration } from './visibility-runs.ts'
import { rivalsOf } from './visibility-summary.ts'

// Lists of questions, answers and competitors for programs, page by page and without the limit of
// 200 observations that a view in the browser has.

type Page = { limit: number; offset: number }
const plain = <T>() => z.custom<T>(() => true)

export function listQuestions(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  filter: visibilityQuestions.QuestionFilter,
  page: Page & { by: 'created' | 'text'; desc: boolean },
) {
  type Found = { items: visibilityQuestions.Question[]; total: number; watched: number }
  return moduleQuery('visibility', db, actor, site, plain<Found>(), async (tx, s) => {
    const items = await visibilityQuestions.list(tx, s, filter, page)
    return { items, total: items[0]?.total ?? 0, watched: await visibilityBrand.watched(tx, s) }
  })
}
export async function readQuestion(db: Database, actor: Principal, site: WorkspaceId, id: DocumentId) {
  const page = { by: 'created', desc: true, limit: 1, offset: 0 } as const
  type Linked = visibilityQuestions.Question & Awaited<ReturnType<typeof keywordOfQuestion>>
  const result = await moduleQuery(
    'visibility',
    db,
    actor,
    site,
    plain<Linked | null>(),
    async (tx, s) => {
      const [row] = await visibilityQuestions.list(tx, s, { ids: [id] }, page)
      return row
        ? {
            ...row,
            ...(actor.kind !== 'own_agent' &&
              actor.kind !== 'chat' &&
              (await keywordOfQuestion(tx, s, row.body))),
          }
        : null
    },
  )
  return result ?? undefined
}
// The newest answers of one question and its course, whether it is watched or not.
export function readQuestionCourse(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { id, period }: { id: DocumentId; period: AnswerPeriod },
) {
  type Found = {
    cells: Awaited<ReturnType<typeof visibilityResults.cells>>['rows']
    course: Awaited<ReturnType<typeof visibilityResults.tracks>>[number]['points']
  }
  return moduleQuery('visibility', db, actor, site, plain<Found>(), async (tx, s) => {
    const { zone, since, until } = await visibilitySummary.reader(tx, s, period)
    const selection = { prompts: [id], zone, since, until }
    const { days } = await visibilityResults.days(tx, s, selection)
    const [track] = await visibilityResults.tracks(tx, s, selection, days)
    const { rows } = await visibilityResults.cells(tx, s, selection)
    return { cells: rows, course: track?.points ?? [] }
  })
}
export function matchingQuestions(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  filter: visibilityQuestions.QuestionFilter,
  most: number,
) {
  return moduleQuery('visibility', db, actor, site, plain<DocumentId[]>(), (tx, s) =>
    visibilityQuestions.matching(tx, s, filter, most),
  )
}

export function listAnswers(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  period: AnswerPeriod,
  filter: Omit<visibilityQuestions.AnswerFilter, 'since' | 'until'>,
  page: Page,
) {
  type Found = Awaited<ReturnType<typeof visibilityQuestions.answers>>
  return moduleQuery('visibility', db, actor, site, plain<Found>(), async (tx, s) => {
    const { since, until } = await visibilitySummary.reader(tx, s, period)
    return visibilityQuestions.answers(tx, s, { ...filter, since, until }, page)
  })
}
// Which assistants have answers in a period that this connection may not read. Of all time without one.
// only asks for a single answer.
export function withheldAnswers(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  period?: AnswerPeriod,
  only?: DocumentId,
) {
  type Found = Awaited<ReturnType<typeof visibilityQuestions.withheld>>
  return moduleQuery('visibility', db, actor, site, plain<Found>(), async (tx, s) => {
    const { since = null, until = null } = period ? await visibilitySummary.reader(tx, s, period) : {}
    return visibilityQuestions.withheld(tx, s, since, until, only)
  })
}

export function readExploration(db: Database, actor: Principal, site: WorkspaceId, id: DocumentId) {
  return moduleQuery('visibility', db, actor, site, SharedExploration, async (tx, s) => {
    const row = await visibilityRuns.explorerItem(tx, s, id, true)
    return row ? displayedExploration(row) : undefined
  })
}

export function listExplorations(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  term: string,
  { limit, offset }: Page,
) {
  type Found = Awaited<ReturnType<typeof visibilityQuestions.explorations>>
  return moduleQuery('visibility', db, actor, site, plain<Found>(), async (tx, s) => {
    const { total, items } = await visibilityQuestions.explorations(tx, s, term, limit, offset)
    return { total, items: items.map(displayedExploration) }
  })
}

// Every stored competitor with its names, and the confirmed ones that are not counted here yet.
export function listRivals(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery('competition', db, actor, site, NamedRivals, async (tx, s) => {
    const { offer } = await rivalsOf(tx, s)
    const items = []
    for (const { id, body } of await visibilitySummary.competitors(tx, s)) {
      const { version = 0 } = (await documents.find(tx, s, 'competitor', id)) ?? {}
      const { domain, brand, names = [], market } = body
      items.push({ ...{ id, version, domain, market }, names: brand ? [brand, ...names] : [] })
    }
    return { workspaceId: s.site, items, confirmed: offer }
  })
}
