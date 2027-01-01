import { randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { FromKeywords, KeywordsWatched } from '@crawlfoundry/contracts/agent/ai-visibility'
import { DocumentId, type Prompt } from '@crawlfoundry/contracts/documents'
import {
  FromQuestions,
  type Market,
  Phrase,
  QuestionsSaved,
  type KeywordId,
} from '@crawlfoundry/contracts/keywords'
import { researchDevice } from '@crawlfoundry/contracts/keyword-discovery'
import { isQuestion, questionKey } from '@crawlfoundry/contracts/question-text'
import type { QuestionBatch } from '@crawlfoundry/contracts/visibility-export'
import {
  keywords,
  visibilityBrand,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { adoptKeywords } from './keyword-adoption.ts'
import { moduleCommand } from './modules.ts'
import { identity, sourceRows, questionsByText } from './question-links.ts'
import { changeWatchedQuestions } from './question-watch.ts'
import { inside } from './ranking-watch.ts'
import { changeQuestions } from './visibility-questions.ts'

type Candidate = { promptId: DocumentId; phrase: string; market: Market }
function spelling({ text, language }: Prompt) {
  const plain = text.replace(/[?¿？]+$/u, '').trim()
  return isQuestion(plain, language) ? plain : text
}
async function candidates(
  tx: Tx,
  s: Scope,
  promptIds: DocumentId[],
  refused: QuestionsSaved['refused'],
) {
  const rows = await sourceRows(tx, s, 'visibility', (other) =>
    visibilityBrand.questions(other, s, promptIds),
  )
  const byId = new Map(rows.map(({ id, body }) => [id, body]))
  const keys = rows
    .filter(({ body }) => body.tracked && body.text.length <= 180)
    .map(({ body }) => questionKey(body.text))
  const matches = keys.length ? await keywords.forQuestions(tx, s, keys) : []
  const known = new Map(matches.map((row) => [identity(row, row.phrase), row]))
  const seen = new Set<string>()
  const wanted: Candidate[] = []
  for (const promptId of new Set(promptIds)) {
    const body = byId.get(promptId)
    if (!body?.tracked) {
      refused.push({ promptId, reason: body ? 'not_watched' : 'missing' })
      continue
    }
    const key = identity(body, body.text)
    const existing = known.get(key)
    const phrase = existing?.phrase ?? spelling(body)
    if (body.text.length > 180) refused.push({ promptId, reason: 'too_long' })
    else if (!questionKey(body.text) || !Phrase.safeParse(phrase).success)
      refused.push({ promptId, reason: 'invalid_request' })
    else if (seen.has(key)) refused.push({ promptId, reason: 'duplicate' })
    else {
      seen.add(key)
      const { market, language } = body
      wanted.push({
        promptId,
        phrase,
        market: {
          market,
          language,
          engine: 'google',
          device: existing?.device ?? researchDevice,
          location: existing?.location ?? null,
        },
      })
    }
  }
  return wanted
}

export function saveQuestions(db: Database, actor: Principal, site: WorkspaceId, input: FromQuestions) {
  const parsed = FromQuestions.safeParse(input)
  if (!parsed.success) throw new Fault('invalid_request')
  const { promptIds, list } = parsed.data
  return moduleCommand('keywords', db, actor, site, async (tx, s, queue) => {
    const refused: QuestionsSaved['refused'] = []
    const wanted = await candidates(tx, s, promptIds, refused)
    const locked = inside(db, tx, queue)
    let saved = 0
    for (const group of Map.groupBy(wanted, (row) => JSON.stringify(row.market)).values()) {
      const result = await adoptKeywords(
        locked,
        actor,
        site,
        group[0]!.market,
        group.map((row) => row.phrase),
        {
          list: list ?? undefined,
          source: 'manual',
          tracked: false,
        },
      )
      saved += result.saved
      for (const { phrase, reason } of result.refused) {
        const { promptId } = group.find((row) => row.phrase === phrase)!
        refused.push({ promptId, reason })
      }
    }
    return QuestionsSaved.parse({ saved, refused })
  })
}

type Add = Extract<QuestionBatch, { action: 'add' }>['questions']
async function plan(tx: Tx, s: Scope, { keywordIds, brand, topic }: FromKeywords) {
  const rows = await sourceRows(tx, s, 'keywords', (other) => keywords.selected(other, s, keywordIds))
  const byId = new Map(rows.map((row) => [row.id, row]))
  const known = await questionsByText(tx, s)
  const seen = new Set<string>()
  const source = new Map<DocumentId, KeywordId>()
  const track: DocumentId[] = []
  const questions: Add = []
  const refused: KeywordsWatched['refused'] = []
  for (const keywordId of new Set(keywordIds)) {
    const row = byId.get(keywordId)
    if (!row || !isQuestion(row.phrase, row.language) || !questionKey(row.phrase)) {
      refused.push({ keywordId, reason: row ? 'not_question' : 'missing' })
      continue
    }
    const key = identity(row, row.phrase)
    if (seen.has(key)) {
      refused.push({ keywordId, reason: 'duplicate' })
      continue
    }
    seen.add(key)
    const old = known.get(key)?.id
    const id = old ?? DocumentId.parse(randomUUID())
    source.set(id, keywordId)
    if (old) track.push(id)
    else {
      brand ??=
        (await visibilityBrand.read(tx, s))?.names[0] ??
        (await visibilityBrand.questionBrands(tx, s))[0]?.brand
      if (!brand) throw new Fault('invalid_request', { fields: [{ path: 'brand', issue: 'required' }] })
      questions.push({
        id,
        text: row.phrase,
        market: row.market,
        language: row.language,
        brand,
        topic,
        tracked: true,
      })
    }
  }
  return { source, track, questions, refused }
}

export async function watchKeywords(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: FromKeywords,
) {
  const parsed = FromKeywords.safeParse(input)
  if (!parsed.success) throw new Fault('invalid_request')
  const request = parsed.data
  const { result, watching } = await changeWatchedQuestions(db, actor, site, async (locked) => {
    const { source, track, questions, refused } = await moduleCommand(
      'visibility',
      locked,
      actor,
      site,
      (tx, s) => plan(tx, s, request),
    )
    const done: DocumentId[] = []
    const same: DocumentId[] = []
    const apply = async (batch: QuestionBatch) => {
      const part = await changeQuestions(locked, actor, site, batch)
      done.push(...part.done)
      same.push(...part.same)
      for (const { id, reason } of part.refused) {
        if (reason === 'running') throw new Fault('conflict')
        refused.push({ keywordId: source.get(id)!, reason })
      }
    }
    if (track.length) await apply({ action: 'track', prompts: track, tracked: true })
    if (questions.length) await apply({ action: 'add', questions })
    return { done, same, refused }
  })
  return KeywordsWatched.parse({ ...result, ...watching })
}
