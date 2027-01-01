import { hostedKeywordAccount } from './dataforseo-client.ts'
import type { CheckAccount } from './check-account.ts'
import type { AiCheck, CheckPlace } from '@crawlfoundry/contracts/domain-checks'
import { z } from 'zod'
import { QuestionMarket, QuestionPlatform } from '@crawlfoundry/contracts/connect-link'
import type { DiscoveryLanguage } from '@crawlfoundry/contracts/keyword-discovery'
import { apiRoot, locationCodes } from './dataforseo-products.ts'
import { free, invoiceJson } from './dataforseo-protocol.ts'
import type { Transport } from './provider-http.ts'

const words = {
  de: 'wer|wen|wem|wessen|was|wann|wo|woher|wohin|womit|wie|warum|weshalb|wieso|welche|welcher|welches|welchen|welchem|ab wann|lohnt|kann|muss|ist|sind',
  en: 'who|what|when|where|why|which|how|can|does|do|is|are|should',
  fr: 'qui|que|quoi|quand|où|pourquoi|comment|quel|quelle|quels|quelles|combien',
  es: 'quién|qué|cuándo|dónde|por qué|cómo|cuál|cuáles|cuánto|cuánta',
}
export function googleQuestionFields(language: DiscoveryLanguage) {
  return {
    filters: [
      ['keyword', 'regex', '^(' + words[language] + ') '],
      'and',
      ['keyword_info.search_volume', '>', 0],
    ],
    order_by: ['keyword_info.search_volume,desc'],
  } as const
}

const platforms = z.array(z.string().max(40)).max(20)
const language = z.object({
  language_code: z.string().max(20),
  platforms,
})
const location = z.object({
  location_code: z.int(),
  languages: z.array(language).max(500),
})
const catalogue = z.object({
  ...free,
  tasks_error: z.literal(0),
  tasks_count: z.literal(1),
  tasks: z.tuple([
    z
      .object({
        ...free,
        result_count: z.int().nonnegative().optional(),
        result: z.array(location).max(5000).nullish(),
      })
      .refine(({ result_count, result }) =>
        result_count === undefined ? result != null : result_count === (result?.length ?? 0),
      ),
  ]),
})

// Keep only combinations supported by both stored answers and the supplier.
function available(raw: string) {
  const rows = catalogue.parse(invoiceJson(raw)).tasks[0].result ?? []
  const markets = new Map<string, QuestionMarket>()
  for (const row of rows) {
    const market = QuestionMarket.shape.market.options.find(
      (key) => locationCodes[key] === row.location_code,
    )
    if (!market) continue
    for (const item of row.languages) {
      const language = QuestionMarket.shape.language.safeParse(item.language_code).data
      if (!language) continue
      const key = market + language
      const entry: QuestionMarket = markets.get(key) ?? { market, language, platforms: [] }
      for (const platform of QuestionPlatform.options)
        if (item.platforms.includes(platform) && !entry.platforms.includes(platform))
          entry.platforms.push(platform)
      if (entry.platforms.length) markets.set(key, entry)
    }
  }
  return [...markets.values()]
}

// One cache per supplier account. Link permissions are never cached here.
export function questionMarkets(send: Transport, clock = Date.now) {
  let cached: Promise<QuestionMarket[]> | undefined
  let until = 0
  async function load() {
    const raw = await send({
      method: 'GET',
      url: apiRoot + 'ai_optimization/llm_mentions/locations_and_languages',
      signal: AbortSignal.timeout(10_000),
    })
    return available(raw)
  }
  return () => {
    if (cached && clock() < until) return cached
    until = Infinity
    cached = load()
    void cached.then(
      () => {
        until = clock() + 3_600_000
      },
      () => {
        until = clock() + 60_000
      },
    )
    return cached
  }
}

export async function directMarkets(settings: { login: string; password: string }, send?: Transport) {
  const account = hostedKeywordAccount(settings, send)
  return questionMarkets(account.connect(() => Promise.resolve(true)))()
}

export async function supportsQuestions(account: CheckAccount, check: AiCheck, place: CheckPlace) {
  if (check.kind !== 'mentions' || !(check.research || check.engine)) return true
  const markets = account.relay
    ? (await account.relay.questionSources?.(true, AbortSignal.timeout(15000)))?.aiMarkets
    : await directMarkets(account.config.dataforseo!, account.send)
  return (
    markets?.some(
      (m) =>
        m.market === place.market &&
        m.language === place.language &&
        (!check.engine || m.platforms.includes(check.engine === 'google' ? 'google' : 'chat_gpt')),
    ) ?? false
  )
}
