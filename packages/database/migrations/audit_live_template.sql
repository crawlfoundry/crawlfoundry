-- Live crawl state and template links (16 Dec 2026). A journaled crawl keeps one
-- live row per operation, overwritten about every three seconds: requests in
-- flight, parallelism, cumulative outcomes and a thinned series since the start.
-- Paths and numbers only. Every final state removes it, like the journal.
CREATE TABLE jobs.crawl_pulse (
 operation_id uuid PRIMARY KEY REFERENCES jobs.operation(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 effect_id uuid NOT NULL REFERENCES jobs.intent(effect_id) ON DELETE CASCADE,
 generation integer NOT NULL,
 state jsonb NOT NULL,
 CONSTRAINT crawl_pulse_bound CHECK (generation>0 AND jsonb_typeof(state)='object'
   AND octet_length(state::text)<=65536)
);
ALTER TABLE jobs.crawl_pulse ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.crawl_pulse FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.crawl_pulse TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON jobs.crawl_pulse FROM PUBLIC,cf_app,cf_worker;

-- The bound generation of a running journaled crawl replaces its live row.
-- The same checks as jobs.save_crawl. Returns false instead of failing.
CREATE FUNCTION jobs.save_crawl_pulse(op uuid,fence integer,effect uuid,doc jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 BEGIN
   IF jobs.bind(op,fence) IS NOT TRUE THEN RETURN false; END IF;
 EXCEPTION WHEN insufficient_privilege THEN RETURN false;
 END;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 IF j.status<>'running' OR NOT jobs.progress_eligible(j)
    OR jsonb_typeof(doc) IS DISTINCT FROM 'object' OR octet_length(doc::text)>65536
    OR NOT EXISTS(SELECT FROM jobs.intent t WHERE t.operation_id=op AND t.workspace_id=j.workspace_id
      AND t.effect_id=effect AND t.resolved_at IS NULL)
 THEN RETURN false; END IF;
 INSERT INTO jobs.crawl_pulse AS c(operation_id,workspace_id,effect_id,generation,state)
 VALUES(op,j.workspace_id,effect,fence,doc)
 ON CONFLICT(operation_id) DO UPDATE SET effect_id=excluded.effect_id,generation=excluded.generation,state=excluded.state
 WHERE c.workspace_id=excluded.workspace_id AND c.generation<=excluded.generation;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION jobs.save_crawl_pulse(uuid,integer,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.save_crawl_pulse(uuid,integer,uuid,jsonb) TO cf_worker;

CREATE OR REPLACE FUNCTION jobs.drop_crawl() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM jobs.audit_crawl WHERE operation_id=NEW.id;
 DELETE FROM jobs.crawl_pulse WHERE operation_id=NEW.id;
 RETURN NULL;
END $$;

-- Successor of the audit_crawl_read.sql reader. Adds the live row of the same
-- open effect as `pulse`. The service validates it and computes running times.
CREATE OR REPLACE FUNCTION jobs.crawl_live(w uuid,op uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH j AS MATERIALIZED (
   SELECT j.id,j.workspace_id,CASE WHEN j.input->>'pageLimit' ~ '^[0-9]{1,4}$'
     THEN (j.input->>'pageLimit')::int END AS page_limit FROM jobs.operation j
   WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.permits(w,false) AND j.id=op AND j.workspace_id=w
     AND j.organization_id::text=app.config('org') AND j.status='running'
     AND j.public_https_approval_id IS NOT NULL
 ), c AS MATERIALIZED (
   SELECT c.seq,c.fetched_at,c.outcome FROM jobs.audit_crawl c JOIN j ON c.operation_id=j.id
   AND c.workspace_id=j.workspace_id WHERE c.outcome IS NOT NULL
 ), latest AS (
   SELECT c.entry FROM jobs.audit_crawl c JOIN j ON c.operation_id=j.id AND c.workspace_id=j.workspace_id
   WHERE c.entry->>'checked' ~ '^[0-9]{1,4}$' AND c.entry->>'planned' ~ '^[0-9]{1,4}$'
   ORDER BY c.seq DESC LIMIT 1
 ), recent AS (
   SELECT c.seq,c.entry,c.fetched_at,c.outcome FROM jobs.audit_crawl c JOIN j ON c.operation_id=j.id
   AND c.workspace_id=j.workspace_id WHERE c.outcome IS NOT NULL ORDER BY c.seq DESC LIMIT 20
 ), span AS (
   SELECT min(fetched_at) AS first_at,max(fetched_at) AS last_at FROM c
 )
 SELECT jsonb_build_object('pageLimit',j.page_limit,
   'checked',(l.entry->>'checked')::int,
   'planned',greatest((l.entry->>'planned')::int,(l.entry->>'checked')::int),
   'queued',greatest((l.entry->>'planned')::int-(l.entry->>'checked')::int,0),
   'errors',(SELECT count(*) FROM c WHERE c.outcome>=400),
   'failed',(SELECT count(*) FROM c WHERE c.outcome=0),
   'startedAt',s.first_at,'lastAt',s.last_at,
   'perSecond',coalesce(round((SELECT count(*) FROM c WHERE c.fetched_at>s.last_at-60000)
     /greatest(1.0,least(60000,s.last_at-s.first_at)/1000.0),2),0),
   'recent',coalesce((SELECT jsonb_agg(jsonb_build_object('path',left(r.entry->>'path',600),
     'status',nullif(r.outcome,0),
     'reason',CASE WHEN r.outcome=0 THEN left(r.entry#>>'{observation,reason}',40) END,
     'fetchedAt',r.fetched_at,
     'ms',CASE WHEN r.entry#>>'{observation,ms}' ~ '^[0-9]{1,8}$' THEN (r.entry#>>'{observation,ms}')::int END,
     'hops',CASE WHEN r.entry#>>'{observation,redirects}' ~ '^[0-5]$' THEN (r.entry#>>'{observation,redirects}')::int END)
     ORDER BY r.seq DESC) FROM recent r),'[]'::jsonb),
   'pulse',(SELECT p.state FROM jobs.crawl_pulse p
     JOIN jobs.intent t ON t.operation_id=p.operation_id AND t.effect_id=p.effect_id AND t.resolved_at IS NULL
     WHERE p.operation_id=j.id AND p.workspace_id=j.workspace_id))
 FROM j CROSS JOIN latest l CROSS JOIN span s WHERE j.page_limit IS NOT NULL
$$;

-- Successor of the audit_data_gaps.sql reader. The page detail (focus) also
-- carries the stored link counts of the page, its template links included.
CREATE OR REPLACE FUNCTION data.insight_inventory(w uuid,a uuid,focus uuid,kind text,ordering text,reverse_order boolean,
  page_number int,structure_filter text,needle text,criterion text,directory text,by_folder boolean,markup_type text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN by_folder OR v IS NULL OR coalesce(jsonb_typeof(v->'rows'),'')<>'array' THEN v ELSE jsonb_set(v,'{rows}',(
   SELECT coalesce(jsonb_agg(CASE WHEN p.facts IS NULL OR coalesce(jsonb_typeof(r.item->'facts'),'')<>'object' THEN r.item
     ELSE jsonb_set(r.item,'{facts}',r.item->'facts'
       || CASE WHEN jsonb_typeof(p.facts->'relations')='object' THEN jsonb_build_object('relations',
         CASE WHEN jsonb_typeof(r.item#>'{facts,relations}')='object' THEN r.item#>'{facts,relations}' ELSE '{}'::jsonb END
         || data.relation_proofs(p.facts->'relations')) ELSE '{}'::jsonb END
       || CASE WHEN r.item->'facts' ? 'content' AND p.facts#>'{content,main}'='true'::jsonb
          THEN jsonb_build_object('content',r.item#>'{facts,content}'||'{"main":true}'::jsonb) ELSE '{}'::jsonb END
       || CASE WHEN r.item->'facts' ? 'structured' AND jsonb_typeof(p.facts#>'{structured,counts}')='object'
          THEN jsonb_build_object('structured',r.item#>'{facts,structured}'
            ||jsonb_build_object('counts',p.facts#>'{structured,counts}')) ELSE '{}'::jsonb END
       || CASE WHEN focus IS NOT NULL AND jsonb_typeof(p.facts->'links')='object'
          THEN jsonb_build_object('links',p.facts->'links') ELSE '{}'::jsonb END
       || CASE WHEN r.item->'facts' ? 'technical' THEN jsonb_build_object('technical',r.item#>'{facts,technical}'
          || CASE WHEN p.facts#>'{technical,refresh}'='true'::jsonb THEN '{"refresh":true}'::jsonb ELSE '{}'::jsonb END
          || jsonb_strip_nulls(jsonb_build_object(
            'bytes',CASE WHEN jsonb_typeof(p.facts#>'{technical,bytes}')='number' THEN p.facts#>'{technical,bytes}' END,
            'elapsed',CASE WHEN jsonb_typeof(p.facts#>'{technical,elapsed}')='number' THEN p.facts#>'{technical,elapsed}' END,
            'headers',CASE WHEN jsonb_typeof(p.facts#>'{technical,headers}')='number' THEN p.facts#>'{technical,headers}' END,
            'response',CASE WHEN jsonb_typeof(p.facts#>'{technical,response}')='object' THEN p.facts#>'{technical,response}' END)))
          ELSE '{}'::jsonb END)
     END ORDER BY r.n),'[]'::jsonb)
   FROM jsonb_array_elements(v->'rows') WITH ORDINALITY r(item,n)
   LEFT JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=(r.item->>'ordinal')::int
     AND p.url_id=(r.item->>'urlId')::uuid)) END
 FROM data.inventory_window(w,a,focus,kind,ordering,reverse_order,page_number,structure_filter,needle,criterion,directory,by_folder,markup_type) v
$$;
REVOKE ALL ON FUNCTION data.insight_inventory(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.insight_inventory(uuid,uuid,uuid,text,text,boolean,int,text,text,text,text,boolean,text) TO cf_app;

-- Template links of a run: each problem target of a repeated navigation,
-- footer or shared content link once, with every state, the most pages that
-- carry it and the first page in report order that lists it. At most 50,
-- most widespread first. NULL for a run the session may not read.
CREATE FUNCTION data.insight_repeated(w uuid,a uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN data.insight_visible(w,a) THEN coalesce((
   SELECT jsonb_agg(jsonb_build_object('path',g.path,'pages',g.pages,'states',g.states,'urlId',g.url_id)
     ORDER BY g.pages DESC,g.path)
   FROM (SELECT x.path,max(x.pages) AS pages,
       (SELECT jsonb_agg(DISTINCT st) FROM unnest(array_agg(x.states)) q(list)
         CROSS JOIN LATERAL jsonb_array_elements_text(q.list) st) AS states,
       (array_agg(x.url_id ORDER BY x.ordinal))[1] AS url_id
     FROM (SELECT r->>'path' AS path,(r->>'pages')::int AS pages,r->'states' AS states,p.url_id,p.ordinal
       FROM data.audit_page p
       CROSS JOIN LATERAL jsonb_array_elements(p.facts#>'{links,repeated}') r
       WHERE p.workspace_id=w AND p.audit_id=a AND jsonb_typeof(p.facts#>'{links,repeated}')='array'
         AND jsonb_typeof(r->'states')='array' AND r->>'pages' ~ '^[0-9]{1,4}$') x
     GROUP BY x.path ORDER BY max(x.pages) DESC,x.path LIMIT 50) g),'[]'::jsonb) END
$$;
REVOKE ALL ON FUNCTION data.insight_repeated(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.insight_repeated(uuid,uuid) TO cf_app;

-- Successor of the audit_performance.sql reader. The lab entry also carries
-- the transferred bytes by resource type of a measured page.
CREATE OR REPLACE FUNCTION data.performance_rows(w uuid,a uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN data.performance_visible(w,a) THEN jsonb_build_object(
  'run',(SELECT jsonb_build_object('state',r.lab_state,'pages',r.lab_pages,'browser',r.lab_browser)
    FROM data.audit_performance r WHERE r.workspace_id=w AND r.audit_id=a),
  'setting',(SELECT s.pages FROM app.audit_lab_setting s WHERE s.workspace_id=w),
  'rows',coalesce((SELECT jsonb_agg(jsonb_build_array(p.url_id,u.path,p.status,
     CASE WHEN p.facts->'technical'->>'elapsed' ~ '^[0-9]{1,9}$' THEN (p.facts->'technical'->>'elapsed')::int END,
     CASE WHEN p.facts->'technical'->>'bytes' ~ '^[0-9]{1,9}$' THEN (p.facts->'technical'->>'bytes')::int END,
     CASE WHEN f.ordinal IS NOT NULL THEN jsonb_build_array(f.scripts,f.inline_scripts,f.stylesheets,
       f.inline_styles,f.images,f.fonts,f.iframes,f.third_party,f.blocking_scripts,f.blocking_styles,f.preloads) END,
     CASE WHEN f.lab IS NOT NULL THEN jsonb_build_array(f.lab->'state',f.lab->'score',f.lab->'lcp',f.lab->'cls',f.lab->'tbt',f.lab->'fcp',f.lab->'ttfb',
       CASE WHEN jsonb_typeof(f.lab->'transfer')='object' THEN f.lab->'transfer' END) END)
     ORDER BY p.ordinal)
   FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
   LEFT JOIN data.audit_page_performance f ON f.workspace_id=p.workspace_id AND f.audit_id=p.audit_id AND f.ordinal=p.ordinal
   WHERE p.workspace_id=w AND p.audit_id=a),'[]'::jsonb)) END
$$;
