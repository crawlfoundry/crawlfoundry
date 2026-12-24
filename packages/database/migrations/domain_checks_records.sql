-- What a purchase leaves behind in the lists of the organization: the bookings of the
-- balance, the statement for a customer and the activity (docs/domain-checks.md).
-- It needs domain_checks_purchase.sql, visibility_schedules.sql and company_brief_money.sql.

-- What a booking paid for. The website is null for a purchase without one, and the
-- customer is null where a job never stored it.
CREATE FUNCTION billing.booking_job(team uuid,origin text,reference uuid)
RETURNS TABLE(id uuid,site uuid,customer uuid,purpose text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT o.id,o.workspace_id,o.customer_id,'check' FROM jobs.check_order o
   WHERE origin IN ('market','visibility') AND o.id=reference AND o.organization_id=team
 UNION ALL
 SELECT o.id,o.workspace_id,o.customer_id,'market' FROM jobs.market_order o
   WHERE origin='market' AND o.id=reference AND o.organization_id=team
 UNION ALL
 SELECT r.id,r.workspace_id,NULL,'visibility' FROM data.visibility_run r WHERE origin='visibility' AND r.id=reference
 UNION ALL
 SELECT e.id,e.workspace_id,e.customer_id,'visibility' FROM data.visibility_exploration e
   WHERE origin='visibility' AND e.id=reference AND e.organization_id=team
 UNION ALL
 -- A scheduled run books a late answer under an id of its own. Both belong to the run.
 SELECT b.id,b.workspace_id,NULL,'visibility' FROM jobs.visibility_batch b
   WHERE origin='visibility' AND reference IN (b.id,b.rest_id) AND b.organization_id=team
 UNION ALL
 SELECT r.id,r.workspace_id,r.customer_id,'agent' FROM jobs.agent_run r
   WHERE origin='agent' AND r.id=reference AND r.organization_id=team
 UNION ALL
 SELECT d.id,d.workspace_id,d.customer_id,'discovery' FROM data.discovery_task d
   WHERE origin='discovery' AND d.id=reference AND d.organization_id=team
 UNION ALL
 -- A removed research keeps its receipt.
 SELECT d.id,d.workspace_id,d.customer_id,'discovery' FROM billing.discovery_archive d
   WHERE origin='discovery' AND d.id=reference AND d.organization_id=team
 UNION ALL
 SELECT r.id,r.workspace_id,r.customer_id,'area' FROM jobs.area_run r
   WHERE origin='area' AND r.id=reference AND r.organization_id=team
 UNION ALL
 SELECT b.id,b.workspace_id,b.customer_id,'brief' FROM jobs.company_brief b
   WHERE origin='brief' AND b.id=reference AND b.organization_id=team
 UNION ALL
 -- Early audits booked their speed measurement on its own. It belongs to the same audit.
 SELECT o.id,o.workspace_id,o.customer_id,NULL FROM billing.lab_charge l JOIN jobs.operation o ON o.id=l.operation_id
   WHERE origin='audit' AND l.audit_id=reference AND l.organization_id=team
$$;

-- Audits and keywords keep a journal of their own, free jobs included. Every other
-- source is only in the book, so each booking appears exactly once.
CREATE OR REPLACE FUNCTION billing.wallet_history(team uuid) RETURNS jsonb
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
   SELECT b.created_at,b.entry,b.amount,o.id,o.price_version,o.workspace_id,o.customer_id,NULL::text AS purpose,NULL::text AS origin
   FROM jobs.operation o JOIN billing.journal b ON b.operation_id=o.id AND b.workspace_id=o.workspace_id
   WHERE o.organization_id=team AND b.created_at<=(SELECT at_ms FROM snapshot)
   UNION ALL
   SELECT b.created_at,b.entry,b.amount,o.id,o.price_version,o.workspace_id,o.customer_id,'keywords',NULL
   FROM jobs.keyword_order o JOIN billing.keyword_journal b ON b.order_id=o.id
   WHERE o.organization_id=team AND b.created_at<=(SELECT at_ms FROM snapshot)
   UNION ALL
   SELECT e.at,CASE e.kind WHEN 'return' THEN 'release' ELSE e.kind END,e.cents,
     e.source_id,e.price_version,NULL,NULL,e.source,e.source
   FROM billing.ledger_event e
   WHERE e.organization_id=team AND e.source IS NOT NULL AND e.at<=(SELECT at_ms FROM snapshot)
     AND (e.source NOT IN ('audit','keyword') OR (e.source='audit'
       AND EXISTS(SELECT FROM billing.lab_charge l WHERE l.audit_id=e.source_id AND l.organization_id=team)))
 ), recent AS MATERIALIZED (
   SELECT * FROM ledger ORDER BY created_at DESC,id DESC,entry LIMIT 501
 ), listed AS (
   -- A job that is gone keeps its booking, named after the source.
   SELECT r.created_at,r.entry,r.amount,r.price_version,coalesce(j.id,r.id) AS id,
     CASE WHEN r.origin IS NULL THEN r.purpose WHEN j.id IS NOT NULL THEN j.purpose ELSE nullif(r.purpose,'audit') END AS purpose,
     coalesce(r.workspace_id,j.site) AS site,coalesce(r.customer_id,j.customer) AS customer,
     j.id IS NOT NULL AND j.customer IS NULL AS unassigned
   FROM (SELECT * FROM recent ORDER BY created_at DESC,id DESC,entry LIMIT 500) r
   LEFT JOIN LATERAL (SELECT * FROM billing.booking_job(team,r.origin,r.id) LIMIT 1) j ON r.origin IS NOT NULL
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
      -- The same rule as in the spending report: what was bought is named with its website,
      -- without one only to administrators. A sale to a paired installation has no website.
      || CASE WHEN r.purpose IS NOT NULL AND (v.domain IS NOT NULL OR c.admin OR r.purpose='connect')
        THEN jsonb_build_object('purpose',r.purpose) ELSE '{}'::jsonb END
      ORDER BY r.created_at DESC,r.id DESC,r.entry)
      FROM listed r
      LEFT JOIN visible v ON v.site=r.site AND (c.admin OR r.unassigned OR v.customer=r.customer)),'[]'),
   'more',(SELECT count(*)>500 FROM recent))
 FROM caller c CROSS JOIN snapshot s JOIN billing.wallet w ON w.organization_id=team
$$;

-- What the supplier billed an own account for checks. An answer that arrived is the cost
-- of the check, one that did not is carried by the organization.
ALTER FUNCTION billing.supplier_invoices(uuid,bigint,bigint) RENAME TO invoices_before_checks;
CREATE FUNCTION billing.supplier_invoices(team uuid,from_ms bigint,until_ms bigint)
RETURNS TABLE(customer uuid,at bigint,service text,price_version integer,outcome text,usd numeric,eur numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT i.* FROM billing.invoices_before_checks(team,from_ms,until_ms) i
 UNION ALL
 SELECT o.customer_id,o.settled_at,billing.check_source(o.kind),o.price_version,k.outcome,k.usd,k.usd*o.eur_per_usd
 FROM jobs.check_order o CROSS JOIN LATERAL (
   SELECT u.outcome,sum(u.usd) AS usd FROM (
     SELECT CASE WHEN x.state='stored' THEN 'delivered' WHEN x.actual_usd IS NULL THEN 'unclear' ELSE 'undelivered' END AS outcome,
       x.actual_usd AS usd FROM jobs.check_call x WHERE x.order_id=o.id) u
   GROUP BY u.outcome) k
 WHERE o.organization_id=team AND o.payer='operator' AND NOT o.simulated AND o.settled_at>=from_ms AND o.settled_at<until_ms
$$;

-- Checks on the page "Activity". Without a website they belong to the organization, so the
-- filter for one website leaves them out. The checked domain is only for whoever may open
-- the check, also as a hit of the search.
CREATE FUNCTION app.activity_checks(team uuid,requested uuid,from_ms bigint)
RETURNS TABLE(part text,tag text,id uuid,site uuid,domain text,at bigint,who text,planned boolean,link text,client text,
 state text,target text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH sites AS MATERIALIZED (SELECT * FROM app.activity_sites(team,requested))
 SELECT 'jobs','domainCheck',o.id,s.site,s.domain,o.accepted_at,o.actor,false,NULL::text,NULL::text,
   CASE WHEN o.settled_at IS NULL THEN 'running' ELSE CASE jobs.check_result(o) WHEN 'delivered' THEN 'completed'
     WHEN 'partial' THEN 'partial' WHEN 'cancelled' THEN 'cancelled' WHEN 'unclear' THEN 'unresolved' ELSE 'failed' END END,
   CASE WHEN data.check_visible(c) THEN c.domain END
 FROM jobs.check_order o JOIN app.organization g ON g.id=o.organization_id CROSS JOIN app.installation i
 LEFT JOIN sites s ON s.site=o.workspace_id AND s.customer=o.customer_id
 LEFT JOIN data.domain_check c ON c.id=o.check_id
 WHERE o.organization_id=team AND o.state<>'quoted' AND o.accepted_at>=from_ms AND i.enabled
   AND (o.epoch=app.config('epoch')::uuid OR o.settled_at IS NOT NULL)
   AND CASE WHEN o.workspace_id IS NULL THEN requested IS NULL ELSE s.site IS NOT NULL END
   AND NOT CASE o.kind WHEN 'links' THEN 'backlinks' ELSE 'visibility' END=ANY(i.disabled_modules||g.disabled_modules)
$$;
-- Purchase and end of one check. A played supplier account charged nothing.
CREATE FUNCTION app.activity_check(o jobs.check_order) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('check',jsonb_build_object('kind',o.kind,
   'number',CASE WHEN v.seen THEN c.number END,'domain',CASE WHEN v.seen THEN c.domain END,'endedAt',o.settled_at,
   'maximumCents',CASE WHEN v.paid THEN billing.check_limit(o) END,'cents',CASE WHEN v.paid THEN billing.check_cost(o) END))
 FROM (SELECT 1) one LEFT JOIN data.domain_check c ON c.id=o.check_id
 CROSS JOIN LATERAL (SELECT data.check_visible(c) AS seen,NOT (o.payer='operator' AND o.simulated) AS paid) v
$$;

DO $$
DECLARE step jsonb; source text; steps constant jsonb:=jsonb_build_array(
 -- Whatever the balance paid beside audits, keywords and market orders, which have a branch of
 -- their own. One line per job and day. A job that never stored its customer counts for the
 -- present one of its website, as in the spending report. A purchase without a website has
 -- no customer and never reaches a statement.
 jsonb_build_array('billing.monthly_usage(uuid,uuid,text)',
   $a$SELECT i.at,i.price_version,i.service,$a$,
   $b$SELECT min(e.at),e.price_version,e.source,'platform',sum(e.cents)*0.01
   FROM billing.ledger_event e
   CROSS JOIN LATERAL (SELECT * FROM billing.booking_job(team,e.source,e.source_id) LIMIT 1) j
   LEFT JOIN app.workspace w ON w.id=j.site AND w.organization_id=team
   WHERE e.organization_id=team AND e.kind='capture' AND e.at>=from_ms AND e.at<until_ms
     AND j.purpose IS DISTINCT FROM 'market' AND coalesce(j.customer,w.customer_id)=client
   GROUP BY j.id,e.source,e.price_version,e.at/86400000
   UNION ALL
   SELECT i.at,i.price_version,i.service,$b$),
 jsonb_build_array('app.activity_entries(uuid,uuid,bigint)',
   $a$WHERE 'knowledge'=ANY(s.modules)$a$,
   $b$WHERE 'knowledge'=ANY(s.modules)
 UNION ALL
 SELECT k.* FROM app.activity_checks(team,requested,from_ms) k$b$),
 jsonb_build_array('app.activity_first(uuid)',
   $a$SELECT min(t.at) FROM app.activity_tasks(team,NULL,0) t$a$,
   $b$SELECT min(t.at) FROM app.activity_tasks(team,NULL,0) t
   UNION ALL
   SELECT min(k.at) FROM app.activity_checks(team,NULL,0) k$b$),
 jsonb_build_array('app.activity_days(uuid,jsonb)',
   $a$WHEN 'visibility' THEN (SELECT jsonb_build_object('model',r.model) FROM data.visibility_run r WHERE r.id=s.id)$a$,
   $b$WHEN 'visibility' THEN (SELECT jsonb_build_object('model',r.model) FROM data.visibility_run r WHERE r.id=s.id)
       WHEN 'domainCheck' THEN (SELECT app.activity_check(o) FROM jobs.check_order o WHERE o.id=s.id)$b$));
BEGIN
 FOR step IN SELECT value FROM jsonb_array_elements(steps) LOOP
   source:=pg_get_functiondef((step->>0)::regprocedure);
   IF cardinality(string_to_array(source,step->>1))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',step->>0; END IF;
   EXECUTE replace(source,step->>1,step->>2);
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION billing.booking_job(uuid,text,uuid),billing.supplier_invoices(uuid,bigint,bigint),
 app.activity_checks(uuid,uuid,bigint),app.activity_check(jobs.check_order) FROM PUBLIC,cf_app,cf_worker;
