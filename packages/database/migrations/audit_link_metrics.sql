-- Link metrics once per run, tolerant link blocks and quick link listings
-- (16 Dec 2026). Readers keep their signatures and results.
--
-- 1. Publication stores per page click depth, click path parent, authority,
--    other linking pages, linked pages and content sources in
--    data.audit_link_page, and the totals, distribution and labels of the site
--    wide link list per area and relation in data.audit_link_run. Depth, page
--    and link list views read these rows instead of the whole link network.
--    Runs without these rows keep the previous readers until the worker fills
--    them in (data.link_backlog).
-- 2. A navigation or footer block repeats an earlier block of the same call
--    when at most three or a quarter of the links differ, always fewer than
--    half. Typical are the self link and the language switch. The page stores the
--    template, its differing links as own edges and the template links it lacks
--    or changes in data.edge_omission. data.graph reconstructs every page
--    exactly. Exact repeats are templated as before.
-- 3. Pages are written once with their incoming link count.

CREATE TABLE data.edge_omission (
 workspace_id uuid NOT NULL,
 audit_id uuid NOT NULL,
 src integer NOT NULL,
 placement text NOT NULL,
 dst integer NOT NULL,
 PRIMARY KEY (audit_id,src,placement,dst),
 CONSTRAINT omission_template FOREIGN KEY (audit_id,src,placement)
   REFERENCES data.edge_template(audit_id,src,placement) ON DELETE CASCADE
);
CREATE TABLE data.audit_link_run (
 workspace_id uuid NOT NULL,
 audit_id uuid NOT NULL,
 stored_at bigint NOT NULL,
 overflow boolean NOT NULL,
 sitemap boolean NOT NULL,
 -- Site wide link list summaries keyed "area:relation", area "all" without one.
 listing jsonb NOT NULL,
 -- Set when retention removed the single links and labels of this run.
 links_removed_at bigint,
 PRIMARY KEY (workspace_id,audit_id),
 CONSTRAINT link_run_audit FOREIGN KEY (workspace_id,audit_id)
   REFERENCES data.audit(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT link_run_values CHECK (stored_at>0 AND jsonb_typeof(listing)='object'
   AND (links_removed_at IS NULL OR links_removed_at>0))
);
CREATE TABLE data.audit_link_page (
 workspace_id uuid NOT NULL,
 audit_id uuid NOT NULL,
 ordinal integer NOT NULL,
 depth smallint,
 parent integer,
 sources integer NOT NULL,
 content_sources integer NOT NULL,
 destinations integer NOT NULL,
 -- Tenths of the 0-100 value.
 authority smallint,
 listed boolean NOT NULL,
 -- Relations of outgoing link groups as bits, see data.link_bit.
 relations smallint NOT NULL,
 PRIMARY KEY (workspace_id,audit_id,ordinal),
 CONSTRAINT link_page_page FOREIGN KEY (workspace_id,audit_id,ordinal)
   REFERENCES data.audit_page(workspace_id,audit_id,ordinal) ON DELETE CASCADE,
 CONSTRAINT link_page_values CHECK (depth>=0 AND parent>=0 AND authority BETWEEN 0 AND 1000
   AND least(sources,content_sources,destinations,relations)>=0 AND content_sources<=sources)
);
DO $$
DECLARE relation regclass;
BEGIN
 FOREACH relation IN ARRAY ARRAY['data.edge_omission','data.audit_link_run','data.audit_link_page']::regclass[] LOOP
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',relation);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',relation);
  EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',relation);
  EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',relation);
 END LOOP;
END $$;
-- Room for the one later update of each page (data.store_crawl) on the same block.
ALTER TABLE data.audit_page SET (fillfactor=85);

-- The bit of a link list relation. 'all' matches every group.
CREATE FUNCTION data.link_bit(relation text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE relation WHEN 'all' THEN 1 WHEN 'broken' THEN 2 WHEN 'redirect' THEN 4 WHEN 'nofollow' THEN 8
   WHEN 'sponsored' THEN 16 WHEN 'ugc' THEN 32 WHEN 'noindex' THEN 64 WHEN 'canonical' THEN 128
   WHEN 'weak' THEN 256 WHEN 'empty' THEN 512 END
$$;

-- Template links a templated block lacks or changes are left out.
CREATE OR REPLACE VIEW data.graph WITH (security_invoker=true) AS
 SELECT workspace_id,audit_id,src,dst,placement,amount,flags,anchor,requested,
   CASE WHEN compact THEN to_jsonb(array_fill(
     jsonb_build_object('flags',flags,'anchor',anchor,'requested',requested)
       || CASE WHEN empty_anchor THEN '{"emptyAnchor":true}'::jsonb ELSE '{}'::jsonb END,
     ARRAY[amount-1])) ELSE extra END AS extra,
   CASE WHEN compact THEN nullif(empty_anchor,false) ELSE empty_anchor END AS empty_anchor
 FROM (
   SELECT workspace_id,audit_id,src,dst,placement,amount,flags,anchor,requested,extra,empty_anchor
   FROM data.audit_edge
   UNION ALL
   SELECT r.workspace_id,r.audit_id,r.src,e.dst,e.placement,e.amount,e.flags,e.anchor,e.requested,e.extra,e.empty_anchor
   FROM data.edge_template r JOIN data.audit_edge e ON e.workspace_id=r.workspace_id
     AND e.audit_id=r.audit_id AND e.src=r.exemplar AND e.placement=r.placement
   WHERE NOT EXISTS(SELECT FROM data.edge_omission o WHERE o.audit_id=r.audit_id AND o.src=r.src
     AND o.placement=r.placement AND o.dst=e.dst)
 ) edges
 CROSS JOIN LATERAL (VALUES (amount>1 AND extra IS NULL AND empty_anchor IS NOT NULL)) encoding(compact);

-- Tolerant link blocks. Per placement and round the smallest remaining source
-- becomes the template. A block of this call follows it when at most three or
-- a quarter of the links differ, and fewer than half. The differing links stay own edges,
-- template links it lacks or changes become omissions. Remaining blocks try
-- the next template, at most eight rounds per placement. Exemplars always come
-- before their sources and are never templated themselves. Sources templated by
-- an earlier call drop their block, and a repeated template fails on the
-- primary key, as before.
CREATE OR REPLACE FUNCTION data.store_links(w uuid,a uuid,links jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET enable_nestloop=off AS $$
BEGIN
 WITH RECURSIVE entries AS MATERIALIZED (
   SELECT (e->>'from')::int AS src,(e->>'to')::int AS dst,e->>'placement' AS place,e->'occurrences' AS items
   FROM jsonb_array_elements(links) e
 ), earlier AS MATERIALIZED (
   SELECT t.src,t.placement AS place FROM data.edge_template t
   WHERE t.workspace_id=w AND t.audit_id=a
     AND EXISTS(SELECT FROM entries x WHERE x.src=t.src AND x.place=t.placement)
 ), blocks AS (
   SELECT x.src,x.place,jsonb_object_agg(x.dst::text,x.items) AS obj,count(*)::int AS n FROM entries x
   WHERE x.place IN ('navigation','footer') AND x.src IS NOT NULL AND x.dst IS NOT NULL
     AND NOT EXISTS(SELECT FROM earlier r WHERE r.src=x.src AND r.place=x.place)
   GROUP BY x.src,x.place
 ), rounds(round,src,place,obj,n,state,exemplar) AS (
   SELECT 0,b.src,b.place,b.obj,b.n,'pending'::text,NULL::int FROM blocks b
   UNION ALL
   SELECT r.round+1,r.src,r.place,r.obj,r.n,
     CASE WHEN r.src=r.chosen THEN 'exemplar'
       WHEN d.diff=0 OR ((d.diff<=3 OR 4*d.diff<=r.n) AND 2*d.diff<r.n) THEN 'templated'
       WHEN r.round>=7 THEN 'full' ELSE 'pending' END,
     r.chosen
   FROM (
     SELECT p.*,first_value(p.src) OVER w AS chosen,first_value(p.obj) OVER w AS model,
       first_value(p.n) OVER w AS size
     FROM rounds p WHERE p.state='pending' WINDOW w AS (PARTITION BY p.place ORDER BY p.src)
   ) r
   CROSS JOIN LATERAL (
     SELECT r.n+r.size-2*count(*)::int AS diff FROM jsonb_each(r.obj) o
     WHERE r.src<>r.chosen AND r.model->o.key=o.value
   ) d
 ), chosen AS MATERIALIZED (
   SELECT src,place,exemplar FROM rounds WHERE state='templated'
 ), model AS MATERIALIZED (
   SELECT c.src,c.place,x.dst,x.items FROM chosen c
   JOIN entries x ON x.src=c.exemplar AND x.place=c.place
 ), matched AS MATERIALIZED (
   SELECT m.src,m.place,m.dst FROM model m
   JOIN entries x ON x.src=m.src AND x.place=m.place AND x.dst=m.dst AND x.items=m.items
 ), templated AS (
   INSERT INTO data.edge_template(workspace_id,audit_id,src,placement,exemplar)
   SELECT w,a,c.src,c.place,c.exemplar FROM chosen c
 ), omitted AS (
   INSERT INTO data.edge_omission(workspace_id,audit_id,src,placement,dst)
   SELECT w,a,m.src,m.place,m.dst FROM model m
   WHERE NOT EXISTS(SELECT FROM matched k WHERE k.src=m.src AND k.place=m.place AND k.dst=m.dst)
 )
 INSERT INTO data.audit_edge(workspace_id,audit_id,src,dst,placement,amount,flags,anchor,requested,extra,empty_anchor)
 SELECT w,a,x.src,x.dst,x.place,n,
   (head->>'flags')::smallint,head->>'anchor',head->>'requested',
   CASE WHEN n>1 AND copies IS NOT TRUE THEN edge.occ-0 END,
   CASE WHEN copies THEN head ? 'emptyAnchor' ELSE (head->>'emptyAnchor')::boolean END
 FROM entries x
 CROSS JOIN LATERAL (VALUES (x.items,x.items->0,jsonb_array_length(x.items))) edge(occ,head,n)
 CROSS JOIN LATERAL (
   SELECT bool_and(item=head) AS copies FROM jsonb_array_elements(edge.occ) item
   WHERE n>1 AND (NOT head ? 'emptyAnchor' OR head->'emptyAnchor'='true'::jsonb)
 ) repeated
 WHERE NOT EXISTS(SELECT FROM earlier r WHERE r.src=x.src AND r.place=x.place)
   AND NOT EXISTS(SELECT FROM matched k WHERE k.src=x.src AND k.place=x.place AND k.dst=x.dst);
END $$;

-- Successor of audit_scale.sql. Each page is inserted once with its incoming
-- link count from the same links, instead of an update after the link insert.
CREATE OR REPLACE FUNCTION data.persist_pages(op uuid,doc jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET enable_nestloop=off AS $$
DECLARE j jobs.operation; a data.audit; w uuid; total integer; warnings integer;
BEGIN
 IF session_user<>'cf_worker' OR jobs.publishable(op) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 w:=j.workspace_id;
 SELECT * INTO STRICT a FROM data.audit WHERE id=j.result_id AND operation_id=j.id AND workspace_id=w;
 SELECT count(*),count(*) FILTER(WHERE issue->>'severity'='warning') INTO total,warnings
 FROM jsonb_array_elements(doc->'pages') page CROSS JOIN LATERAL jsonb_array_elements(page->'issues') issue;
 IF a.pages_checked<>jsonb_array_length(doc->'pages') OR a.finding_count<>total OR a.warning_count<>warnings
   OR (CASE WHEN j.input ? 'render' THEN (
        j.input->>'mode'='http' AND j.input->'render'='true'::jsonb AND j.public_https_approval_id IS NOT NULL
        AND j.owner_verified_at IS NOT NULL AND a.pages_checked BETWEEN 1 AND LEAST(10,(j.input->>'pageLimit')::integer)
        AND ((doc->>'rendering'='rendered' AND a.source='rendered' AND EXISTS(
          SELECT FROM jsonb_array_elements(doc->'pages') page WHERE page->>'status'='200'))
          OR (doc->>'rendering'='fallback' AND a.source='http' AND a.coverage='partial')))
      ELSE (NOT (doc ? 'rendering') AND a.source=j.input->>'mode') END) IS NOT TRUE
   OR a.normalization IS DISTINCT FROM (doc->>'normalization')::integer
   OR a.rule_version IS DISTINCT FROM (doc->>'ruleVersion')::integer OR jsonb_array_length(doc->'links')>250000
   THEN RAISE insufficient_privilege; END IF;
 INSERT INTO data.url_ref(workspace_id,path,normalization)
 SELECT w,page->>'path',a.normalization FROM jsonb_array_elements(doc->'pages') page
 ON CONFLICT(workspace_id,normalization,path) DO NOTHING;
 INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,outgoing,status,facts,issues,incoming)
 SELECT w,a.id,u.id,p.ord-1,(p.page->>'outgoing')::int,(p.page->>'status')::int,nullif(p.page->'facts','null'::jsonb),
   ARRAY(SELECT issue->>'rule' FROM jsonb_array_elements(p.page->'issues') issue),coalesce(i.incoming,0)
 FROM jsonb_array_elements(doc->'pages') WITH ORDINALITY p(page,ord)
 JOIN data.url_ref u ON u.workspace_id=w AND u.path=p.page->>'path' AND u.normalization=a.normalization
 LEFT JOIN (
   SELECT (e->>'to')::int AS target,sum(jsonb_array_length(e->'occurrences'))::int AS incoming
   FROM jsonb_array_elements(doc->'links') e GROUP BY 1
 ) i ON i.target=p.ord-1;
 PERFORM data.store_links(w,a.id,doc->'links');
 IF j.input ? 'packageId' THEN PERFORM data.follow_up(w,(j.input->>'packageId')::uuid,a); END IF;
 PERFORM data.compact(w);
END $$;

-- The link network of one run for reachability and authority. Same document
-- as before: at most bound logical links and 10,000 pages, else an overflow.
-- Readers keep 500,000 per request. The worker reads it once per run and
-- accepts 2,000,000, so 5,000 pages with 150 links each are analyzed.
CREATE FUNCTION data.link_graph_of(w uuid,a uuid,bound integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (SELECT count(*) FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a)>10000
 THEN RETURN jsonb_build_object('overflow',true); END IF;
 RETURN (WITH logical AS (
   SELECT e.src,e.dst,e.placement='content' AS content,
     CASE e.placement WHEN 'content' THEN 100 WHEN 'navigation' THEN 35 WHEN 'footer' THEN 20 ELSE 50 END AS place,
     e.amount,
     CASE WHEN e.extra IS NULL THEN CASE WHEN (coalesce(e.flags,0)&1)=1 THEN e.amount ELSE 0 END
     ELSE (coalesce(e.flags,0)&1)+(SELECT count(*)::int FROM jsonb_array_elements(e.extra) x
       WHERE (coalesce((x->>'flags')::int,0)&1)=1) END AS nofollow
   FROM data.graph e WHERE e.workspace_id=w AND e.audit_id=a LIMIT bound+1
 ), pairs AS (
   SELECT l.src,l.dst,count(*)::int AS entries,bool_or(l.content) AS content,
     coalesce(sum(l.place*CASE l.nofollow WHEN 0 THEN 10 ELSE 2 END)
       FILTER(WHERE l.amount=1 AND l.nofollow<=1),0) AS units,
     sum(l.place*0.01*(SELECT sum(g.factor*least(1.5,1+0.1*log(2,g.n::numeric)))
       FROM (VALUES (l.amount-l.nofollow,1.0),(l.nofollow,0.2)) g(n,factor) WHERE g.n>0))
       FILTER(WHERE (l.amount=1 AND l.nofollow<=1) IS NOT TRUE) AS exact
   FROM logical l GROUP BY l.src,l.dst
 ), grouped AS (
   SELECT p.src,sum(p.entries) AS entries,
     array_agg(p.dst ORDER BY p.dst) FILTER(WHERE p.src<>p.dst) AS targets,
     coalesce(array_agg(p.dst ORDER BY p.dst) FILTER(WHERE p.content AND p.src<>p.dst),'{}'::int[]) AS content,
     array_agg(coalesce(round(p.units*0.001+p.exact,4)::float8,p.units::float8/1000) ORDER BY p.dst)
       FILTER(WHERE p.src<>p.dst) AS weights
   FROM pairs p GROUP BY p.src
 ), measured AS (
   SELECT p.ordinal,p.facts->'fromSitemap'='true'::jsonb AS listed,p.facts->>'sitemap' AS sitemap,
     coalesce(p.status=200 AND p.facts->'noindex'='false'::jsonb AND NOT (p.facts ? 'renderFailure'),false) AS eligible
   FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a
 )
 SELECT CASE WHEN sum(g.entries)>bound THEN jsonb_build_object('overflow',true)
 ELSE jsonb_build_object('overflow',false,
   'links',coalesce(jsonb_agg(jsonb_build_array(g.src,g.targets,g.content,g.weights) ORDER BY g.src)
     FILTER(WHERE g.targets IS NOT NULL),'[]'::jsonb),
   'listed',coalesce((SELECT jsonb_agg(m.ordinal ORDER BY m.ordinal) FROM measured m WHERE m.listed),'[]'::jsonb),
   'eligible',coalesce((SELECT jsonb_agg(m.ordinal ORDER BY m.ordinal) FROM measured m WHERE m.eligible),'[]'::jsonb),
   'sitemap',coalesce((SELECT bool_or(m.sitemap IN ('added','unchanged')) FROM measured m),false)
 ) END FROM grouped g);
END $$;
REVOKE ALL ON FUNCTION data.link_graph_of(uuid,uuid,integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION data.insight_reach(w uuid,a uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN data.link_graph_of(w,a,500000);
END $$;

-- Stores the link metrics of a run once. doc: {overflow, pages: [[ordinal,
-- depth, parent, authority in tenths], ...]} from the worker for pages with a
-- depth or an authority. Counts of linking and linked pages, relation bits and
-- the site wide link list summaries are derived here from data.graph with the
-- same rules as data.insight_links.
CREATE FUNCTION data.save_link_metrics(w uuid,a uuid,doc jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET enable_nestloop=off AS $$
DECLARE n integer; current_parser boolean; http_measured boolean; canonicals_measured boolean;
 summaries jsonb; listed_sitemap boolean;
BEGIN
 SELECT count(*) INTO n FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a;
 IF jsonb_typeof(doc) IS DISTINCT FROM 'object' OR doc-ARRAY['overflow','pages']<>'{}'::jsonb
   OR jsonb_typeof(doc->'overflow') IS DISTINCT FROM 'boolean'
   OR jsonb_typeof(doc->'pages') IS DISTINCT FROM 'array' OR jsonb_array_length(doc->'pages')>n
   OR ((doc->'overflow')::boolean AND jsonb_array_length(doc->'pages')>0)
   OR EXISTS(SELECT FROM jsonb_array_elements(doc->'pages') v WHERE jsonb_typeof(v)<>'array'
     OR jsonb_array_length(v)<>4 OR jsonb_typeof(v->0)<>'number' OR (v->>0)::numeric NOT BETWEEN 0 AND n-1
     OR (v->>0)::numeric<>trunc((v->>0)::numeric)
     OR (jsonb_typeof(v->1)<>'null' AND (jsonb_typeof(v->1)<>'number' OR (v->>1)::numeric NOT BETWEEN 0 AND n
       OR (v->>1)::numeric<>trunc((v->>1)::numeric)))
     OR (jsonb_typeof(v->2)<>'null' AND (jsonb_typeof(v->2)<>'number' OR (v->>2)::numeric NOT BETWEEN 0 AND n-1
       OR (v->>2)::numeric<>trunc((v->>2)::numeric)))
     OR (jsonb_typeof(v->3)<>'null' AND (jsonb_typeof(v->3)<>'number' OR (v->>3)::numeric NOT BETWEEN 0 AND 1000
       OR (v->>3)::numeric<>trunc((v->>3)::numeric))))
 THEN RAISE invalid_parameter_value; END IF;
 SELECT rule_version>=3,source<>'export' INTO current_parser,http_measured FROM data.audit WHERE workspace_id=w AND id=a;
 SELECT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=w AND audit_id=a AND facts ? 'technical'),
   coalesce(bool_or(facts->>'sitemap' IN ('added','unchanged')),false)
   INTO canonicals_measured,listed_sitemap
   FROM data.audit_page WHERE workspace_id=w AND audit_id=a;
 WITH occ AS MATERIALIZED (
   SELECT e.src,e.dst,e.placement,o.anchor,CASE WHEN http_measured THEN o.requested END AS requested,o.flags,
     CASE WHEN current_parser THEN coalesce(o.empty_anchor,false) END AS empty_anchor,count(*) AS amount
   FROM data.graph e
   CROSS JOIN LATERAL (
     SELECT e.flags,e.anchor,e.requested,e.empty_anchor
     UNION ALL SELECT (x->>'flags')::smallint,x->>'anchor',x->>'requested',(x->>'emptyAnchor')::boolean FROM jsonb_array_elements(e.extra) x
   ) o(flags,anchor,requested,empty_anchor)
   WHERE e.workspace_id=w AND e.audit_id=a
   GROUP BY 1,2,3,4,5,6,7
 ), pairs AS (
   SELECT src,dst,bool_or(placement='content') AS content FROM occ WHERE src<>dst GROUP BY src,dst
 ), targets AS (
   SELECT dst,count(*)::int AS total,count(*) FILTER(WHERE content)::int AS content FROM pairs GROUP BY dst
 ), outgoing AS (
   SELECT src,count(*)::int AS total FROM pairs GROUP BY src
 ), pages AS MATERIALIZED (
   SELECT p.ordinal,CASE WHEN http_measured THEN p.status END AS status,
     CASE WHEN current_parser THEN (p.facts->>'noindex')::boolean END AS noindex,
     CASE WHEN p.facts#>>'{technical,canonical}' IN ('internal','external') THEN p.facts#>>'{technical,canonical}' END AS canonical,
     coalesce(s.total,0) AS sources,coalesce(s.content,0) AS content_sources,coalesce(d.total,0) AS destinations,
     coalesce(s.total=1 AND p.ordinal<>0 AND p.status=200,false) AS single_source,
     coalesce(p.facts->'fromSitemap'='true'::jsonb,false) AS listed
   FROM data.audit_page p LEFT JOIN targets s ON s.dst=p.ordinal LEFT JOIN outgoing d ON d.src=p.ordinal
   WHERE p.workspace_id=w AND p.audit_id=a
 ), observed AS MATERIALIZED (
   SELECT g.*,t.status,t.noindex,t.canonical,t.single_source AND g.src<>g.dst AS weak,
     1|CASE WHEN t.status>=400 THEN 2 ELSE 0 END|CASE WHEN g.requested IS NOT NULL THEN 4 ELSE 0 END
      |CASE WHEN (g.flags&1)=1 THEN 8 ELSE 0 END|CASE WHEN (g.flags&2)=2 THEN 16 ELSE 0 END
      |CASE WHEN (g.flags&4)=4 THEN 32 ELSE 0 END|CASE WHEN t.noindex THEN 64 ELSE 0 END
      |CASE WHEN t.canonical IS NOT NULL THEN 128 ELSE 0 END
      |CASE WHEN t.single_source AND g.src<>g.dst THEN 256 ELSE 0 END|CASE WHEN g.empty_anchor THEN 512 ELSE 0 END AS mask
   FROM occ g JOIN pages t ON t.ordinal=g.dst
 ), given AS (
   SELECT (v->>0)::int AS ordinal,(v->>1)::smallint AS depth,(v->>2)::int AS parent,(v->>3)::smallint AS authority
   FROM jsonb_array_elements(doc->'pages') v
 ), stored AS (
   INSERT INTO data.audit_link_page(workspace_id,audit_id,ordinal,depth,parent,sources,content_sources,
     destinations,authority,listed,relations)
   SELECT w,a,p.ordinal,g.depth,g.parent,p.sources,p.content_sources,p.destinations,g.authority,p.listed,coalesce(r.mask,0)
   FROM pages p LEFT JOIN given g ON g.ordinal=p.ordinal
   LEFT JOIN (SELECT src,bit_or(mask) AS mask FROM observed GROUP BY src) r ON r.src=p.ordinal
 ), relations(name,bit) AS (
   VALUES ('all',1),('broken',2),('redirect',4),('nofollow',8),('sponsored',16),('ugc',32),
     ('noindex',64),('canonical',128),('weak',256),('empty',512)
 ), areas(area) AS (VALUES ('all'),('content'),('navigation'),('footer')
 ), expanded AS MATERIALIZED (
   SELECT o.*,r.name FROM observed o JOIN relations r ON (o.mask&r.bit)<>0
 ), totals AS (
   SELECT coalesce(placement,'all') AS area,name,count(*) AS total,sum(amount) AS occurrences,
     sum(amount) FILTER(WHERE status>=400) AS broken,sum(amount) FILTER(WHERE (flags&1)=1) AS nofollow,
     sum(amount) FILTER(WHERE requested IS NOT NULL) AS redirects,sum(amount) FILTER(WHERE empty_anchor) AS empty,
     sum(amount) FILTER(WHERE coalesce(anchor,'')='' AND empty_anchor IS NOT TRUE) AS unlabelled
   FROM expanded GROUP BY GROUPING SETS ((placement,name),(name))
 ), spread AS (
   SELECT coalesce(placement,'all') AS area,sum(amount) AS total,sum(amount) FILTER(WHERE status>=400) AS broken,
     sum(amount) FILTER(WHERE requested IS NOT NULL) AS redirect,sum(amount) FILTER(WHERE (flags&1)=1) AS nofollow,
     sum(amount) FILTER(WHERE noindex) AS noindex,sum(amount) FILTER(WHERE canonical IS NOT NULL) AS canonical,
     sum(amount) FILTER(WHERE weak) AS weak,sum(amount) FILTER(WHERE empty_anchor) AS empty
   FROM observed GROUP BY GROUPING SETS ((placement),())
 ), labels AS (
   SELECT coalesce(placement,'all') AS area,name,anchor COLLATE "C" AS label,sum(amount) AS occurrences,
     count(DISTINCT src) AS source_count,count(DISTINCT dst) AS target_count
   FROM expanded WHERE anchor<>'' GROUP BY GROUPING SETS ((placement,name,anchor COLLATE "C"),(name,anchor COLLATE "C"))
 ), ranked AS (
   SELECT l.*,row_number() OVER (PARTITION BY l.area,l.name ORDER BY l.occurrences DESC,l.label COLLATE "C") AS position,
     count(*) OVER (PARTITION BY l.area,l.name) AS kinds
   FROM labels l
 ), tops AS (
   SELECT area,name,max(kinds) AS kinds,jsonb_agg(jsonb_build_object('text',label,'occurrences',occurrences,
     'sources',source_count,'targets',target_count) ORDER BY position) FILTER(WHERE position<=10) AS top
   FROM ranked GROUP BY area,name
 )
 SELECT jsonb_object_agg(x.area||':'||r.name,jsonb_build_object(
   'total',coalesce(t.total,0),'occurrences',coalesce(t.occurrences,0),'broken',coalesce(t.broken,0),
   'nofollow',coalesce(t.nofollow,0),'redirects',coalesce(t.redirects,0),
   'distribution',jsonb_build_object(
     'all',coalesce(s.total,0),
     'broken',CASE WHEN http_measured THEN coalesce(s.broken,0) END,
     'redirect',CASE WHEN http_measured THEN coalesce(s.redirect,0) END,
     'nofollow',coalesce(s.nofollow,0),
     'noindex',CASE WHEN current_parser THEN coalesce(s.noindex,0) END,
     'canonical',CASE WHEN canonicals_measured THEN coalesce(s.canonical,0) END,
     'weak',coalesce(s.weak,0),
     'empty',CASE WHEN current_parser THEN coalesce(s.empty,0) END),
   'anchors',jsonb_build_object('top',coalesce(p.top,'[]'::jsonb),'distinct',coalesce(p.kinds,0),
     'empty',CASE WHEN current_parser THEN coalesce(t.empty,0) END,'unlabelled',coalesce(t.unlabelled,0))))
 INTO summaries
 FROM areas x CROSS JOIN relations r
 LEFT JOIN totals t ON t.area=x.area AND t.name=r.name
 LEFT JOIN spread s ON s.area=x.area
 LEFT JOIN tops p ON p.area=x.area AND p.name=r.name;
 INSERT INTO data.audit_link_run(workspace_id,audit_id,stored_at,overflow,sitemap,listing)
 VALUES(w,a,floor(extract(epoch FROM clock_timestamp())*1000),(doc->'overflow')::boolean,listed_sitemap,summaries);
END $$;
REVOKE ALL ON FUNCTION data.save_link_metrics(uuid,uuid,jsonb) FROM PUBLIC;

-- The publishing worker reads the network and stores the metrics before the
-- job completes, in the same transaction as the pages.
CREATE FUNCTION data.link_graph(op uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 IF session_user<>'cf_worker' OR jobs.publishable(op) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 RETURN data.link_graph_of(j.workspace_id,j.result_id,2000000);
END $$;
CREATE FUNCTION data.store_link_metrics(op uuid,doc jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 IF session_user<>'cf_worker' OR jobs.publishable(op) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 IF NOT EXISTS(SELECT FROM data.audit r WHERE r.workspace_id=j.workspace_id AND r.id=j.result_id AND r.operation_id=op)
   OR EXISTS(SELECT FROM data.audit_link_run r WHERE r.workspace_id=j.workspace_id AND r.audit_id=j.result_id)
 THEN RAISE insufficient_privilege; END IF;
 PERFORM data.save_link_metrics(j.workspace_id,j.result_id,doc);
END $$;
REVOKE ALL ON FUNCTION data.link_graph(uuid),data.store_link_metrics(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.link_graph(uuid),data.store_link_metrics(uuid,jsonb) TO cf_worker;

-- Backfill for runs published before this file. Newest runs with page details
-- and links first. Idempotent: a stored run is never written again.
CREATE FUNCTION data.link_backlog(size integer) RETURNS TABLE(workspace_id uuid,audit_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR size NOT BETWEEN 1 AND 100 THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY SELECT r.workspace_id,r.id FROM data.audit r
 WHERE EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=r.workspace_id AND p.audit_id=r.id)
   AND NOT EXISTS(SELECT FROM data.audit_link_run l WHERE l.workspace_id=r.workspace_id AND l.audit_id=r.id)
 ORDER BY r.checked_at DESC NULLS LAST LIMIT size;
END $$;
CREATE FUNCTION data.backfill_link_graph(w uuid,a uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a)
   OR EXISTS(SELECT FROM data.audit_link_run l WHERE l.workspace_id=w AND l.audit_id=a)
 THEN RETURN NULL; END IF;
 RETURN data.link_graph_of(w,a,2000000);
END $$;
CREATE FUNCTION data.backfill_link_metrics(w uuid,a uuid,doc jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 -- Serialize with publication and retention of the same site.
 PERFORM FROM app.workspace s WHERE s.id=w FOR UPDATE;
 IF NOT EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a)
   OR EXISTS(SELECT FROM data.audit_link_run l WHERE l.workspace_id=w AND l.audit_id=a)
 THEN RETURN false; END IF;
 PERFORM data.save_link_metrics(w,a,doc);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION data.link_backlog(integer),data.backfill_link_graph(uuid,uuid),
  data.backfill_link_metrics(uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.link_backlog(integer),data.backfill_link_graph(uuid,uuid),
  data.backfill_link_metrics(uuid,uuid,jsonb) TO cf_worker;

-- Stored link metrics of a visible run. state: missing (not stored yet, read
-- the network), overflow (too large to analyze) or stored. rows: [ordinal,
-- depth, sources, destinations, contentSources, authority in tenths, listed]
-- for the given ordinals (at most 10000) or every page. trail: the stored click
-- path from the entry page to that ordinal, empty from depth 24 or without one.
CREATE FUNCTION data.insight_link_metrics(w uuid,a uuid,ordinals integer[],trail integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.audit_link_run;
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF cardinality(ordinals)>10000 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM data.audit_link_run l WHERE l.workspace_id=w AND l.audit_id=a;
 IF NOT FOUND THEN RETURN '{"state":"missing"}'::jsonb; END IF;
 IF r.overflow THEN RETURN '{"state":"overflow"}'::jsonb; END IF;
 RETURN jsonb_build_object('state','stored','sitemap',r.sitemap,
   'rows',(SELECT coalesce(jsonb_agg(jsonb_build_array(m.ordinal,m.depth,m.sources,m.destinations,
       m.content_sources,m.authority,m.listed) ORDER BY m.ordinal),'[]'::jsonb)
     FROM data.audit_link_page m WHERE m.workspace_id=w AND m.audit_id=a
       AND (ordinals IS NULL OR m.ordinal=ANY(ordinals))),
   'trail',CASE WHEN trail IS NOT NULL THEN (
     WITH RECURSIVE path(ordinal,parent,depth,step) AS (
       SELECT m.ordinal,m.parent,m.depth,1 FROM data.audit_link_page m
       WHERE m.workspace_id=w AND m.audit_id=a AND m.ordinal=trail AND m.depth<24
       UNION ALL
       SELECT m.ordinal,m.parent,m.depth,p.step+1 FROM path p JOIN data.audit_link_page m
         ON m.workspace_id=w AND m.audit_id=a AND m.ordinal=p.parent WHERE p.step<25
     ) SELECT coalesce(jsonb_agg(p.ordinal ORDER BY p.step DESC),'[]'::jsonb) FROM path p) END);
END $$;
REVOKE ALL ON FUNCTION data.insight_link_metrics(uuid,uuid,integer[],integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.insight_link_metrics(uuid,uuid,integer[],integer) TO cf_app;

-- The previous link list stays the reader of runs without stored metrics.
ALTER FUNCTION data.insight_links(uuid,uuid,uuid,text,text,text,int,text) RENAME TO insight_links_scan;
REVOKE ALL ON FUNCTION data.insight_links_scan(uuid,uuid,uuid,text,text,text,int,text) FROM PUBLIC,cf_app;

-- Link list of one page or with a search term. The body of link_anchors.sql,
-- with the linking page counts from data.audit_link_page.
CREATE FUNCTION data.link_listing(w uuid,a uuid,focus uuid,side text,area text,relation text,
  page_number int,needle text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
DECLARE selected int; focus_path text; current_parser boolean; canonicals_measured boolean; http_measured boolean;
BEGIN
 IF focus IS NOT NULL THEN
   SELECT p.ordinal,u.path INTO selected,focus_path FROM data.audit_page p
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=focus;
   IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 SELECT rule_version>=3,source<>'export' INTO current_parser,http_measured FROM data.audit WHERE workspace_id=w AND id=a;
 SELECT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=w AND audit_id=a AND facts ? 'technical')
   INTO canonicals_measured;
 RETURN (WITH grouped AS MATERIALIZED (
   SELECT e.src,e.dst,e.placement,occ.anchor,CASE WHEN http_measured THEN occ.requested END AS requested,occ.flags,
     CASE WHEN current_parser THEN coalesce(occ.empty_anchor,false) END AS empty_anchor,count(*) AS amount
   FROM data.graph e
   CROSS JOIN LATERAL (
     SELECT e.flags,e.anchor,e.requested,e.empty_anchor
     UNION ALL SELECT (x->>'flags')::smallint,x->>'anchor',x->>'requested',(x->>'emptyAnchor')::boolean FROM jsonb_array_elements(e.extra) x
   ) occ
   WHERE e.workspace_id=w AND e.audit_id=a AND (area IS NULL OR e.placement=area)
     AND (focus IS NULL OR CASE side WHEN 'in' THEN e.dst ELSE e.src END=selected)
   GROUP BY 1,2,3,4,5,6,7
 ), pages AS MATERIALIZED (
   SELECT p.ordinal,p.url_id,u.path,strpos(lower(u.path),lower(needle))>0 AS found,
     CASE WHEN http_measured THEN p.status END AS status,
     CASE WHEN current_parser THEN (p.facts->>'noindex')::boolean END AS noindex,
     CASE WHEN p.facts#>>'{technical,canonical}' IN ('internal','external')
       THEN p.facts#>>'{technical,canonical}' END AS canonical,
     p.facts#>>'{technical,canonicalPath}' AS canonical_path,
     coalesce(m.sources,0) AS source_pages,
     coalesce(m.sources=1 AND p.ordinal<>0 AND p.status=200,false) AS single_source
   FROM data.audit_page p
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   LEFT JOIN data.audit_link_page m ON m.workspace_id=w AND m.audit_id=a AND m.ordinal=p.ordinal
   WHERE p.workspace_id=w AND p.audit_id=a
     AND (focus IS NULL OR p.ordinal IN (SELECT src FROM grouped UNION SELECT dst FROM grouped))
 ), observed AS MATERIALIZED (
   SELECT g.*,t.status,t.noindex,t.canonical,t.single_source AND g.src<>g.dst AS weak
   FROM grouped g
   JOIN pages s ON s.ordinal=g.src
   JOIN pages t ON t.ordinal=g.dst
   WHERE needle IS NULL OR s.found OR t.found
     OR strpos(lower(g.anchor),lower(needle))>0 OR strpos(lower(g.requested),lower(needle))>0
 ), groups AS NOT MATERIALIZED (
   SELECT * FROM observed
   WHERE CASE relation WHEN 'broken' THEN status>=400 WHEN 'nofollow' THEN (flags&1)=1
     WHEN 'sponsored' THEN (flags&2)=2 WHEN 'ugc' THEN (flags&4)=4
     WHEN 'redirect' THEN requested IS NOT NULL WHEN 'noindex' THEN noindex
     WHEN 'canonical' THEN canonical IS NOT NULL WHEN 'weak' THEN weak
     WHEN 'empty' THEN empty_anchor ELSE true END
 ), portion AS (
   SELECT g.*,s.url_id AS source_id,s.path AS source_path,t.url_id AS target_id,t.path AS target_path,
     t.canonical_path,t.source_pages
   FROM groups g
   JOIN pages s ON s.ordinal=g.src
   JOIN pages t ON t.ordinal=g.dst
   ORDER BY s.path COLLATE "C",t.path COLLATE "C",g.placement,g.anchor COLLATE "C",g.requested COLLATE "C",g.flags,g.empty_anchor
   LIMIT 20 OFFSET (page_number-1)*20
 ), labels AS MATERIALIZED (
   SELECT g.anchor COLLATE "C" AS label,sum(g.amount) AS occurrences,
     count(DISTINCT g.src) AS source_count,count(DISTINCT g.dst) AS target_count
   FROM groups g WHERE g.anchor<>'' GROUP BY 1
 )
 SELECT jsonb_build_object('total',count(*),'occurrences',coalesce(sum(amount),0),
   'broken',coalesce(sum(amount) FILTER(WHERE status>=400),0),'nofollow',coalesce(sum(amount) FILTER(WHERE (flags&1)=1),0),
   'redirects',coalesce(sum(amount) FILTER(WHERE requested IS NOT NULL),0),
   'distribution',(SELECT jsonb_build_object(
     'all',coalesce(sum(amount),0),
     'broken',CASE WHEN http_measured THEN coalesce(sum(amount) FILTER(WHERE status>=400),0) END,
     'redirect',CASE WHEN http_measured THEN coalesce(sum(amount) FILTER(WHERE requested IS NOT NULL),0) END,
     'nofollow',coalesce(sum(amount) FILTER(WHERE (flags&1)=1),0),
     'noindex',CASE WHEN current_parser THEN coalesce(sum(amount) FILTER(WHERE noindex),0) END,
     'canonical',CASE WHEN canonicals_measured THEN coalesce(sum(amount) FILTER(WHERE canonical IS NOT NULL),0) END,
     'weak',coalesce(sum(amount) FILTER(WHERE weak),0),
     'empty',CASE WHEN current_parser THEN coalesce(sum(amount) FILTER(WHERE empty_anchor),0) END
   ) FROM observed),
   'anchors',jsonb_build_object(
     'top',coalesce((SELECT jsonb_agg(jsonb_build_object('text',l.label,'occurrences',l.occurrences,
         'sources',l.source_count,'targets',l.target_count) ORDER BY l.occurrences DESC,l.label COLLATE "C")
       FROM (SELECT * FROM labels ORDER BY occurrences DESC,label COLLATE "C" LIMIT 10) l),'[]'::jsonb),
     'distinct',(SELECT count(*) FROM labels),
     'empty',CASE WHEN current_parser THEN coalesce(sum(amount) FILTER(WHERE empty_anchor),0) END,
     'unlabelled',coalesce(sum(amount) FILTER(WHERE coalesce(anchor,'')='' AND empty_anchor IS NOT TRUE),0)),
   'focus',CASE WHEN focus IS NOT NULL THEN jsonb_build_object('urlId',focus,'path',focus_path) END,
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object(
     'source',jsonb_build_object('urlId',p.source_id,'path',p.source_path),
     'target',jsonb_build_object('urlId',p.target_id,'path',p.target_path),
     'emptyAnchor',p.empty_anchor,'targetNoindex',p.noindex,'canonical',p.canonical,
     'canonicalPath',p.canonical_path,'sourcePages',p.source_pages,'weak',p.weak,
     'status',p.status,'placement',p.placement,'count',p.amount,'anchor',p.anchor,'flags',p.flags,'requested',p.requested
   ) ORDER BY p.source_path COLLATE "C",p.target_path COLLATE "C",p.placement,p.anchor COLLATE "C",
     p.requested COLLATE "C",p.flags,p.empty_anchor) FROM portion p),'[]'::jsonb)
 ) FROM groups);
END $$;
REVOKE ALL ON FUNCTION data.link_listing(uuid,uuid,uuid,text,text,text,int,text) FROM PUBLIC;

-- Same signature, checks and document as link_anchors.sql. A run with stored
-- metrics reads the site wide summary once and walks linking pages in path
-- order until the requested twenty groups are complete, instead of grouping
-- the whole network on every page. A page or search term reads link_listing.
CREATE FUNCTION data.insight_links(w uuid,a uuid,focus uuid,side text,area text,relation text,
  page_number int,needle text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
DECLARE r data.audit_link_run; current_parser boolean; http_measured boolean; bit integer;
 skip integer; wanted integer := 20; found_rows jsonb := '[]'::jsonb; chunk jsonb; size integer; s record;
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF page_number IS NULL OR page_number NOT BETWEEN 1 AND 10000 OR length(needle)>64
   OR (focus IS NULL)<>(side IS NULL) OR side NOT IN ('in','out')
   OR area NOT IN ('content','navigation','footer')
   OR relation IS NULL OR relation NOT IN ('all','broken','redirect','nofollow','noindex','canonical','empty','weak','sponsored','ugc')
 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM data.audit_link_run l WHERE l.workspace_id=w AND l.audit_id=a;
 IF NOT FOUND THEN RETURN data.insight_links_scan(w,a,focus,side,area,relation,page_number,needle); END IF;
 IF r.links_removed_at IS NOT NULL THEN RETURN NULL; END IF;
 IF focus IS NOT NULL OR needle IS NOT NULL THEN
   RETURN data.link_listing(w,a,focus,side,area,relation,page_number,needle);
 END IF;
 SELECT rule_version>=3,source<>'export' INTO current_parser,http_measured FROM data.audit WHERE workspace_id=w AND id=a;
 bit := data.link_bit(relation);
 skip := (page_number-1)*20;
 FOR s IN
   SELECT p.ordinal,p.url_id,u.path FROM data.audit_link_page m
   JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=m.ordinal
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   WHERE m.workspace_id=w AND m.audit_id=a AND (m.relations&bit)<>0
   ORDER BY u.path COLLATE "C"
 LOOP
   SELECT count(*),jsonb_agg(jsonb_build_object(
     'source',jsonb_build_object('urlId',s.url_id,'path',s.path),
     'target',jsonb_build_object('urlId',t.url_id,'path',t.path),
     'emptyAnchor',g.empty_anchor,'targetNoindex',t.noindex,'canonical',t.canonical,
     'canonicalPath',t.canonical_path,'sourcePages',t.sources,'weak',t.weak,
     'status',t.status,'placement',g.placement,'count',g.amount,'anchor',g.anchor,'flags',g.flags,'requested',g.requested
   ) ORDER BY t.path COLLATE "C",g.placement,g.anchor COLLATE "C",g.requested COLLATE "C",g.flags,g.empty_anchor)
   INTO size,chunk
   FROM (
     SELECT e.dst,e.placement,occ.anchor,CASE WHEN http_measured THEN occ.requested END AS requested,occ.flags,
       CASE WHEN current_parser THEN coalesce(occ.empty_anchor,false) END AS empty_anchor,count(*) AS amount
     FROM data.graph e
     CROSS JOIN LATERAL (
       SELECT e.flags,e.anchor,e.requested,e.empty_anchor
       UNION ALL SELECT (x->>'flags')::smallint,x->>'anchor',x->>'requested',(x->>'emptyAnchor')::boolean FROM jsonb_array_elements(e.extra) x
     ) occ
     WHERE e.workspace_id=w AND e.audit_id=a AND e.src=s.ordinal AND (area IS NULL OR e.placement=area)
     GROUP BY 1,2,3,4,5,6
   ) g
   CROSS JOIN LATERAL (
     SELECT q.url_id,u.path,CASE WHEN http_measured THEN q.status END AS status,
       CASE WHEN current_parser THEN (q.facts->>'noindex')::boolean END AS noindex,
       CASE WHEN q.facts#>>'{technical,canonical}' IN ('internal','external')
         THEN q.facts#>>'{technical,canonical}' END AS canonical,
       q.facts#>>'{technical,canonicalPath}' AS canonical_path,m.sources,
       coalesce(m.sources=1 AND q.ordinal<>0 AND q.status=200,false) AND g.dst<>s.ordinal AS weak
     FROM data.audit_page q
     JOIN data.url_ref u ON u.workspace_id=w AND u.id=q.url_id
     JOIN data.audit_link_page m ON m.workspace_id=w AND m.audit_id=a AND m.ordinal=q.ordinal
     WHERE q.workspace_id=w AND q.audit_id=a AND q.ordinal=g.dst
   ) t
   WHERE CASE relation WHEN 'broken' THEN t.status>=400 WHEN 'nofollow' THEN (g.flags&1)=1
     WHEN 'sponsored' THEN (g.flags&2)=2 WHEN 'ugc' THEN (g.flags&4)=4
     WHEN 'redirect' THEN g.requested IS NOT NULL WHEN 'noindex' THEN t.noindex
     WHEN 'canonical' THEN t.canonical IS NOT NULL WHEN 'weak' THEN t.weak
     WHEN 'empty' THEN g.empty_anchor ELSE true END;
   IF size<=skip THEN skip := skip-size; CONTINUE; END IF;
   found_rows := found_rows||(SELECT jsonb_agg(v ORDER BY i) FROM jsonb_array_elements(chunk) WITH ORDINALITY c(v,i)
     WHERE i>skip AND i<=skip+wanted);
   wanted := wanted-least(size-skip,wanted);
   skip := 0;
   EXIT WHEN wanted=0;
 END LOOP;
 RETURN (r.listing->(coalesce(area,'all')||':'||relation))
   ||jsonb_build_object('focus',NULL,'rows',found_rows);
END $$;
REVOKE ALL ON FUNCTION data.insight_links(uuid,uuid,uuid,text,text,text,int,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.insight_links(uuid,uuid,uuid,text,text,text,int,text) TO cf_app;

-- Successor of audit_crawl_read.sql. A run with stored metrics reads the stored
-- click depth instead of walking the link network on every page of the log.
CREATE OR REPLACE FUNCTION data.crawl_log(w uuid,a uuid,newest boolean,after_key bigint,after_ord integer,size integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 n integer;
 known boolean;
 stored boolean;
 seen integer[];
 frontier integer[];
 reached integer[];
 d integer := 0;
 x integer;
 dir integer := CASE WHEN newest THEN -1 ELSE 1 END;
BEGIN
 IF newest IS NULL OR size IS NULL OR size NOT BETWEEN 1 AND 500 OR (after_key IS NULL)<>(after_ord IS NULL)
 THEN RAISE invalid_parameter_value; END IF;
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 SELECT count(*) INTO n FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a;
 SELECT NOT l.overflow INTO known FROM data.audit_link_run l WHERE l.workspace_id=w AND l.audit_id=a;
 stored := FOUND;
 IF NOT stored THEN
  known := n BETWEEN 1 AND 10000 AND (SELECT count(*) FROM (SELECT FROM data.graph g
    WHERE g.workspace_id=w AND g.audit_id=a LIMIT 500001) l)<=500000;
 END IF;
 IF known AND NOT stored THEN
  seen := array_fill(NULL::integer,ARRAY[n]);
  seen[1] := 0;
  frontier := ARRAY[0];
  WHILE cardinality(frontier)>0 LOOP
   d := d+1;
   SELECT coalesce(array_agg(DISTINCT g.dst),'{}') INTO reached FROM data.graph g
    WHERE g.workspace_id=w AND g.audit_id=a AND g.src=ANY(frontier) AND g.dst<>g.src;
   frontier := '{}';
   FOREACH x IN ARRAY reached LOOP
    IF x BETWEEN 0 AND n-1 AND seen[x+1] IS NULL THEN
     seen[x+1] := d;
     frontier := array_append(frontier,x);
    END IF;
   END LOOP;
  END LOOP;
 END IF;
 RETURN (WITH picked AS MATERIALIZED (
   SELECT p.ordinal,coalesce(p.fetched_at,0) AS k FROM data.audit_page p
   WHERE p.workspace_id=w AND p.audit_id=a AND (after_key IS NULL
     OR (dir*coalesce(p.fetched_at,0),dir*p.ordinal)>(dir*after_key,dir*after_ord))
   ORDER BY dir*coalesce(p.fetched_at,0),dir*p.ordinal LIMIT size+1
 ), shown AS (
   SELECT k.ordinal,k.k,row_number() OVER (ORDER BY dir*k.k,dir*k.ordinal) AS pos FROM picked k
 )
 SELECT jsonb_build_object(
   'total',n,
   'logged',(SELECT count(*) FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a AND p.fetched_at IS NOT NULL),
   'next',(SELECT s.k::text||'-'||s.ordinal FROM shown s WHERE s.pos=size AND EXISTS(SELECT FROM shown e WHERE e.pos>size)),
   'rows',coalesce(jsonb_agg(jsonb_build_object(
     'ordinal',p.ordinal,'urlId',p.url_id,'path',u.path,'status',p.status,'fetchedAt',p.fetched_at,
     'ms',coalesce(p.fetch_ms,CASE WHEN p.facts#>>'{technical,elapsed}' ~ '^[0-9]{1,8}$'
       THEN (p.facts#>>'{technical,elapsed}')::int END),
     'bytes',CASE WHEN p.facts#>>'{technical,bytes}' ~ '^[0-9]{1,9}$' THEN (p.facts#>>'{technical,bytes}')::int END,
     'depth',CASE WHEN known THEN CASE WHEN stored THEN m.depth::int ELSE seen[p.ordinal+1] END END,
     'tries',p.fetch_tries,'hops',p.fetch_hops,'rendered',p.rendered) ORDER BY s.pos),'[]'::jsonb))
 FROM shown s
 JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=s.ordinal
 JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
 LEFT JOIN data.audit_link_page m ON stored AND m.workspace_id=w AND m.audit_id=a AND m.ordinal=s.ordinal
 WHERE s.pos<=size);
END $$;
