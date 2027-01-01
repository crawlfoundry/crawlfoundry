import type { DataSource } from '@crawlfoundry/contracts/evidence'
import type { Label } from './messages.ts'

export const sourceLabel = {
  ranking: 'acSourceRanking',
  gap: 'acSourceGap',
  link: 'acSourceLink',
  market: 'acSourceMarket',
  spam: 'acSourceSpam',
  answer_lab: 'acSourceLab',
  comparison: 'odContentComparison',
  study: 'acSourceStudy',
} as const satisfies Record<DataSource, Label>
// What there is to do. The source stays the line below the title.
export const dataTitle = {
  ranking: 'acTitleRanking',
  gap: 'acTitleGap',
  link: 'acTitleLink',
  market: 'acTitleRanking',
  spam: 'acTitleSpam',
  answer_lab: 'acTitleLab',
  study: 'acTitleStudy',
  comparison: 'acTitleComparison',
} as const satisfies Record<DataSource, Label>
