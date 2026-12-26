-- More keywords from the second supplier (docs/adr/0022-data-suppliers.md). A purchase belongs to a
-- research, but its task has no run_id: the plan names the run and SQL checks it against the website
-- and the organization. What it measured is stored under its own name beside the first supplier.

-- One answer of a supplier for one term of a market, like data.discovery_metric for the first one.
CREATE TABLE data.supplier_idea(
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 market text NOT NULL,
 language text NOT NULL,
 key text NOT NULL,
 supplier text NOT NULL,
 volume bigint,
 difficulty smallint,
 competition smallint,
 intent text,
 trend jsonb NOT NULL,
 measured_at bigint NOT NULL,
 task_id uuid REFERENCES data.discovery_task(id) ON DELETE SET NULL,
 account_hash text NOT NULL,
 CONSTRAINT supplier_idea_pk PRIMARY KEY(workspace_id,market,language,key,supplier),
 CONSTRAINT supplier_idea_bound CHECK (supplier='seranking' AND length(key) BETWEEN 1 AND 512
  AND (volume IS NULL OR volume BETWEEN 0 AND 10000000000) AND (difficulty IS NULL OR difficulty BETWEEN 0 AND 100)
  AND (competition IS NULL OR competition BETWEEN 0 AND 100)
  AND (intent IS NULL OR intent IN ('informational','navigational','commercial','transactional'))
  AND jsonb_typeof(trend)='array' AND octet_length(trend::text)<=8192 AND measured_at>0 AND account_hash~'^[0-9a-f]{64}$')
);
CREATE INDEX supplier_idea_task ON data.supplier_idea(task_id) WHERE task_id IS NOT NULL;
ALTER TABLE data.supplier_idea ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.supplier_idea FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.supplier_idea TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY supplier_idea_read ON data.supplier_idea FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false))
   AND ((SELECT app.channel())='app' OR billing.supplier_released(supplier,account_hash,'keywordDiscovery')));
CREATE POLICY worker_idea ON data.supplier_idea FOR SELECT TO cf_worker
 USING (workspace_id=(SELECT data.discovery_lease_site()));
GRANT SELECT ON data.supplier_idea TO cf_app,cf_worker;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'data.supplier_idea','erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,'' FROM app.erasure_rule;

-- supplier_related: a related keyword of the second supplier. Readers see it as related (data.discovery_item).
ALTER TABLE data.discovery_candidate DROP CONSTRAINT discovery_candidate_bound;
ALTER TABLE data.discovery_candidate ADD CONSTRAINT discovery_candidate_bound CHECK (
  length(key) BETWEEN 1 AND 512 AND length(phrase) BETWEEN 1 AND 180 AND phrase !~ '[[:cntrl:]]'
  AND words BETWEEN 1 AND 40 AND (question IS NULL OR length(question) BETWEEN 1 AND 20)
  AND cardinality(sources) BETWEEN 1 AND 13
  AND sources <@ ARRAY['seed','autocomplete','questions','search_console','saved','audit','serp_related','related','competitor','fanout','fanout_stated','supplier_related']::text[]
  AND jsonb_typeof(provenance)='array' AND octet_length(provenance::text)<=8192 AND created_at>0
);

-- The research a purchase belongs to, whichever supplier delivers it.
CREATE FUNCTION data.supplier_run(t data.discovery_task) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN t.kind='supplier_ideas' THEN (t.plan->>'run')::uuid ELSE t.run_id END $$;
CREATE INDEX discovery_task_idea_run ON data.discovery_task(workspace_id,(plan->>'run')) WHERE kind='supplier_ideas';
-- The run has to be one of the same website and organization that nobody deleted.
CREATE FUNCTION data.supplier_run_held(t data.discovery_task) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT t.kind<>'supplier_ideas' OR EXISTS(SELECT FROM data.discovery_run r WHERE r.id=data.supplier_run(t)
   AND r.workspace_id=t.workspace_id AND r.organization_id=t.organization_id AND NOT r.removed) $$;

-- Stores what the second supplier measured. False: the buyer or the research is gone, so nothing is published.
CREATE FUNCTION data.save_supplier_ideas(task uuid,held_lease uuid,rows_json jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task:=data.supplier_task(task,held_lease);
BEGIN
 IF t.id IS NULL OR t.kind<>'supplier_ideas' THEN RAISE insufficient_privilege; END IF;
 IF NOT data.supplier_run_held(t) OR NOT EXISTS(SELECT FROM app.authority(t.actor,t.workspace_id) a
   WHERE a.org=t.organization_id AND a.customer=t.customer_id AND a.writable) THEN RETURN false; END IF;
 -- Spellings share a key. The one people search most counts, volumes are never added up.
 INSERT INTO data.supplier_idea AS i(workspace_id,market,language,key,supplier,volume,difficulty,competition,intent,trend,measured_at,task_id,account_hash)
 SELECT DISTINCT ON (x.key) t.workspace_id,r.market,r.language,x.key,'seranking',x.volume,x.difficulty,x.competition,x.intent,
   coalesce(x.trend,'[]'),billing.now_ms(),t.id,t.plan#>>'{binding,accountHash}'
 FROM data.discovery_run r CROSS JOIN jsonb_to_recordset(rows_json) AS x(key text,volume bigint,difficulty smallint,competition smallint,intent text,trend jsonb)
 WHERE r.id=data.supplier_run(t) ORDER BY x.key,x.volume DESC NULLS LAST
 ON CONFLICT ON CONSTRAINT supplier_idea_pk DO UPDATE SET volume=excluded.volume,difficulty=excluded.difficulty,competition=excluded.competition,
   intent=excluded.intent,trend=excluded.trend,measured_at=excluded.measured_at,task_id=excluded.task_id,account_hash=excluded.account_hash
  -- One purchase asks for a term more than once. The larger figure of it stays.
  WHERE i.task_id IS DISTINCT FROM excluded.task_id OR coalesce(excluded.volume,-1)>=coalesce(i.volume,-1);
 UPDATE app.workspace SET revision=revision+1 WHERE id=t.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION data.save_supplier_ideas(uuid,uuid,jsonb) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION data.save_supplier_ideas(uuid,uuid,jsonb) TO cf_worker;

-- Who leads, for the database itself. app.leading_supplier answers people and checks their access first.
CREATE FUNCTION app.first_supplier(w uuid,data_kind text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.supplier_binding('seranking') IS NULL THEN 'dataforseo' ELSE coalesce(
   (SELECT d.supplier FROM app.data_source d WHERE d.workspace_id=w AND d.kind=data_kind),
   (SELECT d.supplier FROM app.data_source d WHERE d.workspace_id IS NULL AND d.kind=data_kind),
   CASE WHEN EXISTS(SELECT FROM app.provider_setting WHERE kind='dataforseo') THEN 'dataforseo' ELSE 'seranking' END) END $$;
CREATE OR REPLACE FUNCTION app.leading_supplier(w uuid,data_kind text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN w IS NOT NULL AND app.permits(w,false) IS NOT TRUE THEN NULL ELSE app.first_supplier(w,data_kind) END $$;

-- The worker reads the figures of a research with the same query. Without a person it learns nobody's choice.
GRANT EXECUTE ON FUNCTION app.leading_supplier(uuid,text) TO cf_worker;

-- The search volume stored with a ranking is the one the keyword table shows (withSecond in
-- supplied-metrics.ts): the second supplier counts where it leads or where no other source knows one.
CREATE FUNCTION data.second_volume(w uuid,kw uuid,OUT volume integer,OUT at bigint,OUT supplier text) RETURNS record
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT x.volume,x.at,x.supplier FROM (
  SELECT data.rank_volume_of(v.value) AS volume,v.observed_at AS at,v.supplier FROM data.keyword k
   JOIN data.keyword o ON o.workspace_id=k.workspace_id AND o.normalized=k.normalized AND o.market=k.market
     AND o.language=k.language AND o.engine=k.engine AND o.location=k.location
   JOIN data.supplier_metric v ON v.workspace_id=o.workspace_id AND v.keyword_id=o.id AND v.value IS NOT NULL
   WHERE k.workspace_id=w AND k.id=kw
  UNION ALL
  SELECT least(i.volume,2147483647)::integer,i.measured_at,i.supplier FROM data.keyword k
   JOIN data.supplier_idea i ON i.workspace_id=k.workspace_id AND i.market=k.market AND i.language=k.language
     AND i.key=data.rank_fold(k.normalized) AND i.volume IS NOT NULL
   WHERE k.workspace_id=w AND k.id=kw) x ORDER BY x.at DESC LIMIT 1 $$;
ALTER FUNCTION data.rank_known_volume(uuid,uuid,text) RENAME TO first_volume;
CREATE FUNCTION data.rank_known_volume(w uuid,kw uuid,prof text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN s.at IS NULL THEN f.volume WHEN f.volume IS NULL THEN s.volume
   WHEN app.first_supplier(w,'keywordMetrics')=s.supplier AND NOT EXISTS(SELECT FROM data.keyword_reading r WHERE r.workspace_id=w
     AND r.keyword_id=kw AND r.kind='metrics' AND r.source<>'provider' AND r.observed_at>s.at) THEN s.volume ELSE f.volume END
 FROM (SELECT data.first_volume(w,kw,prof) AS volume) f CROSS JOIN data.second_volume(w,kw) s $$;
-- A ranking measured before its volume was known gets it later. A stored one stays as it was.
CREATE FUNCTION data.rank_second_volume() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_TABLE_NAME='supplier_metric' THEN
  UPDATE data.rank_point p SET volume=v.volume FROM (SELECT k.workspace_id,k.id,(data.second_volume(k.workspace_id,k.id)).volume AS volume
    FROM data.keyword k WHERE (k.workspace_id,k.id) IN (SELECT o.workspace_id,t.id FROM new_rows n
      JOIN data.keyword o ON o.workspace_id=n.workspace_id AND o.id=n.keyword_id
      JOIN data.keyword t ON t.workspace_id=o.workspace_id AND t.normalized=o.normalized AND t.market=o.market AND t.language=o.language
        AND t.engine=o.engine AND t.location=o.location)) v
  WHERE p.workspace_id=v.workspace_id AND p.keyword_id=v.id AND p.volume IS NULL AND v.volume IS NOT NULL;
 ELSE
  UPDATE data.rank_point p SET volume=v.volume FROM (SELECT k.workspace_id,k.id,least(n.volume,2147483647)::integer AS volume
    FROM new_rows n JOIN data.keyword k ON k.workspace_id=n.workspace_id AND k.market=n.market AND k.language=n.language
      AND data.rank_fold(k.normalized)=n.key WHERE n.volume IS NOT NULL) v
  WHERE p.workspace_id=v.workspace_id AND p.keyword_id=v.id AND p.volume IS NULL;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER rank_second_insert AFTER INSERT ON data.supplier_metric REFERENCING NEW TABLE AS new_rows
 FOR EACH STATEMENT EXECUTE FUNCTION data.rank_second_volume();
CREATE TRIGGER rank_second_insert AFTER INSERT ON data.supplier_idea REFERENCING NEW TABLE AS new_rows
 FOR EACH STATEMENT EXECUTE FUNCTION data.rank_second_volume();
CREATE TRIGGER rank_second_update AFTER UPDATE ON data.supplier_idea REFERENCING NEW TABLE AS new_rows
 FOR EACH STATEMENT EXECUTE FUNCTION data.rank_second_volume();

-- Whether a program may not see volumes that can come from the second supplier. A ranking stores the
-- figure without its origin, so all of them stay in the app until an agreement covers the supplier.
CREATE FUNCTION data.second_volumes_held(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.channel()<>'app' AND (
  EXISTS(SELECT FROM (SELECT DISTINCT m.supplier,m.account_hash FROM data.supplier_metric m WHERE m.workspace_id=w) a
    WHERE NOT billing.supplier_released(a.supplier,a.account_hash,'keywordMetrics'))
  OR EXISTS(SELECT FROM (SELECT DISTINCT i.supplier,i.account_hash FROM data.supplier_idea i WHERE i.workspace_id=w) a
    WHERE NOT billing.supplier_released(a.supplier,a.account_hash,'keywordDiscovery'))) $$;
REVOKE ALL ON FUNCTION data.second_volumes_held(uuid),app.first_supplier(uuid,text),data.first_volume(uuid,uuid,text),
 data.second_volume(uuid,uuid),data.rank_known_volume(uuid,uuid,text),data.rank_second_volume(),data.supplier_run_held(data.discovery_task) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.second_volumes_held(uuid) TO cf_app,cf_worker;

DO $$
DECLARE r record; source text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  -- The run is checked at admission and again before every request.
  ('data.supplier_funded(data.discovery_task)','AND t.plan->>''epoch''=app.config(''epoch'')','AND data.supplier_run_held(t) AND t.plan->>''epoch''=app.config(''epoch'')'),
  -- A preview reads the price without writing. Who may buy is still checked there.
  ('data.supplier_offer(uuid)','app.module_site(''keywords'',true)','app.module_site(''keywords'',false)'),
  -- A gap is a missing search volume. One that a research bought within 30 days (suppliedLasts) closes it.
  ('data.supplier_gaps(uuid,uuid)','AND d.volume IS NOT NULL)','AND d.volume IS NOT NULL)
       AND ((t.plan->>''fresh'')::boolean IS TRUE OR NOT EXISTS(SELECT FROM data.supplier_idea i WHERE i.workspace_id=k.workspace_id
         AND i.market=k.market AND i.language=k.language AND i.key=data.rank_fold(k.normalized) AND i.volume IS NOT NULL
         AND i.measured_at>billing.now_ms()-30*86400000::bigint))'),
  -- A research with an open purchase cannot be deleted.
  ('data.discovery_run_open(uuid,uuid)','t.run_id=run','data.supplier_run(t)=run'),
  ('jobs.work_entries(uuid)','d.id=t.run_id','d.id=data.supplier_run(t)'),
  ('jobs.work_entries(uuid)','''step'',t.kind','''step'',CASE t.kind WHEN ''supplier_ideas'' THEN ''related'' ELSE t.kind END'),
  -- What a program may not see of the second supplier.
  ('data.discovery_withheld()','UNION SELECT ''ranking''','UNION SELECT ''supplier_related'' FROM data.supplier_idea i WHERE i.workspace_id=s.id
     AND NOT billing.supplier_released(i.supplier,i.account_hash,''keywordDiscovery'')
   UNION SELECT ''ranking'''),
  ('jobs.withheld_keyword_data(uuid)','UNION ALL SELECT ''local''','UNION ALL SELECT ''metrics'' WHERE data.second_volumes_held(w)
   UNION ALL SELECT ''local'''),
  ('billing.discovery_keys(uuid,uuid,text[])','ARRAY[''related'',''competitor'']','ARRAY[''related'',''supplier_related'',''competitor'']')
  ) v(routine,old,new) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',r.routine,r.old; END IF;
   EXECUTE replace(source,r.old,r.new);
 END LOOP;
END $$;

-- Both suppliers deliver related keywords. A term from both is one candidate with one source.
CREATE OR REPLACE VIEW data.discovery_item WITH (security_invoker=true) AS
 SELECT c.run_id,c.workspace_id,c.key,c.phrase,c.words,c.question,
  CASE WHEN (SELECT data.discovery_withheld())='{}' AND NOT 'supplier_related'=ANY(c.sources) THEN c.sources
    ELSE ARRAY(SELECT CASE s WHEN 'supplier_related' THEN 'related' ELSE s END AS name FROM unnest(c.sources) WITH ORDINALITY x(s,n)
      WHERE s<>ALL((SELECT data.discovery_withheld())::text[]) GROUP BY name ORDER BY min(n)) END AS sources,
  CASE WHEN (SELECT data.discovery_withheld())='{}' AND NOT 'supplier_related'=ANY(c.sources) THEN c.provenance
    ELSE (SELECT coalesce(jsonb_agg(CASE e->>'source' WHEN 'supplier_related' THEN e||'{"source":"related"}' ELSE e END ORDER BY n),'[]'::jsonb)
      FROM jsonb_array_elements(c.provenance) WITH ORDINALITY x(e,n)
      WHERE e->>'source'<>ALL((SELECT data.discovery_withheld())::text[])) END AS provenance,
  c.created_at,c.saved,
  CASE WHEN c.position_source=ANY((SELECT data.discovery_withheld())::text[]) THEN NULL ELSE c."position" END AS "position",
  CASE WHEN c.position_source=ANY((SELECT data.discovery_withheld())::text[]) THEN NULL ELSE c.position_url END AS position_url,
  CASE WHEN c.position_source=ANY((SELECT data.discovery_withheld())::text[]) THEN NULL ELSE c.position_source END AS position_source,
  CASE WHEN c.own_topic IS NULL THEN c.topic ELSE coalesce((SELECT t.id FROM data.discovery_own_topic t
    WHERE t.run_id=c.run_id AND t.id=c.own_topic AND NOT t.removed),c.topic) END AS topic,c.terms,c.hidden
 FROM data.discovery_candidate c;
