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
const unresolved = "s.state='unresolved' AND to_jsonb(s)->>'supplier_tag' IS NOT NULL"
const sent = "s.state='sent'"
export const connectSales = `FROM billing.connect_sale s WHERE ${sent} OR (${unresolved})`

export const walletReservations = 'SELECT FROM billing.wallet WHERE reserved<>0'
export const blockingOperations = `
  SELECT FROM jobs.operation WHERE status IN ('queued','running','acceptance_unknown')
    AND (price<>0 OR coalesce(input->>'mode','') NOT IN ('sample','http','export'))`

// A backup can predate a table. The inner query is parsed only when its
// table exists, and it runs under the same read-only transaction.
const open = (table: string, orders: string) => `CASE WHEN to_regclass('${table}') IS NULL THEN false
    ELSE query_to_xml('${`SELECT 1 AS open FROM (${orders}) x LIMIT 1`.replaceAll("'", "''")}',false,true,'')::text<>'' END`
export const labOrders = `
  SELECT id FROM jobs.company_brief WHERE source='answer_lab' AND settled_at IS NULL
  UNION SELECT job_id FROM jobs.answer_lab_part WHERE state IN ('sent','unknown')
  UNION SELECT id FROM jobs.answer_lab WHERE state='unknown' OR (order_id IS NOT NULL AND state IN ('queued','running','waiting'))`
const openLab = open('jobs.answer_lab_part', labOrders)
export const studyOrders = open(
  'jobs.competitor_study',
  `
  SELECT id FROM jobs.company_brief WHERE source='study' AND (settled_at IS NULL OR charged_cents IS NULL)`,
)
const openChecks = open('jobs.check_order', checkOrders)
const openVolume = open('jobs.local_volume_order', localVolumeOrders)

// Only reference tables present since the compact prefix, a newer one as above.
// Direct agents and checks can reserve a budget or a supplier call without
// touching the wallet.
export const recoveryCheckSql = `SELECT CASE
  WHEN EXISTS(${keywordOrders}) THEN 'keyword'
  WHEN EXISTS(${marketOrders}) THEN 'market'
  WHEN EXISTS(${discoveryOrders}${discoveryHolds}) THEN 'discovery'
  WHEN ${openLab} THEN 'agent'
  WHEN ${openChecks} THEN 'check'
  WHEN ${openVolume} THEN 'volume'
  WHEN EXISTS(SELECT FROM billing.connect_sale s WHERE ${unresolved}) THEN 'connect'
  WHEN EXISTS(SELECT FROM billing.connect_sale s WHERE ${sent}) THEN 'connect_sent'
  WHEN EXISTS(SELECT FROM billing.agent_hold h JOIN jobs.agent_run r ON r.id=h.run_id
              WHERE NOT h.settled AND r.failure IS DISTINCT FROM 'acceptance_unknown')
    OR EXISTS(SELECT FROM jobs.agent_run WHERE runner='platform' AND maximum_cents>0 AND settled_at IS NULL
              AND failure IS DISTINCT FROM 'acceptance_unknown')
    OR EXISTS(SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
              JOIN jobs.agent_run r ON r.id=d.run_id
              WHERE u.cost_cents IS NULL AND r.failure IS DISTINCT FROM 'acceptance_unknown') THEN 'agent'
  WHEN ${studyOrders} THEN 'agent'
  WHEN EXISTS(${blockingOperations}) THEN 'operation'
  WHEN EXISTS(${walletReservations}) THEN 'wallet'
  ELSE 'ok' END AS recovery`
