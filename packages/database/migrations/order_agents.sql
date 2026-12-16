-- Record the triggering MCP or API grant snapshot at order creation/acceptance
-- time without storing any secret token or hash. Existing rows stay NULL and
-- appear as person-triggered or unknown in order history.
ALTER TABLE jobs.operation
  ADD COLUMN grant_id uuid,
  ADD COLUMN grant_client text,
  ADD COLUMN grant_kind text,
  ADD CONSTRAINT operation_grant_bound CHECK (
    (grant_id IS NULL AND grant_client IS NULL AND grant_kind IS NULL)
    OR (grant_id IS NOT NULL AND grant_kind IN ('mcp','api') AND grant_client ~ '^[A-Za-z0-9._-]{1,80}$')
  );
CREATE INDEX operations_by_grant ON jobs.operation(workspace_id,grant_id) WHERE grant_id IS NOT NULL;

ALTER TABLE jobs.keyword_order
  ADD COLUMN grant_id uuid,
  ADD COLUMN grant_client text,
  ADD COLUMN grant_kind text,
  ADD CONSTRAINT keyword_order_grant_bound CHECK (
    (grant_id IS NULL AND grant_client IS NULL AND grant_kind IS NULL)
    OR (grant_id IS NOT NULL AND grant_kind IN ('mcp','api') AND grant_client ~ '^[A-Za-z0-9._-]{1,80}$')
  );
CREATE INDEX keyword_orders_by_grant ON jobs.keyword_order(workspace_id,grant_id) WHERE grant_id IS NOT NULL;

ALTER TABLE jobs.market_order
  ADD COLUMN grant_id uuid,
  ADD COLUMN grant_client text,
  ADD COLUMN grant_kind text,
  ADD CONSTRAINT market_order_grant_bound CHECK (
    (grant_id IS NULL AND grant_client IS NULL AND grant_kind IS NULL)
    OR (grant_id IS NOT NULL AND grant_kind IN ('mcp','api') AND grant_client ~ '^[A-Za-z0-9._-]{1,80}$')
  );
CREATE INDEX market_orders_by_grant ON jobs.market_order(workspace_id,grant_id) WHERE grant_id IS NOT NULL;

ALTER TABLE data.visibility_run
  ADD COLUMN grant_id uuid,
  ADD COLUMN grant_client text,
  ADD COLUMN grant_kind text,
  ADD CONSTRAINT visibility_run_grant_bound CHECK (
    (grant_id IS NULL AND grant_client IS NULL AND grant_kind IS NULL)
    OR (grant_id IS NOT NULL AND grant_kind IN ('mcp','api') AND grant_client ~ '^[A-Za-z0-9._-]{1,80}$')
  );
CREATE INDEX visibility_runs_by_grant ON data.visibility_run(workspace_id,grant_id) WHERE grant_id IS NOT NULL;

CREATE FUNCTION jobs.current_order_connection(w uuid,org uuid,subject text)
RETURNS TABLE(grant_id uuid,grant_client text,grant_kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id,g.client,g.kind
 FROM app.identity() i
 JOIN app.access_grant g ON i.binding='grant:'||g.id::text
 WHERE session_user='cf_app'
   AND app.config('credential') IS NOT NULL
   AND app.config('credential')::jsonb->>'kind' IN ('mcp','api')
   AND i.binding LIKE 'grant:%'
   AND i.granted_site=w
   AND i.granted_org=org
   AND g.workspace_id=w
   AND g.organization_id=org
   AND g.user_id=subject
   AND g.kind=app.config('credential')::jsonb->>'kind'
   AND g.client=app.config('credential')::jsonb->>'client'
   AND NOT g.revoked
$$;

CREATE FUNCTION jobs.capture_operation_connection() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE resolved record;
BEGIN
 IF TG_OP='UPDATE' THEN
   IF session_user<>'cf_migrate' AND (OLD.grant_id,OLD.grant_client,OLD.grant_kind)
      IS DISTINCT FROM (NEW.grant_id,NEW.grant_client,NEW.grant_kind) THEN
     RAISE insufficient_privilege;
   END IF;
   RETURN NEW;
 END IF;
 IF session_user='cf_migrate' THEN RETURN NEW; END IF;
 IF NEW.grant_id IS NOT NULL OR NEW.grant_client IS NOT NULL OR NEW.grant_kind IS NOT NULL THEN
   RAISE insufficient_privilege;
 END IF;
 SELECT c.grant_id,c.grant_client,c.grant_kind INTO resolved
 FROM jobs.current_order_connection(NEW.workspace_id,NEW.organization_id,NEW.actor) c;
 IF FOUND THEN
   NEW.grant_id:=resolved.grant_id;
   NEW.grant_client:=resolved.grant_client;
   NEW.grant_kind:=resolved.grant_kind;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER capture_operation_connection BEFORE INSERT OR UPDATE ON jobs.operation
 FOR EACH ROW EXECUTE FUNCTION jobs.capture_operation_connection();

CREATE FUNCTION jobs.capture_purchase_connection() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE resolved record;
BEGIN
 IF TG_OP='UPDATE' THEN
   IF session_user='cf_migrate' THEN RETURN NEW; END IF;
   IF OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL THEN
     IF (OLD.grant_id,OLD.grant_client,OLD.grant_kind)
        IS DISTINCT FROM (NEW.grant_id,NEW.grant_client,NEW.grant_kind) THEN
       RAISE insufficient_privilege;
     END IF;
     SELECT c.grant_id,c.grant_client,c.grant_kind INTO resolved
     FROM jobs.current_order_connection(NEW.workspace_id,NEW.organization_id,NEW.actor) c;
     IF FOUND THEN
       NEW.grant_id:=resolved.grant_id;
       NEW.grant_client:=resolved.grant_client;
       NEW.grant_kind:=resolved.grant_kind;
     END IF;
   ELSIF (OLD.grant_id,OLD.grant_client,OLD.grant_kind)
         IS DISTINCT FROM (NEW.grant_id,NEW.grant_client,NEW.grant_kind) THEN
     RAISE insufficient_privilege;
   END IF;
   RETURN NEW;
 END IF;
 IF session_user='cf_migrate' THEN RETURN NEW; END IF;
 IF NEW.grant_id IS NOT NULL OR NEW.grant_client IS NOT NULL OR NEW.grant_kind IS NOT NULL THEN
   RAISE insufficient_privilege;
 END IF;
 IF NEW.accepted_at IS NOT NULL THEN
   SELECT c.grant_id,c.grant_client,c.grant_kind INTO resolved
   FROM jobs.current_order_connection(NEW.workspace_id,NEW.organization_id,NEW.actor) c;
   IF FOUND THEN
     NEW.grant_id:=resolved.grant_id;
     NEW.grant_client:=resolved.grant_client;
     NEW.grant_kind:=resolved.grant_kind;
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER capture_keyword_order_connection BEFORE INSERT OR UPDATE ON jobs.keyword_order
 FOR EACH ROW EXECUTE FUNCTION jobs.capture_purchase_connection();
CREATE TRIGGER capture_market_order_connection BEFORE INSERT OR UPDATE ON jobs.market_order
 FOR EACH ROW EXECUTE FUNCTION jobs.capture_purchase_connection();

CREATE FUNCTION data.capture_visibility_connection() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE org uuid; resolved record;
BEGIN
 IF TG_OP='UPDATE' THEN
   IF session_user<>'cf_migrate' AND (OLD.grant_id,OLD.grant_client,OLD.grant_kind)
      IS DISTINCT FROM (NEW.grant_id,NEW.grant_client,NEW.grant_kind) THEN
     RAISE insufficient_privilege;
   END IF;
   RETURN NEW;
 END IF;
 IF session_user='cf_migrate' THEN RETURN NEW; END IF;
 IF NEW.grant_id IS NOT NULL OR NEW.grant_client IS NOT NULL OR NEW.grant_kind IS NOT NULL THEN
   RAISE insufficient_privilege;
 END IF;
 SELECT w.organization_id INTO org FROM app.workspace w WHERE w.id=NEW.workspace_id;
 IF org IS NOT NULL THEN
   SELECT c.grant_id,c.grant_client,c.grant_kind INTO resolved
   FROM jobs.current_order_connection(NEW.workspace_id,org,NEW.actor) c;
   IF FOUND THEN
     NEW.grant_id:=resolved.grant_id;
     NEW.grant_client:=resolved.grant_client;
     NEW.grant_kind:=resolved.grant_kind;
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER capture_visibility_connection BEFORE INSERT OR UPDATE ON data.visibility_run
 FOR EACH ROW EXECUTE FUNCTION data.capture_visibility_connection();

REVOKE ALL ON FUNCTION jobs.current_order_connection(uuid,uuid,text),
 jobs.capture_operation_connection(),jobs.capture_purchase_connection(),
 data.capture_visibility_connection() FROM PUBLIC;

DROP FUNCTION jobs.run_entries(uuid);
CREATE FUNCTION jobs.run_entries(w uuid)
RETURNS TABLE(operation_id uuid,kind text,status text,created_at bigint,mine boolean,origin text,terms text,detail jsonb,grant_id uuid,grant_client text,grant_kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH target AS MATERIALIZED (
   SELECT a.organization_id AS team,a.customer_id AS customer,app.config('actor') AS subject,
     app.admin_session() AS admin,billing.wallet_summary(a.organization_id) IS NOT NULL AS costs,
     app.module_site('visibility',false)=w AS visibility
   FROM app.workspace a
   WHERE a.id=w AND a.organization_id=app.config('org')::uuid AND session_user='cf_app'
     AND app.config('credential')::jsonb->>'kind'='session'
     AND app.config('action')='read' AND app.permits(w,false)
 )
 SELECT j.id,'audit',j.status,j.created_at,j.actor=t.subject,
   CASE WHEN s.operation_id IS NULL THEN 'manual' ELSE 'schedule' END,
   concat_ws(' ','Site Audit Website-Prüfung Website audit',j.grant_client),
   jsonb_build_object('channel','audit','auditId',CASE WHEN j.status='completed' THEN j.result_id END,
     'packageId',j.input->>'packageId','reason',j.reason,'cancelRequested',j.cancel_requested_at IS NOT NULL,
     'startedAt',j.started_at,'finishedAt',coalesce(c.created_at,l.created_at),
     'priceVersion',CASE WHEN t.costs THEN j.price_version END,
     'maximumCents',CASE WHEN t.costs THEN j.price END,
     'chargedCents',CASE WHEN t.costs THEN coalesce(c.amount,CASE WHEN l.amount IS NOT NULL THEN 0 END) END,
     'releasedCents',CASE WHEN t.costs THEN coalesce(l.amount,CASE WHEN c.amount IS NOT NULL THEN 0 END) END),
   j.grant_id,j.grant_client,j.grant_kind
 FROM target t JOIN jobs.operation j ON j.workspace_id=w AND j.organization_id=t.team
   AND (t.admin OR j.customer_id=t.customer)
 LEFT JOIN jobs.public_https_slot s ON s.operation_id=j.id AND s.approval_id=j.public_https_approval_id
 LEFT JOIN billing.journal c ON c.workspace_id=w AND c.operation_id=j.id AND c.entry='capture'
 LEFT JOIN billing.journal l ON l.workspace_id=w AND l.operation_id=j.id AND l.entry='release'
 UNION ALL
 SELECT r.id,'visibility',
   CASE WHEN issue.failure IS NOT NULL THEN 'failed' WHEN r.finished_at IS NULL THEN 'running' ELSE 'completed' END,
   r.started_at,r.actor=t.subject,CASE WHEN r.plan IS NULL THEN 'manual' ELSE 'schedule' END,
   concat_ws(' ','KI-Sichtbarkeit AI visibility KI-Tracking AI tracking',r.model,r.grant_client),
   jsonb_build_object('channel','visibility','promptId',p.id,'model',r.model,'failure',issue.failure,
     'answerId',CASE WHEN r.finished_at IS NOT NULL AND r.failure IS NULL THEN a.id END,
     'finishedAt',r.finished_at,'priceVersion',NULL,'maximumCents',0,'chargedCents',0),
   r.grant_id,r.grant_client,r.grant_kind
 FROM target t JOIN data.visibility_run r ON t.visibility AND r.workspace_id=w
 JOIN data.document p ON p.workspace_id=w AND p.id=r.prompt AND p.kind='prompt'
 LEFT JOIN data.document a ON a.workspace_id=w AND a.id=r.id AND a.kind='answer'
 CROSS JOIN LATERAL (
   SELECT CASE WHEN r.finished_at IS NULL AND r.started_at<=extract(epoch FROM statement_timestamp())*1000-60000
     THEN 'interrupted' ELSE r.failure END AS failure
 ) issue
$$;
REVOKE ALL ON FUNCTION jobs.run_entries(uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.run_entries(uuid) TO cf_app;

DROP FUNCTION jobs.purchase_entries(uuid,uuid,boolean);
CREATE FUNCTION jobs.purchase_entries(w uuid,selected uuid,lookup boolean)
RETURNS TABLE(operation_id uuid,kind text,status text,created_at bigint,mine boolean,origin text,terms text,detail jsonb,grant_id uuid,grant_client text,grant_kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH scope AS MATERIALIZED (
   SELECT a.id,a.organization_id,a.customer_id,app.config('actor') AS actor,app.config('epoch')::uuid AS epoch,
     app.module_site('keywords',false)=w AS keywords,
     app.module_site(data.document_module('domainSnapshot'),false)=w AS domains,
     app.module_site(data.document_module('marketLinks'),false)=w AS links
   FROM app.workspace a
   WHERE a.id=w AND a.organization_id=app.config('org')::uuid
     AND session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.preferences(w)->>'canManage'='true'
 )
 SELECT j.id,q->>'kind',j.state,j.accepted_at,j.actor=s.actor,
   CASE WHEN j.campaign_id IS NULL THEN 'manual' ELSE 'schedule' END,
   concat_ws(' ','Keywords',CASE q->>'kind'
     WHEN 'metrics' THEN 'Keyword-Kenndaten Keyword metrics Keyword-Daten'
     WHEN 'serp' THEN 'Suchergebnisse Search results SERP'
     WHEN 'tracking' THEN 'Ranking messen Rankings Tracking' END,
     CASE WHEN j.campaign_id IS NOT NULL THEN 'Zeitplan Schedule' END,j.campaign_id,targets.phrases,j.grant_client),
   jsonb_build_object(
     'targets',CASE WHEN j.id=selected THEN coalesce(targets.items,'[]'::jsonb) END,
     'channel',q->'channel','simulated',q->'simulated','priceVersion',j.price_version,
     'maximumCents',j.price,'chargedCents',j.charged,'sentAt',j.sent_at,
     'finishedAt',j.settled_at,'nextCheckAt',j.next_check_at,
     'depth',q->'depth','requested',jsonb_array_length(q->'items'),
     'cached',(SELECT count(*) FROM jsonb_array_elements(q->'items') i WHERE i->>'unit' IS NULL),
     'delivered',j.delivered,'campaignId',j.campaign_id,'scheduledAt',j.scheduled_at)
   || coalesce(jobs.keyword_external_charges(j),'{"externalUsd":null,"actualUsd":null}'::jsonb),
   j.grant_id,j.grant_client,j.grant_kind
 FROM scope s JOIN jobs.keyword_order j ON j.workspace_id=s.id AND j.organization_id=s.organization_id
   AND j.customer_id=s.customer_id AND (j.epoch=s.epoch OR j.settled_at IS NOT NULL)
 CROSS JOIN LATERAL (SELECT j.plan->'quote' AS q) proposal
 LEFT JOIN LATERAL (
   SELECT string_agg(k.phrase,' ') AS phrases,
     jsonb_agg(jsonb_build_object('id',k.id,'phrase',k.phrase,'market',k.market,
        'language',k.language,'device',k.device) ORDER BY i.n) FILTER (WHERE j.id=selected) AS items
   FROM jsonb_array_elements(q->'items') WITH ORDINALITY i(item,n)
   JOIN data.keyword k ON k.workspace_id=s.id AND k.id=(i.item->>'id')::uuid
   WHERE lookup OR j.id=selected
 ) targets ON true
 WHERE s.keywords AND (selected IS NULL OR selected=j.id) AND j.accepted_at IS NOT NULL AND j.state<>'quoted' AND q->>'kind' IN ('metrics','serp','tracking')
 UNION ALL
 SELECT j.id,j.kind,CASE WHEN j.state='complete' THEN 'completed' ELSE j.state END,j.accepted_at,j.actor=s.actor,
   CASE WHEN planned THEN 'schedule' ELSE 'manual' END,
   concat_ws(' ',target->>'domain',CASE j.kind
     WHEN 'domainSnapshot' THEN 'Domain-Daten Domain data Domain-Übersicht Domain overview Wettbewerb Competition'
     WHEN 'marketLinks' THEN 'Linkdaten Link data Backlinks' END,
     CASE j.plan#>>'{report,type}'
       WHEN 'totals' THEN 'Kennzahlen Totals' WHEN 'history' THEN 'Verlauf History'
       WHEN 'pages' THEN 'Top-Seiten Top pages' WHEN 'rivals' THEN 'Wettbewerber Competitors'
       WHEN 'gap' THEN 'Keyword-Lücke Keyword gap' WHEN 'paid' THEN 'Bezahlte Keywords Paid keywords'
       WHEN 'linkTotals' THEN 'Linkübersicht Link overview' WHEN 'anchors' THEN 'Ankertexte Anchors'
       WHEN 'referrers' THEN 'Verweisende Domains Referring domains'
       WHEN 'linkPages' THEN 'Verlinkte Seiten Linked pages' WHEN 'linkHistory' THEN 'Linkverlauf Link history' END,
     j.plan#>>'{report,rival}',
     CASE WHEN planned THEN 'Zeitplan Planung Geplant Schedule Scheduled Planning' END,j.series_id,j.grant_client),
   jsonb_build_object(
     'channel','market','simulated',j.plan->'simulated','priceVersion',j.price_version,
     'sentAt',j.sent_at,'finishedAt',j.settled_at,'nextCheckAt',j.next_check_at,
     'domain',target->'domain','market',target->'market','from',target->'from','to',target->'to',
     'rows',j.plan->'rows','refresh',j.plan->'refresh','documentId',d.id)
   || jobs.market_charges(j)
   || CASE WHEN j.plan ? 'report' THEN jsonb_build_object('report',j.plan->'report') ELSE '{}'::jsonb END
   || CASE WHEN planned THEN jsonb_build_object('seriesId',j.series_id,'scheduledAt',j.scheduled_at)
        ELSE '{}'::jsonb END,
   j.grant_id,j.grant_client,j.grant_kind
 FROM scope s JOIN jobs.market_order j ON j.workspace_id=s.id AND j.organization_id=s.organization_id
   AND j.customer_id=s.customer_id AND (j.epoch=s.epoch OR j.settled_at IS NOT NULL)
 CROSS JOIN LATERAL (SELECT j.plan->'selection' AS target,
   j.series_id IS NOT NULL AND j.scheduled_at IS NOT NULL AS planned) proposal
 LEFT JOIN data.document d ON d.workspace_id=s.id AND d.id=j.document_id AND d.kind=jobs.market_label(j.plan,j.kind)
 WHERE j.accepted_at IS NOT NULL AND ((s.domains AND j.kind='domainSnapshot') OR (s.links AND j.kind='marketLinks'))
$$;
REVOKE ALL ON FUNCTION jobs.purchase_entries(uuid,uuid,boolean) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.purchase_entries(uuid,uuid,boolean) TO cf_app;
