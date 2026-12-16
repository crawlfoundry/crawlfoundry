CREATE OR REPLACE FUNCTION app.customer_context(team uuid,expected text,version integer,w uuid,client uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; original uuid; host text; existing_name text;
BEGIN
 IF coalesce(app.org_info(team)->>'role','') NOT IN ('owner','admin') THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 m:=app.lock_org(team,expected,version);
 IF m.user_id IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF m.role NOT IN ('owner','admin') THEN RAISE insufficient_privilege; END IF;
 SELECT customer_id,domain INTO original,host FROM app.workspace WHERE id=w AND organization_id=team;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 PERFORM FROM app.customer WHERE organization_id=team AND id IN (original,client) ORDER BY id FOR UPDATE;
 IF client IS NOT NULL AND NOT EXISTS(SELECT FROM app.customer WHERE organization_id=team AND id=client AND name IS NOT NULL)
   THEN RETURN jsonb_build_object('error','not_found'); END IF;
 PERFORM FROM app.workspace WHERE id=w AND organization_id=team AND customer_id=original FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','conflict'); END IF;
 SELECT name INTO existing_name FROM app.customer WHERE id=original;
 IF original=client OR (client IS NULL AND existing_name IS NULL) THEN RETURN jsonb_build_object('unchanged',true); END IF;
 IF EXISTS(SELECT FROM jobs.operation j WHERE j.workspace_id=w AND j.status IN ('queued','running','acceptance_unknown','unresolved'))
    OR EXISTS(SELECT FROM jobs.keyword_order o WHERE o.workspace_id=w AND o.accepted_at IS NOT NULL
       AND (o.settled_at IS NULL OR o.state='unresolved'))
    OR EXISTS(SELECT FROM billing.hold h WHERE h.workspace_id=w AND NOT settled)
    OR EXISTS(SELECT FROM data.measurement_source s WHERE s.workspace_id=w AND
      (s.organization_id<>team OR s.customer_id<>original OR s.epoch<>app.config('epoch')::uuid))
   THEN RETURN jsonb_build_object('error','conflict'); END IF;
 PERFORM FROM data.measurement_source WHERE workspace_id=w ORDER BY id FOR UPDATE;
 RETURN jsonb_build_object('customer',original,'domain',host,
  'sources',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'provider',s.provider,'target',s.target,'sealed',s.sealed) ORDER BY s.id)
     FROM data.measurement_source s WHERE s.workspace_id=w AND s.sealed IS NOT NULL),'[]'::jsonb));
END $$;

CREATE FUNCTION jobs.expire_site_quotes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM jobs.keyword_order WHERE workspace_id=OLD.id AND state='quoted';
 RETURN NULL;
END $$;
CREATE TRIGGER expire_site_quotes AFTER UPDATE OF customer_id ON app.workspace
 FOR EACH ROW WHEN (OLD.customer_id IS DISTINCT FROM NEW.customer_id)
 EXECUTE FUNCTION jobs.expire_site_quotes();

-- The payer and customer come from the original reservation. Later website
-- access only determines whether its name may accompany a booking.
CREATE OR REPLACE FUNCTION billing.funds(team uuid) RETURNS jsonb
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
   SELECT b.created_at,b.entry,b.amount,o.id,o.price_version,o.workspace_id,o.customer_id,false AS keyword
   FROM jobs.operation o JOIN billing.journal b ON b.operation_id=o.id AND b.workspace_id=o.workspace_id
   WHERE o.organization_id=team AND b.created_at<=(SELECT at_ms FROM snapshot)
   UNION ALL
   SELECT b.created_at,b.entry,b.amount,o.id,o.price_version,o.workspace_id,o.customer_id,true
   FROM jobs.keyword_order o JOIN billing.keyword_journal b ON b.order_id=o.id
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
      || CASE WHEN r.keyword AND v.domain IS NOT NULL THEN '{"purpose":"keywords"}'::jsonb ELSE '{}'::jsonb END
      ORDER BY r.created_at DESC,r.id DESC,r.entry)
      FROM (SELECT * FROM recent ORDER BY created_at DESC,id DESC,entry LIMIT 500) r
      LEFT JOIN visible v ON v.site=r.workspace_id AND (c.admin OR v.customer=r.customer_id)),'[]'),
   'more',(SELECT count(*)>500 FROM recent))
 FROM caller c CROSS JOIN snapshot s JOIN billing.wallet w ON w.organization_id=team
$$;
