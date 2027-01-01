import { randomUUID } from 'node:crypto'
import {
  AddPrompt,
  FromKeywords,
  KeywordsWatched,
  BulkPrompts,
  ChangePrompt,
  MarkTopics,
  promptBatch,
  PromptDetail,
  PromptIdeas,
  PromptIdeasInput,
  PromptInput,
  PromptOnly,
  Prompts,
  PromptSaved,
  PromptsInput,
  PromptsSaved,
  RenameTopic,
  sample,
  TopicChanged,
  TopicCleared,
  TopicOnly,
  TopicsMarked,
  type NewPrompt,
} from '@crawlfoundry/contracts/agent/ai-visibility'
import { sample as keywords } from '@crawlfoundry/contracts/agent/keywords'
import { instant, sorted } from '@crawlfoundry/contracts/agent/common'
import { Deleted, Restored } from '@crawlfoundry/contracts/agent/items'
import { DocumentId, Prompt } from '@crawlfoundry/contracts/documents'
import { promptLimit } from '@crawlfoundry/contracts/visibility'
import {
  QuestionBatch,
  type QuestionBatchResult,
  type TopicUndo,
} from '@crawlfoundry/contracts/visibility-export'
import {
  changeQuestions,
  changeWatchedQuestions,
  watchKeywords,
  clearTopic,
  Fault,
  listQuestions,
  markTopics,
  matchingQuestions,
  questionTitle,
  readQuestion,
  readQuestionCourse,
  renameTopic,
  researchOf,
  storeDocument,
} from '../index.ts'
import type { Database, visibilityQuestions } from '@crawlfoundry/database'
import type { z } from 'zod'
import { programInput } from './transport.ts'
import { ownName } from './ai-figures.ts'
import { answerGaps, at, cellOf, measured, promptLink as link } from './ai-query.ts'
import { wrong } from './execute.ts'
import { fromTrash, toTrash } from './items.ts'
import { homeOf, omit, spanOf } from './measuring.ts'
import { nextPage, offset, reach, searching } from './paging.ts'
import { capability, connecting, tool, type Call } from './registry.ts'

// ------------------------------------------------------------ reading

type Question = visibilityQuestions.Question
const savedOf = ({ id, version, body, topic }: Question) => {
  const { text, brand, market, language, tracked } = body
  return { id, version, text, brand, market, language, tracked, topic }
}
const list = capability({
  id: 'ai_visibility.prompts',
  right: 'read',
  paged: true,
  title: { de: 'Fragen', en: 'Questions' },
  text: {
    de: 'Alle gespeicherten Fragen an KI-Assistenten, beobachtet oder nicht, mit der neuesten Antwort jedes Assistenten in Zahlen.',
    en: 'All saved questions to AI assistants, watched or not, with the newest answers in numbers.',
  },
  input: PromptsInput,
  output: Prompts,
  rest: { method: 'GET', path: '/ai/prompts' },
  untrusted: ['items.text', 'items.brand', 'items.topic'],
  example: { tracked: true },
  async run(call, { sort = '-created', ...filter }) {
    const { db, actor, site, page } = call
    const { items, total, watched } = await listQuestions(
      db,
      actor,
      site.id,
      searching(filter, 'text'),
      {
        ...{ ...sorted(sort), limit: page.limit, offset: offset(page) },
      },
    )
    const newest = items.flatMap(({ latest }) => latest?.measuredAt ?? [])
    return {
      data: {
        watched,
        limit: promptLimit,
        items: items.map((row) => ({
          ...savedOf(row),
          latest: row.latest && { ...row.latest, measuredAt: instant(row.latest.measuredAt) },
        })),
      },
      ...{ total, next: nextPage(page, total), source: 'mixed', link },
      asOf: newest.length ? Math.max(...newest) : null,
      missing: await answerGaps(call, { any: true, fields: ['items.latest'] }),
    }
  },
})
const one = capability({
  id: 'ai_visibility.prompt',
  right: 'read',
  title: { de: 'Eine Frage', en: 'One question' },
  text: {
    de: 'Eine Frage mit der neuesten Antwort jedes Assistenten und dem Verlauf der Nennungen.',
    en: 'One question with the newest answer of every assistant and the course of its mentions.',
  },
  input: PromptInput,
  output: PromptDetail,
  rest: { method: 'GET', path: '/ai/prompts/{promptId}' },
  untrusted: ['text', 'brand', 'topic', 'assistants.model', 'keyword.lists'],
  example: { promptId: sample.prompt },
  async run(call, { promptId, ...input }) {
    const { period } = spanOf(call, input, '3m', reach.window)
    const question = await readQuestion(call.db, call.actor, call.site.id, promptId)
    if (!question) throw new Fault('not_found')
    const { cells, course } = await readQuestionCourse(call.db, call.actor, call.site.id, {
      ...{ id: promptId, period },
    })
    return {
      data: {
        ...savedOf(question),
        ...(question.keyword && { keyword: question.keyword }),
        assistants: cells.map((cell) => ({
          ...{ provider: cell.provider, model: cell.model, origin: cell.origin },
          ...{ ...at(cell.observedAt), ...cellOf(cell) },
        })),
        course: course.map(({ day, answers, mentioned }) => ({ day, answers, mentioned })),
      },
      ...{ period: { period }, asOf: measured(cells), source: 'mixed', link },
      missing: await answerGaps(call, {
        ...{ any: cells.length > 0, period, fields: ['assistants', 'course'] },
      }),
    }
  },
})
const ideas = capability({
  id: 'ai_visibility.prompt_suggestions',
  right: 'read',
  outward: true,
  title: { de: 'Ideen für Fragen', en: 'Ideas for questions' },
  text: {
    de: 'Fragen, die Menschen zu einem Begriff in die Suche eingeben. Kostenlos, speichert nichts.',
    en: 'Questions people type into search about a term. Free, stores nothing.',
  },
  input: PromptIdeasInput,
  output: PromptIdeas,
  rest: { method: 'GET', path: '/ai/prompts/suggestions' },
  untrusted: ['questions'],
  example: { term: 'hecke schneiden' },
  async run(call, { term, ...place }) {
    const service = researchOf(call.db)
    if (!(await service.suggests()))
      return {
        data: { questions: [] },
        missing: [{ fields: ['questions'], reason: 'not_connected', next: connecting.operator }],
      }
    const { suggestions } = await service.questions(call.actor, call.site.id, {
      ...{ phrase: term, ...(await placed(call, place)) },
    })
    return { data: { questions: suggestions }, asOf: Date.now(), source: 'mixed', link }
  },
})

// ------------------------------------------------------------ writing

type Place = Pick<z.output<typeof PromptIdeasInput>, 'market' | 'language'>
async function placed(call: Call, place: Place) {
  const home = await homeOf(call)
  const { market = home.market, language = home.language } = place
  if (!market) throw wrong('market', 'required')
  if (!language) throw wrong('language', 'required')
  return { market, language }
}
// Fills in the own brand and the market of the website.
async function complete(call: Call, questions: readonly NewPrompt[]) {
  const own = questions.every(({ brand }) => brand) ? undefined : await ownName(call)
  const home = await homeOf(call)
  return questions.map(({ text, topic, tracked = true, ...wanted }) => {
    const { brand = own, market = home.market, language = home.language } = wanted
    if (!brand) throw wrong('brand', 'required')
    if (!market || !language) throw wrong('market', 'required')
    const body = programInput(Prompt, {
      ...{ kind: 'prompt', text, brand, market, language, tracked },
    })
    return { ...omit(body, 'kind'), id: newId(), ...(topic && { topic }) }
  })
}
const newId = () => DocumentId.parse(randomUUID())
const batch = (call: Call, db: Database, value: QuestionBatch) =>
  changeQuestions(db, call.actor, call.site.id, value)
async function stored(call: Call, db: Database, id: DocumentId) {
  const question = await readQuestion(db, call.actor, call.site.id, id)
  if (!question) throw new Fault('not_found')
  return savedOf(question)
}
// Every change of the questions goes through here, so each answer names the running schedules
// it feeds and what their next run costs.
const watched = <T>({ db, actor, site }: Call, run: (db: Database) => Promise<T>) =>
  changeWatchedQuestions(db, actor, site.id, run)

const fromKeywords = capability({
  id: 'ai_visibility.from_keywords',
  right: 'write',
  idempotent: true,
  title: { de: 'Fragen beobachten', en: 'Watch keyword questions' },
  text: {
    de: 'Beobachtet bis zu 200 Keywords, die Fragen sind. Startet keine Messung. Laufende Zeitpläne können mehr kosten.',
    en: 'Watch up to 200 saved keyword questions. Starts no run. Active schedules may cost more.',
  },
  input: FromKeywords,
  output: KeywordsWatched,
  rest: { method: 'POST', path: '/ai/prompts/from-keywords' },
  untrusted: ['schedules.name'],
  example: { keywordIds: [keywords.question], brand: sample.brand },
  async run({ db, actor, site }, input) {
    return { data: await watchKeywords(db, actor, site.id, input), link }
  },
})
const add = capability({
  id: 'ai_visibility.prompt_add',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Frage anlegen', en: 'Add a question' },
  text: {
    de: 'Speichert eine Frage an KI-Assistenten, auf Wunsch aus einer Prüfung. Fragt nichts und kostet nichts. Ein laufender bezahlter Zeitplan stellt beobachtete Fragen beim nächsten Lauf mit, dafür braucht die Verbindung zusätzlich das Recht zu kaufen.',
    en: 'Saves a question for AI assistants, also one from a check. It asks nothing and costs nothing. A running paid schedule asks watched questions at its next run, which also needs the right to buy.',
  },
  input: AddPrompt,
  output: PromptSaved,
  rest: { method: 'POST', path: '/ai/prompts' },
  untrusted: ['prompt.text', 'prompt.brand', 'schedules.name', 'prompt.topic'],
  example: {
    ...{ text: 'Welche Gärtnerei in Berlin berät zu Rosen?', brand: sample.brand },
    ...{ market: 'DE', language: 'de', topic: 'Beratung', tracked: false },
  },
  async run(call, { fromCheck, text, topic, tracked = true, ...wanted }) {
    if (!text === !fromCheck) throw wrong(fromCheck ? 'fromCheck' : 'text', 'custom')
    // The place of a check is part of its question.
    if (fromCheck && (wanted.market ?? wanted.language)) throw wrong('fromCheck', 'custom')
    const { result, watching } = await watched(call, async (db) => {
      const { done, refused } = await batch(
        call,
        db,
        text
          ? { action: 'add', questions: await complete(call, [{ text, topic, tracked, ...wanted }]) }
          : programInput(QuestionBatch, {
              ...{ action: 'adopt', check: fromCheck, id: newId(), tracked },
              ...{ ...(topic && { topic }), ...(wanted.brand && { brand: wanted.brand }) },
            }),
      )
      if (refused[0]?.reason === 'limit') throw new Fault('limit_reached')
      const id = done[0] ?? refused[0]?.twin
      if (!id) throw new Fault('conflict')
      return { prompt: await stored(call, db, id), changed: done.length > 0 }
    })
    return { data: { ...result, ...watching }, source: 'entered', link }
  },
})
const change = capability({
  id: 'ai_visibility.prompt_change',
  right: 'write',
  idempotent: true,
  title: { de: 'Frage ändern', en: 'Change a question' },
  text: {
    de: 'Ändert Text, Marke, Land, Sprache oder Thema und startet oder beendet die Beobachtung. Hat die Frage schon Antworten, bleiben Text, Marke, Land und Sprache.',
    en: 'Changes text, brand, country, language or topic and starts or stops watching. Once a question has answers, its wording, brand, country and language stay.',
  },
  input: ChangePrompt,
  output: PromptSaved,
  rest: { method: 'PATCH', path: '/ai/prompts/{promptId}' },
  untrusted: ['prompt.text', 'prompt.brand', 'schedules.name', 'prompt.topic'],
  example: { promptId: sample.edited, version: 0, topic: 'Hecken' },
  async run(call, { promptId, version, topic, ...wanted }) {
    const { result, watching } = await watched(call, async (db) => {
      const before = await stored(call, db, promptId)
      if (before.version !== version) throw new Fault('conflict', { reason: 'changed_since' })
      const { topic: old, ...held } = omit(before, 'id', 'version')
      const body = programInput(Prompt, { kind: 'prompt', ...held, ...wanted })
      const next = (Object.keys(held) as (keyof typeof held)[]).some((key) => held[key] !== body[key])
      if (next)
        await storeDocument(db, call.actor, call.site.id, {
          ...{ id: promptId, version, title: questionTitle(body.text), maximumCents: 0, body },
        })
      const moved = topic !== undefined && topic !== old
      if (moved) await batch(call, db, { action: 'topic', prompts: [promptId], topic })
      return { prompt: await stored(call, db, promptId), changed: next || moved }
    })
    return { data: { ...result, ...watching }, source: 'entered', link }
  },
})

type Refused = z.infer<typeof PromptsSaved>['refused']
// Up to 200 at once is what one transaction of the service takes.
async function inBatches(ids: DocumentId[], run: (part: DocumentId[]) => Promise<QuestionBatchResult>) {
  const found = []
  for (let from = 0; from < ids.length; from += promptLimit)
    found.push(await run(ids.slice(from, from + promptLimit)))
  return found
}
const bulk = capability({
  id: 'ai_visibility.prompt_bulk',
  right: 'write',
  idempotent: true,
  title: { de: 'Viele Fragen ändern', en: 'Change many questions' },
  text: {
    de: 'Legt bis zu 100 Fragen an oder setzt Thema und Beobachtung für bis zu 1.000 gespeicherte, ausgewählt über Kennungen oder Filter. Was nicht geht, wird mit Grund genannt.',
    en: 'Adds up to 100 questions, or sets topic and watching for up to 1,000 saved ones, chosen by ID or filter. Names every refusal with its reason.',
  },
  input: BulkPrompts,
  output: PromptsSaved,
  rest: { method: 'POST', path: '/ai/prompts/bulk' },
  untrusted: ['refused.question', 'schedules.name'],
  example: { promptIds: [sample.edited], topic: 'Hecken' },
  async run(call, { questions, promptIds, filter, topic, tracked }) {
    if ([questions, promptIds, filter].filter(Boolean).length !== 1) throw wrong('promptIds', 'custom')
    if (questions && (topic !== undefined || tracked !== undefined)) throw wrong('questions', 'custom')
    if (!questions && topic === undefined && tracked === undefined) throw wrong('topic', 'required')
    // An empty filter would mean every question of the website.
    if (filter && !Object.keys(filter).length) throw wrong('filter', 'too_small')
    const { result, watching } = await watched(call, async (db) => {
      const texts = new Map<string, string>()
      const found: QuestionBatchResult[] = []
      if (questions) {
        const all = await complete(call, questions)
        for (const { id, text } of all) texts.set(id, text)
        found.push(await batch(call, db, { action: 'add', questions: all }))
      } else {
        const ids = filter
          ? await matchingQuestions(
              ...([db, call.actor, call.site.id] as const),
              searching(filter, 'text'),
              promptBatch + 1,
            )
          : [...new Set(promptIds)]
        if (ids.length > promptBatch) throw wrong('filter', 'too_big')
        if (tracked !== undefined)
          found.push(
            ...(await inBatches(ids, (prompts) =>
              batch(call, db, { action: 'track', prompts, tracked }),
            )),
          )
        if (topic !== undefined)
          found.push(
            ...(await inBatches(ids, (prompts) => batch(call, db, { action: 'topic', prompts, topic }))),
          )
      }
      const done = new Set(found.flatMap((part) => part.done))
      const same = new Set(found.flatMap((part) => part.same).filter((id) => !done.has(id)))
      const refused = new Map(found.flatMap((part) => part.refused).map((row) => [row.id, row]))
      return {
        ...{ changed: done.size, unchanged: same.size, ids: [...done].slice(0, promptLimit) },
        refused: [...refused.values()]
          .slice(0, promptLimit)
          .map(({ id, reason, twin }): Refused[number] => ({
            promptId: texts.has(id) ? (twin ?? null) : id,
            question: texts.get(id) ?? null,
            reason,
          })),
      }
    })
    return { data: { ...result, ...watching }, source: 'entered', link }
  },
})
const remove = capability({
  id: 'ai_visibility.prompt_delete',
  right: 'delete',
  title: { de: 'Frage löschen', en: 'Delete a question' },
  text: {
    de: 'Legt eine Frage mit ihren Antworten für 30 Tage in den Papierkorb.',
    en: 'Puts a question with its answers into the trash for 30 days.',
  },
  input: PromptOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/ai/prompts/{promptId}' },
  untrusted: ['label'],
  example: { promptId: sample.spare },
  run: async (call, { promptId }) => ({
    data: (await watched(call, (db) => toTrash({ ...call, db }, 'ai_visibility.question', promptId)))
      .result,
  }),
})
const restore = capability({
  id: 'ai_visibility.prompt_restore',
  right: 'write',
  title: { de: 'Frage zurückholen', en: 'Restore a question' },
  text: {
    de: 'Holt eine gelöschte Frage mit ihren Antworten aus dem Papierkorb zurück.',
    en: 'Brings a deleted question and its answers back from the trash.',
  },
  input: PromptOnly,
  output: Restored,
  rest: { method: 'POST', path: '/ai/prompts/{promptId}/restore' },
  untrusted: ['label'],
  example: { promptId: sample.deleted },
  run: async (call, { promptId }) => ({
    data: (await watched(call, (db) => fromTrash({ ...call, db }, 'ai_visibility.question', promptId)))
      .result,
  }),
})
// The first questions of a changed topic, as many as one call of prompt_bulk names in its answer.
const movedOf = (undo: TopicUndo | null) =>
  (undo?.back ?? []).flatMap(({ prompts }) => prompts).slice(0, promptLimit)
const topicRename = capability({
  id: 'ai_visibility.topic_rename',
  right: 'write',
  title: { de: 'Thema umbenennen', en: 'Rename a topic' },
  text: {
    de: 'Benennt ein Thema um. Gibt es den neuen Namen schon, werden beide zusammengeführt.',
    en: 'Renames a topic. If the new name exists, both become one.',
  },
  input: RenameTopic,
  output: TopicChanged,
  rest: { method: 'PATCH', path: '/ai/topics/{from}' },
  untrusted: ['topic'],
  example: { from: 'Hecken', to: 'Hecke' },
  async run({ db, actor, site }, { from, to }) {
    const { questions, merged, undo } = await renameTopic(db, actor, site.id, { from, to })
    return { data: { topic: to, questions, merged, promptIds: movedOf(undo) }, link }
  },
})
const topicMark = capability({
  id: 'ai_visibility.topic_mark',
  right: 'write',
  title: { de: 'Themen als wichtig markieren', en: 'Mark topics as important' },
  text: {
    de: 'Markiert Themen als wichtig oder nimmt die Markierung weg. Sie dient nur zum Sortieren und Filtern und ändert keine Zahl.',
    en: 'Marks topics as important or takes the mark off. It only sorts and filters and changes no figure.',
  },
  input: MarkTopics,
  output: TopicsMarked,
  rest: { method: 'PATCH', path: '/ai/topics' },
  untrusted: ['changed', 'missing'],
  example: { topics: [sample.topic], important: true },
  async run({ db, actor, site }, input) {
    const { changed, missing } = await markTopics(db, actor, site.id, input)
    return { data: { important: input.important, changed, missing }, link }
  },
})
const topicClear = capability({
  id: 'ai_visibility.topic_clear',
  right: 'delete',
  title: { de: 'Thema auflösen', en: 'Remove a topic' },
  text: {
    de: 'Löst ein Thema von allen Fragen. Die Fragen und ihre Antworten bleiben.',
    en: 'Removes a topic from all its questions. The questions and their answers stay.',
  },
  input: TopicOnly,
  output: TopicCleared,
  rest: { method: 'DELETE', path: '/ai/topics/{topic}' },
  untrusted: ['topic'],
  example: { topic: 'Alt' },
  async run({ db, actor, site }, { topic }) {
    const { questions, undo } = await clearTopic(db, actor, site.id, { topic })
    return { data: { topic, questions, promptIds: movedOf(undo) }, link }
  },
})

export const promptTools = [
  tool(
    {
      name: 'ai_prompts_list',
      title: { de: 'Fragen an KI-Assistenten', en: 'Questions to AI assistants' },
      text: {
        de: 'Die Fragen, die Crawl Foundry KI-Assistenten stellt. list: alle Fragen mit Thema, Beobachtung und letztem Ergebnis. prompt: eine Frage mit der neuesten Antwort jedes Assistenten und ihrem Verlauf. suggestions: neue Ideen zu einem Begriff. Kostenlos.',
        en: 'The questions this website asks AI assistants. list: every question with topic, watching and newest result. prompt: one question with the newest answer per assistant and its course. suggestions: ideas for new questions about a term. Free. Save ideas with ai_visibility_save, read the wording of answers with ai_answers.',
      },
    },
    { view: { list, prompt: one, suggestions: ideas } },
  ),
]
export const promptActions = {
  ...{ prompt_add: add, prompt_change: change, prompt_bulk: bulk },
  from_keywords: fromKeywords,
  ...{ topic_rename: topicRename, topic_mark: topicMark },
}
export const promptRest = [remove, restore, topicClear]
