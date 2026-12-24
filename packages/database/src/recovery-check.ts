// The offline replay has no application connection. Keep its read-only check
// identical to the controller's checks on the source and on the restored copy.
export const keywordOrders = `
  SELECT id FROM jobs.keyword_order WHERE settled_at IS NULL AND state<>'quoted'
  UNION SELECT order_id FROM billing.keyword_hold WHERE NOT settled`
export const marketOrders = `
  SELECT id FROM jobs.market_order WHERE settled_at IS NULL AND state<>'quoted'
  UNION SELECT order_id FROM billing.market_hold WHERE NOT settled`
export const checkOrders = `
  SELECT id FROM jobs.check_order WHERE state='accepted'
  UNION SELECT order_id FROM billing.check_hold WHERE NOT settled`
export const localVolumeOrders = `
  SELECT id FROM jobs.local_volume_order WHERE settled_at IS NULL AND state<>'quoted'
  UNION SELECT order_id FROM billing.local_volume_hold WHERE NOT settled`
export const discoveryOrders = `
  SELECT id FROM data.discovery_task WHERE kind<>'collect' AND state IN ('queued','running')`
export const discoveryHolds = `
  UNION SELECT id FROM data.discovery_task WHERE held_cents>0
  UNION SELECT task_id FROM billing.discovery_hold WHERE NOT settled`
// A tagged Connect sale needs its invoice even after a refund. Old sales
// predate supplier_tag and do not have a later receipt to match.
export const connectSales = `
  FROM billing.connect_sale s
  WHERE s.state='sent' OR (s.state='unresolved' AND to_jsonb(s)->>'supplier_tag' IS NOT NULL)`

export const walletReservations = 'SELECT FROM billing.wallet WHERE reserved<>0'
export const blockingOperations = `
  SELECT FROM jobs.operation WHERE status IN ('queued','running','acceptance_unknown')
    AND (price<>0 OR coalesce(input->>'mode','') NOT IN ('sample','http','export'))`

// A backup can predate a table. The inner query is parsed only when its
// table exists, and it runs under the same read-only transaction.
const open = (table: string, orders: string) => `CASE WHEN to_regclass('${table}') IS NULL THEN false
    ELSE query_to_xml('${`SELECT 1 AS open FROM (${orders}) x LIMIT 1`.replaceAll("'", "''")}',false,true,'')::text<>'' END`
const openChecks = open('jobs.check_order', checkOrders)
const openVolume = open('jobs.local_volume_order', localVolumeOrders)

// Only reference tables present since the compact prefix, a newer one as above.
// Direct agents and checks can reserve a budget or a supplier call without
// touching the wallet.
export const recoveryCheckSql = `SELECT CASE
  WHEN EXISTS(${keywordOrders}) THEN 'keyword'
  WHEN EXISTS(${marketOrders}) THEN 'market'
  WHEN EXISTS(${discoveryOrders}${discoveryHolds}) THEN 'discovery'
  WHEN ${openChecks} THEN 'check'
  WHEN ${openVolume} THEN 'volume'
  WHEN EXISTS(SELECT ${connectSales}) THEN 'connect'
  WHEN EXISTS(SELECT FROM billing.agent_hold WHERE NOT settled)
    OR EXISTS(SELECT FROM jobs.agent_run WHERE runner='platform' AND maximum_cents>0 AND settled_at IS NULL)
    OR EXISTS(SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
              WHERE u.cost_cents IS NULL) THEN 'agent'
  WHEN EXISTS(${walletReservations}) THEN 'wallet'
  WHEN EXISTS(${blockingOperations}) THEN 'operation'
  ELSE 'ok' END AS recovery`
