-- The enriching domain profile (19 Dec 2026, docs/domain-profile.md). One profile
-- per organization, customer and domain. Every website of the customer reads and
-- feeds it, other customers and organizations never do. Saved market documents stay
-- the immutable raw source. Each one becomes a dated observation with its source,
-- cost, rows and partial flag. Figures and merged lists are derived from them and can
-- always be rebuilt. Search modules count per market, link modules worldwide.

CREATE TABLE data.domain_profile (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 domain text NOT NULL,
 created_at bigint NOT NULL,
 updated_at bigint NOT NULL,
 generation integer NOT NULL DEFAULT 0,
 stale boolean NOT NULL DEFAULT false,
 CONSTRAINT domain_profile_key UNIQUE (organization_id,customer_id,domain),
 CONSTRAINT domain_profile_customer FOREIGN KEY (organization_id,customer_id)
   REFERENCES app.customer(organization_id,id) ON DELETE CASCADE,
 CONSTRAINT domain_profile_bound CHECK (
   length(domain) BETWEEN 3 AND 253 AND domain=lower(domain) AND updated_at>=created_at AND generation>=0)
);

-- One row per saved market document. Only the order columns, erasure and
-- compaction change after the insert.
CREATE TABLE data.domain_observation (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 profile_id uuid NOT NULL REFERENCES data.domain_profile(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 document_id uuid NOT NULL,
 kind text NOT NULL,
 module text NOT NULL,
 market_key text NOT NULL,
 rival text,
 domains text[],
 observed_day text NOT NULL,
 fetched_at bigint NOT NULL,
 source text NOT NULL,
 label text NOT NULL,
 rows integer NOT NULL,
 total integer,
 partial boolean NOT NULL,
 row_limit integer,
 order_id uuid,
 orders integer NOT NULL DEFAULT 0,
 charged_cents integer NOT NULL DEFAULT 0,
 external_usd numeric,
 simulated boolean,
 erased_at bigint,
 compacted_at bigint,
 CONSTRAINT domain_observation_document UNIQUE (workspace_id,document_id),
 CONSTRAINT domain_observation_bound CHECK (
   kind IN ('domainSnapshot','domainReport','linkReport','marketLinks')
   AND module IN ('ranked','paid','totals','history','pages','rivals','gap','linkTotals','anchors','referrers',
     'linkPages','linkHistory','linkDays','linkChanges','linkGap','links')
   AND length(market_key) BETWEEN 1 AND 120 AND observed_day ~ '^\d{4}-\d{2}-\d{2}$'
   AND source IN ('purchase','library') AND length(label)<=64 AND rows>=0 AND (total IS NULL OR total>=0)
   AND (row_limit IS NULL OR row_limit>=0) AND orders>=0 AND charged_cents>=0
   AND (domains IS NULL OR cardinality(domains) BETWEEN 1 AND 10))
);
CREATE INDEX domain_observation_series ON data.domain_observation(profile_id,module,market_key,observed_day DESC);
CREATE INDEX domain_observation_site ON data.domain_observation(workspace_id,observed_day DESC);

-- Figures, one value per observation, metric and day. History modules add one
-- row per month, daily link series one per day.
CREATE TABLE data.domain_metric (
 observation_id uuid NOT NULL REFERENCES data.domain_observation(id) ON DELETE CASCADE,
 profile_id uuid NOT NULL,
 metric text NOT NULL,
 market_key text NOT NULL,
 day text NOT NULL,
 value numeric NOT NULL,
 CONSTRAINT domain_metric_pk PRIMARY KEY (observation_id,metric,day),
 CONSTRAINT domain_metric_bound CHECK (length(metric) BETWEEN 1 AND 64 AND day ~ '^\d{4}-\d{2}-\d{2}$')
);
CREATE INDEX domain_metric_series ON data.domain_metric(profile_id,metric,market_key,day DESC);

-- Merged lists: keywords, pages, rivals, gaps, anchors, referring domains, linked
-- pages and links. The first sighting never moves forward, the last never back.
-- lost needs a complete observation or a loss date of the supplier, otherwise
-- an entry missing from the newest excerpt is outside_latest_sample.
CREATE TABLE data.domain_entity (
 profile_id uuid NOT NULL REFERENCES data.domain_profile(id) ON DELETE CASCADE,
 kind text NOT NULL,
 market_key text NOT NULL,
 scope text NOT NULL DEFAULT '',
 key text NOT NULL,
 first_seen text NOT NULL,
 last_seen text NOT NULL,
 seen_count integer NOT NULL,
 last_observation_id uuid NOT NULL,
 state text NOT NULL,
 lost_day text,
 value jsonb NOT NULL,
 CONSTRAINT domain_entity_pk PRIMARY KEY (profile_id,kind,market_key,scope,key),
 CONSTRAINT domain_entity_bound CHECK (
   kind IN ('keyword','paidKeyword','gapKeyword','page','rival','anchor','referrer','linkPage','linkGap','link')
   AND length(key)<=2100 AND first_seen<=last_seen AND seen_count>=1
   AND state IN ('current','outside_latest_sample','lost') AND jsonb_typeof(value)='object')
);
CREATE INDEX domain_entity_lookup ON data.domain_entity(market_key,key) WHERE kind IN ('keyword','gapKeyword');

ALTER TABLE data.domain_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.domain_profile FORCE ROW LEVEL SECURITY;
ALTER TABLE data.domain_observation ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.domain_observation FORCE ROW LEVEL SECURITY;
ALTER TABLE data.domain_metric ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.domain_metric FORCE ROW LEVEL SECURITY;
ALTER TABLE data.domain_entity ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.domain_entity FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.domain_profile TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.domain_observation TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.domain_metric TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.domain_entity TO cf_migrate USING (true) WITH CHECK (true);

-- The module of a saved document and its market. Link modules read the global index.
CREATE FUNCTION data.domain_module(label text,body jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE label
   WHEN 'domainReport' THEN body#>>'{report,type}'
   WHEN 'linkReport' THEN body#>>'{report,type}'
   WHEN 'marketLinks' THEN 'links'
   WHEN 'domainSnapshot' THEN CASE WHEN body->>'delivery'='purchase' AND body->>'source'='Paid keywords'
     THEN 'paid' ELSE 'ranked' END END
$$;
CREATE FUNCTION data.domain_market(label text,body jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN label='linkReport' OR (label='marketLinks' AND body->'globalLinks'='true'::jsonb) THEN 'global'
   -- A saved or imported link list without a market belongs to the worldwide index.
   WHEN label='marketLinks' AND body#>>'{market,market}' IS NULL THEN 'global'
   WHEN body#>>'{market,market}' IS NULL OR body#>>'{market,language}' IS NULL THEN NULL
   ELSE lower(body#>>'{market,market}')||'-'||(body#>>'{market,language}')
     ||CASE WHEN coalesce(body#>>'{market,device}','desktop')<>'desktop' THEN '-'||(body#>>'{market,device}') ELSE '' END
     ||CASE WHEN body#>>'{market,location}' IS NOT NULL THEN '@'||(body#>>'{market,location}') ELSE '' END END
$$;
-- Link modules need backlinks, every other module keyword research.
CREATE FUNCTION data.domain_feature(module text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN module IN ('linkTotals','anchors','referrers','linkPages','linkHistory','linkDays','linkChanges',
   'linkGap','links') THEN 'backlinks' ELSE 'keywords' END
$$;
CREATE FUNCTION data.domain_entity_kind(module text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE module WHEN 'ranked' THEN 'keyword' WHEN 'paid' THEN 'paidKeyword' WHEN 'gap' THEN 'gapKeyword'
   WHEN 'pages' THEN 'page' WHEN 'rivals' THEN 'rival' WHEN 'anchors' THEN 'anchor'
   WHEN 'referrers' THEN 'referrer' WHEN 'linkPages' THEN 'linkPage' WHEN 'linkGap' THEN 'linkGap'
   WHEN 'links' THEN 'link' END
$$;

-- Freshness per module (core/src/domain-profile.ts keeps the same numbers). Labs
-- modules 14 days for the own domain and 30 for others, link modules 7 days, daily
-- series 1 day, monthly histories until the month changes.
CREATE FUNCTION data.domain_fresh(module text,own boolean,day text,today text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
   WHEN module IN ('history','linkHistory') THEN left(day,7)=left(today,7)
   WHEN module IN ('linkDays','linkChanges') THEN day=today
   WHEN data.domain_feature(module)='backlinks' THEN day::date>today::date-7
   ELSE day::date>today::date-CASE WHEN own THEN 14 ELSE 30 END END
$$;

-- Rows of a document as merged list entries: key, values and a supplier loss date.
CREATE FUNCTION data.domain_entity_rows(module text,target text,items jsonb)
RETURNS TABLE(key text,value jsonb,lost text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT ON (x.key) x.key,x.value,x.lost FROM (
   SELECT data.rank_fold(lower(r->>'phrase')) AS key,
     jsonb_strip_nulls(jsonb_build_object('phrase',r->'phrase','position',h.hit->'position',
       'absolute',h.hit->'absolute','url',h.hit->'url','authority',h.hit->'authority','change',h.hit->'change',
       'links',h.hit->'links','traffic',r->'traffic','stats',r->'stats','serpTypes',r->'serpTypes',
       'serpLinks',r->'serpLinks')) AS value,
     NULL::text AS lost
   FROM jsonb_array_elements(items) r
   LEFT JOIN LATERAL (
     SELECT y AS hit FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r->CASE WHEN module='paid' THEN 'paid' ELSE 'organic' END)='array'
       THEN r->CASE WHEN module='paid' THEN 'paid' ELSE 'organic' END ELSE '[]'::jsonb END) y
     WHERE data.rank_is_own(data.rank_host(y->>'url'),target) ORDER BY (y->>'position')::numeric LIMIT 1) h ON true
   WHERE module IN ('ranked','paid') AND jsonb_typeof(r->'phrase')='string'
   UNION ALL
   SELECT data.rank_fold(lower(r->>'phrase')),r,NULL FROM jsonb_array_elements(items) r
   WHERE module='gap' AND jsonb_typeof(r->'phrase')='string'
   UNION ALL
   SELECT r->>'url',r,NULL FROM jsonb_array_elements(items) r
   WHERE module IN ('pages','linkPages') AND jsonb_typeof(r->'url')='string'
   UNION ALL
   SELECT r->>'domain',r,NULL FROM jsonb_array_elements(items) r
   WHERE module IN ('rivals','referrers','linkGap') AND jsonb_typeof(r->'domain')='string'
   UNION ALL
   SELECT lower(coalesce(r->>'anchor','')),r,NULL FROM jsonb_array_elements(items) r WHERE module='anchors'
   UNION ALL
   SELECT (r->>'from')||' '||(r->>'to'),r,CASE WHEN r->>'lost' ~ '^\d{4}-\d{2}-\d{2}$' THEN r->>'lost' END
   FROM jsonb_array_elements(items) r
   WHERE module='links' AND jsonb_typeof(r->'from')='string' AND jsonb_typeof(r->'to')='string'
 ) x WHERE x.key IS NOT NULL AND length(x.key)<=2100 AND jsonb_typeof(x.value)='object'
 ORDER BY x.key
$$;

CREATE FUNCTION data.domain_items(label text,body jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN jsonb_typeof(v)='array' THEN v ELSE '[]'::jsonb END FROM (SELECT CASE label
   WHEN 'marketLinks' THEN body->'links' WHEN 'domainSnapshot' THEN body->'rows' ELSE body#>'{report,rows}' END AS v) x
$$;

-- Applies one observation to the merged lists. Replaying observations in date
-- order gives the same result as applying them as they arrive.
CREATE FUNCTION data.domain_entities_add(oid uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE o data.domain_observation; doc data.document; target text; ek text; complete boolean;
BEGIN
 SELECT * INTO STRICT o FROM data.domain_observation WHERE id=oid;
 ek:=data.domain_entity_kind(o.module);
 IF ek IS NULL OR o.erased_at IS NOT NULL THEN RETURN; END IF;
 SELECT * INTO doc FROM data.document d WHERE d.workspace_id=o.workspace_id AND d.id=o.document_id;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT p.domain INTO STRICT target FROM data.domain_profile p WHERE p.id=o.profile_id;
 INSERT INTO data.domain_entity AS e(profile_id,kind,market_key,scope,key,first_seen,last_seen,seen_count,
   last_observation_id,state,lost_day,value)
 SELECT o.profile_id,ek,o.market_key,coalesce(o.rival,''),r.key,o.observed_day,o.observed_day,1,o.id,
   CASE WHEN r.lost IS NOT NULL THEN 'lost' ELSE 'current' END,r.lost,r.value
 FROM data.domain_entity_rows(o.module,target,data.domain_items(o.kind,doc.body)) r
 ON CONFLICT ON CONSTRAINT domain_entity_pk DO UPDATE SET
   first_seen=least(e.first_seen,excluded.first_seen),
   last_seen=greatest(e.last_seen,excluded.last_seen),
   seen_count=e.seen_count+1,
   last_observation_id=CASE WHEN excluded.last_seen>=e.last_seen THEN excluded.last_observation_id ELSE e.last_observation_id END,
   state=CASE WHEN excluded.last_seen>=e.last_seen THEN excluded.state ELSE e.state END,
   lost_day=CASE WHEN excluded.last_seen>=e.last_seen THEN excluded.lost_day ELSE e.lost_day END,
   value=CASE WHEN excluded.last_seen>=e.last_seen THEN excluded.value ELSE e.value END;
 -- Only the newest observation of a series decides what is missing. A pool
 -- filter only asks for named domains, so it never proves an absence.
 IF o.domains IS NOT NULL OR EXISTS(SELECT FROM data.domain_observation x WHERE x.profile_id=o.profile_id
     AND x.module=o.module AND x.market_key=o.market_key AND x.rival IS NOT DISTINCT FROM o.rival
     AND x.domains IS NULL AND x.erased_at IS NULL AND x.id<>o.id
     AND (x.observed_day,x.fetched_at,x.id)>(o.observed_day,o.fetched_at,o.id)) THEN RETURN; END IF;
 complete:=NOT o.partial AND coalesce(o.total,o.rows)<=o.rows;
 UPDATE data.domain_entity e SET state=CASE WHEN complete THEN 'lost' ELSE 'outside_latest_sample' END,
   lost_day=CASE WHEN complete THEN coalesce(e.lost_day,o.observed_day) END
 WHERE e.profile_id=o.profile_id AND e.kind=ek AND e.market_key=o.market_key AND e.scope=coalesce(o.rival,'')
   AND e.last_observation_id<>o.id AND e.last_seen<=o.observed_day
   AND e.state IN ('current','outside_latest_sample') AND (complete OR e.state='current');
END $$;

-- Order, cost and simulation flag of the purchases that delivered a document.
-- An identical repeat purchase adds its cost to the same observation.
CREATE FUNCTION data.domain_costs(oid uuid) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE data.domain_observation o SET order_id=x.first_order,orders=x.n,charged_cents=x.charged,
   external_usd=x.usd,row_limit=x.row_limit,simulated=x.simulated
 FROM (
   SELECT (array_agg(j.id ORDER BY j.accepted_at,j.id))[1] AS first_order,count(*)::integer AS n,
     coalesce(sum(j.charged),0)::integer AS charged,
     sum(CASE WHEN j.receipt->>'externalUsd' ~ '^\d{1,9}(\.\d{1,12})?$' THEN (j.receipt->>'externalUsd')::numeric END) AS usd,
     max(CASE WHEN j.plan->>'rows' ~ '^\d{1,6}$' THEN (j.plan->>'rows')::integer END) AS row_limit,
     bool_or(j.plan->'simulated'='true'::jsonb) AS simulated
   FROM data.domain_observation y
   JOIN jobs.market_order j ON j.workspace_id=y.workspace_id AND j.document_id=y.document_id AND j.state='complete'
   WHERE y.id=oid
 ) x WHERE o.id=oid AND x.n>0
$$;

-- Organic competitors of an own domain become suggestions in the pool of each
-- website of the customer with that domain. A dismissed host stays hidden.
CREATE FUNCTION data.domain_suggest(oid uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record;
BEGIN
 FOR r IN
   SELECT s.id AS site,data.rank_host('https://'||(x.row->>'domain')) AS host,o.fetched_at
   FROM data.domain_observation o
   JOIN data.domain_profile p ON p.id=o.profile_id
   JOIN app.workspace s ON s.organization_id=p.organization_id AND s.customer_id=p.customer_id
     AND data.rank_host('https://'||s.domain)=data.rank_host('https://'||p.domain)
   JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id
   CROSS JOIN LATERAL (
     SELECT y AS row FROM jsonb_array_elements(data.domain_items(d.kind,d.body)) y
     WHERE jsonb_typeof(y->'domain')='string'
     ORDER BY CASE WHEN jsonb_typeof(y->'intersections')='number' THEN (y->>'intersections')::numeric END DESC NULLS LAST,
       y->>'domain' LIMIT 20) x
   WHERE o.id=oid AND o.module='rivals' AND o.domains IS NULL AND o.erased_at IS NULL
   ORDER BY s.id,host
 LOOP
   PERFORM data.competitor_name(r.site,r.host,'research','suggested',NULL,r.fetched_at);
 END LOOP;
END $$;

-- Turns one saved market document into an observation with figures and list
-- entries. Repeated calls keep the first observation.
CREATE FUNCTION data.domain_observe(w uuid,doc uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d data.document; a app.workspace; pid uuid; oid uuid; target text; day text; mod text; mk text;
 items jsonb; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT * INTO d FROM data.document x WHERE x.workspace_id=w AND x.id=doc
   AND x.kind IN ('domainSnapshot','domainReport','linkReport','marketLinks');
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
   observed_day,fetched_at,source,label,rows,total,partial)
 VALUES(pid,w,doc,d.kind,mod,mk,d.body#>>'{report,rival}',
   CASE WHEN jsonb_typeof(d.body#>'{report,domains}')='array'
     THEN ARRAY(SELECT jsonb_array_elements_text(d.body#>'{report,domains}')) END,
   day,d.created_at,CASE WHEN d.body->>'delivery'='purchase' THEN 'purchase' ELSE 'library' END,
   left(coalesce(d.body->>'source',''),64),jsonb_array_length(items),
   CASE WHEN jsonb_typeof(d.body->'total')='number' THEN (d.body->>'total')::integer END,
   coalesce(d.body->'partial'='true'::jsonb,true))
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

-- Rebuilds the merged lists of a profile from its remaining documents. Entries
-- whose newest sighting lies in a compacted document keep their merged state.
CREATE FUNCTION data.domain_rebuild(pid uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record;
BEGIN
 DELETE FROM data.domain_entity e WHERE e.profile_id=pid AND NOT EXISTS(
   SELECT FROM data.domain_observation o JOIN app.workspace a ON a.id=o.workspace_id
   JOIN data.domain_profile p ON p.id=o.profile_id AND p.organization_id=a.organization_id AND p.customer_id=a.customer_id
   WHERE o.id=e.last_observation_id AND o.compacted_at IS NOT NULL AND o.erased_at IS NULL);
 FOR r IN SELECT o.id FROM data.domain_observation o JOIN app.workspace a ON a.id=o.workspace_id
   JOIN data.domain_profile p ON p.id=o.profile_id AND p.organization_id=a.organization_id AND p.customer_id=a.customer_id
   WHERE o.profile_id=pid AND o.erased_at IS NULL AND o.compacted_at IS NULL
   ORDER BY o.observed_day,o.fetched_at,o.id LOOP
   PERFORM data.domain_entities_add(r.id);
 END LOOP;
 UPDATE data.domain_profile SET generation=generation+1,stale=false WHERE id=pid;
END $$;

CREATE FUNCTION data.domain_document() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o data.domain_observation;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF TG_OP='INSERT' THEN
   PERFORM data.domain_observe(NEW.workspace_id,NEW.id);
   RETURN NULL;
 END IF;
 IF TG_OP='UPDATE' AND OLD.body IS NOT DISTINCT FROM NEW.body AND OLD.kind=NEW.kind THEN RETURN NULL; END IF;
 SELECT * INTO o FROM data.domain_observation WHERE workspace_id=OLD.workspace_id AND document_id=OLD.id;
 IF FOUND THEN
   IF TG_OP='DELETE' AND current_setting('cf.domain_compact',true)='on' THEN
     UPDATE data.domain_observation SET compacted_at=at_ms WHERE id=o.id;
     RETURN NULL;
   END IF;
   -- A person erased the document. Its figures go, the dated observation stays
   -- marked so the list of earlier fetches can say so. An edit starts over.
   IF TG_OP='UPDATE' THEN
     DELETE FROM data.domain_observation WHERE id=o.id;
   ELSE
     DELETE FROM data.domain_metric WHERE observation_id=o.id;
     UPDATE data.domain_observation SET erased_at=at_ms WHERE id=o.id;
   END IF;
   IF EXISTS(SELECT FROM app.workspace WHERE id=OLD.workspace_id) THEN
     PERFORM data.domain_rebuild(o.profile_id);
   ELSE
     UPDATE data.domain_profile SET stale=true WHERE id=o.profile_id;
   END IF;
 END IF;
 IF TG_OP='UPDATE' THEN PERFORM data.domain_observe(NEW.workspace_id,NEW.id); END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER domain_document_added AFTER INSERT ON data.document FOR EACH ROW
 WHEN (NEW.kind IN ('domainSnapshot','domainReport','linkReport','marketLinks'))
 EXECUTE FUNCTION data.domain_document();
CREATE TRIGGER domain_document_changed AFTER DELETE OR UPDATE OF body,kind ON data.document FOR EACH ROW
 WHEN (OLD.kind IN ('domainSnapshot','domainReport','linkReport','marketLinks'))
 EXECUTE FUNCTION data.domain_document();

-- The receipt of a delivered purchase arrives after the document.
CREATE FUNCTION data.domain_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.domain_costs(o.id) FROM data.domain_observation o
 WHERE o.workspace_id=NEW.workspace_id AND o.document_id=NEW.document_id;
 RETURN NULL;
END $$;
CREATE TRIGGER domain_order AFTER UPDATE OF document_id,state ON jobs.market_order FOR EACH ROW
 WHEN (NEW.document_id IS NOT NULL AND NEW.state='complete'
   AND (OLD.document_id IS DISTINCT FROM NEW.document_id OR OLD.state IS DISTINCT FROM NEW.state))
 EXECUTE FUNCTION data.domain_order();

-- A website that moves to another customer or organization takes its documents
-- along. The old profile forgets them, the new one learns them.
CREATE FUNCTION data.domain_moved() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; previous uuid[];
BEGIN
 SELECT array_agg(DISTINCT profile_id) INTO previous FROM data.domain_observation WHERE workspace_id=NEW.id;
 DELETE FROM data.domain_observation WHERE workspace_id=NEW.id;
 FOR r IN SELECT unnest(coalesce(previous,'{}'::uuid[])) AS id LOOP
   PERFORM data.domain_rebuild(r.id);
 END LOOP;
 FOR r IN SELECT id FROM data.document WHERE workspace_id=NEW.id
   AND kind IN ('domainSnapshot','domainReport','linkReport','marketLinks')
   ORDER BY body->>'date',created_at,id LOOP
   PERFORM data.domain_observe(NEW.id,r.id);
 END LOOP;
 RETURN NULL;
END $$;
CREATE TRIGGER domain_moved AFTER UPDATE OF organization_id,customer_id ON app.workspace FOR EACH ROW
 WHEN (OLD.organization_id IS DISTINCT FROM NEW.organization_id OR OLD.customer_id IS DISTINCT FROM NEW.customer_id)
 EXECUTE FUNCTION data.domain_moved();

-- Retention: figures and observations 36 months, raw documents the ten newest
-- per module and everything younger than six months. Older documents are deleted,
-- their observation, figures and list entries stay. Documents still evidencing
-- work in the action center stay as well.
CREATE FUNCTION data.domain_maintain() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); compacted integer:=0;
BEGIN
 IF session_user NOT IN ('cf_worker','cf_migrate') THEN RAISE insufficient_privilege; END IF;
 DELETE FROM data.domain_observation WHERE fetched_at<at_ms-1096::bigint*86400000;
 DELETE FROM data.domain_entity
 WHERE last_seen<to_char((clock_timestamp() AT TIME ZONE 'UTC')::date-1096,'YYYY-MM-DD');
 PERFORM set_config('cf.domain_compact','on',true);
 FOR r IN
   SELECT x.workspace_id,x.document_id FROM (
     SELECT o.workspace_id,o.document_id,o.fetched_at,row_number() OVER (
       PARTITION BY o.profile_id,o.module,o.market_key,o.rival,o.domains
       ORDER BY o.observed_day DESC,o.fetched_at DESC,o.id) AS n
     FROM data.domain_observation o WHERE o.erased_at IS NULL AND o.compacted_at IS NULL) x
   WHERE x.n>10 AND x.fetched_at<at_ms-183::bigint*86400000
     AND NOT EXISTS(SELECT FROM data.data_evidence e WHERE e.workspace_id=x.workspace_id AND e.document_id=x.document_id)
   ORDER BY x.fetched_at LIMIT 500
 LOOP
   DELETE FROM data.document WHERE workspace_id=r.workspace_id AND id=r.document_id;
   compacted:=compacted+1;
 END LOOP;
 PERFORM set_config('cf.domain_compact','off',true);
 FOR r IN SELECT id FROM data.domain_profile WHERE stale ORDER BY updated_at LIMIT 50 LOOP
   PERFORM data.domain_rebuild(r.id);
 END LOOP;
 RETURN compacted;
END $$;

-- ------------------------------------------------------------------ readers
-- Every reader resolves the profile from the authenticated website: same
-- organization and customer. Search figures need keyword research, link
-- figures backlinks, both on the requesting website.
CREATE FUNCTION data.domain_visible(w uuid) RETURNS TABLE(organization_id uuid,customer_id uuid,words boolean,links boolean,manage boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.organization_id,a.customer_id,
   app.module_site('keywords',false) IS NOT DISTINCT FROM w,
   app.module_site('backlinks',false) IS NOT DISTINCT FROM w,
   app.preferences(w)->>'canManage'='true'
 FROM app.workspace a
 WHERE a.id=w AND a.organization_id=app.config('org')::uuid AND session_user='cf_app'
   AND app.config('credential')::jsonb->>'kind'='session'
   AND (app.module_site('keywords',false)=w OR app.module_site('backlinks',false)=w)
$$;

-- Observations of a domain the website may see, figures erased or not.
CREATE FUNCTION data.domain_seen(w uuid,target text) RETURNS SETOF data.domain_observation
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT o.* FROM data.domain_visible(w) v
 JOIN data.domain_profile p ON p.organization_id=v.organization_id AND p.customer_id=v.customer_id AND p.domain=lower(target)
 JOIN data.domain_observation o ON o.profile_id=p.id
 JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
 WHERE CASE WHEN data.domain_feature(o.module)='backlinks' THEN v.links ELSE v.words END
$$;

-- The newest known value of every figure, with its day and origin.
CREATE FUNCTION data.domain_latest(w uuid,target text)
RETURNS TABLE(metric text,market_key text,day text,value numeric,module text,source text,observed_day text,
 fetched_at bigint,own boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT ON (m.metric,m.market_key) m.metric,m.market_key,m.day,m.value,o.module,o.source,o.observed_day,
   o.fetched_at,o.workspace_id=w
 FROM data.domain_seen(w,target) o JOIN data.domain_metric m ON m.observation_id=o.id
 WHERE o.erased_at IS NULL
 ORDER BY m.metric,m.market_key,m.day DESC,o.fetched_at DESC,o.id
$$;

-- Time series of the named figures, one value per day, the newest fetch wins.
CREATE FUNCTION data.domain_series(w uuid,target text,names text[],market text)
RETURNS TABLE(metric text,market_key text,day text,value numeric,module text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT ON (m.metric,m.market_key,m.day) m.metric,m.market_key,m.day,m.value,o.module
 FROM data.domain_seen(w,target) o JOIN data.domain_metric m ON m.observation_id=o.id
 WHERE o.erased_at IS NULL AND m.metric=ANY(names) AND cardinality(names)<=40
   AND (market IS NULL OR m.market_key=market)
 ORDER BY m.metric,m.market_key,m.day,o.fetched_at DESC,o.id
$$;

-- One page of a merged list with first and last sighting.
CREATE FUNCTION data.domain_entities(w uuid,target text,entity text,market text,scoped text,size integer,skip integer)
RETURNS TABLE(market_key text,scope text,key text,first_seen text,last_seen text,seen_count integer,state text,
 lost_day text,value jsonb,total bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH v AS MATERIALIZED (SELECT * FROM data.domain_visible(w)),
 p AS MATERIALIZED (SELECT p.id FROM v JOIN data.domain_profile p ON p.organization_id=v.organization_id
   AND p.customer_id=v.customer_id AND p.domain=lower(target)
   WHERE CASE WHEN entity IN ('anchor','referrer','linkPage','linkGap','link') THEN v.links ELSE v.words END)
 SELECT e.market_key,e.scope,e.key,e.first_seen,e.last_seen,e.seen_count,e.state,e.lost_day,e.value,
   count(*) OVER () AS total
 FROM p JOIN data.domain_entity e ON e.profile_id=p.id AND e.kind=entity
 WHERE (market IS NULL OR e.market_key=market) AND (scoped IS NULL OR e.scope=scoped)
   AND size BETWEEN 1 AND 1000 AND skip BETWEEN 0 AND 100000
 ORDER BY (e.state='current') DESC,e.last_seen DESC,e.key
 LIMIT size OFFSET skip
$$;

-- Dated fetches of the domains this website fetched and of its own domain, from
-- every website of the customer. Amounts only for people who manage the website.
CREATE FUNCTION data.domain_observations(w uuid,target text,size integer)
RETURNS TABLE(id uuid,domain text,module text,market_key text,rival text,observed_day text,fetched_at bigint,
 source text,rows integer,total integer,partial boolean,charged_cents integer,own boolean,document_id uuid,
 kind text,erased boolean,compacted boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH v AS MATERIALIZED (SELECT * FROM data.domain_visible(w))
 SELECT o.id,p.domain,o.module,o.market_key,o.rival,o.observed_day,o.fetched_at,o.source,o.rows,o.total,o.partial,
   CASE WHEN v.manage THEN o.charged_cents END,o.workspace_id=w,
   CASE WHEN o.erased_at IS NULL AND o.compacted_at IS NULL THEN o.document_id END,o.kind,
   o.erased_at IS NOT NULL,o.compacted_at IS NOT NULL
 FROM v JOIN data.domain_profile p ON p.organization_id=v.organization_id AND p.customer_id=v.customer_id
 JOIN data.domain_observation o ON o.profile_id=p.id
 JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
 WHERE CASE WHEN data.domain_feature(o.module)='backlinks' THEN v.links ELSE v.words END
   AND size BETWEEN 1 AND 2000
   AND CASE WHEN target IS NOT NULL THEN p.domain=lower(target) ELSE
     p.domain=(SELECT data.rank_host('https://'||a.domain) FROM app.workspace a WHERE a.id=w)
     OR EXISTS(SELECT FROM data.domain_observation x WHERE x.profile_id=p.id AND x.workspace_id=w) END
 ORDER BY o.observed_day DESC,o.fetched_at DESC,o.id
 LIMIT size
$$;

-- The newest saved documents per domain, module and rival up to a day, from
-- every website of the customer. Erased and compacted documents are gone.
CREATE FUNCTION data.domain_documents(w uuid,targets text[],kinds text[],upto text,per integer)
RETURNS TABLE(workspace_id uuid,id uuid,kind text,body jsonb,updated_at bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH v AS MATERIALIZED (SELECT * FROM data.domain_visible(w)),
 ranked AS (
   SELECT d.workspace_id,d.id,d.kind,d.body,d.updated_at,row_number() OVER (
     PARTITION BY p.domain,o.kind,o.module,o.rival,o.domains,o.market_key
     ORDER BY o.observed_day DESC,d.updated_at DESC,(o.workspace_id=w) DESC,d.id) AS n
   FROM v JOIN data.domain_profile p ON p.organization_id=v.organization_id AND p.customer_id=v.customer_id
     AND p.domain=ANY(targets)
   JOIN data.domain_observation o ON o.profile_id=p.id AND o.kind=ANY(kinds) AND o.erased_at IS NULL
     AND o.compacted_at IS NULL AND o.observed_day<=upto
   JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
   JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id AND d.kind=o.kind
   WHERE CASE WHEN data.domain_feature(o.module)='backlinks' THEN v.links ELSE v.words END
     AND cardinality(targets) BETWEEN 1 AND 20 AND per BETWEEN 1 AND 200
 )
 SELECT r.workspace_id,r.id,r.kind,r.body,r.updated_at FROM ranked r WHERE r.n<=per
 ORDER BY r.body->>'date' DESC,r.updated_at DESC,r.id
$$;

-- One saved market document of another website of the customer, by its ID.
CREATE FUNCTION data.domain_document_of(w uuid,doc uuid,label text)
RETURNS TABLE(id uuid,kind text,title text,body jsonb,version integer,created_at bigint,updated_at bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.id,d.kind,d.title,d.body,d.version,d.created_at,d.updated_at
 FROM data.domain_visible(w) v
 JOIN data.domain_profile p ON p.organization_id=v.organization_id AND p.customer_id=v.customer_id
 JOIN data.domain_observation o ON o.profile_id=p.id AND o.document_id=doc AND o.kind=label
   AND o.erased_at IS NULL AND o.compacted_at IS NULL
 JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
 JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id AND d.kind=o.kind
 WHERE CASE WHEN data.domain_feature(o.module)='backlinks' THEN v.links ELSE v.words END
 ORDER BY (o.workspace_id=w) DESC,o.fetched_at DESC LIMIT 1
$$;

-- Keyword figures of the profiles for saved keywords of a website: volume,
-- difficulty, intent and result page types with their day. The keyword
-- library fills only gaps with them, measured values always win.
CREATE FUNCTION data.domain_keyword_stats(w uuid,ids uuid[])
RETURNS TABLE(keyword_id uuid,observed_at bigint,value jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH v AS MATERIALIZED (SELECT * FROM data.domain_visible(w) WHERE words),
 p AS MATERIALIZED (SELECT p.id FROM v JOIN data.domain_profile p ON p.organization_id=v.organization_id
   AND p.customer_id=v.customer_id)
 SELECT DISTINCT ON (k.id) k.id,(extract(epoch FROM e.last_seen::date)*1000)::bigint,
   (e.value->'stats')||CASE WHEN jsonb_typeof(e.value->'serpTypes')='array'
     THEN jsonb_build_object('serpTypes',e.value->'serpTypes') ELSE '{}'::jsonb END
 FROM data.keyword k
 JOIN data.domain_entity e ON e.kind IN ('keyword','gapKeyword') AND e.profile_id IN (SELECT id FROM p)
   AND e.market_key=lower(k.market)||'-'||k.language AND e.key=data.rank_fold(k.normalized)
 WHERE k.workspace_id=w AND EXISTS(SELECT FROM v) AND k.location='' AND (ids IS NULL OR k.id=ANY(ids))
   AND jsonb_typeof(e.value->'stats')='object'
 ORDER BY k.id,e.last_seen DESC,(e.kind='keyword') DESC
$$;

REVOKE ALL ON FUNCTION data.domain_module(text,jsonb),data.domain_market(text,jsonb),data.domain_feature(text),
 data.domain_entity_kind(text),data.domain_fresh(text,boolean,text,text),data.domain_entity_rows(text,text,jsonb),
 data.domain_items(text,jsonb),data.domain_entities_add(uuid),data.domain_costs(uuid),data.domain_suggest(uuid),
 data.domain_observe(uuid,uuid),data.domain_rebuild(uuid),data.domain_document(),data.domain_order(),
 data.domain_moved(),data.domain_maintain(),data.domain_visible(uuid),data.domain_seen(uuid,text),
 data.domain_latest(uuid,text),data.domain_series(uuid,text,text[],text),
 data.domain_entities(uuid,text,text,text,text,integer,integer),data.domain_observations(uuid,text,integer),
 data.domain_documents(uuid,text[],text[],text,integer),data.domain_document_of(uuid,uuid,text),
 data.domain_keyword_stats(uuid,uuid[]) FROM PUBLIC;
-- Keyword reads also run in worker jobs. There the profile adds nothing.
GRANT EXECUTE ON FUNCTION data.domain_maintain(),data.domain_keyword_stats(uuid,uuid[]) TO cf_worker;
GRANT EXECUTE ON FUNCTION data.domain_latest(uuid,text),data.domain_series(uuid,text,text[],text),
 data.domain_entities(uuid,text,text,text,text,integer,integer),data.domain_observations(uuid,text,integer),
 data.domain_documents(uuid,text[],text[],text,integer),data.domain_document_of(uuid,uuid,text),
 data.domain_keyword_stats(uuid,uuid[]) TO cf_app;

-- ------------------------------------------------------------------ reuse
-- Reuse reads the profile of the customer instead of the documents of one
-- website and compares the day of the observation with the freshness of the
-- module instead of the period the caller chose. sameDay blocks a second
-- purchase of the same module on the same day. A pool filter is its own module.
CREATE OR REPLACE FUNCTION jobs.reusable_market(w uuid,terms jsonb) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH q AS (
   SELECT terms->'report' AS report,(terms->>'rows')::integer AS wanted,lower(terms#>>'{selection,domain}') AS target,
     CASE WHEN terms ? 'report' THEN terms#>>'{report,type}'
       WHEN terms#>>'{selection,kind}'='marketLinks' THEN 'links' ELSE 'ranked' END AS module,
     data.domain_market('domainSnapshot',jsonb_build_object('market',terms#>'{selection,market}')) AS market,
     CASE WHEN jsonb_typeof(terms#>'{report,domains}')='array'
       THEN ARRAY(SELECT jsonb_array_elements_text(terms#>'{report,domains}')) END AS domains,
     coalesce(terms->'sameDay'='true'::jsonb,false) AS same_day,terms ? 'pricing' AS direct,
     -- The reference day is today, or the end of an earlier requested period.
     least(to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD'),
       coalesce(terms#>>'{selection,to}','9999-12-31')) AS today
 ), k AS (
   SELECT q.*,a.organization_id,a.customer_id,
     data.rank_is_own(data.rank_host('https://'||q.target),data.rank_host('https://'||a.domain))
       OR data.rank_is_own(data.rank_host('https://'||a.domain),data.rank_host('https://'||q.target)) AS own
   FROM q JOIN app.workspace a ON a.id=w
 )
 SELECT o.document_id FROM k
 JOIN data.domain_profile p ON p.organization_id=k.organization_id AND p.customer_id=k.customer_id AND p.domain=k.target
 JOIN data.domain_observation o ON o.profile_id=p.id AND o.module=k.module
 JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=k.organization_id AND s.customer_id=k.customer_id
 JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id AND d.kind=o.kind
 WHERE o.erased_at IS NULL AND o.compacted_at IS NULL
   AND CASE WHEN k.module='links' THEN (k.direct AND o.market_key='global') OR (NOT k.direct AND o.market_key IN (k.market,'global'))
     WHEN data.domain_feature(k.module)='backlinks' THEN o.market_key='global'
     ELSE o.market_key=k.market END
   AND o.rival IS NOT DISTINCT FROM k.report->>'rival'
   AND o.domains IS NOT DISTINCT FROM k.domains
   AND o.observed_day<=k.today
   AND CASE WHEN k.same_day THEN o.observed_day=k.today ELSE data.domain_fresh(o.module,k.own,o.observed_day,k.today) END
   -- Enough rows: delivered, complete, or bought with at least the wanted quantity.
   AND (o.rows>=k.wanted OR (NOT o.partial AND coalesce(o.total,o.rows)<=o.rows)
     OR (o.row_limit>=k.wanted AND (k.report IS NULL OR NOT o.partial))
     OR (k.report IS NULL AND o.source='library'))
   AND CASE WHEN k.report IS NOT NULL OR (k.module='links' AND k.direct) THEN o.source='purchase' AND EXISTS(
       SELECT FROM jobs.market_order j WHERE j.workspace_id=o.workspace_id AND j.document_id=o.document_id
         AND j.organization_id=k.organization_id AND j.customer_id=k.customer_id
         AND (j.plan ? 'pricing')=k.direct
         AND (k.report IS NULL OR (j.plan->'report' IS NOT DISTINCT FROM k.report AND j.plan->'simulated'=terms->'simulated')))
     ELSE true END
 ORDER BY o.observed_day DESC,(o.workspace_id=w) DESC,o.fetched_at DESC,o.document_id LIMIT 1
$$;

-- Same offer as purchase_slots.sql. Reuse spans the customer, an open order of
-- the same module on another website of the customer counts as pending, and a
-- refresh of a module bought today returns today's copy instead of a new offer.
CREATE OR REPLACE FUNCTION jobs.offer_market(w uuid,terms jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s jsonb:=terms->'selection'; team uuid:=app.config('org')::uuid; who text:=app.config('actor');
 customer uuid; at_ms bigint; expiry bigint; doc uuid; pending boolean; oid uuid:=gen_random_uuid(); price integer:=0;
BEGIN
 PERFORM app.lock_module(w,data.document_module(s->>'kind'));
 PERFORM app.lock_management(w,false);
 SELECT customer_id INTO STRICT customer FROM app.workspace WHERE id=w AND organization_id=team;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 expiry:=least(at_ms+300000,(terms->>'validUntil')::bigint);
 IF expiry<=at_ms OR ((terms->>'simulated')::boolean AND NOT billing.test_profile()) THEN RETURN NULL; END IF;
 SELECT EXISTS(SELECT FROM jobs.market_order o WHERE o.organization_id=team AND o.customer_id=customer
    AND o.purchase_key=terms->>'key' AND o.state IN ('queued','checking','unresolved')) INTO pending;
 doc:=jobs.reusable_market(w,CASE WHEN (terms->>'refresh')::boolean THEN terms||'{"sameDay":true}'::jsonb ELSE terms END);
 IF NOT pending AND doc IS NULL THEN
   DELETE FROM jobs.market_order WHERE workspace_id=w AND state='quoted' AND expires_at<=at_ms;
   IF (SELECT count(*) FROM jobs.market_order WHERE workspace_id=w AND actor=who AND state='quoted')>=100
     THEN RETURN '{"error":"quotes_open"}'::jsonb; END IF;
   price:=(terms->>'maximumCents')::integer;
   INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,access_stamp,
      modules_stamp,scope_key,purchase_key,plan,kind,state,price,price_version,created_at,expires_at)
   VALUES(oid,w,team,customer,app.config('epoch')::uuid,who,app.session_digest(),app.config('stamp'),
      app.module_stamp(team),terms->>'scope',terms->>'key',terms,s->>'kind','quoted',price,
      (terms->>'priceVersion')::int,at_ms,expiry);
 END IF;
 RETURN jsonb_build_object('id',oid,'domain',s->'domain','kind',s->'kind','host',terms->'host',
   'simulated',terms->'simulated','priceVersion',terms->'priceVersion','maximumCents',price,
   'expiresAt',expiry,'rows',terms->'rows','documentId',doc,'pending',pending,
   'availableCents',jobs.market_available(w,team,customer,who,terms,at_ms))
   || CASE WHEN EXISTS(SELECT FROM data.domain_observation o JOIN app.workspace a ON a.id=o.workspace_id
       AND a.organization_id=team AND a.customer_id=customer
     WHERE o.document_id=doc AND o.market_key='global' AND o.kind IN ('marketLinks','linkReport'))
     THEN '{"globalLinks":true}'::jsonb ELSE '{}'::jsonb END
   || CASE WHEN terms ? 'report' THEN jsonb_build_object('report',terms->'report') ELSE '{}'::jsonb END;
END $$;

-- Same delivery check as market_reports.sql. A pool filter must come back
-- with exactly the domains that were bought.
CREATE OR REPLACE FUNCTION jobs.publish_market(j jobs.market_order,doc uuid,fingerprint text,payload jsonb,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE selection jsonb:=j.plan->'selection'; report jsonb:=j.plan->'report';
 label text:=jobs.market_label(j.plan,j.kind); module boolean; items jsonb;
BEGIN
 IF doc IS NULL OR fingerprint IS NULL OR fingerprint !~ '^[0-9a-f]{64}$' THEN RAISE insufficient_privilege; END IF;
 module:=label IN ('domainReport','linkReport');
 IF report IS NULL AND payload->>'kind' IS DISTINCT FROM j.kind THEN RAISE insufficient_privilege; END IF;
 IF payload->>'kind' IS DISTINCT FROM label
    OR (module AND (payload#>'{report,type}' IS DISTINCT FROM report->'type'
      OR payload#>'{report,rival}' IS DISTINCT FROM report->'rival'
      OR payload#>'{report,domains}' IS DISTINCT FROM report->'domains'))
    OR (label='domainSnapshot' AND coalesce(payload->>'source'='Paid keywords',false)
      IS DISTINCT FROM coalesce(report->>'type'='paid',false))
 THEN RETURN false; END IF;
 items:=CASE label WHEN 'marketLinks' THEN payload->'links' WHEN 'domainSnapshot' THEN payload->'rows'
   ELSE payload#>'{report,rows}' END;
 IF (payload->>'delivery'='purchase' AND selection->>'kind'=j.kind
     AND (payload ? 'globalLinks')=(label='marketLinks' AND j.plan ? 'pricing')
     AND payload->'domain'=selection->'domain' AND payload->'market'=selection->'market'
     AND payload->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND pg_input_is_valid(payload->>'date','date')
     AND payload->>'date' BETWEEN selection->>'from' AND selection->>'to'
     AND payload->>'date'<=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD')
     AND jsonb_typeof(payload->'source')='string' AND length(btrim(payload->>'source')) BETWEEN 1 AND 64
     AND CASE WHEN module THEN NOT (payload ? 'origin') ELSE payload->>'origin' IN ('history','snapshot') END
     AND jsonb_typeof(payload->'partial')='boolean'
     AND jsonb_typeof(items)='array') IS DISTINCT FROM true
   THEN RAISE insufficient_privilege; END IF;
 IF (jsonb_array_length(items)<=(j.plan->>'rows')::integer) IS NOT TRUE
   OR (NOT module AND jsonb_array_length(items)=0 AND payload->'total' IS DISTINCT FROM '0'::jsonb)
   THEN RAISE insufficient_privilege; END IF;
 IF jobs.market_allowed(j) AND NOT EXISTS(SELECT FROM app.erasure
     WHERE digest=encode(sha256(convert_to('document:'||j.workspace_id||':'||doc,'UTF8')),'hex')) THEN
   INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
   VALUES(j.workspace_id,doc,label,(payload->>'source')||' · '||(payload->>'date'),payload,at_ms,at_ms,fingerprint)
   ON CONFLICT (workspace_id,id) DO NOTHING;
   IF FOUND OR EXISTS(SELECT FROM data.document d WHERE d.workspace_id=j.workspace_id AND d.id=doc
       AND d.kind=label AND d.fingerprint=$3 AND d.body=payload) THEN
     RETURN true;
   END IF;
 END IF;
 RETURN false;
END $$;

-- Takeover of every saved market document, oldest day first. Idempotent:
-- a document that already has an observation is skipped.
CREATE FUNCTION data.domain_backfill() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; n integer:=0;
BEGIN
 FOR r IN SELECT d.workspace_id,d.id FROM data.document d
   WHERE d.kind IN ('domainSnapshot','domainReport','linkReport','marketLinks')
     AND NOT EXISTS(SELECT FROM data.domain_observation o WHERE o.workspace_id=d.workspace_id AND o.document_id=d.id)
   ORDER BY d.body->>'date',d.created_at,d.id LOOP
   IF data.domain_observe(r.workspace_id,r.id) IS NOT NULL THEN n:=n+1; END IF;
 END LOOP;
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION data.domain_backfill() FROM PUBLIC;
SELECT data.domain_backfill();
