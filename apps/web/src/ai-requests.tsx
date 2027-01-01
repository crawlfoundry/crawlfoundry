import type { KeywordRow } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { monthYear } from './search-trends-data.ts'

export const answerEngines = { google: 'Google', chatgpt: 'ChatGPT' } as const

// Requests to ChatGPT in a month are an estimate of their own. They never count as searches at
// Google, and a dash says why there is none.
export function AiRequests({ row }: { row: Pick<KeywordRow, 'aiRequests' | 'aiRequestsReason'> }) {
  const { t, locale } = usePage()
  const { aiRequests: found, aiRequestsReason: reason } = row
  if (!found)
    return (
      <span className="sub" title={t(reason === 'not_reported' ? 'kfAiNoNumber' : 'kfAiUnknown')}>
        –
      </span>
    )
  const month = monthYear(new Date(found.observedAt).toISOString().slice(0, 7), locale)
  return <span title={t('kfAiNote', { month })}>{found.estimate.toLocaleString(locale)}</span>
}
