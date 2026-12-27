import type { CitationSource } from '@crawlfoundry/contracts/visibility-citations'
import type { MeasuredSourceRow } from '@crawlfoundry/contracts/visibility-measured'
import type { AnswerPeriod } from '@crawlfoundry/contracts/visibility-summary'
import type { Search } from './context.ts'
import { assistantName } from './overview-ai-data.ts'
import { defaultStep, periodStep } from './period.ts'

// Measurements of today count too, unlike the visitor figures, which end with a full day. The server
// decides which day is today.
export const answerPeriod = (zeit: Search['zeit']): AnswerPeriod => ({
  days: Number(periodStep(zeit) ?? defaultStep),
})

export const groupNames = ['own', 'rival', 'other'] as const
export const sourceTitle = (source: Pick<CitationSource, 'provider' | 'model'>) => assistantName(source)

// The path stands first because the pages of one website differ only there.
export function addressParts({ item, domain }: Pick<MeasuredSourceRow, 'item' | 'domain'>) {
  const at = item.search(/[/?]/)
  const host = at < 0 ? item : item.slice(0, at)
  const path = at < 0 ? '/' : item.slice(at)
  let shown = path
  try {
    shown = decodeURI(path)
  } catch {
    // A malformed escape stays as it is stored.
  }
  return { path: shown, host: host || domain }
}
