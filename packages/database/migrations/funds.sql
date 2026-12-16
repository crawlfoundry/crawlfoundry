-- Financial history follows the admission payer. Current site access only
-- decides which labels may accompany a booking, never the payer's totals.
CREATE INDEX funds_operations ON jobs.operation(organization_id,id);
CREATE INDEX funds_journal ON billing.journal(created_at DESC,operation_id DESC,entry);

CREATE FUNCTION billing.funds(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH caller AS MATERIALIZED (
   SELECT i.actor, m.role IN ('owner','admin') AS admin, m.scope
   FROM app.identity() i JOIN app.membership m ON m.user_id=i.actor
   WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND i.granted_site IS NULL AND i.granted_org IS NULL
     AND m.organization_id=team AND m.active AND m.level<>'customer'
     AND (m.role IN ('owner','admin') OR (m.role='member' AND m.billing))
     AND EXISTS(SELECT FROM app.installation WHERE enabled)
 ), snapshot AS (
   SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS at_ms
 ), visible AS MATERIALIZED (
   SELECT p.site,p.customer,p.domain
   FROM caller c CROSS JOIN LATERAL app.authority(c.actor) p
   WHERE p.org=team AND (c.admin OR c.scope<>'none')
 ), ledger AS NOT MATERIALIZED (
   SELECT b.created_at,b.entry,b.amount,o.id,o.price_version,o.workspace_id,o.customer_id
   FROM jobs.operation o JOIN billing.journal b ON b.operation_id=o.id AND b.workspace_id=o.workspace_id
   WHERE o.organization_id=team AND b.created_at<=(SELECT at_ms FROM snapshot)
 ), recent AS MATERIALIZED (
   SELECT * FROM ledger ORDER BY created_at DESC,id DESC,entry LIMIT 501
 ), budgets AS (
   SELECT b.id,b.unit,b.period,b.maximum,v.domain
   FROM billing.budget b LEFT JOIN visible v ON b.kind='workspace' AND b.subject=v.site::text
   WHERE (b.kind='organization' AND b.subject=team::text) OR v.site IS NOT NULL
 )
 SELECT jsonb_build_object(
   'organizationId',team,'asOf',s.at_ms,
   'wallet',CASE WHEN w.price>0 OR w.balance>0 OR w.reserved>0 THEN
      jsonb_build_object('balanceCents',w.balance,'reservedCents',w.reserved) END,
   'usage',(SELECT jsonb_build_object(
      'from',(s.at_ms/86400000-29)*86400000,
      'reservations',count(*) FILTER(WHERE entry='reserve'),
      'captures',count(*) FILTER(WHERE entry='capture'),
      'releases',count(*) FILTER(WHERE entry='release'),
      'chargedCents',coalesce(sum(amount) FILTER(WHERE entry='capture'),0))
      FROM ledger WHERE created_at>=(s.at_ms/86400000-29)*86400000),
   'limits',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'domain',b.domain,'unit',b.unit,'period',b.period,'maximum',b.maximum,
      'reserved',coalesce(k.reserved,0),'consumed',coalesce(k.consumed,0))
      ORDER BY b.domain NULLS FIRST,b.period,b.unit)
      FROM budgets b LEFT JOIN billing.counter k ON k.budget=b.id
        AND k."window"=CASE WHEN b.period='daily' THEN (s.at_ms/86400000)::text ELSE b.period END),'[]'),
   'bookings',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'reference',r.id,'entry',r.entry,'at',r.created_at,'amountCents',r.amount,
      'priceVersion',r.price_version,'domain',v.domain)
      ORDER BY r.created_at DESC,r.id DESC,r.entry)
      FROM (SELECT * FROM recent ORDER BY created_at DESC,id DESC,entry LIMIT 500) r
      LEFT JOIN visible v ON v.site=r.workspace_id AND (c.admin OR v.customer=r.customer_id)),'[]'),
   'more',(SELECT count(*)>500 FROM recent))
 FROM caller c CROSS JOIN snapshot s JOIN billing.wallet w ON w.organization_id=team
$$;
REVOKE ALL ON FUNCTION billing.funds(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.funds(uuid) TO cf_app;
