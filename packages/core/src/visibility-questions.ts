import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { AiCheck, placeOf } from '@crawlfoundry/contracts/domain-checks'
import { belongsTo, Prompt, type DocumentId } from '@crawlfoundry/contracts/documents'
import { promptLimit, type VisibilityTarget } from '@crawlfoundry/contracts/visibility'
import {
  QuestionBatch,
  QuestionBatchResult,
  type QuestionRefusal,
  type TopicUndo,
} from '@crawlfoundry/contracts/visibility-export'
import {
  documents,
  domainChecks,
  settings,
  visibilityBrand,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { store } from './documents.ts'
import { Fault } from './fault.ts'
import { moduleCommand } from './modules.ts'
import { withinSchedules } from './question-watch.ts'

type Add = Extract<QuestionBatch, { action: 'add' }>['questions'][number]
type Adopt = Extract<QuestionBatch, { action: 'adopt' }>
type Outcome = 'done' | 'same' | QuestionRefusal

export const questionTitle = (text: string) =>
  Array.from(text.replace(/\s+/gu, ' ')).slice(0, 95).join('')
const keyOf = ({ text, brand, market, language }: Omit<Prompt, 'kind' | 'tracked'>) =>
  JSON.stringify([text.trim().toLowerCase(), brand.trim().toLowerCase(), market, language])

type Known = { id: DocumentId; version: number }
// What adding each question would do, in their order. Nothing is stored.
async function judged(tx: Tx, s: Scope, questions: readonly Add[], watched: number) {
  const known = new Map<string, Known>(
    (await visibilityBrand.questions(tx, s)).map(({ id, version, body }) => [
      keyOf(body),
      { id, version },
    ]),
  )
  return questions.map((question) => {
    const { id, tracked } = question
    const key = keyOf(question)
    const twin = known.get(key)
    const outcome =
      twin?.id === id
        ? ('same' as const)
        : twin
          ? ('duplicate' as const)
          : tracked && watched >= promptLimit
            ? ('limit' as const)
            : ('done' as const)
    if (outcome === 'done') {
      known.set(key, { id, version: 0 })
      if (tracked) watched++
    }
    return { question, outcome, twin }
  })
}
type Judged = Awaited<ReturnType<typeof judged>>
async function add(tx: Tx, s: Scope, rows: Judged) {
  const versions = new Map<DocumentId, number>()
  for (const { question, outcome, twin } of rows) {
    const { id, topic, ...rest } = question
    if (outcome === 'same' && twin) versions.set(id, twin.version)
    if (outcome !== 'done') continue
    const title = questionTitle(rest.text)
    const body = { kind: 'prompt' as const, ...rest }
    versions.set(id, (await store(tx, s, { id, version: null, title, maximumCents: 0, body })).version)
    if (topic) await assign(tx, s, [id], topic)
  }
  return versions
}

type Asked = Extract<VisibilityTarget, { action: 'run-batch' }>['prompts'][number]
export const draftsOf = (prompts: readonly Asked[]) =>
  prompts.flatMap((entry) => ('draft' in entry ? [{ id: entry.prompt, ...entry.draft }] : []))
// New questions of a purchase: all of them or none. The refusal names the ones that exist already.
export async function checkMeasuredQuestions(tx: Tx, s: Scope, questions: readonly Add[]) {
  if (!questions.length) return []
  if (!(await visibilityBrand.mayAddQuestions(tx, s))) throw new Fault('forbidden')
  const rows = await judged(tx, s, questions, await visibilityBrand.watched(tx, s))
  const twins = rows.filter(({ outcome }) => outcome === 'duplicate')
  if (twins.length)
    throw new Fault('duplicate', {
      fields: twins.slice(0, 20).map(({ question }) => ({ path: question.id, issue: 'duplicate' })),
    })
  if (rows.some(({ outcome }) => outcome === 'limit')) throw new Fault('limit_reached')
  return rows
}
// The stored version of each new question. The purchase of a run proves it.
export const saveMeasuredQuestions = async (tx: Tx, s: Scope, questions: readonly Add[]) =>
  add(tx, s, await checkMeasuredQuestions(tx, s, questions))

// Many questions at once. What cannot be done is named with its reason, the rest is stored.
// More questions than a running schedule covers are refused together, because its runs would
// silently leave the newest ones out.
export function changeQuestions(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: QuestionBatch,
) {
  const batch = QuestionBatch.parse(input)
  return moduleCommand('visibility', db, actor, workspace, async (tx, s) => {
    const { result, schedules } = await withinSchedules(db, tx, s, () => applied(tx, s, batch))
    return QuestionBatchResult.parse({ ...result, schedules })
  })
}
async function applied(tx: Tx, s: Scope, batch: QuestionBatch) {
  let watched = await visibilityBrand.watched(tx, s)
  const outcomes = new Map<DocumentId, Outcome>()
  const twins = new Map<DocumentId, DocumentId>()
  let undo: TopicUndo | undefined

  if (batch.action === 'add' || batch.action === 'adopt') {
    const questions = batch.action === 'add' ? batch.questions : [await checked(tx, s, batch)]
    const rows = await judged(tx, s, questions, watched)
    for (const { question, outcome, twin } of rows) {
      outcomes.set(question.id, outcome)
      if (twin && twin.id !== question.id) twins.set(question.id, twin.id)
      if (outcome === 'done' && question.tracked) watched++
    }
    await add(tx, s, rows)
  } else {
    if (batch.action === 'delete' && !(await settings.preferences(tx, s)).canManage)
      throw new Fault('forbidden')
    const found = new Map(
      (await visibilityBrand.questions(tx, s, batch.prompts)).map((row) => [row.id, row]),
    )
    if (batch.action === 'topic') {
      const ids = [...found.keys()]
      const before = await visibilityBrand.assigned(tx, s, ids)
      const to = await assign(tx, s, ids, batch.topic)
      const moved = ids.filter((id) => (before.get(id) ?? null) !== to)
      if (moved.length)
        undo = {
          from: to,
          back: [...Map.groupBy(moved, (id) => before.get(id) ?? null)].map(([topic, prompts]) => ({
            ...{ topic, prompts },
          })),
        }
    }
    for (const id of new Set(batch.prompts)) {
      const row = found.get(id)
      let outcome: Outcome = row ? 'done' : 'missing'
      if (row && batch.action === 'track') {
        if (row.body.tracked === batch.tracked) outcome = 'same'
        else if (batch.tracked && watched >= promptLimit) outcome = 'limit'
        else {
          const { version, title } = row
          const body = { ...row.body, tracked: batch.tracked }
          await store(tx, s, { id, version, title, maximumCents: 0, body })
          watched += batch.tracked ? 1 : -1
        }
      }
      if (row && batch.action === 'delete') {
        const target = { kind: 'prompt' as const, id, version: row.version, confirmed: true as const }
        // Its answers go into the trash with it. An assistant may still be answering it.
        if ((await documents.remove(tx, s, target)) === 'conflict') outcome = 'running'
        else if (row.body.tracked) watched--
      }
      outcomes.set(id, outcome)
    }
  }
  const ids = (wanted: Outcome) =>
    [...outcomes].flatMap(([id, outcome]) => (outcome === wanted ? id : []))
  return {
    workspaceId: s.site,
    done: ids('done'),
    same: ids('same'),
    refused: [...outcomes].flatMap(([id, reason]) => {
      const twin = twins.get(id)
      return reason === 'done' || reason === 'same' ? [] : { id, reason, ...(twin && { twin }) }
    }),
    watched,
    limit: promptLimit,
    ...(undo && { undo }),
  }
}

// Keeps the spelling of a topic that exists already.
async function assign(tx: Tx, s: Scope, prompts: readonly DocumentId[], topic: string | null) {
  const to = topic && ((await visibilityBrand.topic(tx, s, topic)) ?? topic)
  await visibilityBrand.assign(tx, s, prompts, to)
  return to
}

// The question of a check in the tools, for the website it was asked about.
async function checked(tx: Tx, s: Scope, { check, id, tracked, topic, brand }: Adopt): Promise<Add> {
  const number = check
  const list = async (site?: string) =>
    (await domainChecks.list(tx, s.org, 1, { number, kind: 'prompt', ...(site && { site }) }))?.items[0]
  const entry = (await list(s.site)) ?? (await list())
  if (!entry) throw new Fault('not_found')
  if (entry.domain && !belongsTo(entry.domain, s.domain) && !belongsTo(s.domain, entry.domain))
    throw new Fault('conflict')
  const asked = AiCheck.options[2].pick({ question: true, brand: true }).parse({
    question: entry.asked.question,
    brand: entry.asked.brand ?? null,
  })
  const place = placeOf(entry.market)
  const name = brand ?? asked.brand
  if (!place || !name) throw new Fault('invalid_request')
  return {
    ...Prompt.omit({ kind: true }).parse({ text: asked.question, brand: name, tracked, ...place }),
    id,
    ...(topic && { topic }),
  }
}
