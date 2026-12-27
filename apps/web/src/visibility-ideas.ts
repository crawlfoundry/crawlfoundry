import type { Prompt } from '@crawlfoundry/contracts/documents'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { available, language, loadLanguage } from './language.ts'

const library = { order: 'volume', desc: true, page: 1 } as const
export type Idea = { id: string; question: string } & Pick<Prompt, 'market' | 'language'>

// The strongest saved keywords of the website as ready questions.
export function useQuestionIdeas(most: number, enabled = true): Idea[] {
  const { client, site } = usePage()
  const saved = useSiteQuery(
    ['library', library],
    async (signal) => {
      const report = await client.library(library, signal)
      if (report.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      // Without its file an idea is phrased in a language that is here.
      await Promise.allSettled(report.items.slice(0, 3).map((row) => loadLanguage(row.language)))
      return report
    },
    enabled && Boolean(site.modules?.includes('keywords')),
  )
  return (saved.data?.items ?? []).slice(0, most).map(({ id, phrase, market, language: spoken }) => ({
    id,
    market,
    language: spoken,
    question: phrase.endsWith('?')
      ? phrase
      : language(available(spoken))('visExampleFrom', { topic: phrase }),
  }))
}
