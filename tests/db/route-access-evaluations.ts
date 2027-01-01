import { randomUUID } from 'node:crypto'
import { storeBusiness } from '../business-rows.ts'
import type { TestSystem } from '../setup.ts'
import { storeTrend } from '../trend-rows.ts'
import { text, type Json, type RouteObjects } from './route-access-objects.ts'
import type { RouteRequest } from './route-access-requests.ts'

type Calls = {
  post: (path: string, body: unknown) => Promise<Json>
  purchase: (state: 'quoted' | 'queued') => Promise<string>
}
// Search trends, a business with a review, and a price and an order for more of them.
export async function evaluationObjects(t: TestSystem, { post, purchase }: Calls, at: number) {
  const { a } = t.fixture
  // Two search trends, one of them in the trash, and a price for a third one.
  const [trendId, oldTrend] = [
    await storeTrend(t.admin, a, 'hecke', () => 90),
    await storeTrend(t.admin, a, 'alte hecke', () => 90),
  ]
  const removedTrend = await post('site/evaluations/trash', {
    ...{ kind: 'research.trend', items: [oldTrend] },
  })
  // A business from Google Maps with one review.
  const businessId = await storeBusiness(t.admin, a, {
    ...{ name: 'Gärtnerei', cid: '1001', measured: [[0, 4.4]] },
    reviews: [{ days: 1, rating: 4, text: 'Gut.' }],
  })
  const { rows: reviews } = await t.admin.query<{ id: string }>(
    'SELECT id FROM data.business_review WHERE business_id=$1',
    [businessId],
  )
  // A stored figure, so a check of this domain can be saved without a purchase.
  await t.admin.query(
    `INSERT INTO data.target_value(workspace_id,order_id,figure,target,market,language,measured_at,value,extra)
     VALUES($1,$2,'authority','hof.auditfixture','','',$3,20,NULL)`,
    [a, randomUUID(), at],
  )
  const evaluationQuoteId = await purchase('quoted')
  const evaluationOrderId = await purchase('queued')
  await t.admin.query(
    `UPDATE data.discovery_task SET kind='search_trends',run_id=NULL,
       plan='{"market":"DE","language":"de","keys":["hochbeet"],"subject":"hochbeet"}' WHERE id=ANY($1::uuid[])`,
    [[evaluationQuoteId, evaluationOrderId]],
  )
  return {
    evaluationQuote: { id: evaluationQuoteId, maximumCents: 3, priceVersion: 1 },
    businessId,
    reviewId: text(reviews[0]?.id),
    trendId,
    trashedTrendId: text((removedTrend.ids as unknown[])[0]),
    evaluationOrderId,
  }
}

export const evaluationRequests = (x: RouteObjects): Record<string, RouteRequest> => ({
  'POST site/evaluations/quotes': {
    body: { kind: 'research.trends', phrases: ['hecke pflanzen'], market: 'DE', language: 'de' },
  },
  'POST site/evaluations/orders': {
    headers: { 'Idempotency-Key': randomUUID() },
    body: { kind: 'research.trends', ...x.evaluationQuote, confirmed: true },
  },
  'GET site/evaluations/orders': {},
  'POST site/evaluations/orders/:orderId/cancel': { at: { orderId: x.discoveryOrderId } },
  'POST site/evaluations/orders/:orderId/cancel (own)': { at: { orderId: x.editorDiscoveryOrderId } },
  'POST site/evaluations/trends': { body: { page: 1, pageSize: 50 } },
  'GET site/evaluations/trends/:trendId': {},
  'POST site/evaluations/checks': { body: { page: 1, pageSize: 50 } },
  'POST site/evaluations/checks/points': { body: {} },
  'POST site/evaluations/checks/targets': { body: {} },
  'POST site/evaluations/checks/candidates': { body: { source: 'checks' } },
  'POST site/evaluations/profiles': { body: {} },
  'POST site/evaluations/reviews': {
    body: { businessId: x.businessId, show: 'all', page: 1, pageSize: 50 },
  },
  'GET site/evaluations/reviews/:reviewId/answer': {},
  'POST site/evaluations/reviews/:reviewId/answer/quote': { body: { payWith: 'wallet' } },
  'POST site/evaluations/reviews/:reviewId/answer': {
    body: { request: randomUUID(), maximumCents: 1 },
  },
  'POST site/evaluations/checks/save': {
    body: { market: 'DE', language: 'de', targets: ['hof.auditfixture'], figures: ['authority'] },
  },
  'POST site/evaluations/checks/marks': { body: { domains: ['hof.auditfixture'], marked: true } },
  'POST site/evaluations/trash': { body: { kind: 'research.trend', items: [x.trendId] } },
  'POST site/evaluations/trash/restore': { body: { ids: [x.trashedTrendId] } },
})
