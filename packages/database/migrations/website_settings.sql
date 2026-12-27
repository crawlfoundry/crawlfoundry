-- Display only connection health. Credentials, account labels and project paths stay private.
CREATE FUNCTION app.service_health(active boolean,problem boolean,last_ok bigint,pending boolean DEFAULT false,
 lost boolean DEFAULT false)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('state',CASE WHEN problem THEN 'attention' WHEN pending THEN 'pending'
   WHEN active THEN 'connected' ELSE 'disconnected' END,'connected',coalesce(active,false),
   'lastSuccessAt',last_ok,'reason',CASE WHEN problem AND lost THEN 'access' WHEN problem THEN 'unavailable'
     WHEN NOT (coalesce(active,false) OR pending) THEN 'disconnected' WHEN last_ok IS NULL THEN 'no_success' END)
$$;

-- One probe per connection and website instead of the whole call history.
CREATE INDEX grant_call_success ON app.grant_call(grant_id,workspace_id,at DESC)
 WHERE outcome='ok' AND workspace_id IS NOT NULL;

CREATE FUNCTION app.service_overview(team uuid,search text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR NOT EXISTS(SELECT FROM app.identity()) THEN RAISE insufficient_privilege; END IF;
 RETURN (WITH visible AS MATERIALIZED (
   SELECT w.id,w.domain,w.display_name,w.customer_id,nullif(c.name,'') AS customer
   FROM app.sites(NULL) s JOIN app.workspace w ON w.id=s.site AND w.organization_id=s.org
   LEFT JOIN app.customer c ON c.id=s.customer AND c.organization_id=s.org
   WHERE s.org=team AND app.acts_in(s.site,'sites','read')
     AND app.closure_state(s.site) IS NULL
     AND strpos(lower(concat_ws(' ',w.domain,w.display_name,c.name)),lower(search))>0
 ), programs AS (
   SELECT v.id,count(DISTINCT g.id) AS amount,max(x.at) AS last_ok
   FROM visible v JOIN app.grant_site l ON l.workspace_id=v.id AND l.customer_id=v.customer_id
   JOIN app.access_grant g ON g.id=l.grant_id AND g.organization_id=team
   CROSS JOIN LATERAL (SELECT max(c.at) AS at FROM app.grant_call c
     WHERE c.grant_id=g.id AND c.workspace_id=v.id AND c.outcome='ok') x
   WHERE app.live_grant(g) AND app.grant_owner(g) AND app.account_open(g.user_id)
     AND app.person_closure(g.user_id) IS NULL GROUP BY v.id
 ), repositories AS (
   SELECT r.workspace_id AS id,i.state,max(f.fetched_at) AS last_ok
   FROM visible v JOIN app.repository_connection r ON r.workspace_id=v.id AND r.organization_id=team AND r.enabled
   JOIN app.repository_installation i ON i.installation_id=r.installation_id AND i.organization_id=team
   LEFT JOIN jobs.task_wake t ON t.workspace_id=v.id AND t.organization_id=team
   LEFT JOIN jobs.repository_read f ON f.wake_id=t.id AND f.repository_id=r.repository_id AND f.revision=r.revision
   GROUP BY r.workspace_id,i.state
 ), pings AS (
   SELECT b.workspace_id,max(b.sent_at) FILTER(WHERE b.state='accepted') AS last_ok,
     (array_agg(b.state ORDER BY b.sent_at DESC,b.id))[1] AS latest
   FROM visible v JOIN data.index_ping_batch b ON b.workspace_id=v.id GROUP BY b.workspace_id
 ), sources AS (
   SELECT x.workspace_id,x.feature,x.provider,
     -- The own script is only installed once a first visit arrived.
     app.service_health(x.epoch=i.epoch,x.epoch<>i.epoch OR x.failure IS NOT NULL,
       CASE WHEN x.provider='tracking' THEN x.received_at ELSE greatest(x.fetched_at,x.received_at) END,
       x.provider='tracking' AND x.received_at IS NULL,x.epoch<>i.epoch OR x.failure='access') AS health
   FROM visible v JOIN data.measurement_source x ON x.workspace_id=v.id AND x.organization_id=team
     AND x.customer_id=v.customer_id CROSS JOIN app.installation i
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('workspaceId',v.id,'name',v.display_name,'domain',v.domain,'customer',v.customer,
   'programCount',coalesce(g.amount,0),'provider',a.provider,'services',jsonb_build_object(
     'gsc',CASE WHEN 'googleSearch'=ANY(m.off) THEN m.rests ELSE coalesce(s.health,app.service_health(false,false,NULL)) END,
     'analytics',CASE WHEN 'monitoring'=ANY(m.off) THEN m.rests ELSE coalesce(a.health,app.service_health(false,false,NULL)) END,
     'bing',CASE WHEN 'googleSearch'=ANY(m.off) THEN m.rests ELSE app.service_health(b.account IS NOT NULL,b.workspace_id IS NOT NULL AND
       (b.account IS NULL OR b.failure IS NOT NULL),b.fetched_at,false,b.account IS NULL OR b.failure='access') END,
     'github',app.service_health(r.state='ready',r.state<>'ready',r.last_ok,false,true),
     'indexNow',app.service_health(p.host IS NOT NULL,p.reason IS NOT NULL OR h.latest='failed',
       h.last_ok,p.workspace_id IS NOT NULL AND p.host IS NULL),
     'programs',app.service_health(g.amount>0,false,g.last_ok)))
   ORDER BY v.domain,v.id),'[]'::jsonb)
 FROM visible v CROSS JOIN (SELECT i.disabled_modules||o.disabled_modules AS off,
     '{"state":"off","connected":false,"lastSuccessAt":null,"reason":null}'::jsonb AS rests
   FROM app.installation i JOIN app.organization o ON o.id=team) m
 LEFT JOIN sources s ON s.workspace_id=v.id AND s.feature='googleSearch'
 LEFT JOIN sources a ON a.workspace_id=v.id AND a.feature='monitoring'
 LEFT JOIN data.bing_site b ON b.workspace_id=v.id
 LEFT JOIN repositories r ON r.id=v.id
 LEFT JOIN data.index_ping p ON p.workspace_id=v.id
 LEFT JOIN pings h ON h.workspace_id=v.id
 LEFT JOIN programs g ON g.id=v.id);
END $$;
REVOKE ALL ON FUNCTION app.service_health(boolean,boolean,bigint,boolean,boolean),app.service_overview(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.service_overview(uuid,text) TO cf_app;

CREATE FUNCTION app.address_timing(s app.workspace) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.slug_window(s.slug_changed_at,s.slug_corrected)||jsonb_build_object(
     'lastChangeAt',CASE WHEN s.slug_corrected THEN greatest(s.slug_changed_at,
       (SELECT max(h.retired_at) FROM app.slug_history h WHERE h.kind='workspace' AND h.workspace_id=s.id
          AND h.organization_id=s.organization_id)) ELSE s.slug_changed_at END)
$$;
REVOKE ALL ON FUNCTION app.address_timing(app.workspace) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.site_card(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'modules',ARRAY(SELECT f FROM unnest(app.features()) f WHERE NOT f=ANY(i.disabled_modules||o.disabled_modules)),
   'sources',ARRAY(SELECT DISTINCT m.provider FROM data.measurement_source m WHERE m.workspace_id=w AND m.sealed IS NOT NULL ORDER BY 1),
   'project',(SELECT r.owner||'/'||r.repo FROM app.repository_connection r WHERE r.workspace_id=w AND r.enabled),
   'addressTiming',app.address_timing(s),'hidden',s.overview_hidden)
 FROM app.workspace s JOIN app.organization o ON o.id=s.organization_id CROSS JOIN app.installation i
 WHERE s.id=w AND session_user='cf_app' AND app.permits(w,false) $$;

CREATE OR REPLACE FUNCTION app.preferences(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('workspaceId',s.id,'name',s.display_name,'market',s.market,
   'language',s.language,'pageLimit',s.page_limit,'crawl',s.crawl,'revision',s.preferences_revision,'offline',s.offline,
   'addressTiming',app.address_timing(s),
   'owner',person AND m.role='owner','operator',person AND coalesce(i.operator_id=p.actor,false),
   'canManage',person AND (m.role IN ('owner','admin') OR m.level='manage'),
   'canBuy',m.role IN ('owner','admin') OR m.level IN ('manage','edit'))
 FROM app.workspace s JOIN app.identity() p ON p.granted_site IS NULL OR p.binding='grant:'||app.buying_connection()::text
 CROSS JOIN LATERAL (SELECT p.granted_site IS NULL AS person) c
 JOIN app.membership m ON m.user_id=p.actor AND m.organization_id=s.organization_id
 CROSS JOIN app.installation i
 WHERE s.id=w AND session_user='cf_app' AND app.permits(w,false) AND m.active $$;

-- The handover below replaces the codes a receiving owner used to issue. They lived for one day.
DELETE FROM app.site_transfer;
DROP FUNCTION app.site_transfer_change(uuid,text,integer,jsonb,text);
DROP FUNCTION app.site_transfers(uuid,text);

-- Like closure, this short-lived state is private to the SQL commands.
CREATE TABLE app.site_handover(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 epoch uuid NOT NULL,
 workspace_id uuid NOT NULL UNIQUE REFERENCES app.workspace(id) ON DELETE CASCADE,
 source uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 sender text NOT NULL,
 source_stamp text NOT NULL,
 scope jsonb NOT NULL,
 expires_at bigint NOT NULL,
 token_hash text UNIQUE CHECK(token_hash ~ '^[0-9a-f]{64}$'),
 target uuid REFERENCES app.organization(id) ON DELETE CASCADE CHECK(target<>source),
 recipient text,
 target_stamp text,
 -- Without a chosen client the website gets one of its own at the destination.
 customer_id uuid,
 receiver jsonb,
 CHECK(num_nonnulls(target,recipient,target_stamp,receiver)=CASE WHEN token_hash IS NULL THEN 4 ELSE 0 END),
 CHECK(customer_id IS NULL OR target IS NOT NULL)
);
ALTER TABLE app.site_handover ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.site_handover FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.site_handover TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON app.site_handover FROM PUBLIC,cf_app,cf_worker;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person)
 SELECT max(position)+1,'app.site_handover','erase','workspace_id=$1','$1 IN (source,target)',
   '$1 IN (sender,recipient)' FROM app.erasure_rule;

-- A received audit has no job here. Its receipt replaces the proof of publication.
ALTER TABLE data.audit ALTER COLUMN operation_id DROP NOT NULL,
 ADD CONSTRAINT audit_without_job CHECK(operation_id IS NOT NULL OR source='export');
CREATE OR REPLACE FUNCTION data.check_published() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.operation_id IS NULL AND EXISTS(SELECT FROM data.transferred_audit t
   WHERE t.workspace_id=NEW.workspace_id AND t.audit_id=NEW.id) THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT FROM jobs.operation j WHERE j.id=NEW.operation_id AND j.result_id=NEW.id
   AND j.workspace_id=NEW.workspace_id AND j.status='completed')
 THEN RAISE EXCEPTION 'Unpublished audit' USING ERRCODE='CF403'; END IF;
 RETURN NULL;
END $$;
DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  -- data.accessible_audit already proved the receipt.
  ('data.create_package(uuid,uuid,uuid,text)',
   'FROM data.audit r JOIN jobs.operation j ON j.id=r.operation_id AND j.status=''completed''
  WHERE r.workspace_id=w AND r.id=a;',
   'FROM data.audit r LEFT JOIN jobs.operation j ON j.id=r.operation_id
  WHERE r.workspace_id=w AND r.id=a AND (r.operation_id IS NULL OR j.status=''completed'');'),
  ('data.capture_selection(uuid,uuid)','data.audit r JOIN jobs.operation','data.audit r LEFT JOIN jobs.operation'),
  -- A switched off module lets report schedules rest like the paid ones instead of ending them.
  ('jobs.due_automation_schedules(bigint,integer)','AND (NOT jobs.automation_paid(tool_kind) OR',
   'AND (NOT (jobs.automation_paid(tool_kind) OR tool_kind=''reports'') OR'),
  ('jobs.claim_automation_slot(uuid,bigint,jsonb)','IF jobs.automation_paid(s.tool_kind) AND NOT jobs.schedule_module_enabled(',
   'IF (jobs.automation_paid(s.tool_kind) OR s.tool_kind=''reports'') AND NOT jobs.schedule_module_enabled('),
  ('app.due_report_editions()','WHERE s.state=''active'' AND s.next_at<=at_ms',
   'WHERE s.state=''active'' AND s.next_at<=at_ms AND jobs.schedule_module_enabled(s.organization_id,''reports'')')
  ) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;

-- The fingerprint covers what moves, so a daily ranking check does not end the code.
CREATE FUNCTION app.handover_scope(s app.workspace,subject text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH eligible AS MATERIALIZED (
   SELECT k.id,sha256(convert_to(jsonb_build_array(k.id,k.phrase,k.topic,k.source,k.market,k.language,k.device,
     k.location,k.engine,k.lists,k.tracked)::text,'UTF8')) AS digest
   FROM data.keyword k JOIN app.organization o ON o.id=s.organization_id CROSS JOIN app.installation i
   WHERE k.workspace_id=s.id AND k.removal IS NULL AND 'keywords'=ANY(app.features())
     AND NOT 'keywords'=ANY(i.disabled_modules||o.disabled_modules)
 ), terms AS (
   SELECT count(*) AS n,sha256(string_agg(digest,''::bytea ORDER BY id)) AS digest FROM eligible
 ), readings AS (
   SELECT count(*) FILTER(WHERE r.kind='serp') AS rankings,count(*) FILTER(WHERE r.kind='metrics') AS metrics,
     sha256(string_agg(sha256(convert_to(jsonb_build_array(r.keyword_id,r.kind,r.observed_at,r.source,r.value,
       r.position,r.absolute,r.landing,r.depth)::text,'UTF8')),''::bytea ORDER BY r.keyword_id,r.kind,r.observed_at)) AS digest
   FROM data.keyword_reading r JOIN eligible k ON k.id=r.keyword_id
   WHERE r.workspace_id=s.id AND r.source IN ('file','manual')
 ), audits AS (
   -- Uploaded pages move under the rules of received audits. Every other run stays with its job.
   SELECT f.whole,CASE WHEN f.whole THEN app.transfer_audit_inventory(s) ELSE '{"audits":0,"pages":0}'::jsonb END AS v
   FROM (SELECT app.transfer_audits_ready(s,subject) IS TRUE
     AND NOT EXISTS(SELECT FROM data.audit a WHERE a.workspace_id=s.id AND a.interrupted) AS whole) f
 )
 SELECT jsonb_build_object('workspaceId',s.id,'domain',s.domain,'name',s.display_name,'sourceName',o.name,
   'inventory',jsonb_build_object('keywords',t.n,'rankings',r.rankings,'metrics',r.metrics,
     'audits',a.v->'audits','pages',a.v->'pages','market',s.market,'language',s.language,'pageLimit',s.page_limit,
     'fingerprint',encode(sha256(convert_to(jsonb_build_array(s.id,s.organization_id,s.domain,s.display_name,s.market,
       s.language,s.page_limit,encode(t.digest,'hex'),encode(r.digest,'hex'),a.v)::text,'UTF8')),'hex')),
   'ends',jsonb_build_array('connections','programs','budgets','schedules'),
   'stays',jsonb_build_array('documents','tasks','purchased')||CASE WHEN a.whole THEN '[]'::jsonb ELSE '["audits"]'::jsonb END)
 FROM app.organization o CROSS JOIN terms t CROSS JOIN readings r CROSS JOIN audits a WHERE o.id=s.organization_id
$$;

-- What the current owner confirms. The chosen client is nobody else's business.
CREATE FUNCTION app.handover_receiver(h app.site_handover) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('name',u.name,'organizationId',o.id,'organization',o.name)
 FROM app.organization o JOIN app.membership m ON m.organization_id=o.id JOIN auth."user" u ON u.id=m.user_id
 WHERE o.id=h.target AND u.id=h.recipient AND m.active AND m.role='owner'
   AND app.org_stamp(m)=h.target_stamp AND app.account_open(u.id) AND app.person_closure(u.id) IS NULL
   AND app.organization_closure(o.id) IS NULL
   AND (h.customer_id IS NULL OR EXISTS(SELECT FROM app.customer c WHERE c.id=h.customer_id AND c.organization_id=o.id
     AND NOT EXISTS(SELECT FROM app.closure x WHERE x.kind='customer' AND x.target=c.id::text)))
$$;

-- No previews, completed purchases, unpriced crawls or historical counters.
CREATE FUNCTION app.handover_blocks(s app.workspace,destination uuid) RETURNS text[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT array_remove(ARRAY[
   CASE WHEN EXISTS(SELECT FROM jobs.operation WHERE workspace_id=s.id AND (price>0 OR compute_maximum>0)
       AND status IN ('queued','running','acceptance_unknown','unresolved'))
     OR EXISTS(SELECT FROM jobs.keyword_order WHERE workspace_id=s.id AND accepted_at IS NOT NULL
       AND (settled_at IS NULL OR state='unresolved'))
     OR EXISTS(SELECT FROM jobs.market_order WHERE workspace_id=s.id AND accepted_at IS NOT NULL
       AND (settled_at IS NULL OR state='unresolved'))
     OR EXISTS(SELECT FROM jobs.local_volume_order WHERE workspace_id=s.id AND accepted_at IS NOT NULL
       AND (state IN ('queued','sending','unresolved') OR next_check_at IS NOT NULL))
     OR EXISTS(SELECT FROM jobs.area_run WHERE workspace_id=s.id AND state='running')
     OR EXISTS(SELECT FROM jobs.company_brief WHERE workspace_id=s.id AND settled_at IS NULL)
     OR EXISTS(SELECT FROM data.discovery_task WHERE workspace_id=s.id
       AND (held_cents>0 OR state IN ('queued','running','unresolved')))
     OR EXISTS(SELECT FROM jobs.agent_run WHERE workspace_id=s.id AND settled_at IS NULL AND maximum_cents>0)
     OR EXISTS(SELECT FROM jobs.visibility_batch WHERE workspace_id=s.id AND (state='running' OR rest_cents IS NOT NULL))
     OR EXISTS(SELECT FROM data.visibility_run WHERE workspace_id=s.id AND finished_at IS NULL)
     OR EXISTS(SELECT FROM data.visibility_exploration WHERE workspace_id=s.id AND finished_at IS NULL)
     OR EXISTS(SELECT FROM jobs.check_order WHERE workspace_id=s.id AND accepted_at IS NOT NULL AND settled_at IS NULL)
     OR EXISTS(SELECT FROM billing.hold h JOIN billing.budget b ON b.id=h.budget
       WHERE h.workspace_id=s.id AND b.unit='cents' AND h.amount>0 AND NOT h.settled)
     THEN 'jobs' END,
   -- A domain in the archive or the trash of the destination has its own way out: restore it.
   (SELECT CASE WHEN app.closure_state(x.id) IS NULL THEN 'domain' ELSE 'archived' END
     FROM app.workspace x WHERE x.organization_id=destination AND x.domain=s.domain),
   CASE WHEN (SELECT count(*) FROM app.workspace WHERE organization_id=destination AND app.closure_state(id) IS NULL)>=100
     THEN 'capacity' END
 ],NULL)
$$;

-- Results of uploaded pages under new IDs, without job, trace, device or performance data.
-- The receipts keep every rule of received audits.
CREATE FUNCTION app.copy_handover_audits(h app.site_handover,s app.workspace,fresh uuid,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE a data.audit; result uuid;
BEGIN
 INSERT INTO data.site_host(workspace_id,id,name) SELECT fresh,t.id,t.name FROM data.site_host t WHERE t.workspace_id=s.id
   AND EXISTS(SELECT FROM data.url_ref u WHERE u.workspace_id=s.id AND u.host=t.id);
 INSERT INTO data.url_ref(workspace_id,id,normalization,path,host)
   SELECT fresh,u.id,u.normalization,u.path,u.host FROM data.url_ref u WHERE u.workspace_id=s.id;
 FOR a IN SELECT * FROM data.audit x WHERE x.workspace_id=s.id AND x.source='export' ORDER BY x.number LOOP
   result:=gen_random_uuid();
   INSERT INTO data.audit(id,workspace_id,checked_at,domain,revision,page_limit,pages_checked,finding_count,
     coverage,source,next_action,warning_count,rule_version,normalization,stats)
   VALUES(result,fresh,a.checked_at,a.domain,a.revision,a.page_limit,a.pages_checked,a.finding_count,
     a.coverage,a.source,a.next_action,a.warning_count,a.rule_version,a.normalization,a.stats);
   INSERT INTO data.audit_page(workspace_id,audit_id,ordinal,url_id,status,facts,issues,incoming,outgoing,
     fetched_at,fetch_ms,fetch_hops,fetch_tries,rendered)
   SELECT fresh,result,p.ordinal,p.url_id,p.status,p.facts,p.issues,p.incoming,p.outgoing,
     p.fetched_at,p.fetch_ms,p.fetch_hops,p.fetch_tries,p.rendered
     FROM data.audit_page p WHERE p.workspace_id=s.id AND p.audit_id=a.id;
   INSERT INTO data.audit_edge(workspace_id,audit_id,src,dst,placement,amount,flags,anchor,requested,extra,empty_anchor)
   SELECT fresh,result,e.src,e.dst,e.placement,e.amount,e.flags,e.anchor,e.requested,e.extra,e.empty_anchor
     FROM data.audit_edge e WHERE e.workspace_id=s.id AND e.audit_id=a.id;
   INSERT INTO data.edge_template(workspace_id,audit_id,src,exemplar,placement)
   SELECT fresh,result,e.src,e.exemplar,e.placement FROM data.edge_template e WHERE e.workspace_id=s.id AND e.audit_id=a.id;
   INSERT INTO data.edge_omission(workspace_id,audit_id,src,placement,dst)
   SELECT fresh,result,e.src,e.placement,e.dst FROM data.edge_omission e WHERE e.workspace_id=s.id AND e.audit_id=a.id;
   INSERT INTO data.audit_link_run(workspace_id,audit_id,stored_at,overflow,sitemap,listing,links_removed_at,external)
   SELECT fresh,result,l.stored_at,l.overflow,l.sitemap,l.listing,l.links_removed_at,l.external
     FROM data.audit_link_run l WHERE l.workspace_id=s.id AND l.audit_id=a.id;
   INSERT INTO data.transferred_audit(workspace_id,audit_id,organization_id,customer_id,access_revision,accepted_at,fingerprint)
   SELECT fresh,result,w.organization_id,w.customer_id,w.access_revision,at_ms,h.scope->'inventory'->>'fingerprint'
     FROM app.workspace w WHERE w.id=fresh;
 END LOOP;
END $$;

-- Programs, keys and budgets of the former organization end for this website. It stays as an
-- exception, so restoring it from the archive opens it for nobody. Only an owner switches it on.
CREATE FUNCTION app.leave_programs(s app.workspace,team uuid,who text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant;
BEGIN
 FOR g IN SELECT p.* FROM app.access_grant p WHERE p.organization_id=team AND p.parent_id IS NULL AND NOT p.revoked
     AND (p.selection='allIncludingFuture' OR s.customer_id=ANY(p.included_customers) OR EXISTS(
       SELECT FROM app.access_grant x WHERE (x.id=p.id OR x.parent_id=p.id) AND (s.id=ANY(x.paused_sites)
         OR EXISTS(SELECT FROM app.grant_site t WHERE t.grant_id=x.id AND t.workspace_id=s.id))))
   ORDER BY p.id FOR UPDATE LOOP
   UPDATE app.access_grant SET excluded_sites=array_append(excluded_sites,s.id)
     WHERE id=g.id AND selection IS NOT NULL AND NOT s.id=ANY(excluded_sites);
   UPDATE app.access_grant SET paused_sites=array_remove(paused_sites,s.id)
     WHERE parent_id=g.id AND s.id=ANY(paused_sites);
   DELETE FROM app.grant_site WHERE workspace_id=s.id AND grant_id IN (SELECT app.connection_members(g.id));
   PERFORM app.connection_changed(g,'grant_changed',who,'{}');
 END LOOP;
 UPDATE app.grant_mandate SET sites=array_remove(sites,s.id)
   WHERE organization_id=team AND ended_at IS NULL AND s.id=ANY(sites);
END $$;

-- Start with a clean tenant boundary. Private rows and financial receipts keep their original keys.
CREATE FUNCTION app.finish_handover(h app.site_handover,s app.workspace,at_ms bigint) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE fresh uuid:=gen_random_uuid(); client uuid:=h.customer_id; stopped jsonb; login uuid;
BEGIN
 IF client IS NULL THEN
   client:=gen_random_uuid();
   INSERT INTO app.customer(id,organization_id) VALUES(client,h.target);
 END IF;
 -- The revision stays above every copied audit, a receipt needs an access revision.
 INSERT INTO app.workspace(id,organization_id,customer_id,domain,display_name,market,language,page_limit,offline,
   slug,revision,access_revision)
 VALUES(fresh,h.target,client,s.domain,s.display_name,s.market,s.language,s.page_limit,true,
   app.pick_workspace_slug(h.target,s.slug,fresh),s.revision,1);
 INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
 VALUES(gen_random_uuid(),'workspace',fresh::text,'jobs','parallel',1);
 INSERT INTO data.keyword(workspace_id,id,phrase,normalized,topic,source,market,language,device,location,engine,
   lists,tracked,version,created_at,updated_at,adopted_at)
 SELECT fresh,id,phrase,normalized,topic,source,market,language,device,location,engine,
   lists,tracked,version,created_at,updated_at,adopted_at FROM data.keyword
   WHERE workspace_id=s.id AND removal IS NULL AND (h.scope->'inventory'->>'keywords')::bigint>0;
 INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,position,absolute,landing,depth)
 SELECT fresh,keyword_id,kind,observed_at,source,value,position,absolute,landing,depth
 FROM data.keyword_reading r WHERE workspace_id=s.id AND source IN ('file','manual')
   AND EXISTS(SELECT FROM data.keyword k WHERE k.workspace_id=fresh AND k.id=r.keyword_id) ORDER BY observed_at;
 -- Their names came with the keywords. Smart lists and empty ones stay.
 INSERT INTO data.keyword_list(workspace_id,name,mode,created_at,updated_at,color,icon)
 SELECT fresh,l.name,l.mode,l.created_at,l.updated_at,l.color,l.icon FROM data.keyword_list l
   WHERE l.workspace_id=s.id AND l.mode='manual' AND l.removed_name IS NULL
     AND EXISTS(SELECT FROM data.keyword k WHERE k.workspace_id=fresh AND l.name=ANY(k.lists));
 IF (h.scope->'inventory'->>'audits')::bigint>0 THEN PERFORM app.copy_handover_audits(h,s,fresh,at_ms); END IF;
 IF (SELECT jsonb_build_array((SELECT count(*) FROM data.keyword WHERE workspace_id=fresh),
     count(*) FILTER(WHERE kind='serp'),count(*) FILTER(WHERE kind='metrics'),
     (SELECT count(*) FROM data.transferred_audit WHERE workspace_id=fresh)) FROM data.keyword_reading WHERE workspace_id=fresh)
    IS DISTINCT FROM (SELECT jsonb_build_array(i->'keywords',i->'rankings',i->'metrics',i->'audits')
      FROM (SELECT h.scope->'inventory') x(i)) THEN RAISE serialization_failure; END IF;

 -- First, because stopping a website for good forgets which programs reached it.
 PERFORM app.leave_programs(s,h.source,h.sender);
 stopped:=app.closure_stop(s.id,h.sender,true,at_ms);
 UPDATE app.repository_connection SET enabled=false,revision=revision+1
   WHERE workspace_id=s.id AND organization_id=h.source AND enabled;
 UPDATE app.https_approval SET revoked_at=at_ms,seen=NULL WHERE workspace_id=s.id AND revoked_at IS NULL;
 UPDATE app.public_https_approval SET revoked_at=at_ms,seen=NULL,lease=NULL,lease_until=NULL,request=NULL
   WHERE workspace_id=s.id AND revoked_at IS NULL;
 WITH removed AS (DELETE FROM data.measurement_source WHERE workspace_id=s.id AND organization_id=h.source
   RETURNING fingerprint)
 INSERT INTO app.erasure(digest,erased_at) SELECT fingerprint,at_ms FROM removed ON CONFLICT DO NOTHING;
 DELETE FROM data.bing_site WHERE workspace_id=s.id RETURNING account INTO login;
 PERFORM data.drop_bing_login(login);
 DELETE FROM data.index_ping WHERE workspace_id=s.id;
 DELETE FROM data.index_ping_batch WHERE workspace_id=s.id;
 -- Only money. The limit of parallel runs belongs to every website, also after restoring this one.
 UPDATE billing.budget SET maximum=0 WHERE kind='workspace' AND subject=s.id::text AND unit='cents';
 DELETE FROM app.agent_site_cap WHERE workspace_id=s.id AND organization_id=h.source;
 INSERT INTO app.closure(kind,target,organization_id,state,actor,epoch,at,paused)
 VALUES('site',s.id::text,h.source,'archived',h.sender,h.epoch,at_ms,stopped);
 DELETE FROM app.site_handover WHERE id=h.id AND source=h.source;
 PERFORM app.org_event(h.source,'transferSite',h.sender,s.id::text,s.domain,h.scope->>'sourceName',h.receiver->>'organization');
 PERFORM app.org_event(h.target,'receiveSite',h.recipient,fresh::text,s.domain,h.scope->>'sourceName',h.receiver->>'organization');
 RETURN fresh;
END $$;

CREATE FUNCTION app.site_handover_change(team uuid,expected text,version integer,cmd jsonb,token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 op text:=cmd->>'action'; current_epoch uuid:=app.config('epoch')::uuid; who text:=app.closure_actor();
 h app.site_handover; m app.membership; s app.workspace; w uuid; candidate uuid;
 missing CONSTANT jsonb:='{"error":"not_found"}'; stale CONSTANT jsonb:='{"error":"conflict"}';
 at_ms bigint; blocked text[]; details jsonb; invitation jsonb; target_team uuid;
BEGIN
 IF session_user<>'cf_app' OR who IS NULL OR app.org_info(team)->>'role' IS DISTINCT FROM 'owner'
   OR expected IS NULL OR app.org_info(team)->>'accessRevision' IS DISTINCT FROM expected
   OR op IS NULL OR op NOT IN ('list','check','create','inspect','claim','confirm','withdraw')
   OR cmd ?| ARRAY['code','email'] THEN RAISE insufficient_privilege; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF op='list' THEN
   RETURN jsonb_build_object('action',op,'items',coalesce((
     SELECT jsonb_agg(jsonb_build_object('id',x.id,'expiresAt',x.expires_at,'scope',x.scope,
       'direction',CASE WHEN x.source=team THEN 'outgoing' ELSE 'incoming' END,
       -- Only the person who created the code confirms it.
       'own',x.source<>team OR x.sender=who,
       'customerId',CASE WHEN x.source<>team THEN x.customer_id END,'recipient',x.receiver,'blockers',CASE WHEN x.source_stamp IS DISTINCT FROM app.org_stamp(a)
         OR x.receiver IS DISTINCT FROM app.handover_receiver(x) OR app.closure_state(q.id) IS NOT NULL
         OR x.scope IS DISTINCT FROM app.handover_scope(q,x.sender) THEN ARRAY['changed']
         ELSE app.handover_blocks(q,x.target) END) ORDER BY x.expires_at DESC)
     FROM app.site_handover x JOIN app.workspace q ON q.id=x.workspace_id AND q.organization_id=x.source
     JOIN app.membership a ON a.organization_id=x.source AND a.user_id=x.sender
     WHERE (x.source=team OR (x.target=team AND x.recipient=who))
       AND x.epoch=current_epoch AND x.expires_at>at_ms),'[]'::jsonb));
 END IF;
 IF op IN ('check','create') THEN
   w:=coalesce(cmd->>'workspaceId',cmd->'scope'->>'workspaceId')::uuid;
   IF NOT EXISTS(SELECT FROM app.sites(w) a WHERE a.org=team AND a.site=w AND a.writable)
     THEN RETURN missing; END IF;
 ELSE
   IF op IN ('inspect','claim') THEN
     SELECT * INTO h FROM app.site_handover x WHERE x.token_hash=token AND x.source<>team;
     target_team:=team;
   ELSE
     SELECT * INTO h FROM app.site_handover x WHERE x.id=(cmd->>'id')::uuid AND
       (x.source=team OR (op='withdraw' AND x.target=team AND x.recipient=who));
     target_team:=h.target;
   END IF;
   IF h.id IS NULL OR h.epoch<>current_epoch OR h.expires_at<=at_ms THEN RETURN missing; END IF;
   w:=h.workspace_id; candidate:=h.id;
 END IF;

 PERFORM pg_advisory_xact_lock(hashtextextended('site-transfer:'||w,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(o.id::text))
   FROM app.organization o WHERE o.id IN (team,h.source,target_team) ORDER BY o.id;
 PERFORM FROM billing.wallet WHERE organization_id IN (team,h.source,target_team) ORDER BY organization_id FOR UPDATE;
 PERFORM FROM app.organization WHERE id IN (team,h.source,target_team) ORDER BY id FOR UPDATE;
 IF candidate IS NOT NULL THEN
   SELECT * INTO h FROM app.site_handover x WHERE x.id=candidate AND x.workspace_id=w AND x.epoch=current_epoch
     AND (op NOT IN ('inspect','claim') OR (x.token_hash=token AND x.source<>team)) FOR UPDATE;
   IF NOT FOUND OR h.expires_at<=extract(epoch FROM clock_timestamp())*1000 THEN RETURN missing; END IF;
 END IF;
 m:=app.lock_org(team,expected,version);
 IF m.user_id IS NULL THEN RETURN stale; END IF;
 IF m.role<>'owner' OR m.user_id<>who THEN RAISE insufficient_privilege; END IF;
 IF op='withdraw' THEN
   DELETE FROM app.site_handover WHERE id=h.id AND (source=team OR (target=team AND recipient=who));
   IF NOT FOUND THEN RETURN missing; END IF;
   IF h.target IS NOT NULL THEN
     PERFORM app.org_event(team,'withdrawSite',who,w::text,h.scope->>'domain',h.scope->>'sourceName',h.receiver->>'organization');
     UPDATE app.organization SET revision=revision+1 WHERE id IN (h.source,h.target) AND id<>team;
   END IF;
   RETURN jsonb_build_object('action',op);
 END IF;

 SELECT * INTO s FROM app.workspace WHERE id=w AND organization_id=coalesce(h.source,team) FOR UPDATE;
 IF NOT FOUND OR app.closure_state(w) IS NOT NULL OR app.transfer_pending(w) THEN RETURN missing; END IF;
 IF candidate IS NULL THEN
   IF NOT EXISTS (SELECT FROM app.sites(w) a WHERE a.site=w AND a.org=team AND a.writable) THEN RETURN missing; END IF;
   details:=app.handover_scope(s,who);
   blocked:=app.handover_blocks(s,NULL);
   IF op='check' THEN
     RETURN jsonb_build_object('action',op,'scope',details,'blockers',blocked,
       'mailUnavailable',CASE WHEN NOT app.mail_ready() THEN 'mail_unavailable' END);
   END IF;
   IF cmd->'scope' IS DISTINCT FROM details OR token IS NULL THEN RETURN stale; END IF;
   IF cardinality(blocked)>0 THEN RETURN jsonb_build_object('action','blocked','blockers',blocked); END IF;
   at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   -- A new code ends the previous one. A handover that somebody accepted has to be declined first.
   DELETE FROM app.site_handover WHERE workspace_id=w
     AND (epoch<>current_epoch OR expires_at<=at_ms OR token_hash IS NOT NULL);
   INSERT INTO app.site_handover(workspace_id,source,sender,source_stamp,scope,epoch,token_hash,expires_at)
     VALUES(w,team,who,expected,details,current_epoch,token,at_ms+86400000)
     ON CONFLICT(workspace_id) DO NOTHING RETURNING * INTO h;
   IF NOT FOUND THEN RETURN stale; END IF;
   RETURN jsonb_build_object('action',op,'id',h.id,'expiresAt',h.expires_at);
 END IF;

 PERFORM FROM app.membership WHERE (organization_id=h.source AND user_id=h.sender)
   OR (organization_id=h.target AND user_id=h.recipient) ORDER BY organization_id FOR SHARE;
 IF NOT EXISTS(SELECT FROM app.membership a JOIN app.authority(h.sender,w) z ON z.org=a.organization_id
   WHERE a.organization_id=h.source AND a.user_id=h.sender AND a.active AND a.role='owner'
     AND z.site=w AND z.writable AND app.org_stamp(a)=h.source_stamp) THEN RETURN missing; END IF;
 IF h.scope IS DISTINCT FROM app.handover_scope(s,h.sender) THEN
   RETURN CASE WHEN op='confirm' THEN stale ELSE missing END;
 END IF;
 invitation:=jsonb_build_object('id',h.id,'expiresAt',h.expires_at,'scope',h.scope);
 -- What stands in the way at the destination, before anybody claims. Open jobs are for the claim.
 IF op='inspect' THEN RETURN invitation||jsonb_build_object('action',op,'blockers',array_remove(app.handover_blocks(s,team),'jobs')); END IF;
 IF op='claim' THEN
   IF cmd-'action'-'customerId' IS DISTINCT FROM invitation THEN RETURN missing; END IF;
   h.target:=team; h.recipient:=who; h.target_stamp:=expected; h.customer_id:=(cmd->>'customerId')::uuid;
 ELSIF h.source<>team OR h.sender<>who OR h.target IS NULL THEN RETURN missing;
 END IF;
 PERFORM FROM auth."user" WHERE id=h.recipient FOR SHARE;
 IF h.customer_id IS NOT NULL THEN
   PERFORM FROM app.customer WHERE id=h.customer_id AND organization_id=h.target FOR SHARE;
   IF NOT FOUND THEN RETURN missing; END IF;
 END IF;
 details:=app.handover_receiver(h);
 IF details IS NULL THEN RETURN missing; END IF;
 blocked:=app.handover_blocks(s,h.target);
 IF cardinality(blocked)>0 THEN RETURN jsonb_build_object('action','blocked','blockers',blocked); END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF h.expires_at<=at_ms THEN RETURN missing; END IF;
 IF op='claim' THEN
   UPDATE app.site_handover SET token_hash=NULL,target=team,recipient=who,target_stamp=expected,
     customer_id=h.customer_id,receiver=details WHERE id=h.id AND token_hash=token AND source<>team;
   IF NOT FOUND THEN RETURN missing; END IF;
   PERFORM app.org_event(h.source,'offerSite',h.sender,w::text,s.domain,h.scope->>'sourceName',details->>'organization');
   RETURN jsonb_build_object('action',op,'recipient',details,'mailed',app.mail_ready());
 END IF;
 IF cmd->'confirmed' IS DISTINCT FROM 'true'::jsonb OR cmd-'action'-'confirmed'-'recipient' IS DISTINCT FROM invitation
   OR cmd->'recipient' IS DISTINCT FROM details OR details IS DISTINCT FROM h.receiver
   OR h.target IS DISTINCT FROM target_team THEN RETURN stale; END IF;
 candidate:=app.finish_handover(h,s,at_ms);
 -- Only for the message to the new owner, the answer to the current one leaves it out.
 RETURN jsonb_build_object('action',op,'workspaceId',candidate,'notice',(
   SELECT jsonb_build_object('email',u.email,'locale',coalesce(p.locale,CASE WHEN s.language='de' THEN 'de' ELSE 'en' END),
     'team',o.slug,'site',q.slug)
   FROM auth."user" u JOIN app.organization o ON o.id=h.target JOIN app.workspace q ON q.id=candidate
   LEFT JOIN app.appearance p ON p.user_id=u.id WHERE u.id=h.recipient));
END $$;

-- A budget counts for the websites the owner saw. One that joined meanwhile needs another look.
CREATE OR REPLACE FUNCTION app.write_mandate(g app.access_grant,who text,ask jsonb,sentence text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); days integer:=(ask->>'days')::integer;
BEGIN
 IF (days BETWEEN 1 AND 365 AND (ask->>'perPurchaseCents')::integer>=1 AND (ask->>'perPurchaseCents')::integer<=(ask->>'perPeriodCents')::integer
   AND (ask->>'perPeriodCents')::integer<=(ask->>'totalCents')::integer AND ask->'confirmed'='true'::jsonb
   AND jsonb_typeof(ask->'sites')='array') IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.grant_mandate SET ended_at=at_ms WHERE grant_id=g.id AND ended_at IS NULL;
 INSERT INTO app.grant_mandate(grant_id,organization_id,sites,groups,payer,supply,per_purchase_cents,per_period_cents,total_cents,
   starts_at,ends_at,terms,wording,confirmed_by)
 VALUES(g.id,g.organization_id,ARRAY(SELECT v::uuid FROM jsonb_array_elements_text(ask->'sites') v ORDER BY v::uuid),
   ARRAY(SELECT v FROM jsonb_array_elements_text(ask->'groups') v ORDER BY v),ask->>'payer',app.supply_source('data'),
   (ask->>'perPurchaseCents')::integer,(ask->>'perPeriodCents')::integer,(ask->>'totalCents')::integer,
   at_ms,at_ms+days*86400000::bigint,ask-'sites',sentence,who);
END $$;
CREATE OR REPLACE FUNCTION app.confirm_mandate(team uuid,key_id uuid,ask jsonb,sentence text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.connection_owner(team,true); g app.access_grant:=app.lock_connection(team,key_id);
BEGIN
 IF g.id IS NULL THEN RETURN 'not_found'; END IF;
 -- The owner agreed to another payer or other websites than the ones of now.
 IF ask->>'payer' IS DISTINCT FROM app.current_payer()
   OR ARRAY(SELECT v::uuid FROM jsonb_array_elements_text(ask->'sites') v ORDER BY v::uuid)
     IS DISTINCT FROM ARRAY(SELECT r.site FROM app.connection_reach(g,NULL) r ORDER BY r.site) THEN RETURN 'conflict'; END IF;
 PERFORM app.write_mandate(g,who,ask,sentence);
 PERFORM app.mandate_changed(g,'grant_budget_confirmed',who);
 RETURN 'ok';
END $$;

REVOKE ALL ON FUNCTION app.leave_programs(app.workspace,uuid,text),app.handover_scope(app.workspace,text),app.handover_receiver(app.site_handover),
 app.handover_blocks(app.workspace,uuid),app.finish_handover(app.site_handover,app.workspace,bigint),
 app.copy_handover_audits(app.site_handover,app.workspace,uuid,bigint),
 app.site_handover_change(uuid,text,integer,jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.site_handover_change(uuid,text,integer,jsonb,text) TO cf_app;
