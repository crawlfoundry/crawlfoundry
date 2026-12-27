-- A list of one referring domain keeps that domain as its rival, as an order of it does.
CREATE OR REPLACE FUNCTION data.domain_observe(w uuid,doc uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d data.document; a app.workspace; pid uuid; oid uuid; target text; day text; mod text; mk text;
 items jsonb; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT * INTO d FROM data.document x WHERE x.workspace_id=w AND x.id=doc
   AND x.kind IN ('domainSnapshot','domainReport','linkReport','marketLinks','targetReport','targetLinkReport');
 IF NOT FOUND THEN RETURN NULL; END IF;
 target:=lower(d.body->>'domain'); day:=d.body->>'date';
 mod:=data.domain_module(d.kind,d.body); mk:=data.domain_market(d.kind,d.body);
 IF target IS NULL OR length(target) NOT BETWEEN 3 AND 253 OR day IS NULL OR day !~ '^\d{4}-\d{2}-\d{2}$'
    OR mod IS NULL OR mk IS NULL OR length(mk)>120 THEN RETURN NULL; END IF;
 SELECT id INTO oid FROM data.domain_observation WHERE workspace_id=w AND document_id=doc;
 IF FOUND THEN
   UPDATE data.domain_observation SET compacted_at=NULL WHERE id=oid AND compacted_at IS NOT NULL;
   RETURN oid;
 END IF;
 SELECT * INTO STRICT a FROM app.workspace WHERE id=w;
 INSERT INTO data.domain_profile AS p(organization_id,customer_id,domain,created_at,updated_at)
 VALUES(a.organization_id,a.customer_id,target,at_ms,at_ms)
 ON CONFLICT ON CONSTRAINT domain_profile_key DO UPDATE SET updated_at=greatest(p.updated_at,excluded.updated_at)
 RETURNING id INTO pid;
 items:=data.domain_items(d.kind,d.body);
 INSERT INTO data.domain_observation(profile_id,workspace_id,document_id,kind,module,market_key,rival,domains,
   observed_day,fetched_at,source,label,rows,total,partial,list_order,target_key)
 VALUES(pid,w,doc,d.kind,mod,mk,coalesce(d.body#>>'{report,rival}',nullif(d.body->>'linkScope','one_per_domain')),
   CASE WHEN jsonb_typeof(d.body#>'{report,domains}')='array'
     THEN ARRAY(SELECT jsonb_array_elements_text(d.body#>'{report,domains}')) END,
   day,d.created_at,CASE WHEN d.body->>'delivery'='purchase' THEN 'purchase' ELSE 'library' END,
   left(coalesce(d.body->>'source',''),64),jsonb_array_length(items),
   CASE WHEN jsonb_typeof(d.body->'total')='number' THEN (d.body->>'total')::integer END,
   coalesce(d.body->'partial'='true'::jsonb,true),CASE WHEN d.body->>'order' IN ('traffic','strength') THEN d.body->>'order' END,data.target_key(d.body->'report'))
 RETURNING id INTO oid;
 INSERT INTO data.domain_metric(observation_id,profile_id,metric,market_key,day,value)
 SELECT oid,pid,m.metric,mk,m.day,m.value FROM (
   SELECT CASE WHEN mod='history' THEN 'history.' ELSE '' END||s.key||'.'||f.key AS metric,CASE WHEN mod='history' THEN r->>'month' ELSE day END AS day,
     (f.value#>>'{}')::numeric AS value
   FROM jsonb_array_elements(items) r CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(r)='object' THEN r ELSE '{}' END) s
   CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(s.value)='object' THEN s.value ELSE '{}' END) f
   WHERE mod IN ('totals','history') AND s.key IN ('organic','paid') AND jsonb_typeof(f.value)='number'
   UNION ALL
   SELECT CASE mod WHEN 'linkTotals' THEN 'links.' ELSE mod||'.' END||f.key,CASE WHEN mod='linkTotals' THEN day ELSE r->>'date' END,(f.value#>>'{}')::numeric
   FROM jsonb_array_elements(items) r CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(r)='object' THEN r ELSE '{}' END) f
   WHERE mod IN ('linkTotals','linkHistory','linkDays','linkChanges') AND jsonb_typeof(f.value)='number'
   UNION ALL
   SELECT mod||'.'||x.key,day,(x.value#>>'{}')::numeric
   FROM jsonb_each(jsonb_strip_nulls(jsonb_build_object('total',d.body->'total','traffic',d.body->'traffic',
     'authority',d.body#>'{authority,value}','trafficValue',d.body#>'{trafficValue,minor}'))) x
   WHERE mod IN ('ranked','paid') AND jsonb_typeof(x.value)='number'
 ) m WHERE m.day ~ '^\d{4}-\d{2}-\d{2}$' AND length(m.metric)<=64
 ON CONFLICT ON CONSTRAINT domain_metric_pk DO NOTHING;
 PERFORM data.domain_costs(oid);
 PERFORM data.domain_entities_add(oid);
 IF mod='rivals' THEN PERFORM data.domain_suggest(oid); END IF;
 RETURN oid;
END $$;

-- Everything that compares, counts or sums up lists reads them here. A selection of links would
-- report losses and wrong numbers, so it has a reader of its own below.
CREATE OR REPLACE FUNCTION data.domain_documents(w uuid,targets text[],kinds text[],upto text,per integer,depth integer DEFAULT 1,
 part integer DEFAULT NULL)
RETURNS TABLE(workspace_id uuid,id uuid,kind text,body jsonb,updated_at bigint,
 list uuid,page integer,day text,parts integer,stored bigint,total integer,whole boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.workspace_id,d.id,d.kind,
   CASE WHEN l.module IN ('history','linkHistory')
     THEN data.domain_history_body(l.profile_id,l.module,l.market_key,coalesce(l.simulated,false),d.body)
     ELSE d.body END,
   d.updated_at,l.list,l.page,l.list_day,l.parts,l.stored,l.total,l.whole
 FROM data.domain_lists(w,targets,kinds,upto) l
 JOIN data.document d ON d.workspace_id=l.workspace_id AND d.id=l.document_id
 WHERE per BETWEEN 1 AND 200 AND depth BETWEEN 1 AND 10 AND l.place<=per
   AND l.module NOT IN ('bestLinks','sourceLinks') AND CASE
   WHEN part IS NOT NULL THEN l.place=1 AND l.ordinal=part
   WHEN l.place=1 THEN l.ordinal<=depth
   ELSE l.ordinal=1 OR l.parts<=least(depth,3) END
 ORDER BY l.list_day DESC,l.list_at DESC,(l.workspace_id=w) DESC,l.list,l.workspace_id,l.page
$$;

-- The newest selection of each kind: the strongest link per domain and the links of single
-- referring domains, the latest ones up to ten thousand links.
CREATE FUNCTION data.backlink_selections(w uuid,targets text[],upto text)
RETURNS TABLE(workspace_id uuid,id uuid,kind text,body jsonb,updated_at bigint,
 list uuid,page integer,day text,parts integer,stored bigint,total integer,whole boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.workspace_id,d.id,d.kind,d.body,d.updated_at,l.list,l.page,l.list_day,l.parts,l.stored,l.total,l.whole
 FROM (SELECT x.*,sum(x.stored) OVER (PARTITION BY x.module ORDER BY x.list_day DESC,x.list_at DESC,x.document_id) AS links
   FROM data.domain_lists(w,targets,ARRAY['marketLinks'],upto) x
   WHERE x.module IN ('bestLinks','sourceLinks') AND x.place=1) l
 JOIN data.document d ON d.workspace_id=l.workspace_id AND d.id=l.document_id
 WHERE l.links<=10000
 ORDER BY l.list_day DESC,l.list_at DESC,l.document_id
$$;

-- Single links by referring domain, anchor text or linked page over every saved page of the lists,
-- so the answer counts all of them. A link that matches in one list comes from every list that
-- names it, else a changed anchor text would look like a loss. The referring domain is matched by its
-- ending here, the caller decides by the registrable domain.
CREATE FUNCTION data.backlink_exact(w uuid,targets text[],upto text,referrer text,by_anchor boolean,anchor_text text,destination text)
RETURNS TABLE(workspace_id uuid,id uuid,kind text,body jsonb,updated_at bigint,
 list uuid,page integer,day text,parts integer,stored bigint,total integer,whole boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH lists AS MATERIALIZED (
   SELECT l.* FROM data.domain_lists(w,targets,ARRAY['marketLinks','linkReport'],upto) l
   WHERE CASE WHEN l.module IN ('links','lostLinks') THEN l.place=1 OR (l.place<=4 AND (l.ordinal=1 OR l.parts<=3))
     ELSE l.place=1 AND (l.module IN ('linkTotals','bestLinks') OR (l.module IN ('referrers','sourceLinks') AND (
       l.module='sourceLinks' OR referrer IS NOT NULL))) END
 ), named AS MATERIALIZED (
   SELECT l.workspace_id,l.document_id,r.item,r.n,r.item->>'from' AS source,r.item->>'to' AS goal,
     lower(split_part(split_part(r.item->>'from','/',3),':',1)) AS host
   FROM lists l JOIN data.document d ON d.workspace_id=l.workspace_id AND d.id=l.document_id
   CROSS JOIN LATERAL jsonb_array_elements(data.domain_items(d.kind,d.body)) WITH ORDINALITY AS r(item,n)
   WHERE l.kind='marketLinks'
 ), hits AS (
   SELECT DISTINCT e.source,e.goal FROM named e
   WHERE (referrer IS NULL OR e.host=referrer OR right(e.host,length(referrer)+1)='.'||referrer)
     AND (NOT by_anchor OR coalesce(e.item->>'anchor','')=coalesce(anchor_text,''))
     AND (destination IS NULL OR e.goal=destination)
 ), kept AS (
   SELECT e.workspace_id,e.document_id,jsonb_agg(e.item ORDER BY e.n) AS items,count(*) AS n
   FROM named e JOIN hits h ON h.source=e.source AND h.goal=e.goal GROUP BY 1,2
 )
 -- The size of the whole list stays in the columns. The body counts what is left of it.
 SELECT d.workspace_id,d.id,d.kind,CASE
     WHEN d.kind='marketLinks' THEN d.body||jsonb_build_object('links',coalesce(k.items,'[]'),'total',coalesce(k.n,0),'partial',false)
       ||CASE WHEN l.module='lostLinks' THEN '{"lostOnly":true}' ELSE '{}' END::jsonb
     WHEN l.module='referrers' THEN jsonb_set((d.body-'total')||'{"partial":true}','{report,rows}',coalesce((
       SELECT jsonb_agg(x.item ORDER BY x.n) FROM jsonb_array_elements(d.body#>'{report,rows}') WITH ORDINALITY AS x(item,n)
       WHERE x.item->>'domain'=referrer OR right(x.item->>'domain',length(referrer)+1)='.'||referrer),'[]'))
     ELSE d.body END,
   d.updated_at,l.list,l.page,l.list_day,l.parts,l.stored,l.total,l.whole
 FROM lists l JOIN data.document d ON d.workspace_id=l.workspace_id AND d.id=l.document_id
 LEFT JOIN kept k ON k.workspace_id=l.workspace_id AND k.document_id=l.document_id
 WHERE l.module NOT IN ('bestLinks','sourceLinks') OR k.n>0
 ORDER BY l.list_day DESC,l.list_at DESC,(l.workspace_id=w) DESC,l.list,l.workspace_id,l.page
$$;
REVOKE ALL ON FUNCTION data.backlink_selections(uuid,text[],text),
 data.backlink_exact(uuid,text[],text,text,boolean,text,text) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.backlink_selections(uuid,text[],text),
 data.backlink_exact(uuid,text[],text,text,boolean,text,text) TO cf_app;

-- Single links leave in a file only when every list the table reads may.
CREATE OR REPLACE FUNCTION data.market_export(w uuid, q jsonb)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE recipient uuid; label text:=q->>'kind'; feature text; mod text; ids uuid[]; keys text[]; names text[]; selfhost_session boolean; released boolean; dated boolean;
BEGIN
 feature:=CASE label WHEN 'report' THEN 'reports' WHEN 'keywords' THEN 'keywords'
   WHEN 'discovery' THEN 'keywords' WHEN 'area' THEN 'keywords' WHEN 'domainKeywords' THEN 'keywords'
   WHEN 'targetList' THEN CASE q->>'group' WHEN 'keywords' THEN 'keywords' WHEN 'backlinks' THEN 'backlinks' END WHEN 'visibility' THEN 'visibility'
   WHEN 'links' THEN 'backlinks' WHEN 'backlinks' THEN 'backlinks' END;
 IF feature IS NULL OR app.module_site(feature,false) IS DISTINCT FROM w OR w IS NULL
   THEN RAISE insufficient_privilege; END IF;
 SELECT s.customer_id INTO STRICT recipient FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid;
 selfhost_session:=app.service_mode()='selfhost' AND session_user='cf_app'
   AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false);
 IF label IN ('keywords','visibility') THEN
   IF q ? 'ids' THEN
     ids:=ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(q->'ids'));
     IF cardinality(ids) NOT BETWEEN 1 AND 5000 THEN RETURN false; END IF;
   END IF;
   IF app.channel()<>'app' AND app.config('credential')::jsonb->>'area' IN ('rankings','ai_visibility') THEN
     RETURN label='keywords' OR NOT EXISTS(SELECT FROM unnest(ids) x WHERE x NOT IN (SELECT data.visibility_open()));
   END IF;
   IF label='keywords' THEN RETURN data.keyword_csv(w,ids); END IF;
   IF selfhost_session THEN RETURN true; END IF;
   RETURN billing.visibility_export(w,recipient,ids);
 ELSIF label='discovery' THEN
   keys:=ARRAY(SELECT value FROM jsonb_array_elements_text(q->'keys'));
   IF selfhost_session THEN
     RETURN cardinality(keys)>0 AND cardinality(keys)=(
       SELECT count(*) FROM data.discovery_candidate c
       WHERE c.workspace_id=w AND c.run_id=(q->>'run')::uuid AND c.key=ANY(keys));
   END IF;
   RETURN billing.discovery_export(w,(q->>'run')::uuid,keys);
 ELSIF label='domainKeywords' THEN
   ids:=ARRAY(SELECT DISTINCT value::uuid FROM jsonb_array_elements_text(q->'documents'));
   IF cardinality(ids) NOT BETWEEN 1 AND 400 THEN RETURN false; END IF;
   RETURN (SELECT count(DISTINCT o.document_id)=cardinality(ids) AND bool_and(selfhost_session OR o.source='library'
       OR billing.market_permitted(o.workspace_id,o.document_id,'export',recipient) IS TRUE)
     FROM data.domain_profile p JOIN data.domain_observation o ON o.profile_id=p.id AND o.document_id=ANY(ids)
     JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
     WHERE p.organization_id=app.config('org')::uuid AND p.customer_id=recipient
       AND o.module IN ('ranked','paid','gap') AND o.erased_at IS NULL AND o.compacted_at IS NULL
       AND data.market_source(w,o)) IS TRUE;
 ELSIF label='targetList' THEN
   ids:=ARRAY(SELECT DISTINCT value::uuid FROM jsonb_array_elements_text(q->'documents'));
   IF cardinality(ids) NOT BETWEEN 1 AND 20 THEN RETURN false; END IF;
   RETURN (SELECT count(DISTINCT o.document_id)=cardinality(ids) AND bool_and(selfhost_session
       OR billing.market_permitted(o.workspace_id,o.document_id,'export',recipient) IS TRUE)
     FROM data.domain_profile p JOIN data.domain_observation o ON o.profile_id=p.id AND o.document_id=ANY(ids)
     JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
     WHERE p.organization_id=app.config('org')::uuid AND p.customer_id=recipient
       AND o.target_key IS NOT NULL AND data.domain_feature(o.module)=feature
       AND o.erased_at IS NULL AND o.compacted_at IS NULL AND data.market_source(w,o)) IS TRUE;
 ELSIF label='area' THEN
   RETURN EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=(q->>'id')::uuid
     AND d.version=(q->>'revision')::int AND d.kind IN ('areaMeasurement','mapsMeasurement')
     AND CASE WHEN app.channel()='app' THEN selfhost_session OR NOT EXISTS(SELECT FROM jobs.area_run r WHERE r.workspace_id=w AND d.id=ANY(r.documents))
       ELSE data.grid_shared(w,d.id) END);
 ELSIF label IN ('report','links') THEN
   RETURN EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=(q->>'id')::uuid
     AND d.version=(q->>'revision')::int AND CASE WHEN label='report' THEN d.kind='report'
       AND (selfhost_session OR app.report_channel(w,d.body,'export',recipient))
     ELSE d.kind='marketLinks' AND (selfhost_session OR billing.market_permitted(w,d.id,'export',recipient)) END);
 END IF;
 mod:=CASE q->>'table' WHEN 'domains' THEN 'referrers' WHEN 'merged' THEN 'referrers'
   WHEN 'links' THEN 'links' WHEN 'pages' THEN 'linkPages' WHEN 'anchors' THEN 'anchors' END;
 IF mod IS NULL OR q->>'domain' IS NULL THEN RETURN false; END IF;
 names:=CASE WHEN jsonb_typeof(q->'names')='array' THEN ARRAY(SELECT jsonb_array_elements_text(q->'names'))
   ELSE ARRAY[lower(q->>'domain')] END;
 IF mod='links' THEN
   -- The table also names links of the lost lists and the selections, up to today.
   SELECT bool_and(selfhost_session OR x.source='library'
       OR billing.market_permitted(x.workspace_id,x.document_id,'export',recipient) IS TRUE),bool_or(x.list_day=q->>'date')
     INTO released,dated FROM data.domain_lists(w,names,ARRAY['marketLinks'],'9999-12-31') x
     WHERE x.module IN ('lostLinks','bestLinks','sourceLinks');
   IF released IS FALSE THEN RETURN false; END IF;
   IF dated AND NOT EXISTS(SELECT FROM data.domain_lists(w,names,ARRAY['marketLinks'],q->>'date') x WHERE x.module='links')
     THEN RETURN true; END IF;
 END IF;
 RETURN (WITH l AS MATERIALIZED (
     SELECT x.*,dense_rank() OVER (ORDER BY x.list_day DESC,x.list_at DESC,(x.workspace_id=w) DESC,x.list,x.workspace_id) AS n
     FROM data.domain_lists(w,names,ARRAY['linkReport','marketLinks'],q->>'date') x WHERE x.module=mod
   ), c AS (SELECT * FROM l WHERE n=1 LIMIT 1),
   b AS (SELECT l.* FROM l JOIN c ON l.list_day<c.list_day ORDER BY l.n LIMIT 1)
   SELECT max(l.list_day) FILTER (WHERE l.n=1)=q->>'date' AND bool_and(selfhost_session OR l.source='library'
     OR billing.market_permitted(l.workspace_id,l.document_id,'export',recipient) IS TRUE)
   FROM l WHERE l.n=1 OR (q->>'table' IN ('links','merged','domains') AND l.n=(
     SELECT b.n FROM b JOIN c ON c.whole AND c.parts<=10 AND b.whole AND b.parts<=3))) IS TRUE;
END $$;
