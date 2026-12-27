import { RequestError } from './api.ts'
import { answerPeriod } from './citations-data.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

// The figures of the chosen period and origin, counted on the server from every stored answer.
export function useAnswerSummary() {
  const { client, site, search } = usePage()
  const query = {
    period: answerPeriod(search.zeit),
    ...(search.ztOrigin && { origin: search.ztOrigin }),
  }
  // Another period or origin keeps the figures until the new ones arrive.
  return useSiteQuery(
    ['visibility-summary', { ...query, part: 'answers' }],
    async (signal) => {
      const data = await client.visibilitySummary(query, signal)
      if (data.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      return data
    },
    true,
    (data) => data.counting,
  )
}
