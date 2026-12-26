import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { AiCheck, placeOf } from '@crawlfoundry/contracts/domain-checks'
import { belongsTo, Prompt, type DocumentId } from '@crawlfoundry/contracts/documents'
import { promptLimit } from '@crawlfoundry/contracts/visibility'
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

type Add = Extract<QuestionBatch, { action: 'add' }>['questions'][number]
type Adopt = Extract<QuestionBatch, { action: 'adopt' }>
type Outcome = 'done' | 'same' | QuestionRefusal

export const questionTitle = (text: string) =>
  Array.from(text.replace(/\s+/gu, ' ')).slice(0, 95).join('')
const keyOf = ({ text, brand, market, language }: Omit<Prompt, 'kind' | 'tracked'>) =>
  JSON.stringify([text.trim().toLowerCase(), brand.trim().toLowerCase(), market, language])

// Many questions at once. What cannot be done is named with its reason, the rest is stored.
export function changeQuestions(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: QuestionBatch,
) {
  const batch = QuestionBatch.parse(input)
  return moduleCommand('visibility', db, actor, workspace, async (tx, s) => {
    let watched = await visibilityBrand.watched(tx, s)
    const outcomes = new Map<DocumentId, Outcome>()
    const twins = new Map<DocumentId, DocumentId>()
    let undo: TopicUndo | undefined

    if (batch.action === 'add' || batch.action === 'adopt') {
      const questions = batch.action === 'add' ? batch.questions : [await checked(tx, s, batch)]
      const known = new Map(
        (await visibilityBrand.questions(tx, s)).map(({ id, body }) => [keyOf(body), id]),
      )
      for (const { id, topic, ...question } of questions) {
        const twin = known.get(keyOf(question))
        const outcome =
          twin === id
            ? 'same'
            : twin
              ? 'duplicate'
              : question.tracked && watched >= promptLimit
                ? 'limit'
                : 'done'
        outcomes.set(id, outcome)
        if (twin && twin !== id) twins.set(id, twin)
        if (outcome !== 'done') continue
        const body = { kind: 'prompt' as const, ...question }
        await store(tx, s, {
          id,
          version: null,
          title: questionTitle(question.text),
          maximumCents: 0,
          body,
        })
        if (topic) await assign(tx, s, [id], topic)
        known.set(keyOf(question), id)
        if (question.tracked) watched++
      }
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
    return QuestionBatchResult.parse({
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
    })
  })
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
