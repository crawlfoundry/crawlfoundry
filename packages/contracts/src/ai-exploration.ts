import { type AiEngine, type AiSource, type ShownAnswer } from './ai-tools.ts'
import { WebsiteDomain } from './settings.ts'
import type { Exploration } from './visibility.ts'

const engines = {
  openai: 'chatgpt',
  gemini: 'gemini',
  perplexity: 'perplexity',
  anthropic: 'claude',
  google_ai_mode: 'aiMode',
  google_ai_overview: 'aiOverview',
} as const satisfies Record<string, AiEngine>

// Questions asked before the switch to the shared explorer stay readable in the
// same view. Nothing is added: a failed request stays a failed request.
export function explorationAnswers({
  results,
  createdAt,
  finishedAt,
}: Pick<Exploration, 'results' | 'createdAt' | 'finishedAt'>): ShownAnswer[] {
  return results.map((result) => {
    const urls = [...new Set([...result.citations, ...result.sources])]
    const shared = {
      model: result.model,
      at: finishedAt ?? createdAt,
      answer: result.state === 'completed' ? result.response : null,
      ...(result.state !== 'completed' && { failed: true as const }),
      sources: urls
        .flatMap((url): AiSource[] => {
          const domain = WebsiteDomain.safeParse(new URL(url).hostname.replace(/^www\./u, ''))
          return domain.success ? [{ url, domain: domain.data }] : []
        })
        .slice(0, 40),
      searches: result.followUps.slice(0, 20),
      names: result.brands,
    }
    return result.provider === 'openrouter' || result.provider === 'local'
      ? { ...shared, engine: result.provider, label: result.label }
      : { ...shared, engine: engines[result.provider] }
  })
}
