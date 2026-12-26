import type { ReactNode } from 'react'
import type { CandidateMetrics } from '@crawlfoundry/contracts/keyword-discovery'
import { SourcedValue } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { currency } from './keyword-library-data.ts'
import { sourced, useCompared } from './supplied-figures.ts'
import { useLeading } from './supplied-data.ts'

const titles = { volume: 'dvsVolume', difficulty: 'dvsDifficulty', cpc: 'dvsPrice' } as const
export type IdeaFigure = keyof typeof titles
// Who measured a figure of the research and when. Silent while only one supplier is connected.
export function useIdeaSource() {
  const { t, locale } = usePage()
  const { tip } = useCompared()
  const leading = useLeading('keywordDiscovery')
  return (metrics: CandidateMetrics, field: IdeaFigure, shown: ReactNode) => {
    const text =
      field === 'cpc'
        ? metrics.cpc && currency(metrics.cpc, locale)
        : metrics[field]?.toLocaleString(locale)
    if (!leading || !text) return shown
    const supplier = metrics.supplier ?? 'dataforseo'
    return (
      <SourcedValue
        mark={supplier !== leading}
        tip={tip(t(titles[field]), [sourced(supplier, 0, text, metrics.measuredAt)])}
      >
        {shown}
      </SourcedValue>
    )
  }
}
