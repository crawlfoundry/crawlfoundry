-- Bought data only leaves on a way that the stored supplier agreement names.
-- Until now most readers assumed the app. The way now follows from the sign-in
-- (app.channel), so a program needs the use api or mcp in its own right, also
-- on an installation that buys with its own supplier account.
CREATE FUNCTION app.market_recipient(w uuid,channel text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id FROM app.identity() a JOIN app.access_grant g ON a.binding='grant:'||g.id::text
 JOIN app.workspace s ON s.id=w AND s.organization_id=a.granted_org
 WHERE g.kind=channel AND ((a.granted_site=w AND EXISTS(SELECT FROM app.market_reader r WHERE r.grant_id=g.id))
   OR (a.granted_site=app.grant_marker() AND app.grant_opens(w,NULL))) $$;
-- Orders of the active supplier profile whose values this program may read. Empty for a person.
CREATE FUNCTION jobs.shared_keyword_orders(w uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT j.id FROM jobs.keyword_order j WHERE app.channel() IN ('api','mcp') AND j.workspace_id=w
   AND j.accepted_at IS NOT NULL AND jobs.keyword_source_readable(w,j.id) AND billing.keyword_permitted(w,j.id,app.channel()) $$;
-- The same for the search volume of a town.
CREATE FUNCTION jobs.shared_volume_orders() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT o.id FROM jobs.local_volume_order o CROSS JOIN LATERAL (SELECT app.market_recipient(o.workspace_id,app.channel()) AS id) t
 WHERE app.channel() IN ('api','mcp') AND o.workspace_id=app.module_site('keywords',false) AND o.accepted_at IS NOT NULL
   AND ((o.plan->>'simulated')::boolean OR billing.supplier_permitted(o.organization_id,o.workspace_id,o.epoch,o.scope_key,
     'localKeywordMetrics',app.channel(),t.id)) $$;
DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('billing.keyword_channel_permitted(uuid,uuid,text,uuid)','SELECT g.id INTO target FROM app.identity() a JOIN app.access_grant g ON a.binding=''grant:''||g.id::text
    JOIN app.market_reader r ON r.grant_id=g.id
   WHERE a.granted_site=w AND a.granted_org=j.organization_id AND g.kind=channel;
   IF NOT FOUND OR','target:=app.market_recipient(w,channel);
   IF target IS NULL OR'),
  ('billing.market_permitted(uuid,uuid,text,uuid)','SELECT g.id INTO target FROM app.identity() a JOIN app.access_grant g ON a.binding=''grant:''||g.id::text
    JOIN app.market_reader r ON r.grant_id=g.id
   WHERE a.granted_site=w AND a.granted_org=team AND g.kind=channel;
   IF NOT FOUND OR','target:=app.market_recipient(w,channel);
   IF target IS NULL OR'),
  ('billing.visibility_permitted(uuid,uuid,text,uuid)','IF NOT EXISTS(SELECT FROM app.identity() a','IF NOT app.grant_opens(w,''visibility'') AND NOT EXISTS(SELECT FROM app.identity() a'),
  ('jobs.keyword_readable(uuid,uuid)','billing.keyword_permitted(w,oid,''app'')','billing.keyword_permitted(w,oid,app.channel())'),
  ('data.market_local(uuid,uuid)','billing.market_permitted(w,doc,''app'')','billing.market_permitted(w,doc,app.channel())'),
  -- What other websites of the customer bought stays in the app for now.
  ('data.market_source(uuid,data.domain_observation)','o.source=''library'' OR CASE WHEN o.workspace_id=w
   THEN billing.market_permitted(w,o.document_id,''app'')
   ELSE','(o.source=''library'' AND app.channel()=''app'') OR CASE WHEN o.workspace_id=w
   THEN billing.market_permitted(w,o.document_id,app.channel())
   ELSE app.channel()=''app'' AND'),
  ('data.keyword_source_metrics(uuid,uuid[],boolean)','AND (app.config(''keyword_channel'')<>''cloud''
     OR billing.keyword_permitted(w,j.id,''app''))','AND (CASE WHEN app.channel()=''app'' THEN app.config(''keyword_channel'')<>''cloud''
     OR billing.keyword_permitted(w,j.id,''app'') ELSE j.id=ANY(ARRAY(SELECT jobs.shared_keyword_orders(w))) END)'),
  ('jobs.keyword_source_measurements(uuid,uuid[],text,text,text,integer)','AND (app.config(''keyword_channel'')<>''cloud''
     OR billing.keyword_permitted(w,j.id,''app''))','AND (CASE WHEN app.channel()=''app'' THEN app.config(''keyword_channel'')<>''cloud''
     OR billing.keyword_permitted(w,j.id,''app'') ELSE j.id=ANY(ARRAY(SELECT jobs.shared_keyword_orders(w))) END)'),
  ('billing.ranking_profile_allowed(uuid)','IF app.config(''keyword_channel'')=''connect'' THEN','IF app.channel()<>''app'' THEN
   RETURN EXISTS(SELECT FROM jobs.keyword_order j WHERE j.id IN (SELECT jobs.shared_keyword_orders(w))
     AND j.plan#>>''{quote,kind}'' IN (''serp'',''tracking''));
 END IF;
 IF app.config(''keyword_channel'')=''connect'' THEN')
  ) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;

-- Which figures of the keywords exist but stay in the app: metrics, serp, local.
CREATE FUNCTION jobs.withheld_keyword_data(w uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(SELECT DISTINCT x.kind FROM (
   SELECT CASE WHEN j.plan#>>'{quote,kind}'='metrics' THEN 'metrics' ELSE 'serp' END AS kind FROM jobs.keyword_order j
     WHERE j.workspace_id=w AND j.accepted_at IS NOT NULL AND jobs.keyword_source_readable(w,j.id)
       AND j.id<>ALL(ARRAY(SELECT jobs.shared_keyword_orders(w)))
   UNION ALL SELECT 'local' FROM jobs.local_volume_order o
     WHERE o.workspace_id=w AND o.delivered>0 AND o.id<>ALL(ARRAY(SELECT jobs.shared_volume_orders()))) x
  WHERE app.channel() IN ('api','mcp') AND w=app.module_site('keywords',false) ORDER BY 1) $$;

-- Stored documents and suggestions that no agreement was ever checked for. Each
-- package replaces its part once its values carry their own check.
CREATE FUNCTION data.document_shared(w uuid,doc uuid,label text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.channel()='app' OR label IN ('profile','note') THEN true
   WHEN label IN ('domainSnapshot','domainReport','marketLinks','linkReport','targetReport','targetLinkReport') THEN data.market_local(w,doc)
   ELSE false END $$;
CREATE POLICY shared_document ON data.document AS RESTRICTIVE FOR SELECT TO cf_app USING (data.document_shared(workspace_id,id,kind));
CREATE POLICY shared_volume ON data.local_volume AS RESTRICTIVE FOR SELECT TO cf_app
 USING ((SELECT app.channel())='app' OR order_id=ANY(ARRAY(SELECT jobs.shared_volume_orders())));
DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['discovery_candidate','discovery_fanout','discovery_metric','discovery_run','discovery_task','discovery_topic',
   'visibility_answer','visibility_citation','visibility_mention','visibility_recount'] LOOP
   EXECUTE format('CREATE POLICY shared_only_in_app ON data.%I AS RESTRICTIVE FOR SELECT TO cf_app USING (%s)',name,
     CASE WHEN name LIKE 'visibility%' THEN '(SELECT app.channel())=''app'' OR (SELECT app.current_connection()) IS NULL'
       ELSE '(SELECT app.channel())=''app''' END);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION app.market_recipient(uuid,text),jobs.shared_keyword_orders(uuid),jobs.shared_volume_orders(),
 jobs.withheld_keyword_data(uuid),data.document_shared(uuid,uuid,text) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.shared_volume_orders(),jobs.withheld_keyword_data(uuid),data.document_shared(uuid,uuid,text) TO cf_app;
