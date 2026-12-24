import { RequestError } from './api.ts'
import { answerPeriod } from './citations-data.ts'
import { OriginPicker } from './citations-parts.tsx'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { SpanPicker } from './period-header.tsx'
import type { Campaign } from './visibility-data.ts'

// The figures of the chosen period and origin, counted on the server from every stored answer.
export function useAnswerSummary(campaign?: Campaign) {
  const { client, site, search } = usePage()
  const query = {
    period: answerPeriod(search.zeit),
    ...(search.ztOrigin && { origin: search.ztOrigin }),
    ...(campaign && {
      campaign: { market: campaign.market, language: campaign.language, brand: campaign.brand },
    }),
  }
  // Another period or origin keeps the figures until the new ones arrive, another campaign never does.
  const { campaign: chosen = null, ...view } = query
  return useSiteQuery(
    ['visibility-summary', chosen, { ...view, part: 'answers' }],
    async (signal) => {
      const data = await client.visibilitySummary(query, signal)
      if (data.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      return data
    },
    true,
    (data) => data.counting,
  )
}

// Origin and period of a page head. Both stay in the address.
export function AnswerScope({ campaign }: { campaign: Campaign | undefined }) {
  const { t, path, search, go } = usePage()
  const { data } = useAnswerSummary(campaign)
  return (
    <>
      <OriginPicker data={data} change={(ztOrigin) => go(path, { ...search, ztOrigin }, true)} />
      <SpanPicker t={t} value={search.zeit} change={(zeit) => go(path, { ...search, zeit }, true)} />
    </>
  )
}
