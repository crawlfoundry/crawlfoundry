import { randomUUID } from 'node:crypto'
import type { TestSystem } from '../setup.ts'
import type { RouteRequest } from './route-access-requests.ts'

// A running analysis of the website. Another server works on it.
export async function analysisObject(t: TestSystem) {
  const { a, org } = t.fixture
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO jobs.knowledge_analysis(id,workspace_id,organization_id,epoch,stamp,buyer_hash,plan,created_at,expires_at,state,lease_until)
     VALUES($1,$2,$3,$4,'','','{"paths":["/"]}',1,1,'running',9000000000000000)`,
    [id, a, org, t.epoch],
  )
  return id
}
export const companyRequests = (analysisId: string): Record<string, RouteRequest> => ({
  'POST site/company/statements': { body: {} },
  'POST site/company/statements/add': { body: { id: randomUUID(), area: 'offer', text: 'Beete' } },
  'POST site/company/statements/propose': {
    body: { items: [{ area: 'offer', text: 'Beete', page: null, quote: null }] },
  },
  'POST site/company/statements/review': {
    body: { items: [{ id: randomUUID(), field: null, version: 0, action: 'reject' }] },
  },
  'POST site/company/website/preview': { body: {} },
  'POST site/company/website/start': {
    body: { previewId: randomUUID(), maximumCents: 1, confirmed: true },
  },
  'POST site/company/website/status': { body: {} },
  // Somebody else started it.
  'POST site/company/website/cancel': { body: { id: analysisId } },
})
