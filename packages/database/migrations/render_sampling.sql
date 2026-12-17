-- Rendering inside a site crawl (rule set 11, 17 Dec 2026). A confirmed public HTML
-- crawl renders samples per template and the templates whose rendered DOM differs
-- from the raw HTML ('auto'), every page ('all') or none ('off'). Jobs store only
-- rendering "all" or "off". Pages keep their raw HTML facts with the differences in
-- facts.render. One compact summary per run: templates, decisions and budget.
-- A fully rendered audit (render) may now check up to 50 pages.

-- The summary of a run (RenderSummary). At most 40 templates. Members, readers and
-- tokens with access to the run read it with the run like the crawl extent.
ALTER TABLE data.audit ADD COLUMN render jsonb,
 ADD CONSTRAINT audit_render CHECK (render IS NULL OR (jsonb_typeof(render)='object'
   AND octet_length(render::text)<=16384));
GRANT SELECT (render) ON data.audit TO cf_app;

-- Rendering choice of a public HTML crawl: "all" or "off", absent for samples
-- ('auto'). It belongs to a confirmed single run like sitemap and scope and never
-- combines with a fully rendered audit or a recheck. Successor of
-- automation_audit.sql: the automation_run and scheduled branches are unchanged,
-- a fully rendered audit may check up to 50 pages.
CREATE OR REPLACE FUNCTION jobs.check_interactive_render() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE options boolean;
BEGIN
 IF NEW.input ? 'scope' AND jobs.valid_scope(NEW.input->'scope') IS NOT TRUE THEN
   RAISE insufficient_privilege;
 END IF;
 IF jobs.valid_crawl(NEW.input) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 options:=NEW.input-ARRAY['mode','pageLimit','render','packageId','sitemap','scope','assets','crawl','urls','rendering']='{}'::jsonb
   AND NEW.input->>'mode'='http' AND jsonb_typeof(NEW.input->'pageLimit')='number'
   AND NEW.input->>'pageLimit' ~ '^([1-9][0-9]{0,2}|[1-4][0-9]{3}|5000)$'
   AND (NOT NEW.input ? 'render' OR (NEW.input->'render'='true'::jsonb
        AND (CASE WHEN NEW.input->>'pageLimit' ~ '^[0-9]{1,4}$' THEN (NEW.input->>'pageLimit')::int<=50 ELSE false END)))
   AND (NOT NEW.input ? 'sitemap' OR NEW.input->'sitemap'='true'::jsonb)
   AND (NOT NEW.input ?| ARRAY['sitemap','scope'] OR
        (NOT NEW.input ? 'packageId' AND NEW.input->'pageLimit'<>'1'::jsonb))
   AND (NOT NEW.input ? 'assets' OR (NEW.input->'assets'='true'::jsonb
        AND NOT NEW.input ?| ARRAY['render','packageId']))
   AND (NOT NEW.input ? 'rendering' OR (NEW.input->'rendering' IN ('"all"'::jsonb,'"off"'::jsonb)
        AND NOT NEW.input ?| ARRAY['render','packageId']));
 IF app.config('automation_run') IS NOT NULL THEN
   IF current_user IN ('cf_app','cf_worker') OR NEW.automation_schedule_id IS NULL
      OR NEW.public_https_approval_id IS NULL OR NEW.owner_verified_at IS NULL OR NEW.https_approval_id IS NOT NULL
      OR NEW.price<>0 OR NOT options OR NEW.input-ARRAY['mode','pageLimit','sitemap']<>'{}'::jsonb
      OR NOT EXISTS(SELECT FROM jobs.automation_run r JOIN jobs.automation_schedule s ON s.id=r.schedule_id
        WHERE r.id=app.config('automation_run')::uuid AND s.id=NEW.automation_schedule_id
          AND NEW.input=jobs.automation_crawl_input(s))
   THEN RAISE insufficient_privilege; END IF;
   RETURN NULL;
 END IF;
 IF app.config('scheduled_lease') IS NOT NULL THEN
   IF NEW.input ?| ARRAY['render','packageId','assets','crawl','urls','rendering'] OR (session_user='cf_app' AND app.config('credential') IS NULL
       AND NEW.public_https_approval_id IS NOT NULL AND NEW.owner_verified_at IS NOT NULL
       AND NEW.https_approval_id IS NULL AND NEW.price=0 AND options) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
   IF NOT EXISTS(SELECT FROM jobs.public_https_slot s JOIN app.public_https_schedule p ON p.approval_id=s.approval_id
     WHERE s.id=NEW.id AND s.approval_id=NEW.public_https_approval_id
       AND s.lease=app.config('scheduled_lease')::uuid AND NEW.input=jobs.slot_input(p))
   THEN RAISE insufficient_privilege; END IF;
   RETURN NULL;
 END IF;
 IF NEW.input ?| ARRAY['render','sitemap','scope','assets','crawl','urls','rendering'] AND (
     session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.config('public_lease') IS NOT NULL
     AND NEW.public_https_approval_id IS NOT NULL AND NEW.owner_verified_at IS NOT NULL
     AND NEW.https_approval_id IS NULL AND NEW.price=0 AND options
   ) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF NEW.input ? 'packageId' AND NOT data.public_recheck_matches(
   NEW.workspace_id,(NEW.input->>'packageId')::uuid,NEW.input ? 'render')
 THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;

CREATE OR REPLACE TRIGGER interactive_render AFTER INSERT ON jobs.operation
 FOR EACH ROW WHEN (NEW.input ?| ARRAY['render','sitemap','scope','assets','crawl','urls','rendering'] OR
   (NEW.public_https_approval_id IS NOT NULL AND NEW.input ? 'packageId'))
 EXECUTE FUNCTION jobs.check_interactive_render();

-- Saved crawl profiles may hold a fully rendered audit of up to 50 pages. Successor
-- of audit_scale.sql with only that limit changed.
CREATE OR REPLACE FUNCTION app.save_audit_preferences(w uuid,expected int,config jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE rule jsonb;
BEGIN
 PERFORM app.lock_management(w,false);
 IF (config ?& ARRAY['profiles','alerts'] AND config-ARRAY['profiles','alerts','seriesAlerts']='{}'
     AND jsonb_typeof(config->'profiles')='array' AND jsonb_array_length(config->'profiles')<=5
     AND expected BETWEEN 0 AND 2147483646
     AND octet_length(config::text)<=16384) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(config->'profiles') p WHERE
   (jsonb_typeof(p)='object' AND p-ARRAY['name','pageLimit','scope','sitemap','render']='{}'
    AND jsonb_typeof(p->'name')='string' AND length(btrim(p->>'name')) BETWEEN 1 AND 60
    AND jsonb_typeof(p->'pageLimit')='number' AND p->>'pageLimit' ~ '^([1-9][0-9]{0,2}|[1-4][0-9]{3}|5000)$'
    AND (NOT p ? 'render' OR (p->'render'='true' AND (CASE WHEN p->>'pageLimit' ~ '^[0-9]{1,4}$' THEN (p->>'pageLimit')::int<=50 ELSE false END)))
    AND (NOT p ? 'sitemap' OR p->'sitemap'='true')
    AND (NOT p ? 'scope' OR (jsonb_typeof(p->'scope')='object' AND p->'scope'<>'{}'
         AND (p->'scope')-ARRAY['include','exclude','maxDepth']='{}'))
    AND (NOT p ?| ARRAY['sitemap','scope'] OR p->'pageLimit'<>'1')) IS NOT TRUE)
 THEN RAISE insufficient_privilege; END IF;
 FOREACH rule IN ARRAY ARRAY[config->'alerts',coalesce(config->'seriesAlerts',config->'alerts')] LOOP
   IF (jsonb_typeof(rule)='object'
       AND rule-ARRAY['enabled','triggers','recipients','severity','threshold']='{}'
       AND jsonb_typeof(rule->'enabled')='boolean' AND rule->>'severity' IN ('error','warning')
       AND rule->>'recipients' IN ('managers','editors','members')
       AND jsonb_typeof(rule->'threshold')='number' AND rule->>'threshold' ~ '^([1-9][0-9]{0,3}|10000)$'
       AND jsonb_typeof(rule->'triggers')='array'
       AND rule->'triggers' <@ '["failed","cancelled","partial","schedule","findings"]'::jsonb
       AND jsonb_array_length(rule->'triggers') BETWEEN (rule->>'enabled')::boolean::int AND 5)
     IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 END LOOP;
 -- lock_management locks the workspace even on the first write.
 IF expected IS DISTINCT FROM coalesce((SELECT revision FROM app.audit_preferences WHERE workspace_id=w),0)
 THEN RETURN false; END IF;
 INSERT INTO app.audit_preferences(workspace_id,revision,options) VALUES(w,expected+1,config)
 ON CONFLICT(workspace_id) DO UPDATE SET revision=excluded.revision,options=excluded.options;
 PERFORM app.changed(w);
 RETURN true;
END $$;

-- The publishing generation stores the summary right after the pages, inside the
-- same transaction, for a confirmed public HTML crawl that was allowed to render.
-- The worker validated it against RenderSummary. Here the shape, the counts and
-- the run are checked again, so a summary never describes another run.
CREATE FUNCTION data.store_render(op uuid,doc jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; a data.audit;
BEGIN
 IF session_user<>'cf_worker' OR jobs.publishable(op) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 SELECT * INTO STRICT a FROM data.audit WHERE id=j.result_id AND operation_id=j.id AND workspace_id=j.workspace_id;
 IF a.interrupted OR a.render IS NOT NULL OR a.source<>'http' OR j.input->>'mode'<>'http'
   OR j.input ?| ARRAY['render','packageId'] OR j.input->'rendering'='"off"'::jsonb
   OR j.public_https_approval_id IS NULL OR j.https_approval_id IS NOT NULL
   OR jsonb_typeof(doc) IS DISTINCT FROM 'object' OR octet_length(doc::text)>16384
   OR doc-ARRAY['mode','state','stop','pages','rendered','failed','skipped','groups','control','controlHits','ms','list']<>'{}'::jsonb
   OR NOT doc ?& ARRAY['mode','state','pages','rendered','failed','skipped','groups','control','controlHits','ms','list']
   OR doc->>'mode' IS DISTINCT FROM (CASE WHEN j.input->'rendering'='"all"'::jsonb THEN 'all' ELSE 'auto' END)
   OR doc->>'state' NOT IN ('complete','partial','unavailable')
   OR (doc->>'state'='partial') IS DISTINCT FROM (doc ? 'stop')
   OR (doc ? 'stop' AND doc->>'stop' NOT IN ('time','pages','busy'))
   OR EXISTS(SELECT FROM unnest(ARRAY['pages','rendered','failed','skipped','groups','control','controlHits','ms']) k
     WHERE jsonb_typeof(doc->k) IS DISTINCT FROM 'number' OR doc->>k !~ '^[0-9]{1,8}$')
   OR (doc->>'pages')::int>a.pages_checked OR (doc->>'ms')::int>86400000
   OR (doc->>'rendered')::int+(doc->>'failed')::int+(doc->>'skipped')::int<>(doc->>'pages')::int
   OR (doc->>'controlHits')::int>(doc->>'control')::int
   OR jsonb_typeof(doc->'list') IS DISTINCT FROM 'array' OR jsonb_array_length(doc->'list')>40
   OR EXISTS(SELECT FROM jsonb_array_elements(doc->'list') g(item) WHERE jsonb_typeof(g.item)<>'object'
     OR g.item-ARRAY['pattern','pages','rendered','failed','decision','reasons']<>'{}'::jsonb
     OR jsonb_typeof(g.item->'pattern') IS DISTINCT FROM 'string' OR octet_length(g.item->>'pattern') NOT BETWEEN 1 AND 160
     OR left(g.item->>'pattern',1)<>'/' OR (g.item->>'pattern') ~ '[[:space:]?#\\]'
     OR g.item->>'decision' NOT IN ('render','html','failed','open')
     OR EXISTS(SELECT FROM unnest(ARRAY['pages','rendered','failed']) k
       WHERE jsonb_typeof(g.item->k) IS DISTINCT FROM 'number' OR g.item->>k !~ '^[0-9]{1,4}$')
     OR jsonb_typeof(g.item->'reasons') IS DISTINCT FROM 'array'
     OR NOT g.item->'reasons' <@ '["shell","script_only","noscript","framework","title","robots","canonical",
       "heading","content","links","structured","redirect","control","failed","all"]'::jsonb)
 THEN RAISE insufficient_privilege; END IF;
 UPDATE data.audit SET render=doc WHERE id=a.id AND workspace_id=a.workspace_id;
END $$;
REVOKE ALL ON FUNCTION data.store_render(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.store_render(uuid,jsonb) TO cf_worker;

-- The page detail (focus) also carries the raw against rendered differences of a
-- page the crawl rendered. Lists stay without them. Successor of the
-- audit_live_template.sql reader, which stays the base.
ALTER FUNCTION data.insight_inventory(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean,text)
 RENAME TO inventory_rendered_base;
REVOKE ALL ON FUNCTION data.inventory_rendered_base(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean,text)
 FROM PUBLIC,cf_app;
CREATE FUNCTION data.insight_inventory(w uuid,a uuid,focus uuid,kind text,ordering text,reverse_order boolean,
  page_number int,structure_filter text,needle text,criterion text,directory text,by_folder boolean,markup_type text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN focus IS NULL OR by_folder OR v IS NULL OR coalesce(jsonb_typeof(v->'rows'),'')<>'array' THEN v
   ELSE jsonb_set(v,'{rows}',(
   SELECT coalesce(jsonb_agg(CASE WHEN coalesce(jsonb_typeof(p.facts->'render'),'')<>'object'
       OR coalesce(jsonb_typeof(r.item->'facts'),'')<>'object' THEN r.item
     ELSE jsonb_set(r.item,'{facts,render}',p.facts->'render') END ORDER BY r.n),'[]'::jsonb)
   FROM jsonb_array_elements(v->'rows') WITH ORDINALITY r(item,n)
   LEFT JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=(r.item->>'ordinal')::int
     AND p.url_id=(r.item->>'urlId')::uuid)) END
 FROM data.inventory_rendered_base(w,a,focus,kind,ordering,reverse_order,page_number,structure_filter,needle,criterion,
   directory,by_folder,markup_type) v
$$;
REVOKE ALL ON FUNCTION data.insight_inventory(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.insight_inventory(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean,text) TO cf_app;
