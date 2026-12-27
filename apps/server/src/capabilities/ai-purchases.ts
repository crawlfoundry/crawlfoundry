import { CheckPreview, QuestionsPreview, sample } from '@crawlfoundry/contracts/agent/ai-visibility'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { promptLimit } from '@crawlfoundry/contracts/visibility'
import { Fault, matchingQuestions, readVisibilityRun } from '@crawlfoundry/core'
import { ownName } from './ai-figures.ts'
import { wrong } from './execute.ts'
import { homeOf } from './measuring.ts'
import { fewer, previewed, previewedWithin } from './purchases.ts'
import { capability, tool, type Call } from './registry.ts'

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
    const home = await homeOf(call)
    const place = { market: market ?? home.market, language: language ?? home.language }
    if (!place.market) throw wrong('market', 'required')
    if (!place.language) throw wrong('language', 'required')
    const check = {
      ...{ kind: 'prompt', domain: call.site.domain, question, engines: assistants },
      brand: brand ?? (await ownName(call)) ?? null,
    }
    return previewed(call, 'ai_visibility.check', { check, place, fresh })
  },
})
export const aiPurchases = [
  tool(
    {
      name: 'ai_preview',
      title: { de: 'Preis für Fragen an KI-Assistenten', en: 'Price of asking AI assistants' },
      text: {
        de: 'Zeigt vor dem Kauf, was es kostet, KI-Assistenten zu fragen. questions: neue Fragen in drafts beim Kauf speichern oder gespeicherte Fragen, benannte, alle beobachteten, ein Thema oder was ein Lauf offen ließ. check: eine einzelne neue Frage, ausgewertet für die Domain der Website. Antworten, die jünger als ein Tag sind, kosten nichts. maxCents findet, wie viele der Fragen ein Betrag deckt. Kauft nichts.',
        en: 'Shows before buying what it costs to ask AI assistants now. questions: new drafts saved at confirmation or saved questions from ai_prompts_list, named ones, all watched ones, one topic or what an earlier run left open, asked to the chosen assistants. When the user says ChatGPT or Gemini, take chatgpt_app and gemini_app if ai_visibility_get (view providers) offers them, else openai and gemini. check: one new question that is not saved, read for the domain of the website. Answers less than a day old are reused for free. maxCents finds how many of the questions a given amount pays for. Buys nothing. Then purchases_confirm with previewId within five minutes. runs_get follows the run, ai_answers shows the answers, ai_checks_get with websiteId the check.',
      },
    },
    { action: { questions: questionsPreview, check: checkPreview } },
  ),
]
