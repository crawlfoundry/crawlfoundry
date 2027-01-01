import { z } from 'zod'
import type { Statistics } from '@crawlfoundry/contracts/keywords'
import { SeRankingFigures, seRankingStatistics } from './keyword-supplies.ts'
import type { Transport } from './provider-http.ts'
import { seRankingGet, type SeRankingAnswer } from './seranking.ts'

// More keywords around one term from the second supplier
// (https://seranking.com/api/data/keyword-research/). It names the same three kinds as the first one.
export const ideaProducts = {
  relatedKeywords: 'keywords/related',
  keywordSuggestions: 'keywords/similar',
  keywordIdeas: 'keywords/questions',
} as const
export const IdeaRequest = z.strictObject({
  product: z.enum(['relatedKeywords', 'keywordSuggestions', 'keywordIdeas']),
  keyword: z.string().min(1).max(1024),
  // The most rows it may bring. Every row costs the same.
  limit: z.int().min(1).max(5000),
})
export type IdeaRequest = z.infer<typeof IdeaRequest>
export const creditsPerIdea = 10
export const ideaUnits = ({ limit }: Pick<IdeaRequest, 'limit'>) => limit * creditsPerIdea

// The one paid request. The trend is not asked for, its price is not documented.
export function askIdeas(
  send: Transport,
  { product, keyword, limit }: IdeaRequest,
  { key, source }: { key: string; source: string },
) {
  const query = new URLSearchParams({ source, keyword, limit: String(limit) })
  return seRankingGet(send, key, ideaProducts[product], query)
}

const Answer = z.object({ keywords: z.array(z.unknown()).max(20000).nullable() })
export type Idea = { phrase: string; stats: Statistics | null }
// The found keywords, and how many rows cannot be read. Null: the whole answer cannot be read.
export function readIdeas({ limit }: IdeaRequest, answer: SeRankingAnswer) {
  if (answer.state !== 'answered') return null
  let rows: unknown[]
  try {
    rows = Answer.parse(JSON.parse(answer.raw)).keywords ?? []
  } catch {
    return null
  }
  const ideas = rows.slice(0, limit).flatMap((raw): Idea[] => {
    const row = SeRankingFigures.safeParse(raw)
    if (!row.success) return []
    const found = seRankingStatistics(row.data)
    return found.state === 'failed'
      ? []
      : [
          {
            phrase: row.data.keyword,
            stats: (found.state === 'complete' && found.metrics) || null,
          },
        ]
  })
  return { ideas, unreadable: Math.min(rows.length, limit) - ideas.length }
}
