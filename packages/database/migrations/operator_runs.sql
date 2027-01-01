-- Internal projection shared by the operator pages and the previous-day report.
-- No inputs, results, targets, worker error strings or queue payloads.
-- @online
CREATE INDEX operator_batch_period ON jobs.visibility_batch(measured_at);
-- @online
CREATE INDEX operator_batch_issues ON jobs.visibility_ask(state,run_id) WHERE state IN ('unresolved','failed');
-- @online
CREATE INDEX operator_check_unresolved ON jobs.check_call(order_id) WHERE state='unresolved' AND actual_usd IS NULL;
-- @online
CREATE INDEX operator_sale_open ON billing.connect_sale(sent_at) WHERE state='sent' OR (state='unresolved' AND supplier_cents IS NULL);
-- @online
CREATE INDEX operator_keyword_recent ON jobs.keyword_order(accepted_at) WHERE accepted_at IS NOT NULL;
-- @online
CREATE INDEX operator_market_recent ON jobs.market_order(accepted_at) WHERE accepted_at IS NOT NULL;
-- @online
CREATE INDEX operator_volume_recent ON jobs.local_volume_order(accepted_at) WHERE accepted_at IS NOT NULL;
-- @online
CREATE INDEX operator_discovery_recent ON data.discovery_task((coalesce(accepted_at,created_at)));
-- @online
CREATE INDEX operator_audit_work ON jobs.operation(status,created_at)
 WHERE status IN ('queued','running','acceptance_unknown','unresolved','cancelling','failed','blocked');
-- @online
CREATE INDEX operator_brief_open ON jobs.company_brief(created_at) WHERE result IS NULL OR result='unresolved';
-- @online
CREATE INDEX operator_agent_recent ON jobs.agent_run(created_at);
-- @online
CREATE INDEX operator_brief_recent ON jobs.company_brief(created_at);
-- @online
CREATE INDEX operator_check_work ON data.domain_check(state,created_at) WHERE state IN ('running','failed');
-- @online
CREATE INDEX operator_analysis_work ON jobs.knowledge_analysis(created_at)
 WHERE state IN ('queued','running','cancelling','failed');
-- @online
CREATE INDEX operator_keyword_open ON jobs.keyword_order(accepted_at)
 WHERE alerted OR state IN ('queued','running','waiting','acceptance_unknown','unresolved');
-- @online
CREATE INDEX operator_market_open ON jobs.market_order(accepted_at) WHERE state IN ('queued','checking','unresolved');
-- @online
CREATE INDEX operator_volume_open ON jobs.local_volume_order(accepted_at) WHERE state IN ('queued','sending','unresolved');
-- @online
CREATE INDEX operator_area_open ON jobs.area_run(accepted_at) WHERE state IN ('running','unresolved');
-- @online
CREATE INDEX operator_agent_open ON jobs.agent_run(created_at) WHERE state IN ('queued','running','claimed');
-- @online
CREATE INDEX operator_discovery_open ON data.discovery_task((coalesce(accepted_at,created_at)))
 WHERE state IN ('queued','running','unresolved');
-- @online
CREATE INDEX operator_invoice_recent ON data.discovery_task(accepted_at) WHERE accepted_at IS NOT NULL AND kind<>'collect';
-- @online
CREATE INDEX operator_archive_recent ON billing.discovery_archive(accepted_at);
-- @online
CREATE INDEX operator_archive_unresolved ON billing.discovery_archive(id) WHERE state='unresolved';

-- Keep the receipt check identical for current and archived lines.
CREATE FUNCTION billing.operator_incomplete(amount numeric,proof jsonb,supplier text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT proof->>'hash' IS NULL OR proof->>'provider'<>supplier OR CASE WHEN supplier='seranking' THEN
   amount IS DISTINCT FROM (proof->>'credits')::numeric*(proof->>'eurPer1000Units')::numeric/1000
   ELSE proof->>'usd' IS NULL END
$$;
REVOKE ALL ON FUNCTION billing.operator_incomplete(numeric,jsonb,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- @online
CREATE INDEX operator_archive_missing ON billing.discovery_archive_line(task_id)
 WHERE sender_hash IS NOT NULL OR (cost_eur>0 AND billing.operator_incomplete(cost_eur,receipt,provider));
-- A live proof's expected provider comes from the task plan. Index just the exceptions.
ALTER TABLE data.discovery_send ADD COLUMN operator_missing boolean NOT NULL DEFAULT false;
-- Only exceptions need a write. Keep the provider check tied to the original plan.
UPDATE data.discovery_send s SET operator_missing=true
FROM billing.discovery_lines l
WHERE (s.task_id,s.step,s.part)=(l.task_id,l.step,l.part)
 AND l.cost_eur>0 AND billing.operator_incomplete(l.cost_eur,l.receipt,l.provider)
 AND NOT s.operator_missing;

CREATE FUNCTION data.operator_proof_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE task uuid; pos integer; piece smallint;
BEGIN
 IF TG_TABLE_NAME='discovery_task' THEN
   task:=NEW.id;
 ELSE
   task:=NEW.task_id; pos:=NEW.step; piece:=NEW.part;
 END IF;
 UPDATE data.discovery_send s SET operator_missing=p.missing
 FROM (
   SELECT l.task_id,l.step,l.part,
     (l.cost_eur>0 AND billing.operator_incomplete(l.cost_eur,l.receipt,l.provider)) IS TRUE AS missing
   FROM billing.discovery_lines l WHERE l.task_id=task AND (pos IS NULL OR (l.step,l.part)=(pos,piece))
 ) p WHERE (s.task_id,s.step,s.part)=(p.task_id,p.step,p.part) AND s.operator_missing<>p.missing;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION data.operator_proof_change() FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE TRIGGER operator_proof_change AFTER INSERT OR UPDATE OF cost_eur,receipt,task_id,step,part ON data.discovery_send
 FOR EACH ROW WHEN (NEW.cost_eur>0 OR NEW.operator_missing) EXECUTE FUNCTION data.operator_proof_change();
CREATE TRIGGER operator_plan_change AFTER UPDATE OF kind,plan ON data.discovery_task
 FOR EACH ROW WHEN ((OLD.kind,OLD.plan) IS DISTINCT FROM (NEW.kind,NEW.plan)) EXECUTE FUNCTION data.operator_proof_change();
-- @online
CREATE INDEX operator_send_open ON data.discovery_send(task_id) WHERE state='sent' OR operator_missing;

-- Narrow candidates only. The invoice still decides whether a receipt is missing.
CREATE VIEW billing.operator_proof_gaps WITH (security_invoker=true) AS
 SELECT task_id FROM data.discovery_send WHERE state='sent' OR operator_missing
 UNION ALL
 SELECT task_id FROM billing.discovery_archive_line
 WHERE sender_hash IS NOT NULL OR (cost_eur>0 AND billing.operator_incomplete(cost_eur,receipt,provider));
REVOKE ALL ON billing.operator_proof_gaps FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION jobs.operator_check_entries(since_ms bigint,include_open boolean,only_team uuid)
RETURNS TABLE(id uuid,kind text,team uuid,started bigint,status text,reason text,maximum bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
 WITH unclear_checks AS MATERIALIZED (
   SELECT DISTINCT order_id FROM jobs.check_call WHERE state='unresolved' AND actual_usd IS NULL
 ), batches AS (
   SELECT id,organization_id,measured_at,state,maximum_cents FROM jobs.visibility_batch b
    WHERE measured_at>=since_ms AND (state='running' OR EXISTS(
      SELECT FROM jobs.visibility_ask a WHERE a.run_id=b.id AND a.state IN ('failed','unresolved')))
   UNION ALL
   SELECT id,organization_id,measured_at,state,maximum_cents FROM jobs.visibility_batch
    WHERE include_open AND (since_ms IS NULL OR measured_at<since_ms) AND state='running'
   UNION ALL
   SELECT id,organization_id,measured_at,state,maximum_cents FROM jobs.visibility_batch b
    WHERE include_open AND (since_ms IS NULL OR measured_at<since_ms) AND state<>'running'
      AND id IN (SELECT run_id FROM jobs.visibility_ask WHERE state='unresolved')
 ), entries AS (
  SELECT a.id,'audit' AS kind,a.organization_id AS team,a.created_at AS started,a.status,
    a.reason,greatest(a.compute_maximum,a.price)::bigint AS maximum
   FROM (
     SELECT id,organization_id,created_at,status,reason,compute_maximum,price FROM jobs.operation
      WHERE created_at>=since_ms AND status IN ('failed','blocked')
     UNION ALL
     SELECT id,organization_id,created_at,status,reason,compute_maximum,price FROM jobs.operation
      WHERE created_at>=since_ms AND status IN ('queued','running','acceptance_unknown','unresolved','cancelling')
     UNION ALL
     SELECT id,organization_id,created_at,status,reason,compute_maximum,price FROM jobs.operation WHERE include_open
       AND (since_ms IS NULL OR created_at<since_ms) AND status IN ('queued','running','acceptance_unknown','unresolved','cancelling')
   ) a
  UNION ALL
  SELECT c.id,'domainCheck',c.organization_id,c.created_at,c.state,c.reason,coalesce(billing.check_limit(o),0)
   FROM (
     SELECT id,organization_id,created_at,state,reason,purchase_id FROM data.domain_check
      WHERE created_at>=since_ms AND state IN ('running','failed')
     UNION ALL
     SELECT id,organization_id,created_at,state,reason,purchase_id FROM data.domain_check WHERE include_open
       AND (since_ms IS NULL OR created_at<since_ms) AND state='running'
   ) c
   LEFT JOIN jobs.check_order o ON o.id=c.purchase_id
   WHERE NOT EXISTS(SELECT FROM unclear_checks x WHERE x.order_id=o.id)
  UNION ALL
  SELECT o.id,'domainCheck',o.organization_id,o.accepted_at,'unresolved',NULL,billing.check_limit(o)
   FROM unclear_checks x JOIN jobs.check_order o ON o.id=x.order_id
   WHERE o.accepted_at>=since_ms
  UNION ALL
  SELECT o.id,'domainCheck',o.organization_id,o.accepted_at,'unresolved',NULL,billing.check_limit(o)
   FROM unclear_checks x JOIN jobs.check_order o ON o.id=x.order_id
   WHERE include_open AND (since_ms IS NULL OR o.accepted_at<since_ms)
  UNION ALL
  SELECT l.id,'linkCheck',w.organization_id,l.created_at,l.state,NULL,0
   FROM (
     SELECT id,workspace_id,created_at,state FROM data.link_check
      WHERE created_at>=since_ms AND state='running'
     UNION ALL
     SELECT id,workspace_id,created_at,state FROM data.link_check WHERE include_open
       AND (since_ms IS NULL OR created_at<since_ms) AND state='running'
   ) l
   JOIN app.workspace w ON w.id=l.workspace_id
  UNION ALL
  SELECT k.id,'websiteAnalysis',k.organization_id,k.created_at,k.state,k.reason,b.maximum_cents
   FROM (
     SELECT id,organization_id,created_at,state,reason FROM jobs.knowledge_analysis
      WHERE created_at>=since_ms AND state IN ('queued','running','cancelling','failed')
     UNION ALL
     SELECT id,organization_id,created_at,state,reason FROM jobs.knowledge_analysis WHERE include_open
       AND (since_ms IS NULL OR created_at<since_ms) AND state IN ('queued','running','cancelling')
   ) k
   JOIN jobs.company_brief b ON b.id=k.id
  UNION ALL
  SELECT v.id,'visibility',w.organization_id,v.started_at,
    CASE WHEN v.finished_at IS NULL THEN 'running' WHEN v.failure='unresolved' THEN 'unresolved'
      WHEN v.failure IS NOT NULL THEN 'failed' ELSE 'completed' END,v.failure,v.maximum_cents
   FROM (
     SELECT id,workspace_id,started_at,finished_at,failure,maximum_cents FROM data.visibility_run
      WHERE started_at>=since_ms AND plan IS NULL
     UNION ALL
     SELECT id,workspace_id,started_at,finished_at,failure,maximum_cents FROM data.visibility_run WHERE include_open
       AND (since_ms IS NULL OR started_at<since_ms) AND (finished_at IS NULL OR failure='unresolved') AND plan IS NULL
   ) v
   JOIN app.workspace w ON w.id=v.workspace_id
  UNION ALL
  SELECT b.id,'visibility',b.organization_id,b.measured_at,
   CASE WHEN bool_or(a.state='unresolved') THEN 'unresolved' WHEN b.state='running' THEN 'running'
     WHEN bool_and(a.state='failed') THEN 'failed' ELSE 'completed' END,min(a.reason),b.maximum_cents
   FROM batches b LEFT JOIN jobs.visibility_ask a ON a.run_id=b.id
   GROUP BY b.id,b.organization_id,b.measured_at,b.state,b.maximum_cents
 )
 SELECT e.* FROM entries e WHERE e.status<>'completed' AND (only_team IS NULL OR e.team=only_team)
$$;
REVOKE ALL ON FUNCTION jobs.operator_check_entries(bigint,boolean,uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION jobs.operator_entries(since_ms bigint,include_open boolean DEFAULT false,only_team uuid DEFAULT NULL)
RETURNS TABLE(id uuid,kind text,team uuid,started bigint,state text,reason text,maximum bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 -- A NULL lower bound requests only open work. Older candidates still need invoice validation.
 WITH cutoff AS MATERIALIZED (SELECT billing.now_ms()-3600000 AS at_ms),
 candidates AS MATERIALIZED (
   SELECT DISTINCT id FROM (
     SELECT id FROM billing.discovery_archive WHERE state='unresolved'
     UNION ALL SELECT task_id FROM billing.operator_proof_gaps
   ) gaps
 ), missing AS MATERIALIZED (
   SELECT i.id,i.organization_id,i.accepted_at,i.maximum_cents FROM billing.discovery_invoices i
   JOIN candidates p ON p.id=i.id
   WHERE i.accepted_at>=since_ms AND i.finished_at<(SELECT at_ms FROM cutoff) AND i.pending
    AND (only_team IS NULL OR i.organization_id=only_team)
    AND NOT EXISTS(SELECT FROM data.discovery_task d WHERE d.id=i.id AND d.state='unresolved')
   UNION ALL
   SELECT i.id,i.organization_id,i.accepted_at,i.maximum_cents FROM billing.discovery_invoices i
   JOIN candidates p ON p.id=i.id
   WHERE include_open AND (since_ms IS NULL OR i.accepted_at<since_ms) AND i.finished_at<(SELECT at_ms FROM cutoff)
    AND (only_team IS NULL OR i.organization_id=only_team) AND i.pending
    AND NOT EXISTS(SELECT FROM data.discovery_task d WHERE d.id=i.id AND d.state='unresolved')
 ), entries AS (
  SELECT * FROM jobs.operator_check_entries(since_ms,include_open,only_team)
  UNION ALL
  SELECT k.id,CASE k.plan#>>'{quote,kind}' WHEN 'serp' THEN 'serp' WHEN 'tracking' THEN 'tracking' ELSE 'metrics' END,
    k.organization_id,k.accepted_at,CASE WHEN k.alerted THEN 'unresolved' ELSE k.state END,k.failure,
    CASE WHEN k.plan#>>'{quote,channel}'='selfhost' THEN k.exposure ELSE k.price END
   FROM (
     SELECT id,plan,organization_id,accepted_at,alerted,state,failure,exposure,price FROM jobs.keyword_order
      WHERE accepted_at>=since_ms
     UNION ALL
     SELECT id,plan,organization_id,accepted_at,alerted,state,failure,exposure,price FROM jobs.keyword_order WHERE include_open
       AND (since_ms IS NULL OR accepted_at<since_ms) AND (alerted OR state IN ('queued','running','waiting','acceptance_unknown','unresolved'))
   ) k
  UNION ALL
  SELECT m.id,CASE WHEN m.kind='marketLinks' THEN 'marketLinks' ELSE 'domainSnapshot' END,
    m.organization_id,m.accepted_at,m.state,m.failure,m.price
   FROM (
     SELECT id,kind,organization_id,accepted_at,state,failure,price FROM jobs.market_order
      WHERE accepted_at>=since_ms
     UNION ALL
     SELECT id,kind,organization_id,accepted_at,state,failure,price FROM jobs.market_order WHERE include_open
       AND (since_ms IS NULL OR accepted_at<since_ms) AND state IN ('queued','checking','unresolved')
   ) m
  UNION ALL
  SELECT l.id,'localVolume',l.organization_id,l.accepted_at,l.state,l.failure,l.price
   FROM (
     SELECT id,organization_id,accepted_at,state,failure,price FROM jobs.local_volume_order
      WHERE accepted_at>=since_ms
     UNION ALL
     SELECT id,organization_id,accepted_at,state,failure,price FROM jobs.local_volume_order WHERE include_open
       AND (since_ms IS NULL OR accepted_at<since_ms) AND state IN ('queued','sending','unresolved')
   ) l
  UNION ALL
  SELECT a.id,'area',a.organization_id,a.accepted_at,
    CASE WHEN a.stopped='cancelled' AND a.state='failed' THEN 'cancelled' ELSE a.state END,a.stopped,a.maximum_cents
   FROM (
     SELECT id,organization_id,accepted_at,stopped,state,maximum_cents FROM jobs.area_run
      WHERE accepted_at>=since_ms
     UNION ALL
     SELECT id,organization_id,accepted_at,stopped,state,maximum_cents FROM jobs.area_run WHERE include_open
       AND (since_ms IS NULL OR accepted_at<since_ms) AND state IN ('running','unresolved')
   ) a
  UNION ALL
  SELECT t.id,'discovery',t.organization_id,t.started,t.state,t.issue,t.maximum_cents
   FROM (
     SELECT id,organization_id,coalesce(accepted_at,created_at) AS started,state,issue,maximum_cents FROM data.discovery_task
      WHERE coalesce(accepted_at,created_at)>=since_ms AND state NOT IN ('quoted','expired')
     UNION ALL
     SELECT id,organization_id,coalesce(accepted_at,created_at) AS started,state,issue,maximum_cents FROM data.discovery_task WHERE include_open
       AND (since_ms IS NULL OR coalesce(accepted_at,created_at)<since_ms) AND state IN ('queued','running','unresolved')
   ) t
   WHERE NOT EXISTS(SELECT FROM missing i WHERE i.id=t.id)
  UNION ALL
  SELECT i.id,'discovery',i.organization_id,i.accepted_at,'unresolved',NULL,i.maximum_cents FROM missing i
  UNION ALL
  SELECT r.id,'agent',r.organization_id,r.created_at,r.state,
   CASE WHEN r.state IN ('timed_out','budget_exhausted','revoked','expired') THEN r.state ELSE r.failure END,
   r.maximum_cents FROM (
     SELECT id,organization_id,created_at,state,failure,maximum_cents FROM jobs.agent_run
      WHERE created_at>=since_ms
     UNION ALL
     SELECT id,organization_id,created_at,state,failure,maximum_cents FROM jobs.agent_run WHERE include_open
       AND (since_ms IS NULL OR created_at<since_ms) AND state IN ('queued','running','claimed')
   ) r
  UNION ALL
  SELECT b.id,CASE b.source WHEN 'review' THEN 'reviewAnswer' ELSE 'companyBrief' END,b.organization_id,b.created_at,
    coalesce(b.result,'running'),NULL,b.maximum_cents
   FROM (
     SELECT id,source,organization_id,created_at,result,maximum_cents FROM jobs.company_brief
      WHERE created_at>=since_ms
     UNION ALL
     SELECT id,source,organization_id,created_at,result,maximum_cents FROM jobs.company_brief WHERE include_open
       AND (since_ms IS NULL OR created_at<since_ms) AND (result IS NULL OR result='unresolved')
   ) b
   WHERE b.source<>'analysis'
  UNION ALL
  SELECT s.id,'connect',g.organization_id,s.sent_at,
    CASE WHEN s.state='unresolved' AND s.supplier_cents IS NOT NULL THEN 'failed' ELSE s.state END,NULL,s.maximum
   FROM (
     SELECT id,grant_id,sent_at,state,supplier_cents,maximum FROM billing.connect_sale
      WHERE sent_at>=since_ms AND state<>'denied'
     UNION ALL
     SELECT id,grant_id,sent_at,state,supplier_cents,maximum FROM billing.connect_sale WHERE include_open
       AND (since_ms IS NULL OR sent_at<since_ms) AND (state='sent' OR (state='unresolved' AND supplier_cents IS NULL))
   ) s
   JOIN billing.connect_grant g ON g.id=s.grant_id
 ), normalized AS (
  SELECT e.*,CASE WHEN status IN ('unresolved','acceptance_unknown') THEN 'unresolved'
    WHEN status IN ('failed','lost','blocked','timed_out','budget_exhausted','revoked','expired') THEN 'failed'
    WHEN status IN ('queued','waiting') THEN 'queued'
    WHEN status IN ('checking','running','claimed','sending','sent','cancelling') THEN 'running' END AS phase
  FROM entries e WHERE e.started IS NOT NULL AND e.team IS NOT NULL AND (only_team IS NULL OR e.team=only_team)
    AND (SELECT
      (session_user='cf_worker' AND app.ready() AND EXISTS(SELECT FROM app.installation WHERE operator_id IS NOT NULL))
      OR (app.mail_operator() IS NOT NULL AND app.config('credential')::jsonb->>'kind'='session'))
 )
 SELECT n.id,n.kind,n.team,n.started,n.phase,
   CASE WHEN n.reason IN ('reconcile','access_changed','timed_out','check_failed','fetch_denied','dns_failed',
    'redirect_foreign','robots','unreachable','oversize','unsupported','busy','interrupted','tariff','balance',
    'rates','account','expired','revoked','undelivered','declined','unfunded','rejected','unreadable','oversized',
    'late','unavailable','limit','not_exposed','permission','budget','selection','day','cancelled','budget_exhausted',
    'no_access','invalid_response','unknown_receipt','access','provider_limit','invalid','unresolved','empty')
    THEN n.reason END,coalesce(n.maximum,0)
 FROM normalized n WHERE n.phase IS NOT NULL
$$;

CREATE FUNCTION jobs.operator_runs(state text,since_ms bigint,cursor_at bigint DEFAULT NULL,
 cursor_id uuid DEFAULT NULL,cursor_kind text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE stamp bigint:=billing.now_ms();
BEGIN
 IF app.mail_operator() IS NULL OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
 THEN RETURN NULL; END IF;
 RETURN (WITH page AS (
  SELECT e.* FROM jobs.operator_entries(since_ms) e
  WHERE ($1='all' OR e.state=$1 OR ($1='stalled' AND e.state IN ('queued','running') AND e.started<=stamp-3600000))
   AND (cursor_at IS NULL OR (e.started,e.id,e.kind)<(cursor_at,cursor_id,cursor_kind))
  ORDER BY e.started DESC,e.id DESC,e.kind DESC LIMIT 51
 ), shown AS (SELECT * FROM page ORDER BY started DESC,id DESC,kind DESC LIMIT 50)
 SELECT jsonb_build_object('more',(SELECT count(*)>50 FROM page),'items',coalesce(jsonb_agg(
    jsonb_build_object('id',s.id,'kind',s.kind,'organizationId',s.team,'startedAt',s.started,
      'ageMs',greatest(0,stamp-s.started),'state',s.state,'reason',s.reason,'maximumCents',s.maximum)
   ORDER BY s.started DESC,s.id DESC,s.kind DESC),'[]'::jsonb)) FROM shown s);
END $$;

-- Deferred and blocked work does not indicate a backlog.
CREATE FUNCTION jobs.operator_queue() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
 THEN RETURN NULL; END IF;
 RETURN (WITH counts AS (
  SELECT j.name,count(*) FILTER(WHERE j.state='active') AS active,count(*) FILTER(WHERE j.state='failed') AS failed,
   count(*) FILTER(WHERE j.state IN ('created','retry') AND j.blocked IS NOT TRUE AND j.start_after<=statement_timestamp()) AS waiting,
   min(greatest(j.created_on,j.start_after)) FILTER(WHERE j.state IN ('created','retry') AND j.blocked IS NOT TRUE
    AND j.start_after<=statement_timestamp()) AS oldest
  FROM pgboss.job_common j WHERE j.state IN ('created','retry','active','failed') GROUP BY j.name)
 SELECT coalesce(jsonb_agg(jsonb_build_object('name',q.name,'active',coalesce(c.active,0),'failed',coalesce(c.failed,0),
   'waiting',coalesce(c.waiting,0),'oldestMs',floor(extract(epoch FROM statement_timestamp()-c.oldest)*1000))
   ORDER BY q.name),'[]'::jsonb) FROM pgboss.queue q LEFT JOIN counts c ON c.name=q.name);
END $$;
REVOKE ALL ON FUNCTION jobs.operator_entries(bigint,boolean,uuid),jobs.operator_runs(text,bigint,bigint,uuid,text),
 jobs.operator_queue() FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.operator_runs(text,bigint,bigint,uuid,text),jobs.operator_queue() TO cf_app;
