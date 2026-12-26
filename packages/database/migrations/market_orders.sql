-- Four more kinds of market data that belong to no research (docs/adr/0020-agent-access.md): figures for
-- many domains and pages, monthly searches over years, listings on Google Maps and their reviews. The
-- engine of serp_lookups.sql sends them, settles them and gives back what was not used.

ALTER TABLE data.discovery_task DROP CONSTRAINT discovery_task_run;
ALTER TABLE data.discovery_task ADD CONSTRAINT discovery_task_run CHECK ((run_id IS NULL)=(kind IN
 ('serps','serp_history','target_check','search_trends','business_profiles','business_reviews')));
DO $$
DECLARE source text; kinds text:='ARRAY[''collect''::text, '; size text:='(octet_length((plan)::text) <= 262144)';
BEGIN
 SELECT pg_get_constraintdef(c.oid) INTO STRICT source FROM pg_constraint c
  WHERE c.conrelid='data.discovery_task'::regclass AND c.conname='discovery_task_bound';
 IF cardinality(string_to_array(source,kinds))<>2 OR cardinality(string_to_array(source,size))<>2 THEN
   RAISE EXCEPTION 'Unexpected definition of discovery_task_bound'; END IF;
 ALTER TABLE data.discovery_task DROP CONSTRAINT discovery_task_bound;
 -- A check names up to a thousand addresses once for every figure.
 EXECUTE 'ALTER TABLE data.discovery_task ADD CONSTRAINT discovery_task_bound '||replace(replace(source,
   kinds,kinds||'''target_check''::text, ''search_trends''::text, ''business_profiles''::text, ''business_reviews''::text, '),
   size,'(octet_length((plan)::text) <= CASE kind WHEN ''target_check''::text THEN 1048576 ELSE 262144 END)');
END $$;

-- The parts of an agreement a purchase needs. Without its plan: every part this kind can need.
CREATE OR REPLACE FUNCTION data.discovery_product(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN kind IN ('serps','serp_history') THEN 'organic'
  WHEN kind IN ('business_profiles','business_reviews') THEN 'businessProfiles' ELSE 'keywordDiscovery' END
$$;
CREATE FUNCTION data.discovery_products(kind text,plan jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN kind<>'target_check' THEN ARRAY[data.discovery_product(kind)]
  WHEN plan IS NULL THEN ARRAY['domainSnapshot','marketLinks']
  ELSE ARRAY(SELECT DISTINCT CASE r.value->>'product' WHEN 'bulkTraffic' THEN 'domainSnapshot' ELSE 'marketLinks' END
    FROM jsonb_array_elements(plan->'requests') r ORDER BY 1) END
$$;
-- Where a purchase stands under runs.
CREATE FUNCTION data.discovery_area(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN kind='target_check' THEN 'domains' WHEN kind IN ('business_profiles','business_reviews') THEN 'local' ELSE 'research' END
$$;
-- Null: every part may be bought through the account of the Cloud.
CREATE FUNCTION data.discovery_lock(t data.discovery_task,account text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE part text; refusal text;
BEGIN
 FOREACH part IN ARRAY data.discovery_products(t.kind,t.plan) LOOP
   refusal:=billing.purchase_lock('cloud','dataforseo',part,account);
   IF refusal IS NOT NULL THEN RETURN refusal; END IF;
 END LOOP;
 RETURN NULL;
END $$;
-- Figures of domains and links need the lists an operator allowed, as many rows as they allowed, and
-- figures of links the module for backlinks.
CREATE FUNCTION data.discovery_sells(t data.discovery_task) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT t.kind<>'target_check' OR (
  NOT EXISTS(SELECT FROM jsonb_array_elements(t.plan->'requests') r WHERE app.service_mode()<>'cloud'
    AND jsonb_array_length(r.value->'targets')>coalesce((SELECT (p.settings->>CASE r.value->>'product'
      WHEN 'bulkTraffic' THEN 'domainRows' ELSE 'linkRows' END)::int FROM app.provider_setting p WHERE p.kind='dataforseo'),0))
  AND (NOT 'marketLinks'=ANY(data.discovery_products(t.kind,t.plan)) OR EXISTS(SELECT FROM app.organization o CROSS JOIN app.installation i
    WHERE o.id=t.organization_id AND 'backlinks'=ANY(app.features()) AND NOT 'backlinks'=ANY(i.disabled_modules||o.disabled_modules))))
$$;

DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('data.discovery_funded(data.discovery_task)','t.kind IN (''metrics'',''related'',''competitor'',''serps'',''serp_history'')',
   '(t.kind IN (''metrics'',''related'',''competitor'') OR t.run_id IS NULL) AND data.discovery_sells(t)'),
  ('data.discovery_labs(uuid,uuid,integer,jsonb,jsonb,numeric,boolean)',
   'billing.purchase_lock(''cloud'',''dataforseo'',data.discovery_product(t.kind),','data.discovery_lock(t,'),
  ('data.discovery_labs(uuid,uuid,integer,jsonb,jsonb,numeric,boolean)','t.kind NOT IN (''serps'',''serp_history'')','t.run_id IS NOT NULL'),
  ('data.discovery_labs(uuid,uuid,integer,jsonb,jsonb,numeric,boolean)',
   'WHEN ''serp_history'' THEN request->>''product''=''historicalSerps''',
   'WHEN ''serp_history'' THEN request->>''product''=''historicalSerps''
     WHEN ''target_check'' THEN request->>''product'' IN (''bulkTraffic'',''bulkRanks'',''bulkReferrers'',''bulkLinks'',''bulkSpam'')
     WHEN ''search_trends'' THEN request->>''product''=''searchHistory''
     WHEN ''business_profiles'' THEN request->>''product''=''businessProfile''
     WHEN ''business_reviews'' THEN request->>''product''=''businessReviews'''),
  ('data.admit_discovery_budget(uuid,uuid,uuid,integer,integer)',
   'billing.purchase_lock(''cloud'',''dataforseo'',data.discovery_product(t.kind),','data.discovery_lock(t,'),
  ('data.admit_discovery_budget(uuid,uuid,uuid,integer,integer)','PERFORM app.lock_module(w,''keywords'');',
   'PERFORM app.lock_module(w,''keywords'');
 IF ''marketLinks''=ANY(data.discovery_products(t.kind,t.plan)) THEN PERFORM app.lock_module(w,''backlinks''); END IF;'),
  ('billing.discovery_needs(uuid,uuid)','data.discovery_product(t.kind),coalesce(billing.discovery_account(t.plan),''''),false
 FROM data.discovery_task t WHERE','p.name,coalesce(billing.discovery_account(t.plan),''''),false
 FROM data.discovery_task t CROSS JOIN LATERAL unnest(data.discovery_products(t.kind,t.plan)) p(name) WHERE'),
  ('jobs.work_entries(uuid)','jobs.run_shown(w,''research'')','jobs.run_shown(w,data.discovery_area(t.kind))'),
  ('jobs.work_entries(uuid)','t.plan#>>''{requests,0,phrase}''','t.plan#>>''{requests,0,phrase}'',t.plan->>''subject''')
 ) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',r.routine,left(r.old_text,40); END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;

-- Purchases of this website whose data may not leave on this way, each as 'order:part'. Empty for a person.
CREATE FUNCTION data.withheld_market() RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.channel()='app' THEN '{}' ELSE ARRAY(
   WITH bought AS MATERIALIZED (
     SELECT d.id,d.organization_id AS team,d.account_hash AS account,p.name AS product
     FROM (SELECT * FROM billing.discovery_live UNION ALL SELECT * FROM billing.discovery_archive) d
     CROSS JOIN LATERAL unnest(data.discovery_products(d.kind,NULL)) p(name)
     WHERE d.workspace_id=s.id AND d.kind IN ('target_check','search_trends','business_profiles','business_reviews')
   ), refused AS MATERIALIZED (
     SELECT k.* FROM (SELECT DISTINCT team,account,product FROM bought) k CROSS JOIN app.installation i
     WHERE k.account IS NULL OR billing.supplier_permitted(k.team,s.id,i.epoch,k.account,k.product,app.channel(),
       app.market_recipient(s.id,app.channel())) IS NOT TRUE)
   SELECT b.id::text||':'||b.product FROM bought b JOIN refused r ON r.team=b.team AND r.account IS NOT DISTINCT FROM b.account
     AND r.product=b.product) END
 FROM (SELECT app.module_site('keywords',false) AS id) s
$$;

INSERT INTO app.grant_opening(area,need,feature) VALUES
 ('domains','buy',''),('domains','buy','keywords'),('domains','buy','backlinks'),('domains','write','backlinks'),
 ('local','buy',''),('local','buy','keywords') ON CONFLICT DO NOTHING;
REVOKE ALL ON FUNCTION data.discovery_products(text,jsonb),data.discovery_area(text),data.discovery_lock(data.discovery_task,text),
 data.discovery_sells(data.discovery_task),data.withheld_market() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.withheld_market() TO cf_app;
