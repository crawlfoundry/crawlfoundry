-- Result pages of any phrase and their course over twelve months (docs/adr/0020-agent-access.md).
-- Both are bought like the data of a research, but belong to none: the same engine sends them,
-- settles them and gives back what was not used. What arrives stays with the website.

ALTER TABLE data.discovery_task ALTER COLUMN run_id DROP NOT NULL;
ALTER TABLE data.discovery_task ADD CONSTRAINT discovery_task_run
 CHECK ((run_id IS NULL)=(kind IN ('serps','serp_history')));
DO $$
DECLARE source text; list text:='ARRAY[''collect''::text, ';
BEGIN
 SELECT pg_get_constraintdef(c.oid) INTO STRICT source FROM pg_constraint c
  WHERE c.conrelid='data.discovery_task'::regclass AND c.conname='discovery_task_bound';
 IF cardinality(string_to_array(source,list))<>2 THEN RAISE EXCEPTION 'Unexpected definition of discovery_task_bound'; END IF;
 ALTER TABLE data.discovery_task DROP CONSTRAINT discovery_task_bound;
 EXECUTE 'ALTER TABLE data.discovery_task ADD CONSTRAINT discovery_task_bound '
  ||replace(source,list,list||'''serps''::text, ''serp_history''::text, ');
END $$;

-- The part of an agreement that covers a purchase. Result pages are sold like those of saved keywords.
CREATE FUNCTION data.discovery_product(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN kind IN ('serps','serp_history') THEN 'organic' ELSE 'keywordDiscovery' END
$$;

DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('data.discovery_funded(data.discovery_task)','t.kind IN (''metrics'',''related'',''competitor'')',
   't.kind IN (''metrics'',''related'',''competitor'',''serps'',''serp_history'')'),
  ('data.discovery_labs(uuid,uuid,integer,jsonb,jsonb,numeric,boolean)','''cloud'',''dataforseo'',''keywordDiscovery''',
   '''cloud'',''dataforseo'',data.discovery_product(t.kind)'),
  -- One phrase waits for no other one, so several leave at the same time.
  ('data.discovery_labs(uuid,uuid,integer,jsonb,jsonb,numeric,boolean)','(s.step=at_step OR s.state=''sent'')',
   '(s.step=at_step OR (s.state=''sent'' AND t.kind NOT IN (''serps'',''serp_history'')))'),
  ('data.discovery_labs(uuid,uuid,integer,jsonb,jsonb,numeric,boolean)','WHEN ''metrics'' THEN request->>''product''=''metrics''',
   'WHEN ''metrics'' THEN request->>''product''=''metrics'' WHEN ''serps'' THEN request->>''product''=''liveSerp''
     WHEN ''serp_history'' THEN request->>''product''=''historicalSerps'''),
  ('data.admit_discovery_budget(uuid,uuid,uuid,integer,integer)','''cloud'',''dataforseo'',''keywordDiscovery''',
   '''cloud'',''dataforseo'',data.discovery_product(t.kind)'),
  ('billing.discovery_needs(uuid,uuid)','''keywordDiscovery''::text','data.discovery_product(t.kind)'),
  -- They stand under runs without a research.
  ('jobs.work_entries(uuid)','''subject'',d.seeds->>0,','''subject'',coalesce(d.seeds->>0,t.plan#>>''{requests,0,phrase}''),'),
  ('jobs.work_entries(uuid)','JOIN data.discovery_run d ON d.workspace_id=s.id AND d.id=t.run_id',
   'LEFT JOIN data.discovery_run d ON d.workspace_id=s.id AND d.id=t.run_id WHERE d.id IS NOT NULL OR t.run_id IS NULL'))
  v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',r.routine,left(r.old_text,40); END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
 -- On an account of the installation the plan names its fingerprint. research_buying.sql may have said so already.
 source:=pg_get_functiondef('billing.discovery_needs(uuid,uuid)'::regprocedure);
 IF position('billing.discovery_account(t.plan)' IN source)=0 THEN
   IF cardinality(string_to_array(source,'coalesce(t.plan#>>''{binding,accountHash}'','''')'))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of billing.discovery_needs'; END IF;
   EXECUTE replace(source,'coalesce(t.plan#>>''{binding,accountHash}'','''')','coalesce(billing.discovery_account(t.plan),'''')');
 END IF;
END $$;

-- kind page: one result page. history: the first ten results of every month a purchase brought.
CREATE TABLE data.serp_lookup(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 -- The purchase in data.discovery_task. Its receipt outlives it, so there is no foreign key.
 order_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('page','history')),
 phrase text NOT NULL CHECK(length(phrase) BETWEEN 1 AND 180 AND phrase !~ '[[:cntrl:]]'),
 normalized text NOT NULL CHECK(length(normalized) BETWEEN 1 AND 512),
 market text NOT NULL CHECK(market ~ '^[A-Z]{2}$'),
 language text NOT NULL CHECK(language ~ '^[a-z]{2}$'),
 -- '' for a course, whose months carry no device.
 device text NOT NULL CHECK(CASE kind WHEN 'history' THEN device='' ELSE device IN ('mobile','desktop') END),
 -- '' is the whole country, as in data.keyword.
 location text NOT NULL DEFAULT '' CHECK(length(location)<=64),
 measured_at bigint NOT NULL CHECK(measured_at>0),
 -- Results asked for and results that arrived. A page can end earlier.
 asked smallint NOT NULL CHECK(asked BETWEEN 1 AND 100),
 depth smallint NOT NULL CHECK(depth BETWEEN 0 AND 100),
 position smallint CHECK(position BETWEEN 1 AND 100),
 url text CHECK(length(url) BETWEEN 1 AND 1100),
 types text[] NOT NULL DEFAULT '{}' CHECK(cardinality(types)<=64),
 -- Null: the search engine showed no result.
 value jsonb CHECK(value IS NULL OR (jsonb_typeof(value)='object' AND octet_length(value::text)<=524288)),
 created_at bigint NOT NULL,
 CONSTRAINT serp_lookup_measured UNIQUE(workspace_id,normalized,market,language,device,location,kind,measured_at)
);
CREATE INDEX serp_lookup_recent ON data.serp_lookup(workspace_id,kind,measured_at DESC,id);
ALTER TABLE data.serp_lookup ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.serp_lookup FORCE ROW LEVEL SECURITY;

-- Purchases of this website whose pages may not leave on this way. Empty for a person.
CREATE FUNCTION data.withheld_serps() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.channel()='app' THEN '{}' ELSE ARRAY(
   WITH bought AS MATERIALIZED (
     SELECT d.id,d.organization_id AS team,d.account_hash AS account,data.discovery_product(d.kind) AS product
     FROM (SELECT * FROM billing.discovery_live UNION ALL SELECT * FROM billing.discovery_archive) d
     WHERE d.workspace_id=s.id AND d.kind IN ('serps','serp_history')
   ), refused AS MATERIALIZED (
     SELECT k.* FROM (SELECT DISTINCT team,account,product FROM bought) k CROSS JOIN app.installation i
     WHERE k.account IS NULL OR billing.supplier_permitted(k.team,s.id,i.epoch,k.account,k.product,app.channel(),
       app.market_recipient(s.id,app.channel())) IS NOT TRUE)
   SELECT b.id FROM bought b JOIN refused r ON r.team=b.team AND r.account IS NOT DISTINCT FROM b.account AND r.product=b.product) END
 FROM (SELECT app.module_site('keywords',false) AS id) s
$$;
CREATE POLICY maintenance ON data.serp_lookup TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY lookup_read ON data.serp_lookup FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
CREATE POLICY not_deleted ON data.serp_lookup AS RESTRICTIVE FOR SELECT TO cf_app
 USING (NOT id::text=ANY((SELECT app.trashed(app.module_site('keywords',false),'research.serp'))::text[]));
CREATE POLICY shared_lookup ON data.serp_lookup AS RESTRICTIVE FOR SELECT TO cf_app
 USING (NOT order_id=ANY((SELECT data.withheld_serps())::uuid[]));
CREATE POLICY worker_lookup ON data.serp_lookup TO cf_worker
 USING (workspace_id=(SELECT data.discovery_lease_site())) WITH CHECK (workspace_id=(SELECT data.discovery_lease_site()));
GRANT SELECT ON data.serp_lookup TO cf_app;
GRANT SELECT,INSERT ON data.serp_lookup TO cf_worker;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'data.serp_lookup','erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,'' FROM app.erasure_rule;

CREATE FUNCTION data.trash_find_serp(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT l.phrase FROM data.serp_lookup l
 WHERE l.workspace_id=w AND l.id=data.trash_uuid(item) AND data.trash_manages(w,app.in_trash(w,'research.serp',item))
$$;
CREATE FUNCTION data.trash_erase_serp(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.serp_lookup WHERE workspace_id=w AND id=data.trash_uuid(item)
$$;
INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore)
VALUES('research.serp','site','keywords','data.trash_find_serp','data.trash_erase_serp',NULL,NULL);

-- research_buying.sql opens the same for the data of a research.
INSERT INTO app.grant_opening(area,need,feature) VALUES ('research','buy',''),('research','buy','keywords')
 ON CONFLICT DO NOTHING;
REVOKE ALL ON FUNCTION data.discovery_product(text),data.withheld_serps(),
 data.trash_find_serp(uuid,text),data.trash_erase_serp(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.withheld_serps() TO cf_app;
