// A finished domain check over the operator's own supplier account, beside Connect sales.
import { randomUUID } from 'node:crypto'
import type { Client } from 'pg'

export async function finishedCheck(
  db: Client,
  { org, actor, site }: { org: string; actor: string; site: string | null },
) {
  const [id, task] = [randomUUID(), randomUUID()]
  await db.query(
    `INSERT INTO jobs.check_order(id,organization_id,workspace_id,customer_id,epoch,actor,kind,input,payer,channel,scope_key,
       price_version,eur_per_usd,external_usd,external_cents,maximum_cents,daily_cents,simulated,state,created_at,expires_at,
       accepted_at,settled_at,charged_cents,supplier_usd)
     SELECT $1,$2,$3::uuid,(SELECT customer_id FROM app.workspace WHERE id=$3::uuid),i.epoch,$4,'links','{}','operator','selfhost',$5,
       1,0.92,0.18,17,0,500,false,'settled',$6,$6::bigint+600000,$6,$6,0,0.06 FROM app.installation i`,
    [id, org, site, actor, 'a'.repeat(64), Date.now()],
  )
  await db.query(
    `INSERT INTO jobs.check_call(order_id,module,step,maximum_usd,sent_at,state,actual_usd,task,closed_at)
     VALUES($1,'links',1,0.06,$2,'stored',0.06,$3,$2)`,
    [id, Date.now(), task],
  )
  return { id, item: { provider: 'dataforseo' as const, externalId: task, amountUsd: '0.06' } }
}
