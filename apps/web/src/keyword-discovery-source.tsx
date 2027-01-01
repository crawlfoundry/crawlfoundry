import type { ReactNode } from 'react'
import type { Candidate, CandidateMetrics } from '@crawlfoundry/contracts/keyword-discovery'
import { SourcedValue } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { currency } from './keyword-library-data.ts'
import type { Label } from './messages.ts'
import { sourced, useCompared } from './supplied-figures.ts'
import { useLeading } from './supplied-data.ts'

const titles = { volume: 'dvsVolume', difficulty: 'dvsDifficulty', cpc: 'dvsPrice' } as const
export type IdeaFigure = keyof typeof titles
// Who measured a figure of the research and when. A line marks one of the supplier that does not
// lead, where two are connected.
export function useIdeaSource(origins?: Candidate['origins']) {
  const { t, locale } = usePage()
  const { tip, from } = useCompared()
  const leading = useLeading('keywordMetrics')
  const named = (
    metrics: CandidateMetrics,
    title: Label,
    text: string,
    shown: ReactNode,
    found = origins,
  ) => {
    const supplier = metrics.supplier ?? 'dataforseo'
    return (
      <SourcedValue
        mark={text.endsWith(' USD') || (!!leading && supplier !== leading)}
        tip={tip(
          t(title),
          [sourced(supplier, 0, text, metrics.measuredAt)],
          found?.length
            ? t('kdFoundBy', {
                sources: found.map((origin) => from(origin.supplier, origin.at)).join(', '),
              })
            : undefined,
        )}
      >
        {shown}
      </SourcedValue>
    )
  }
  const figure = (metrics: CandidateMetrics, field: IdeaFigure, shown: ReactNode, found = origins) => {
    const text =
      field === 'cpc'
        ? metrics.cpc && currency(metrics.cpc, locale)
        : metrics[field]?.toLocaleString(locale)
    return text ? named(metrics, titles[field], text, shown, found) : shown
  }
  return {
    figure,
    named,
    from: (metrics: CandidateMetrics) => from(metrics.supplier ?? 'dataforseo', metrics.measuredAt),
  }
}
