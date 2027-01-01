import type { BillingReport } from '@crawlfoundry/contracts/billing-report'
import type { Funds } from '@crawlfoundry/contracts/funds'
import type { Label, Translate } from './messages.ts'

export function hundredths(raw: string) {
  const match = /^([0-9]{1,8})(?:[,.]([0-9]{1,2}))?$/.exec(raw.trim())
  if (!match) return null
  const value = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return value <= 2147483647 ? value : null
}

export function dailyLimit(funds: Funds) {
  const limit = funds.limits.find((x) => x.domain === null && x.unit === 'cents' && x.period === 'daily')
  if (!limit) return null
  const spent = limit.reserved + limit.consumed
  return {
    ...limit,
    remaining: Math.max(0, limit.maximum - spent),
    warn: spent * 5 >= limit.maximum * 4,
  }
}

export const services = {
  audit: 'audit',
  market: 'brMarket',
  visibility: 'brVisibility',
  agent: 'fundsAgent',
  chat: 'fundsChat',
  discovery: 'fundsDiscovery',
  area: 'fundsArea',
  brief: 'odBrief',
  review_answer: 'odReviewAnswer',
  website_analysis: 'odWebsiteAnalysis',
  answer_lab: 'odAnswerLab',
  comparison: 'odContentComparison',
  local_volume: 'odVolume',
  metrics: 'koMetrics',
  serp: 'kwSerp',
  tracking: 'koTracking',
} as const satisfies Record<BillingReport['lines'][number]['service'], Label>
export const bases = {
  platform: 'brPlatform',
  direct: 'brDirect',
  undelivered: 'brUndelivered',
  unpriced: 'brUnpriced',
} as const

export function statementRows(report: BillingReport, t: Translate) {
  const customer = [t('brPreview'), report.customer.name, report.month]
  return [
    [
      t('brTitle'),
      t('brCustomer'),
      t('brChooseMonth'),
      t('brDay'),
      t('brService'),
      t('brBasis'),
      t('fundsPriceVersion'),
      t('jobs'),
      t('brCost'),
      t('brMarkup'),
      t('brTotal'),
    ],
    ...report.lines.map((row) => [
      ...customer,
      row.date,
      t(services[row.service]),
      t(bases[row.basis]),
      row.priceVersion,
      row.count,
      row.costEur,
      null,
      null,
    ]),
    [...customer, null, null, null, null, null, null, report.markupBps / 100, report.totalCents],
  ]
}
