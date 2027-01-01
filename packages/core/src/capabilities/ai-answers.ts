import {
  AnswerDetail,
  AnswerInput,
  AnswerOnly,
  Answers,
  AnswerSaved,
  AnswersInput,
  Citations,
  CitationsInput,
  CitedQuestions,
  CitedQuestionsInput,
  ExplorationAnswer,
  ExplorationInput,
  Explorations,
  ExplorationsInput,
  sample,
  SaveAnswer,
} from '@crawlfoundry/contracts/agent/ai-visibility'
import { instant, sorted } from '@crawlfoundry/contracts/agent/common'
import { Deleted, Restored } from '@crawlfoundry/contracts/agent/items'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { answerPages } from '@crawlfoundry/contracts/visibility'
import type { CitationView } from '@crawlfoundry/contracts/visibility-citations'
import {
  deterministicUuid,
  Fault,
  listAnswers,
  listExplorations,
  readAnswerDetail,
  readCitationQuestions,
  readCitations,
  readExploration,
  readQuestion,
  storeDocument,
} from '../index.ts'
import type { z } from 'zod'
import { answerGaps, citationLink, link, openAnswer, selection, share } from './ai-query.ts'
import { fromTrash, toTrash } from './items.ts'
import { fitting, omit, spanOf } from './measuring.ts'
import { nextPage, offset, reach } from './paging.ts'
import { inPages } from './ranking-query.ts'
import { capability, tool, type Call } from './registry.ts'

// ------------------------------------------------------------ answers

const list = capability({
  id: 'ai_visibility.answers',
  right: 'read',
  paged: true,
  brief: [
    'question',
    'provider',
    'origin',
    'measuredAt',
    'mentioned',
    'cited',
    'rank',
    'competitors',
    'excerpt',
  ],
  title: { de: 'Antworten', en: 'Answers' },
  text: {
    de: 'Gespeicherte Antworten der Assistenten, neueste zuerst, mit einem Auszug rund um die Marke.',
    en: 'Stored answers of the assistants, newest first, with an excerpt around the brand.',
  },
  input: AnswersInput,
  output: Answers,
  rest: { method: 'GET', path: '/ai/answers' },
  untrusted: ['items.question', 'items.excerpt', 'items.competitors', 'items.model'],
  example: { mentioned: true },
  async run(call, { promptId, provider, origin, mentioned, ...input }) {
    const { period } = spanOf(call, input, '3m', reach.window)
    const start = offset(call.page)
    const rows = await listAnswers(
      ...([call.db, call.actor, call.site.id, period] as const),
      { ...{ provider, origin, mentioned }, prompt: promptId },
      { limit: call.page.limit, offset: start },
    )
    const total = rows[0]?.total ?? 0
    const { items, next } = fitting(
      call,
      { items: rows, total, next: nextPage(call.page, total) },
      ({ question, excerpt }) => 6 + (question.length + excerpt.length) / 55,
    )
    return {
      data: {
        items: items.map(({ prompt, measuredAt, ...row }) => ({
          ...{ ...omit(row, 'total'), promptId: prompt, measuredAt: instant(measuredAt) },
        })),
      },
      ...{ total, next, period: { period }, source: 'mixed', link },
      asOf: rows[0]?.measuredAt,
      missing: await answerGaps(call, {
        ...{ any: rows.length > 0 || start > 0, fields: ['items'], period, origin },
      }),
    }
  },
})
// A tool gets a long answer in parts it can read, and the first links of it.
const readable = { mcp: { characters: 6000, links: 15 }, api: { characters: 48000, links: 50 } }
const answer = capability({
  id: 'ai_visibility.answer',
  right: 'read',
  title: { de: 'Eine Antwort', en: 'One answer' },
  text: {
    de: 'Antwort mit Marken und Quellen. Bei Google sind Folgefragen verwandte Fragen, sonst Suchen des Assistenten.',
    en: 'Full answer with brands and sources. Follow-ups are related questions on Google and assistant searches elsewhere.',
  },
  input: AnswerInput,
  output: AnswerDetail,
  rest: { method: 'GET', path: '/ai/answers/{answerId}' },
  untrusted: ['question', 'text', 'citations', 'sources', 'followUps', 'model'],
  example: { answerId: sample.answer },
  async run(call, { answerId, textFrom = 0 }) {
    const { db, actor, site, channel } = call
    const id = DocumentId.parse(answerId)
    const { record, ...found } = await openAnswer(call, id, readAnswerDetail(db, actor, site.id, id))
    const { prompt, model, observedAt, response, ...body } = record.body
    const question = await readQuestion(db, actor, site.id, prompt)
    const { characters, links } = readable[channel]
    const end = textFrom + characters
    return {
      data: {
        ...{ id, version: record.version, promptId: prompt, question: question?.body.text ?? '' },
        ...{ provider: found.provider, model, origin: found.origin },
        ...{ measuredAt: instant(observedAt), mentioned: found.mentioned, cited: found.cited },
        ...{ rank: found.rank, brands: found.brands },
        ...{ text: response.slice(textFrom, end), textFrom, characters: response.length },
        textNext: end < response.length ? end : null,
        ...{ citationCount: body.citations.length, sourceCount: body.sources.length },
        citations: body.citations.slice(0, links),
        sources: body.sources.slice(0, links),
        followUps: body.followUps,
      },
      asOf: observedAt,
      source: found.provider ? 'purchased' : 'entered',
      link,
    }
  },
})
const explorations = capability({
  id: 'ai_visibility.explorations',
  right: 'read',
  paged: true,
  title: { de: 'Frühere Einzelfragen', en: 'Earlier single questions' },
  text: {
    de: 'Fragen, die jemand früher einzeln an mehrere Assistenten gestellt hat, mit deren Antworten im Auszug.',
    en: 'Questions somebody once asked several assistants one by one, with excerpts of their answers.',
  },
  input: ExplorationsInput,
  output: Explorations,
  rest: { method: 'GET', path: '/ai/explorations' },
  untrusted: [
    'items.question',
    'items.results.label',
    'items.results.model',
    'items.results.brands',
    'items.results.excerpt',
    'items.brand',
  ],
  example: {},
  async run({ db, actor, site, page, channel }, { search = '' }) {
    const start = offset(page)
    const { items, total } = await listExplorations(db, actor, site.id, search, {
      ...{ limit: Math.min(page.limit, 20), offset: start },
    })
    const next = start + items.length
    const length = channel === 'mcp' ? 280 : 48000
    return {
      data: {
        items: items.map(({ results, ...row }) => ({
          ...{ id: row.id, question: row.text, brand: row.brand, market: row.market },
          ...{ language: row.language, askedAt: instant(row.createdAt), promptId: row.savedPromptId },
          // The initial rows are placeholders until all models have returned.
          ...(row.state === 'running' && { running: true as const }),
          results: (row.state === 'running' ? [] : results).map(
            ({ provider, label, model, state, response, ...result }) => ({
              ...{ provider, label, model },
              state: state === 'completed' && response === null ? ('not_shared' as const) : state,
              mentioned: response === null ? null : result.mentioned,
              cited: response === null ? null : result.cited,
              ...{ brands: result.brands, citations: result.citations.length },
              excerpt: response && response.slice(0, length),
            }),
          ),
        })),
      },
      ...{ total, next: next < total && items.length ? String(next) : null, source: 'mixed', link },
      asOf: items[0]?.createdAt,
    }
  },
})

const exploration = capability({
  id: 'ai_visibility.exploration',
  right: 'read',
  title: { de: 'Antwort auf eine Einzelfrage', en: 'One model answer' },
  text: {
    de: 'Lies die Antwort eines Modells mit Zitaten und Quellen. Für weitere Seiten nutze textNext und linksNext.',
    en: 'Read one model answer with citations and sources. Continue with textNext and linksNext.',
  },
  input: ExplorationInput,
  output: ExplorationAnswer,
  rest: { method: 'GET', path: '/ai/explorations/{explorationId}/{provider}' },
  untrusted: ['question', 'model', 'text', 'citations', 'sources'],
  example: { explorationId: sample.exploration, provider: 'local' },
  async run({ db, actor, site, channel }, { explorationId, provider, textFrom = 0, linksFrom = 0 }) {
    const row = await readExploration(db, actor, site.id, explorationId)
    const result = row.results.find((item) => item.provider === provider)
    if (!result) throw new Fault('not_found')
    const state = row.state === 'running' ? ('running' as const) : result.state
    if (state === 'completed' && result.response === null) throw new Fault('not_shared')
    const { response, citations, sources } =
      state === 'completed' ? result : { response: null, citations: [], sources: [] }
    const { characters, links } = readable[channel]
    const length = response?.length ?? 0
    let end = textFrom + characters
    if (response && end < length && /[\uD800-\uDBFF]/.test(response.charAt(end - 1))) end--
    const until = linksFrom + links
    return {
      data: {
        ...{
          explorationId,
          provider,
          state,
          model: result.model,
          question: row.text,
          askedAt: instant(row.createdAt),
        },
        ...{
          text: response?.slice(textFrom, end) ?? null,
          textFrom,
          characters: length,
          textNext: end < length ? end : null,
        },
        ...{ citationCount: citations.length, sourceCount: sources.length },
        citations: citations.slice(linksFrom, until),
        sources: sources.slice(linksFrom, until),
        linksFrom,
        linksNext: until < Math.max(citations.length, sources.length) ? until : null,
      },
      asOf: row.createdAt,
      source: 'mixed',
      link,
    }
  },
})

const save = capability({
  id: 'ai_visibility.answer_save',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Gesehene Antwort speichern', en: 'Save an answer you saw' },
  text: {
    de: 'Speichert eine Antwort, die jemand selbst in einem Assistenten gelesen hat, zu einer Frage. Fragt niemanden und kostet nichts.',
    en: 'Stores an answer somebody read in an assistant under a saved question.',
  },
  input: SaveAnswer,
  output: AnswerSaved,
  rest: { method: 'POST', path: '/ai/answers' },
  example: {
    ...{ promptId: sample.edited, model: 'ChatGPT', seenAt: '2026-12-01T09:00:00.000Z' },
    text: 'Für Hecken in Berlin wird oft die Gärtnerei Beispiel empfohlen.',
    citations: ['https://garten.example/hecken'],
  },
  async run(call, { promptId, model, text, seenAt, rank, ...links }) {
    const { db, actor, site, today } = call
    const { citations = [], sources = [], followUps = [] } = links
    // Sent twice, it is still one answer: the same words on the same day.
    const id = DocumentId.parse(
      deterministicUuid(['answer', site.id, promptId, model, seenAt ?? today, text]),
    )
    const read = () => readAnswerDetail(db, actor, site.id, id)
    const held = await read().catch((error: unknown) => {
      if (error instanceof Fault && error.code === 'not_found') return undefined
      throw error
    })
    if (!held)
      await storeDocument(db, actor, site.id, {
        ...{ id, version: null, title: model, maximumCents: 0 },
        body: answerPages(
          {
            ...{ kind: 'answer', prompt: promptId, model, response: text },
            ...{ observedAt: seenAt ? Date.parse(seenAt) : Date.now(), citations, sources, followUps },
            ...(rank && { mentionRank: rank }),
          },
          'unknown',
        ),
      })
    const { record, mentioned, cited } = held ?? (await read())
    const measuredAt = instant(record.body.observedAt)
    return { data: { id, promptId, measuredAt, mentioned, cited }, source: 'entered', link }
  },
})
const remove = capability({
  id: 'ai_visibility.answer_delete',
  right: 'delete',
  title: { de: 'Antwort löschen', en: 'Delete an answer' },
  text: {
    de: 'Legt eine Antwort für 30 Tage in den Papierkorb. Sie zählt dann nicht mehr mit.',
    en: 'Puts an answer into the trash for 30 days. It no longer counts.',
  },
  input: AnswerOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/ai/answers/{answerId}' },
  untrusted: ['label'],
  example: { answerId: sample.spareAnswer },
  run: async (call, { answerId }) => ({ data: await toTrash(call, 'ai_visibility.answer', answerId) }),
})
const restore = capability({
  id: 'ai_visibility.answer_restore',
  right: 'write',
  title: { de: 'Antwort zurückholen', en: 'Restore an answer' },
  text: {
    de: 'Holt eine gelöschte Antwort aus dem Papierkorb zurück.',
    en: 'Brings a deleted answer back from the trash.',
  },
  input: AnswerOnly,
  output: Restored,
  rest: { method: 'POST', path: '/ai/answers/{answerId}/restore' },
  untrusted: ['label'],
  example: { answerId: sample.deletedAnswer },
  run: async (call, { answerId }) => ({
    data: await fromTrash(call, 'ai_visibility.answer', answerId),
  }),
})

// ------------------------------------------------------------ cited pages

const groupOf = (row: { answers: number; change: number | null }, answers: number) => ({
  ...{ answers: row.answers, percent: share(row.answers, answers), changePoints: row.change },
})
async function cited(
  call: Call,
  view: CitationView,
  {
    provider,
    mentioned,
    kind,
    owner,
    search,
    sort = '-answers',
    ...input
  }: z.output<typeof CitationsInput>,
) {
  const { query, period } = await selection(call, input)
  const { by, desc } = sorted(sort)
  let head: Awaited<ReturnType<typeof readCitations>> | undefined
  const { items, total, next } = await inPages(call.page, async (page, size) => {
    head = await readCitations(call.db, call.actor, call.site.id, {
      ...{ ...query, view, page, size, sort: by, descending: desc },
      ...{ ...(provider && { source: provider }), ...(kind && { kind }) },
      ...{ ...(owner && { owner }), ...(search && { text: search }), mentioned },
    })
    return { items: head.rows, total: head.total }
  })
  if (!head) throw new Fault('internal_error')
  const { answers, groups, origin, asOf } = head
  return {
    data: {
      ...{ origin, answers },
      groups: {
        own: groupOf(groups.own, answers),
        rival: groupOf(groups.rival, answers),
        other: groupOf(groups.other, answers),
      },
      items: items.map(({ last, change, sources, ...row }) => ({
        ...{ ...row, percent: share(row.answers, answers), changePoints: change },
        lastSeen: instant(last),
        assistants: Object.entries(sources).map(([assistant, count]) => ({ assistant, answers: count })),
      })),
    },
    ...{ total, next, period, asOf, source: 'calculated' as const, link: citationLink },
    missing: await answerGaps(call, {
      ...{ any: answers > 0, fields: ['items', 'groups'], period: query.period },
      origin: query.origin,
    }),
  }
}
const cites = {
  right: 'read' as const,
  paged: true as const,
  brief: ['item', 'owner', 'answers', 'percent', 'changePoints'] as [string, ...string[]],
  input: CitationsInput,
  output: Citations,
  untrusted: ['items.item', 'items.assistants.assistant'],
  example: { period: '3m' as const },
}
const pages = capability({
  ...cites,
  id: 'ai_visibility.citations',
  title: { de: 'Zitierte Seiten', en: 'Cited pages' },
  text: {
    de: 'Welche Seiten KI-Antworten verlinken, eigene, die von Wettbewerbern und andere, mit Anteil und Veränderung.',
    en: 'Which pages AI answers link to, own ones, those of competitors and others, with share and change.',
  },
  rest: { method: 'GET', path: '/ai/citations' },
  run: (call, input) => cited(call, 'pages', input),
})
const domains = capability({
  ...cites,
  id: 'ai_visibility.cited_domains',
  title: { de: 'Zitierte Domains', en: 'Cited domains' },
  text: {
    de: 'Dasselbe zusammengefasst je Domain.',
    en: 'The same summed up for each domain.',
  },
  rest: { method: 'GET', path: '/ai/citations/domains' },
  run: (call, input) => cited(call, 'domains', input),
})
const questions = capability({
  id: 'ai_visibility.cited_questions',
  right: 'read',
  title: { de: 'Fragen hinter einer Quelle', en: 'Questions behind a source' },
  text: {
    de: 'Bei welchen Fragen die Antworten auf eine Seite oder Domain verlinken.',
    en: 'Which questions lead to answers that link to one page or domain.',
  },
  input: CitedQuestionsInput,
  output: CitedQuestions,
  rest: { method: 'GET', path: '/ai/citations/questions' },
  untrusted: ['item', 'url', 'questions.question', 'questions.assistants'],
  example: { item: sample.cited },
  async run(call, { item, provider, mentioned, kind, ...input }) {
    const { query, period } = await selection(call, input)
    // The lists write a page with its path and a domain without one.
    const view = item.includes('/') ? 'pages' : 'domains'
    const found = await readCitationQuestions(call.db, call.actor, call.site.id, {
      ...{ ...query, view, item, mentioned },
      ...{ ...(provider && { source: provider }), ...(kind && { kind }) },
    })
    const most = call.channel === 'mcp' ? 30 : 100
    return {
      data: {
        ...{ item: found.item, url: found.url, total: found.total },
        questions: found.questions.slice(0, most).map(({ prompt, text, sources, ...row }) => ({
          ...{ promptId: prompt, question: text, answers: row.answers, of: row.of },
          ...{ assistants: sources, newestAnswerId: row.answer, lastSeen: instant(row.last) },
        })),
      },
      ...{ period, source: 'calculated', link: citationLink },
      asOf: found.questions.length ? Math.max(...found.questions.map(({ last }) => last)) : null,
    }
  },
})

export const answerTools = [
  tool(
    {
      name: 'ai_answers',
      title: { de: 'Antworten der KI-Assistenten', en: 'Answers of AI assistants' },
      text: {
        de: 'Was KI-Assistenten wörtlich geantwortet haben. list: Antworten mit Auszug, filterbar nach Frage, Assistent und Nennung. origin app: die App, wie Menschen sie nutzen, search: Antworten in der Google-Suche, api: das Modell über seine Schnittstelle, was von der App abweichen kann. answer: eine Antwort im vollen Wortlaut mit Marken und Quellen. explorations: frühere Einzelfragen. Mit exploration, explorationId und provider liest du Text und Quellen seitenweise. cited_pages und cited_domains: Seiten und Domains, die Antworten verlinken. cited_questions: die Fragen hinter einer davon. Kostenlos.',
        en: 'What AI assistants answered word for word. list: answers with an excerpt, by question, assistant or mention. origin app: the app people use, search: answers in Google Search, api: the model through its interface, which can differ from the app. answer: one answer in full with its brands and sources, long ones in parts through textFrom. explorations: earlier single questions. Use exploration with explorationId and provider, then pass textNext as textFrom and linksNext as linksFrom. cited_pages and cited_domains: the pages and domains answers link to, owner=rival finds pages worth competing with, owner=own the pages that work already. cited_questions: the questions behind one page or domain, passed as item. Free. For figures use ai_visibility_get.',
      },
    },
    {
      view: {
        ...{ list, answer, explorations, exploration },
        ...{ cited_pages: pages, cited_domains: domains, cited_questions: questions },
      },
    },
  ),
]
export const answerSave = save
export const answerRest = [remove, restore]
