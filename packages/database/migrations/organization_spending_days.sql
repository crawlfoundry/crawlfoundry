-- Spending by day, tool, website and job. Every sum of the page comes from
-- billing.spending_rows. Cents are the captures of the wallet ledger. US dollars
-- are what DataForSEO charged the supplier access of this installation, at the
-- stored amount. The two are never added and nothing here is estimated.
CREATE INDEX ledger_history ON billing.ledger_event(organization_id,at) WHERE source IS NOT NULL;
CREATE INDEX operation_time ON jobs.operation(organization_id,created_at);
CREATE INDEX keyword_order_settled ON jobs.keyword_order(organization_id,settled_at);
CREATE INDEX market_order_settled ON jobs.market_order(organization_id,settled_at);

CREATE FUNCTION billing.spending_caller(team uuid)
RETURNS TABLE(actor text,admin boolean,scope text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT i.actor,m.role IN ('owner','admin'),m.scope
 FROM app.identity() i JOIN app.membership m ON m.user_id=i.actor
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND i.granted_site IS NULL AND i.granted_org IS NULL
   AND m.organization_id=team AND m.active AND m.level<>'customer'
   AND (m.role IN ('owner','admin') OR (m.role='member' AND m.billing))
   AND EXISTS(SELECT FROM app.installation WHERE enabled)
$$;

-- Who or what started something, as one opaque key. A run of a schedule or of a
-- connection is not something its owner did.
CREATE FUNCTION app.trigger_key(who text,planned boolean,client text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN planned THEN 'schedule' WHEN client IS NOT NULL THEN 'connection:'||client
   WHEN who LIKE 'agent:%' THEN who ELSE 'person:'||coalesce(who,'-') END
$$;
CREATE FUNCTION app.trigger_card(who text,planned boolean,link text,client text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(
   (SELECT jsonb_build_object('by','agent','agentId',a.id,'type',a.type,'name',a.name) FROM app.agent a
     WHERE NOT planned AND client IS NULL AND 'agent:'||a.id=who),
   (CASE WHEN planned THEN jsonb_build_object('by','schedule')
     WHEN client IS NOT NULL THEN jsonb_build_object('by','connection','client',client,'kind',link)
     ELSE jsonb_build_object('by','person') END)
   || jsonb_build_object('name',(SELECT u.name FROM auth."user" u WHERE u.id=who)))
$$;

-- Wallet bookings of every job with a booking since from_ms. A job can hold and
-- capture twice, once for the audit and once for its browser measurements.
CREATE FUNCTION billing.spending_money(team uuid,from_ms bigint,as_of bigint)
RETURNS TABLE(id uuid,source text,cents bigint,charged_at bigint,held bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH touched AS MATERIALIZED (
   SELECT DISTINCT e.source,e.source_id FROM billing.ledger_event e
   WHERE e.organization_id=team AND e.source IS NOT NULL AND e.at>=from_ms AND e.at<=as_of
 ), jobs AS MATERIALIZED (
   SELECT t.source,t.source_id,coalesce(l.operation_id,t.source_id) AS id FROM touched t
   LEFT JOIN billing.lab_charge l ON t.source='audit' AND l.audit_id=t.source_id AND l.organization_id=team
 ), booked AS (
   SELECT k.id,k.source,b.* FROM (SELECT * FROM jobs UNION SELECT j.source,j.id,j.id FROM jobs j) k
   CROSS JOIN LATERAL (SELECT sum(e.cents) FILTER(WHERE e.kind='capture') AS cents,
       max(e.at) FILTER(WHERE e.kind='capture') AS charged_at,
       CASE WHEN bool_and(e.kind='reserve') THEN sum(e.cents) END AS held
     FROM billing.ledger_event e WHERE e.organization_id=team AND e.source=k.source AND e.source_id=k.source_id AND e.at<=as_of) b
 )
 SELECT b.id,b.source,coalesce(sum(b.cents),0)::bigint,max(b.charged_at),sum(b.held)::bigint FROM booked b GROUP BY b.id,b.source
$$;

-- Audits, keyword orders and domain orders always count, also free ones.
-- "ended" is null while a job runs at as_of. "direct" jobs use the supplier
-- access of this installation. "lost" is the part without a complete result.
CREATE FUNCTION billing.spending_orders(team uuid,from_ms bigint,as_of bigint)
RETURNS TABLE(id uuid,tool text,site uuid,customer uuid,who text,planned boolean,link text,client text,
 started bigint,ended bigint,result text,unit text,size bigint,direct boolean,usd numeric,lost numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT j.id,'audit',j.workspace_id,j.customer_id,j.actor,
   j.automation_schedule_id IS NOT NULL OR EXISTS(SELECT FROM jobs.public_https_slot s WHERE s.operation_id=j.id),
   j.grant_kind,j.grant_client,j.created_at,f.ended,
   CASE j.status WHEN 'completed' THEN CASE WHEN a.interrupted THEN 'partial' ELSE 'delivered' END
     WHEN 'cancelled' THEN 'cancelled' WHEN 'unresolved' THEN 'unclear' ELSE 'none' END,
   'pages',coalesce(a.pages_checked,j.compute_pages,(j.input->>'pageLimit')::integer),false,NULL::numeric,NULL::numeric
 FROM jobs.operation j LEFT JOIN data.audit a ON a.operation_id=j.id
 LEFT JOIN LATERAL (SELECT count(*) AS lines,max(b.created_at) FILTER(WHERE b.entry IN ('capture','release')) AS closed
   FROM billing.journal b WHERE b.workspace_id=j.workspace_id AND b.operation_id=j.id) b ON true
 CROSS JOIN LATERAL (SELECT CASE WHEN b.closed<=as_of THEN b.closed
   WHEN j.status IN ('queued','running','acceptance_unknown') OR b.closed>as_of OR (b.lines>0 AND j.status<>'unresolved') THEN NULL
   ELSE coalesce(a.checked_at,j.started_at,j.created_at) END AS ended) f
 -- No audit runs for a month. A later charge would still count, without a website.
 WHERE j.organization_id=team AND j.created_at>=from_ms-2592000000 AND j.created_at<=as_of
 UNION ALL
 SELECT j.id,j.plan#>>'{quote,kind}',j.workspace_id,j.customer_id,j.actor,
   j.campaign_id IS NOT NULL OR j.automation_schedule_id IS NOT NULL,j.grant_kind,j.grant_client,
   j.accepted_at,f.ended,
   CASE WHEN j.state='unresolved' OR (d.direct AND f.ended IS NOT NULL AND i.usd IS NULL) THEN 'unclear'
     WHEN j.state='completed' THEN 'delivered' WHEN j.state IN ('partial','cancelled') THEN j.state ELSE 'none' END,
   'keywords',jsonb_array_length(j.plan#>'{quote,items}'),d.direct,i.usd,i.lost
 FROM jobs.keyword_order j
 CROSS JOIN LATERAL (SELECT CASE WHEN j.settled_at<=as_of THEN j.settled_at END AS ended) f
 CROSS JOIN LATERAL (SELECT j.sent_at IS NOT NULL AND j.plan#>'{rates,direct}' IS NOT NULL
   AND j.plan#>>'{quote,channel}' IS NOT DISTINCT FROM 'selfhost' AS direct) d
 LEFT JOIN LATERAL (
   SELECT coalesce(sum(t.fee),0) AS usd,coalesce(sum(t.fee) FILTER(WHERE NOT t.received),0) AS lost
   FROM (
     SELECT coalesce(max(a.cost_usd),max((t->>'costUsd')::numeric)) AS fee,
       bool_or(coalesce(s->>'state' IN ('complete','partial','empty'),false) OR EXISTS(
         SELECT FROM data.keyword_reading r WHERE r.workspace_id=j.workspace_id
           AND r.keyword_id=(t->>'id')::uuid AND r.order_id=j.id)) AS received
     FROM jsonb_array_elements(j.receipt->'tickets') t
     LEFT JOIN jsonb_array_elements(j.receipt->'statuses') s ON s->>'id'=t->>'id'
     LEFT JOIN jobs.keyword_adjustment a ON a.order_id=j.id AND a.keyword_id::text=t->>'id'
     GROUP BY t->>'taskId') t
 ) i ON d.direct AND f.ended IS NOT NULL AND j.state<>'unresolved' AND j.receipt->>'costUsd' IS NOT NULL
 WHERE j.organization_id=team AND (j.settled_at>=from_ms OR j.settled_at IS NULL)
   AND j.accepted_at<=as_of AND j.state<>'quoted'
   AND (j.epoch=app.config('epoch')::uuid OR j.settled_at IS NOT NULL)
 UNION ALL
 SELECT j.id,j.kind,j.workspace_id,j.customer_id,j.actor,j.series_id IS NOT NULL AND j.scheduled_at IS NOT NULL,
   j.grant_kind,j.grant_client,j.accepted_at,f.ended,
   CASE WHEN j.state='unresolved' OR (d.direct AND f.ended IS NOT NULL AND i.usd IS NULL) THEN 'unclear'
     WHEN j.state='complete' THEN 'delivered' WHEN j.state='cancelled' THEN 'cancelled' ELSE 'none' END,
   'rows',(j.plan->>'rows')::integer,d.direct,i.usd,CASE WHEN j.state='complete' THEN 0 ELSE i.usd END
 FROM jobs.market_order j
 CROSS JOIN LATERAL (SELECT CASE WHEN j.settled_at<=as_of THEN j.settled_at END AS ended) f
 CROSS JOIN LATERAL (SELECT j.sent_at IS NOT NULL AND j.plan ? 'pricing' AND j.plan->'simulated'='false'::jsonb AS direct) d
 LEFT JOIN LATERAL (SELECT (j.receipt->>'externalUsd')::numeric AS usd) i
   ON d.direct AND f.ended IS NOT NULL AND j.state<>'unresolved'
 WHERE j.organization_id=team AND (j.settled_at>=from_ms OR j.settled_at IS NULL)
   AND j.accepted_at<=as_of AND j.state<>'quoted'
   AND (j.epoch=app.config('epoch')::uuid OR j.settled_at IS NOT NULL)
$$;

-- AI queries, agent runs, keyword discovery, map measurements and Connect count
-- only with an amount or a reservation. Dollars appear only where the wallet
-- was not charged, so no job is shown at both prices.
CREATE FUNCTION billing.spending_usage(team uuid,from_ms bigint,as_of bigint)
RETURNS TABLE(id uuid,tool text,site uuid,customer uuid,who text,planned boolean,link text,client text,
 started bigint,ended bigint,result text,unit text,size bigint,direct boolean,usd numeric,lost numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH own AS MATERIALIZED (
   SELECT app.service_mode()='selfhost' AS supplier,billing.supplier_balance_visible(team) AS operator
 ), booked AS MATERIALIZED (
   SELECT DISTINCT e.source,e.source_id FROM billing.ledger_event e
   WHERE e.organization_id=team AND e.source IN ('visibility','agent','connect') AND e.at>=from_ms AND e.at<=as_of
 ), moved AS MATERIALIZED (
   -- A website that moved keeps its earlier queries with the organization that paid.
   SELECT e.subject,e.organization_id,e.at FROM app.organization_event e,own
   WHERE own.supplier AND e.action='transferSite' AND e.at>=from_ms
 ), asked AS (
   SELECT r.*,false AS direct FROM booked b JOIN data.visibility_run r ON r.id=b.source_id WHERE b.source='visibility'
   UNION ALL
   -- A query ends within a minute, so one more day covers every late receipt.
   SELECT r.*,true FROM own JOIN data.visibility_run r ON own.supplier AND r.started_at>=from_ms-86400000 AND r.started_at<=as_of
   JOIN app.workspace w ON w.id=r.workspace_id
   WHERE r.provider IN ('google_ai_overview','google_ai_mode') AND r.maximum_cents=0 AND r.sent_at IS NOT NULL
     AND r.receipt->>'simulated' IS DISTINCT FROM 'true'
     AND coalesce((SELECT m.organization_id FROM moved m WHERE m.subject=w.id::text AND m.at>=r.started_at
       ORDER BY m.at LIMIT 1),w.organization_id)=team
 ), explored AS (
   SELECT e.*,false AS direct,NULL::numeric AS usd FROM booked b JOIN data.visibility_exploration e ON e.id=b.source_id
   WHERE b.source='visibility' AND e.organization_id=team
   UNION ALL
   SELECT e.*,true,(SELECT CASE WHEN bool_and(x->>'actualUsd' IS NOT NULL) THEN sum((x->>'actualUsd')::numeric) END
       FROM jsonb_array_elements(e.results) x WHERE x->>'provider' IN ('google_ai_overview','google_ai_mode'))
   FROM own JOIN data.visibility_exploration e ON own.supplier AND e.organization_id=team
     AND e.created_at>=from_ms-86400000 AND e.created_at<=as_of
   WHERE e.maximum_cents=0 AND e.sent_at IS NOT NULL
     AND EXISTS(SELECT FROM jsonb_array_elements(e.results) x
       WHERE x->>'provider' IN ('google_ai_overview','google_ai_mode'))
     AND NOT EXISTS(SELECT FROM jsonb_array_elements(e.receipt->'items') x WHERE x->>'simulated'='true')
 ), searched AS (
   SELECT d.*,t.actor,l.usd,l.lines,l.missing FROM own JOIN billing.discovery_live d ON own.supplier AND d.organization_id=team
     AND (d.finished_at>=from_ms OR d.finished_at IS NULL) AND d.accepted_at<=as_of
   JOIN data.discovery_task t ON t.id=d.id
   CROSS JOIN LATERAL (SELECT count(*) AS lines,count(*) FILTER(WHERE x.receipt->>'usd' IS NULL AND x.cost_eur IS DISTINCT FROM 0) AS missing,
     sum((x.receipt->>'usd')::numeric) AS usd FROM billing.discovery_lines x
     WHERE x.task_id=d.id AND x.provider='dataforseo' AND (own.operator OR NOT x.operator_only)) l
   UNION ALL
   SELECT d.*,NULL,l.usd,l.lines,l.missing FROM own JOIN billing.discovery_archive d ON own.supplier AND d.organization_id=team
     AND d.finished_at>=from_ms AND d.accepted_at<=as_of
   CROSS JOIN LATERAL (SELECT count(*) AS lines,count(*) FILTER(WHERE x.receipt->>'usd' IS NULL AND x.cost_eur IS DISTINCT FROM 0) AS missing,
     sum((x.receipt->>'usd')::numeric) AS usd FROM billing.discovery_archive_line x
     WHERE x.task_id=d.id AND x.provider='dataforseo' AND (own.operator OR NOT x.operator_only)) l
 ), measured AS (
   SELECT r.*,s.actor,i.usd AS paid FROM own JOIN jobs.area_run r ON own.supplier AND r.organization_id=team
     AND r.accepted_at>=from_ms AND r.accepted_at<=as_of
   JOIN jobs.area_schedule s ON s.id=r.schedule_id AND s.channel='selfhost' AND s.simulated IS FALSE
   CROSS JOIN LATERAL (SELECT CASE WHEN r.state NOT IN ('running','unresolved')
       AND bool_or(p.usd IS NULL) IS NOT TRUE THEN coalesce(sum(p.usd),0) END AS usd FROM (
       SELECT (SELECT sum(coalesce(b.confirmed_usd->>(t.n::int-1),a.cost_usd::text,t.item->>'costUsd')::numeric)
         FROM jsonb_array_elements(b.tickets) WITH ORDINALITY t(item,n)
         LEFT JOIN jobs.area_adjustment a ON a.run_id=b.run_id AND a.first_unit=b.first_unit
           AND a.task_id=(t.item->>'taskId')::uuid) AS usd
       FROM jobs.area_batch b WHERE b.run_id=r.id) p) i
 )
 SELECT r.id,'visibility',r.workspace_id,NULL::uuid,r.actor,r.plan IS NOT NULL,r.grant_kind,r.grant_client,r.started_at,f.ended,
   CASE WHEN r.failure='unresolved' THEN 'unclear' WHEN r.failure IS NOT NULL OR r.finished_at IS NULL THEN 'none'
     ELSE 'delivered' END,
   NULL::text,NULL::bigint,r.direct,u.usd,CASE WHEN r.failure IS NOT NULL THEN u.usd ELSE 0 END
 FROM asked r
 CROSS JOIN LATERAL (SELECT CASE WHEN r.finished_at<=as_of THEN r.finished_at
   WHEN r.finished_at IS NULL AND r.started_at<=as_of-60000 THEN r.started_at+60000 END AS ended) f
 CROSS JOIN LATERAL (SELECT CASE WHEN r.direct AND r.failure IS DISTINCT FROM 'unresolved' AND r.finished_at<=as_of
   THEN r.actual_usd::numeric END AS usd) u
 WHERE NOT r.direct OR u.usd>0 OR (r.failure='unresolved' AND f.ended IS NOT NULL)
 UNION ALL
 SELECT e.id,'visibility',e.workspace_id,e.customer_id,e.actor,false,NULL,NULL,e.created_at,f.ended,
   CASE WHEN e.state='unresolved' OR (e.direct AND e.usd IS NULL) THEN 'unclear' WHEN e.state='completed' THEN 'delivered'
     WHEN e.state='partial' THEN 'partial' ELSE 'none' END,
   NULL,NULL,e.direct,CASE WHEN e.state<>'unresolved' THEN e.usd END,CASE WHEN e.state='failed' THEN e.usd ELSE 0 END
 FROM explored e CROSS JOIN LATERAL (SELECT CASE WHEN e.finished_at<=as_of THEN e.finished_at END AS ended) f
 WHERE NOT e.direct OR (f.ended IS NOT NULL AND e.usd IS DISTINCT FROM 0)
 UNION ALL
 SELECT r.id,'agent',r.workspace_id,r.customer_id,r.actor,false,r.grant_kind,r.grant_client,r.created_at,
   CASE WHEN r.settled_at<=as_of THEN r.settled_at END,
   CASE WHEN r.state='completed' THEN 'delivered' WHEN r.state IN ('cancelled','revoked') THEN 'cancelled' ELSE 'none' END,
   NULL,NULL,false,NULL,NULL
 FROM booked b JOIN jobs.agent_run r ON r.id=b.source_id AND r.organization_id=team WHERE b.source='agent'
 UNION ALL
 SELECT s.id,'connect',NULL,NULL,NULL,false,NULL,NULL,s.sent_at,CASE WHEN s.settled_at<=as_of THEN s.settled_at END,
   CASE s.state WHEN 'completed' THEN 'delivered' WHEN 'unresolved' THEN 'unclear' ELSE 'none' END,
   NULL,NULL,false,NULL,NULL
 FROM booked b JOIN billing.connect_sale s ON s.id=b.source_id WHERE b.source='connect'
 UNION ALL
 SELECT d.id,'discovery',d.workspace_id,d.customer_id,d.actor,false,NULL,NULL,d.accepted_at,f.ended,
   CASE WHEN d.state='unresolved' OR d.missing>0 THEN 'unclear' WHEN d.state='completed' THEN 'delivered'
     WHEN d.state IN ('partial','cancelled') THEN d.state ELSE 'none' END,
   NULL,NULL,true,u.usd,CASE WHEN d.state IN ('failed','expired') THEN u.usd ELSE 0 END
 FROM searched d
 CROSS JOIN LATERAL (SELECT CASE WHEN d.finished_at<=as_of THEN d.finished_at
   WHEN d.finished_at IS NULL AND d.state NOT IN ('queued','running') THEN d.accepted_at END AS ended) f
 CROSS JOIN LATERAL (SELECT CASE WHEN d.state<>'unresolved' AND d.missing=0 THEN d.usd END AS usd) u
 WHERE CASE WHEN f.ended IS NULL THEN d.lines>0 OR (d.kind<>'fanout' AND d.maximum_cents>0) ELSE u.usd>0 OR d.missing>0
   OR (d.state='unresolved' AND d.lines>0) END
 UNION ALL
 -- A map measurement stores no end, so its day is the day of its start.
 SELECT r.id,'area',r.workspace_id,r.customer_id,r.actor,true,NULL,NULL,r.accepted_at,
   CASE WHEN r.state<>'running' THEN r.accepted_at END,
   CASE WHEN r.state='unresolved' OR r.paid IS NULL THEN 'unclear' WHEN r.state='ready' THEN 'delivered'
     WHEN r.state='partial' THEN 'partial' ELSE 'none' END,
   NULL,NULL,true,r.paid,CASE WHEN r.state='failed' THEN r.paid ELSE 0 END
 FROM measured r WHERE r.state='running' OR r.paid IS DISTINCT FROM 0
$$;

-- One row per job of the last 30 calendar days in "zone", today included. A job
-- counts on the day of its last charge, else of its end, else of its start.
-- A charge without a job stays in the sums under its own reference.
CREATE FUNCTION billing.spending_rows(team uuid,zone text,as_of bigint)
RETURNS TABLE(id uuid,day date,at bigint,tool text,site uuid,domain text,who text,planned boolean,link text,client text,
 started bigint,ended bigint,result text,unit text,size bigint,cents bigint,held bigint,direct boolean,usd numeric,lost numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH span AS MATERIALIZED (
   SELECT today-29 AS first_day,
     (extract(epoch FROM (today-29)::timestamp AT TIME ZONE zone)*1000)::bigint-7200000 AS from_ms
   FROM (SELECT (to_timestamp(as_of/1000.0) AT TIME ZONE zone)::date AS today) d
 ), money AS MATERIALIZED (
   SELECT m.* FROM span s,billing.spending_money(team,s.from_ms,as_of) m
 ), work AS MATERIALIZED (
   SELECT o.* FROM span s,billing.spending_orders(team,s.from_ms,as_of) o
   UNION ALL SELECT u.* FROM span s,billing.spending_usage(team,s.from_ms,as_of) u
 ), found AS (
   SELECT w.*,m.id IS NOT NULL AS wallet,m.cents,m.held,m.charged_at FROM work w LEFT JOIN money m ON m.id=w.id
   UNION ALL
   SELECT m.id,CASE WHEN m.source IN ('audit','visibility','agent','connect') THEN m.source END,NULL,NULL,NULL,false,NULL,NULL,
     m.charged_at,m.charged_at,'delivered',NULL,NULL,false,NULL,NULL,true,m.cents,m.held,m.charged_at
   FROM money m WHERE m.charged_at IS NOT NULL AND NOT EXISTS(SELECT FROM work w WHERE w.id=m.id)
 ), dated AS (
   SELECT f.*,p.at,(to_timestamp(p.at/1000.0) AT TIME ZONE zone)::date AS day
   FROM found f CROSS JOIN LATERAL (SELECT coalesce(f.charged_at,f.ended,f.started) AS at) p,span s WHERE p.at>=s.from_ms
 ), visible AS MATERIALIZED (
   SELECT p.site,p.customer,p.domain,c.admin FROM billing.spending_caller(team) c CROSS JOIN LATERAL app.authority(c.actor) p
   WHERE p.org=team AND (c.admin OR c.scope<>'none')
 )
 SELECT d.id,d.day,d.at,
   CASE WHEN v.site IS NOT NULL OR d.tool='connect' OR (SELECT c.admin FROM billing.spending_caller(team) c) THEN d.tool END,
   v.site,v.domain,CASE WHEN v.site IS NOT NULL THEN d.who END,d.planned,d.link,d.client,d.started,d.ended,
   CASE WHEN d.ended IS NULL THEN 'running' ELSE d.result END,
   CASE WHEN v.site IS NOT NULL AND d.size IS NOT NULL THEN d.unit END,CASE WHEN v.site IS NOT NULL THEN d.size END,
   -- Money still held is not settled, also when the job itself is unclear.
   CASE WHEN d.wallet AND ((d.ended IS NOT NULL AND d.held IS NULL) OR d.cents>0) THEN d.cents END,d.held,d.direct,
   CASE WHEN d.ended IS NOT NULL AND d.result<>'unclear' THEN d.usd END,
   CASE WHEN d.ended IS NOT NULL AND d.result<>'unclear' AND d.usd IS NOT NULL THEN d.lost END
 FROM dated d CROSS JOIN span s
 LEFT JOIN visible v ON v.site=d.site AND (v.admin OR d.customer IS NULL OR v.customer=d.customer)
 WHERE d.day>=s.first_day
$$;

-- The month against the monthly limit of the organization. A day by day course
-- exists only while the stored bookings add up to the counter exactly.
CREATE FUNCTION billing.spending_month(team uuid,as_of bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH cap AS MATERIALIZED (
   SELECT b.id,b.maximum,p.zone,billing.month_start(as_of,p.zone) AS from_ms,
     CASE WHEN p.started_at>=billing.month_start(as_of,p.zone) THEN coalesce(c.consumed,0) ELSE 0 END AS consumed,
     coalesce(c.reserved,0) AS reserved
   FROM billing.budget b JOIN billing.period_state p ON p.budget=b.id
   LEFT JOIN billing.counter c ON c.budget=b.id AND c."window"='monthly'
   WHERE b.kind='organization' AND b.subject=team::text AND b.unit='cents' AND b.period='monthly' AND b.maximum<2147483647
 ), used AS (
   SELECT j.created_at AS at,j.amount::bigint AS cents FROM cap JOIN billing.hold h ON h.budget=cap.id
     JOIN billing.journal j ON j.operation_id=h.operation_id AND j.entry='capture' AND j.created_at>=cap.from_ms
   UNION ALL
   SELECT o.settled_at,CASE WHEN o.price=0 AND o.plan#>'{rates,direct}' IS NOT NULL
       THEN billing.keyword_commitment(o) ELSE o.charged END
     FROM cap JOIN jobs.keyword_order o ON o.organization_id=team AND o.settled_at>=cap.from_ms
     JOIN billing.keyword_hold h ON h.budget=cap.id AND h.order_id=o.id
   UNION ALL
   SELECT o.settled_at,billing.market_cost(o) FROM cap JOIN jobs.market_order o ON o.organization_id=team AND o.settled_at>=cap.from_ms
     JOIN billing.market_hold h ON h.budget=cap.id AND h.order_id=o.id
   UNION ALL
   SELECT r.finished_at,r.charged_cents FROM cap JOIN billing.visibility_hold h ON h.budget=cap.id
     JOIN data.visibility_run r ON r.id=h.run_id AND r.finished_at>=cap.from_ms
   UNION ALL
   SELECT e.finished_at,e.charged_cents FROM cap JOIN billing.visibility_exploration_hold h ON h.budget=cap.id
     JOIN data.visibility_exploration e ON e.id=h.exploration_id AND e.finished_at>=cap.from_ms
   UNION ALL
   SELECT t.finished_at,least(t.charged_cents,h.amount) FROM cap JOIN billing.discovery_hold h ON h.budget=cap.id
     JOIN data.discovery_task t ON t.id=h.task_id AND t.finished_at>=cap.from_ms
   UNION ALL
   SELECT r.settled_at,r.charged_cents FROM cap JOIN billing.agent_hold h ON h.budget=cap.id
     JOIN jobs.agent_run r ON r.id=h.run_id AND r.settled_at>=cap.from_ms
   UNION ALL
   SELECT s.settled_at,s.charged FROM cap JOIN billing.connect_sale s ON s.monthly_budget=cap.id AND s.settled_at>=cap.from_ms
 ), daily AS (
   SELECT (to_timestamp(u.at/1000.0) AT TIME ZONE cap.zone)::date AS day,sum(coalesce(u.cents,0)) AS cents
   FROM used u CROSS JOIN cap WHERE u.at<=as_of GROUP BY 1
 ), course AS (
   SELECT g::date AS day,(SELECT coalesce(sum(d.cents),0) FROM daily d WHERE d.day<=g::date) AS cents
   FROM cap CROSS JOIN LATERAL generate_series((to_timestamp(cap.from_ms/1000.0) AT TIME ZONE cap.zone)::date::timestamp,
     (to_timestamp(as_of/1000.0) AT TIME ZONE cap.zone)::date::timestamp,interval '1 day') g
 )
 SELECT jsonb_build_object('start',cap.from_ms,'end',billing.month_end(as_of,cap.zone),'maximumCents',cap.maximum,
   'consumedCents',cap.consumed,'reservedCents',cap.reserved,
   'days',(SELECT jsonb_agg(jsonb_build_object('date',c.day,'cents',c.cents) ORDER BY c.day) FROM course c))
 FROM cap WHERE cap.consumed=(SELECT coalesce(sum(d.cents),0) FROM daily d)
$$;

CREATE FUNCTION billing.spending_sum(jobs bigint,cents numeric,usd numeric) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('jobs',jobs,'cents',coalesce(cents,0),'usd',trim_scale(coalesce(usd,0))::text)
$$;

CREATE FUNCTION billing.spending_report(team uuid,zone text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE as_of bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF NOT EXISTS(SELECT FROM billing.spending_caller(team)) OR app.known_time_zone(zone) IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN (WITH jobs AS MATERIALIZED (
   SELECT r.day,r.tool,r.site,r.domain,r.result,r.direct,r.cents,r.usd,r.lost FROM billing.spending_rows(team,zone,as_of) r
 ), ranked AS (
   SELECT s.site,row_number() OVER(ORDER BY s.cents DESC,s.usd DESC,s.jobs DESC,s.domain,s.site)>50 AS small
   FROM (SELECT site,min(domain) AS domain,count(*) AS jobs,coalesce(sum(cents),0) AS cents,coalesce(sum(usd),0) AS usd
     FROM jobs WHERE site IS NOT NULL GROUP BY site) s
 ), sited AS (
   SELECT j.day,j.cents,j.usd,CASE WHEN j.site IS NULL THEN 'none' WHEN r.small THEN 'others' ELSE j.site::text END AS key,
     CASE WHEN NOT r.small THEN j.domain END AS domain
   FROM jobs j LEFT JOIN ranked r ON r.site=j.site
 ), site_days AS (
   SELECT key,min(domain) AS domain,day,count(*) AS jobs,coalesce(sum(cents),0) AS cents,coalesce(sum(usd),0) AS usd
   FROM sited GROUP BY key,day
 ), tool_days AS (
   SELECT tool,day,count(*) AS jobs,coalesce(sum(cents),0) AS cents,coalesce(sum(usd),0) AS usd FROM jobs GROUP BY tool,day
 ), tools AS (
   SELECT tool,sum(cents) AS cents,sum(usd) AS usd,sum(jobs) AS jobs,billing.spending_sum(sum(jobs)::bigint,sum(cents),sum(usd))
     || jsonb_build_object('tool',tool,'days',jsonb_agg(jsonb_build_object('date',day)
       || billing.spending_sum(jobs,cents,usd) ORDER BY day)) AS part
   FROM tool_days GROUP BY tool
 ), sites AS (
   SELECT key,min(domain) AS domain,sum(cents) AS cents,sum(usd) AS usd,sum(jobs) AS jobs,
     billing.spending_sum(sum(jobs)::bigint,sum(cents),sum(usd))
     || jsonb_build_object('site',key,'domain',min(domain),'days',jsonb_agg(jsonb_build_object('date',day)
       || billing.spending_sum(jobs,cents,usd) ORDER BY day)) AS part
   FROM site_days GROUP BY key
 ), daily AS (
   SELECT g.day,count(j.day) AS jobs,sum(j.cents) AS cents,sum(j.usd) AS usd
   FROM (SELECT (to_timestamp(as_of/1000.0) AT TIME ZONE zone)::date-n AS day FROM generate_series(0,29) n) g
   LEFT JOIN jobs j ON j.day=g.day GROUP BY g.day
 )
 SELECT jsonb_build_object('organizationId',team,'asOf',as_of,
   'wallet',EXISTS(SELECT FROM billing.wallet w WHERE w.organization_id=team AND (w.price>0 OR w.balance>0 OR w.reserved>0))
     OR coalesce(bool_or(j.cents>0),false),
   'supplier',coalesce(bool_or(j.direct),false) OR (billing.supplier_balance_visible(team)
     AND EXISTS(SELECT FROM app.provider_setting p WHERE p.kind='dataforseo' AND p.sealed IS NOT NULL)),
   'days',(SELECT jsonb_agg(jsonb_build_object('date',d.day)||billing.spending_sum(d.jobs,d.cents,d.usd) ORDER BY d.day) FROM daily d),
   'totals',billing.spending_sum(count(*),sum(j.cents),sum(j.usd)) || jsonb_build_object(
     'undeliveredUsd',trim_scale(coalesce(sum(j.lost),0))::text,'undelivered',count(*) FILTER(WHERE j.lost>0),
     'results',(SELECT jsonb_object_agg(r.name,(SELECT count(*) FROM jobs x WHERE x.result=r.name))
       FROM unnest(ARRAY['running','delivered','partial','none','cancelled','unclear']) r(name))),
   'tools',coalesce((SELECT jsonb_agg(t.part ORDER BY t.cents DESC,t.usd DESC,t.jobs DESC,t.tool NULLS LAST) FROM tools t),'[]'::jsonb),
   'sites',coalesce((SELECT jsonb_agg(s.part ORDER BY s.key='others',s.cents DESC,s.usd DESC,s.jobs DESC,s.domain,s.key)
     FROM sites s),'[]'::jsonb),
   'month',billing.spending_month(team,as_of)) FROM jobs j);
END $$;

CREATE FUNCTION billing.spending_jobs(team uuid,request jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE zone text:=request->>'zone'; as_of bigint; per integer:=request->>'size'; page integer:=request->>'page';
 tool_is text:=request->>'tool'; site_is text:=request->>'site'; day_is date:=request->>'day'; result_is text:=request->>'result';
 lost_only boolean:=coalesce((request->>'undelivered')::boolean,false);
 field text:=request->>'sort'; down boolean:=coalesce((request->>'descending')::boolean,true);
BEGIN
 IF NOT EXISTS(SELECT FROM billing.spending_caller(team)) OR app.known_time_zone(zone) IS NOT TRUE
   OR (per BETWEEN 1 AND 500 AND page BETWEEN 1 AND 10000 AND (request->>'asOf')::bigint>0
     AND field IN ('tool','site','time','cents','usd')) IS NOT TRUE THEN RETURN NULL; END IF;
 as_of:=least((request->>'asOf')::bigint,floor(extract(epoch FROM statement_timestamp())*1000)::bigint);
 RETURN (WITH chosen AS MATERIALIZED (
   SELECT r.*,CASE field WHEN 'tool' THEN r.tool WHEN 'site' THEN r.domain END COLLATE "C" AS label,
     CASE field WHEN 'cents' THEN coalesce(r.cents,0) WHEN 'usd' THEN coalesce(r.usd,0) END AS amount
   FROM billing.spending_rows(team,zone,as_of) r
   WHERE (day_is IS NULL OR r.day=day_is) AND (result_is IS NULL OR r.result=result_is)
     AND (tool_is IS NULL OR coalesce(r.tool,'none')=tool_is) AND (site_is IS NULL OR coalesce(r.site::text,'none')=site_is)
     AND (NOT lost_only OR r.lost>0)
 ), listed AS (
   SELECT c.*,row_number() OVER(ORDER BY
     CASE WHEN NOT down THEN c.label END NULLS LAST,CASE WHEN down THEN c.label END DESC NULLS LAST,
     CASE WHEN down THEN -c.amount ELSE c.amount END,CASE WHEN field='time' AND NOT down THEN c.at ELSE -c.at END,c.id) AS place
   FROM chosen c
 )
 SELECT jsonb_build_object('organizationId',team,
   'total',(SELECT billing.spending_sum(count(*),sum(cents),sum(usd))
     ||jsonb_build_object('undeliveredUsd',trim_scale(coalesce(sum(lost),0))::text) FROM chosen),
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('operationId',l.id,'tool',l.tool,'workspaceId',l.site,'domain',l.domain,
     'date',l.day,'startedAt',l.started,'endedAt',l.ended,'result',l.result,
     'size',CASE WHEN l.size IS NOT NULL THEN jsonb_build_object('unit',l.unit,'count',l.size) END,
     'trigger',CASE WHEN l.who IS NOT NULL THEN app.trigger_card(l.who,l.planned,l.link,l.client) END,
     'cents',l.cents,'heldCents',l.held,'usd',trim_scale(l.usd)::text,'undeliveredUsd',trim_scale(l.lost)::text) ORDER BY l.place)
     FROM listed l WHERE l.place>(page-1)*per AND l.place<=page*per),'[]'::jsonb)));
END $$;

DO $$
DECLARE f text;
BEGIN
 FOREACH f IN ARRAY ARRAY['billing.spending_caller(uuid)','app.trigger_key(text,boolean,text)',
   'app.trigger_card(text,boolean,text,text)','billing.spending_money(uuid,bigint,bigint)',
   'billing.spending_orders(uuid,bigint,bigint)','billing.spending_usage(uuid,bigint,bigint)',
   'billing.spending_rows(uuid,text,bigint)','billing.spending_month(uuid,bigint)',
   'billing.spending_sum(bigint,numeric,numeric)','billing.spending_report(uuid,text)','billing.spending_jobs(uuid,jsonb)'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,cf_app,cf_worker',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION billing.spending_report(uuid,text),billing.spending_jobs(uuid,jsonb) TO cf_app;
