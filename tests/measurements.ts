import type { SearchExport, VisitorExport } from '@crawlfoundry/contracts/analytics'

export const period = { from: '2025-01-01', to: '2025-01-02' }
export const search = (domain: string): SearchExport => ({
  kind: 'search',
  source: 'file',
  property: 'sc-domain:' + domain,
  period,
  dimension: 'query',
  searchType: 'web',
  partial: true,
  rows: [
    { name: 'Garten', clicks: 6, impressions: 120, position: 9 },
    { name: 'Rosen', clicks: 0, impressions: 30, position: 4 },
  ],
})
export const visits = (domain: string): VisitorExport => ({
  kind: 'traffic',
  source: 'file',
  domain,
  period,
  dimension: 'date',
  rows: [
    { name: period.from, visitors: 10, visits: 20, views: 31, bounces: 3, seconds: 150 },
    { name: period.to, visitors: 2, visits: 5, views: 5, bounces: 5, seconds: 10 },
  ],
})
