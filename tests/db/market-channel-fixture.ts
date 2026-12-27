import { randomUUID } from 'node:crypto'
import { MarketSupplier } from '@crawlfoundry/core/market-supplier'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import type { TestSystem } from '../setup.ts'

export const market = {
  engine: 'google',
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
} as const

export const marketSupplier = (t: Pick<TestSystem, 'fixture'>, workspaceId: string) =>
  productionSupplier.parse({
    organizationId: t.fixture.org,
    workspaceId,
    customerId: t.fixture.customerA,
    grantId: randomUUID(),
    keepCopy: true,
    provider: 'dataforseo',
    login: 'test@example.org',
    password: randomUUID(),
    validUntil: Date.now() + 3600000,
    priceVersion: 4,
    dailyBudgetCents: 500,
    eurPerUsd: '0.95',
    domainSnapshot: { rows: 100 },
    marketLinks: { rows: 100 },
  })

// Names prices for lists and checks like a real one. No request ever leaves the process.
export const playedSupplier = ({ fixture }: Pick<TestSystem, 'fixture'>) =>
  MarketSupplier.parse({
    ...{ organizationId: fixture.org, workspaceId: fixture.a, customerId: fixture.customerA },
    ...{ grantId: randomUUID(), keepCopy: true, priceVersion: 1, simulated: true },
    ...{ origin: 'https://supplier.example', bearer: 'x'.repeat(40) },
    ...{ validUntil: Date.now() + 3600000, dailyBudgetCents: 10_000 },
    domainSnapshot: { maximumCents: 5, rows: 100 },
    marketLinks: { maximumCents: 5, rows: 100 },
  })

// A synthetic saved document alone is not evidence that the supplier was simulated.
export async function marketReceipt(
  t: Pick<TestSystem, 'admin' | 'epoch'>,
  w: string,
  doc: string,
  simulated = true,
) {
  const account = randomUUID().replaceAll('-', '').repeat(2)
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,
     session_hash,access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,price,price_version,
     created_at,expires_at,accepted_at,sent_at,settled_at,charged,document_id,receipt)
   SELECT $3,s.id,s.organization_id,s.customer_id,$4,'fixture','session','access','modules',$5,$5,
     jsonb_build_object('scope',$5::text,'simulated',$6::boolean,'rows',100,'refresh',false,'selection',
       jsonb_build_object('kind',k.label,'domain',d.body->'domain','market',d.body->'market','from',d.body->'date','to',d.body->'date'))
       || CASE WHEN d.body ? 'report' THEN jsonb_build_object('report',(d.body->'report')-'rows') ELSE '{}'::jsonb END
       || jsonb_strip_nulls(jsonb_build_object('lost',d.body->'lostOnly','linkScope',d.body->'linkScope'))
       || CASE WHEN $6 THEN '{}'::jsonb ELSE '{"pricing":{}}'::jsonb END,
     k.label,'complete',1,1,d.created_at,d.created_at+60000,d.created_at,d.created_at,d.created_at,1,d.id,
     jsonb_build_object('id',$3::uuid,'taskId',gen_random_uuid(),'externalUsd','0.01','chargedCents',1)
   FROM app.workspace s JOIN data.document d ON d.workspace_id=s.id AND d.id=$2
   CROSS JOIN LATERAL (SELECT CASE WHEN d.kind IN ('marketLinks','linkReport','targetLinkReport') THEN 'marketLinks' ELSE 'domainSnapshot' END label) k
   WHERE s.id=$1`,
    [w, doc, id, t.epoch, account, simulated],
  )
  return account
}
