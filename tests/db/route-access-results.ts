import { randomUUID } from 'node:crypto'
import type { TestSystem } from '../setup.ts'
import type { Session } from './route-access-fixture.ts'
import { text, type Json, type RouteObjects } from './route-access-objects.ts'
import type { RouteRequest } from './route-access-requests.ts'

type Calls = {
  post: (path: string, body: unknown) => Promise<Json>
  purchase: (state: 'quoted' | 'queued', who: Session, kind: string) => Promise<string>
  row: (query: string, values: unknown[]) => Promise<Json>
}
// Result pages: one that was looked up and compared, one in the trash and a price for more.
export async function resultObjects(
  t: TestSystem,
  { post, purchase, row }: Calls,
  at: number,
  owner: Session,
) {
  const { a } = t.fixture
  const resultQuoteId = await purchase('quoted', owner, 'serps')
  // A looked up result page, and one more that lies in the trash.
  const lookUp = (phrase: string) =>
    row(
      `INSERT INTO data.serp_lookup(workspace_id,order_id,kind,phrase,normalized,market,language,device,
       measured_at,asked,depth,position,url,value,created_at)
       VALUES($1,$2,'page',$3,$3,'DE','de','desktop',$4,10,2,2,$5,$6,$4) RETURNING id`,
      [
        ...[a, resultQuoteId, phrase, at, 'https://garten.example/hecke'],
        {
          depth: 2,
          results: ['rival.example', 'garten.example'].map((host, i) => ({
            ...{ absolute: i + 1, organic: i + 1, url: `https://${host}/hecke`, title: null },
          })),
        },
      ],
    )
  const resultSubject = {
    ...{ phrase: 'hecke', market: 'DE', language: 'de', device: 'desktop', location: null },
  }
  const { id: lookupId } = await lookUp(resultSubject.phrase)
  const { id: comparisonId } = await row(
    `INSERT INTO data.serp_benchmark(workspace_id,epoch,actor,lookup_id,phrase,market,language,device,location,
     measured_at,own_url,state,created_at,finished_at)
     VALUES($1,$2,$3,$4,$5,'DE','de','desktop','',$6,'https://garten.example/hecke','complete',$6,$6) RETURNING id`,
    [a, randomUUID(), owner.subject, lookupId, resultSubject.phrase, at],
  )
  await t.admin.query(
    `INSERT INTO data.serp_benchmark_page(benchmark_id,place,host,url,state,reason,due_at,checked_at)
     VALUES($1,0,'garten.example','https://garten.example/hecke','unreachable','busy',$2,$2)`,
    [comparisonId, at],
  )
  await lookUp('alte hecke')
  const removedResult = await post('site/result-pages/remove', {
    subjects: [{ ...resultSubject, phrase: 'alte hecke' }],
  })
  return {
    resultQuote: { id: resultQuoteId, maximumCents: 3, priceVersion: 1 },
    resultSubject,
    removedResultId: text((removedResult.entries as unknown[])[0]),
  }
}

export const resultRequests = (x: RouteObjects): Record<string, RouteRequest> => ({
  'POST site/result-pages/list': { body: { search: '', page: 1 } },
  'POST site/result-pages/page': { body: x.resultSubject },
  'POST site/result-pages/course': { body: x.resultSubject },
  'POST site/result-pages/course/export': { body: x.resultSubject },
  'POST site/result-pages/comparison': { body: x.resultSubject },
  'POST site/result-pages/own-pages': { body: { search: '' } },
  'POST site/result-pages/comparison/start': {
    // The own page that ranks, because a typed one has to have a public name.
    body: { subject: x.resultSubject, fresh: true },
  },
  'POST site/result-pages/comparison/task': {
    body: { subject: x.resultSubject, basis: 'all', locale: 'de' },
  },
  'POST site/result-pages/export': { body: { subjects: [x.resultSubject] } },
  'POST site/result-pages/remove': { body: { subjects: [x.resultSubject] } },
  'POST site/result-pages/restore': { body: { entries: [x.removedResultId] } },
  'POST site/result-pages/quotes': {
    body: {
      ...{ kind: 'serps', phrases: ['neu'], market: 'DE', language: 'de', device: 'desktop' },
      ...{ location: null, depth: 10, fresh: false },
    },
  },
  'POST site/result-pages/orders': {
    headers: { 'Idempotency-Key': randomUUID() },
    body: { ...x.resultQuote, kind: 'serps', confirmed: true },
  },
  'GET site/result-pages/orders/:orderId': { at: { orderId: x.resultQuote.id } },
})
