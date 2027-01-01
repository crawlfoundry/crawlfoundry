import {
  CheckPreview,
  ExplorationId,
  ExplorationPreview,
  ExplorationStatus,
  QuestionsPreview,
  sample,
  TopicPreview,
  ToolPreview,
} from '@crawlfoundry/contracts/agent/ai-visibility'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { promptLimit } from '@crawlfoundry/contracts/visibility'
import { Fault, matchingQuestions, readVisibilityRun } from '../index.ts'
import { ownName } from './ai-figures.ts'
import { wrong } from './execute.ts'
import { homeOf } from './measuring.ts'
import { fewer, previewed, previewedWithin } from './purchases.ts'
import { capability, purchaseService, tool, type Call } from './registry.ts'

type Choice = Omit<QuestionsPreview, 'fresh' | 'maxCents'>
async function chosen(call: Call, { promptIds, topic, runId, providers }: Choice) {
  const { db, actor, site } = call
  const [, second] = Object.entries({ promptIds, topic, runId }).filter(([, value]) => value)
  if (second) throw wrong(second[0], 'unrecognized_keys')
  if (runId) {
    if (providers) throw wrong('providers', 'unrecognized_keys')
    const { missing } = await readVisibilityRun(db, actor, site.id, runId)
    return [...Map.groupBy(missing, ({ prompt }) => prompt)].map(([prompt, rows]) => ({
      ...{ prompt, providers: rows.map(({ provider }) => provider) },
    }))
  }
  if (!providers) throw wrong('providers', 'required')
  const filter = { tracked: true, ...(topic && { topic }) }
  const ids = promptIds ?? (await matchingQuestions(db, actor, site.id, filter, promptLimit + 1))
  if (ids.length > promptLimit) throw new Fault('limit_reached')
  const once = [...new Set(providers)]
  return [...new Set(ids)].map((prompt) => ({ prompt, providers: once }))
}

const explorationPreview = capability({
  id: 'ai_visibility.exploration_preview',
  right: 'buy',
  title: { de: 'Preis für eine Frage an eigene Modelle', en: 'Price of asking your own models' },
  text: {
    de: 'Zeigt den Preis für eine einzelne Frage. Die Frage bleibt nach dem Kauf im Verlauf und wird nicht beobachtet.',
    en: 'Quote one question. It stays in the order history without adding a saved prompt.',
  },
  input: ExplorationPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/ai/explorations/preview' },
  additive: true,
  idempotent: true,
  example: {
    text: 'Wer liefert Rosen?',
    brand: sample.brand,
    market: 'DE',
    language: 'de',
    providers: ['local'],
  },
  run: (call, input) => previewed(call, 'ai_visibility.exploration', input),
})

const reconcile = capability({
  id: 'ai_visibility.exploration_reconcile',
  right: 'buy',
  title: { de: 'Beleg einer Einzelfrage prüfen', en: 'Check one question receipt' },
  text: {
    de: 'Prüft einen offenen Beleg mit der Auftragsnummer. Die Frage wird nicht erneut gestellt.',
    en: 'Look up an unclear receipt by explorationId. Never orders another answer.',
  },
  input: ExplorationId,
  output: ExplorationStatus,
  rest: { method: 'POST', path: '/ai/explorations/{explorationId}/reconcile' },
  example: { explorationId: sample.exploration },
  idempotent: true,
  outward: true,
  async run({ actor, site, purchases }, { explorationId }) {
    const state = await purchaseService(purchases).reconcileExploration(
      { actor, site: site.id },
      explorationId,
    )
    return { data: { explorationId, state } }
  },
})

const questionsPreview = capability({
  id: 'ai_visibility.questions_preview',
  right: 'buy',
  title: { de: 'Preis für gespeicherte Fragen', en: 'Price of asking saved questions' },
  text: {
    de: 'Preis, um gespeicherte Fragen jetzt an KI-Assistenten zu stellen. Kauft nichts.',
    en: 'Price of asking AI assistants the saved questions of the website now. Buys nothing.',
  },
  input: QuestionsPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/ai/runs/preview' },
  idempotent: true,
  additive: true,
  // The model on the own computer, the only assistant that tests can offer.
  example: { promptIds: [sample.prompt], providers: ['local'] },
  async run(call, { fresh = false, maxCents, ...choice }) {
    const { drafts, providers } = choice
    if (drafts) {
      if (!call.as('ai_visibility', 'write')) throw new Fault('forbidden')
      if (choice.promptIds || choice.topic || choice.runId || fresh) throw wrong('drafts', 'custom')
      if (!providers) throw wrong('providers', 'required')
      const first = (count: number) => ({
        drafts: drafts.slice(0, count),
        questions: drafts
          .slice(0, count)
          .map(({ id }) => ({ prompt: id, providers: [...new Set(providers)] })),
        fresh: false,
      })
      if (maxCents === undefined) return previewed(call, 'ai_visibility.questions', first(drafts.length))
      const choices = [drafts.length, ...fewer(drafts.length)].map((count) => ({
        input: () => first(count),
        count,
      }))
      return previewedWithin(call, 'ai_visibility.questions', choices, maxCents)
    }
    const questions = await chosen(call, choice)
    if (!questions.length) throw new Fault('not_found')
    if (maxCents === undefined) return previewed(call, 'ai_visibility.questions', { questions, fresh })
    const choices = [questions.length, ...fewer(questions.length)].map((count) => ({
      input: () => ({ questions: questions.slice(0, count), fresh }),
      count,
    }))
    return previewedWithin(call, 'ai_visibility.questions', choices, maxCents)
  },
})
async function checkPlace(call: Call, market?: string, language?: string) {
  const home = await homeOf(call)
  const place = { market: market ?? home.market, language: language ?? home.language }
  if (!place.market) throw wrong('market', 'required')
  if (!place.language) throw wrong('language', 'required')
  return place
}

const topicPreview = capability({
  id: 'ai_visibility.topic_preview',
  right: 'buy',
  title: { de: 'Preis für Fragen zum Thema', en: 'Price of questions about a topic' },
  text: {
    de: 'Zeigt den Preis für Fragen, Suchvolumen und Quellen zu einem Thema. Kauft nichts.',
    en: 'Shows the price for questions, search volume and sources about a topic. Buys nothing.',
  },
  input: TopicPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/ai/topics/preview' },
  idempotent: true,
  additive: true,
  example: { topic: 'Rosen', rows: 20 },
  async run(call, { topic, rows, research, engine, market, language, fresh = false }) {
    if ((research || engine) && !call.as('research', 'buy')) throw new Fault('forbidden')
    if (!research && !engine && rows > 100) throw wrong('rows', 'custom')
    if (fresh && (research || engine)) throw wrong('fresh', 'custom')
    const place = await checkPlace(call, market, language)
    const check = { kind: 'mentions', domain: call.site.domain, topic, rows, research, engine }
    const reply = await previewed(call, 'ai_visibility.check', { check, place, fresh })
    if (reply.data.existingCheck && !call.as('ai_visibility', 'read')) {
      delete reply.data.existingCheck.number
      reply.data.running = []
    }
    return reply
  },
})
const checkPreview = capability({
  id: 'ai_visibility.check_preview',
  right: 'buy',
  title: { de: 'Preis einer einzelnen KI-Prüfung', en: 'Price of a single AI check' },
  text: {
    de: 'Preis, um eine Frage einmal an mehrere Assistenten zu stellen und die Antworten für die Domain der Website auszuwerten. Kauft nichts.',
    en: 'Price of asking several assistants one question once and reading the answers for the domain of the website. Buys nothing.',
  },
  input: CheckPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/ai/checks/preview' },
  idempotent: true,
  additive: true,
  example: { question: 'Welche Gärtnerei liefert Rosen?', assistants: ['chatgpt'] },
  async run(call, { question, assistants, brand, market, language, fresh = false }) {
    const place = await checkPlace(call, market, language)
    const check = {
      ...{ kind: 'prompt', domain: call.site.domain, question, engines: assistants },
      brand: brand ?? (await ownName(call)) ?? null,
    }
    return previewed(call, 'ai_visibility.check', { check, place, fresh })
  },
})
const toolPreview = capability({
  id: 'ai_visibility.tool_preview',
  right: 'buy',
  title: { de: 'Preis für eine KI-Prüfung einer Marke oder Domain', en: 'Brand or domain check price' },
  text: {
    de: 'Prüfe den Preis für eine Marke, eine Frage oder ein Thema zu einer beliebigen Domain.',
    en: 'Price a brand, prompt or topic check for any domain. Use topic for keyword research.',
  },
  input: ToolPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/ai/tools/preview' },
  idempotent: true,
  additive: true,
  example: {
    target: {
      kind: 'brand',
      domain: null,
      brand: 'Garten',
      questions: { known: 'Wer?', facts: 'Was?', tone: 'Wie?', advice: 'Warum?' },
      facts: [],
      engines: ['chatgpt'],
      mood: true,
    },
  },
  async run(call, { target, market, language, fresh = false }) {
    if (target.kind === 'mentions') {
      if (target.engine || target.research) throw wrong('target', 'custom')
      if (target.rows > 100) throw wrong('target.rows', 'custom')
    }
    const place = await checkPlace(call, market, language)
    return previewed(call, 'ai_visibility.check', { check: target, place, fresh })
  },
})

export const aiPurchases = [
  tool({ name: 'ai_exploration_reconcile', title: reconcile.title, text: reconcile.text }, reconcile),
  tool(
    {
      name: 'ai_preview',
      title: { de: 'Preis für Fragen an KI-Assistenten', en: 'Price of asking AI assistants' },
      text: {
        de: 'Mit exploration fragst du eigene Modelle einmal. Nutze nach purchases_confirm die erste Nummer aus runs als explorationId für ai_answers. tool prüft Marken, Fragen und Themen zu beliebigen Domains. Mit topic findest du Fragen zu einem Thema und ihr Suchvolumen. questions: neue Fragen in drafts beim Kauf speichern oder gespeicherte Fragen, benannte, alle beobachteten, ein Thema oder was ein Lauf offen ließ. check: eine einzelne neue Frage, ausgewertet für die Domain der Website. Antworten, die jünger als ein Tag sind, kosten nichts. maxCents findet, wie viele der Fragen ein Betrag deckt. Kauft nichts.',
        en: 'Use exploration for one question to your own models without saving a prompt. After purchases_confirm use runs[0] as explorationId for ai_answers. Use tool for a brand, prompt or topic on any domain. Use topic to research questions and their search volume, then ai_checks_get with view questions. questions: new drafts saved at confirmation or saved questions from ai_prompts_list, named ones, all watched ones, one topic or what an earlier run left open, asked to the chosen assistants. When the user says ChatGPT or Gemini, take chatgpt_app and gemini_app if ai_visibility_get (view providers) offers them, else openai and gemini. check: one new question that is not saved, read for the domain of the website. Answers less than a day old are reused for free. maxCents finds how many of the questions a given amount pays for. Buys nothing. Then purchases_confirm with previewId within five minutes. runs_get follows the run, ai_answers shows the answers, ai_checks_get with websiteId the check.',
      },
    },
    {
      action: {
        questions: questionsPreview,
        exploration: explorationPreview,
        check: checkPreview,
        topic: topicPreview,
        tool: toolPreview,
      },
    },
  ),
]
