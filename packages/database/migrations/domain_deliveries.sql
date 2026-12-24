-- One delivery is one list, whatever its number of pages and days (docs/domain-checks.md).
-- A list taken over from a check has a page for every thousand rows. Reading, keeping,
-- deleting and exporting therefore count lists, not documents. Everything a website bought
-- itself is a list of one page and behaves as before.

-- Every saved page of the lists a website may read, with the figures of its whole list.
-- place 1 is the newest list of its series. Bodies stay out, they are large.
CREATE FUNCTION data.domain_lists(w uuid,targets text[],kinds text[],upto text)
RETURNS TABLE(workspace_id uuid,document_id uuid,profile_id uuid,kind text,module text,market_key text,simulated boolean,
 source text,list uuid,page integer,ordinal bigint,list_day text,list_at bigint,parts integer,stored bigint,total integer,whole boolean,place bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH v AS MATERIALIZED (SELECT * FROM data.domain_visible(w)),
 seen AS (
   SELECT o.*,p.domain AS target,d.updated_at,coalesce(o.delivery,o.document_id) AS lid,coalesce(o.page,1) AS sheet
   FROM v JOIN data.domain_profile p ON p.organization_id=v.organization_id AND p.customer_id=v.customer_id
     AND p.domain=ANY(targets)
   JOIN data.domain_observation o ON o.profile_id=p.id AND o.kind=ANY(kinds) AND o.erased_at IS NULL
     AND o.compacted_at IS NULL AND o.observed_day<=upto
   JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
   JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id AND d.kind=o.kind
   WHERE data.market_source(w,o) AND CASE WHEN data.domain_feature(o.module)='backlinks' THEN v.links ELSE v.words END
     AND cardinality(targets) BETWEEN 1 AND 20
 ), sized AS (
   SELECT s.*,max(s.observed_day) OVER l AS newest_day,max(s.updated_at) OVER l AS newest_at,(count(*) OVER l)::integer AS sheets,
     max(s.sheet) OVER l AS last_sheet,sum(s.rows) OVER l AS held,max(s.total) OVER l AS known,
     first_value(s.partial) OVER (PARTITION BY s.profile_id,s.module,s.workspace_id,s.lid ORDER BY s.sheet DESC) AS open_end
   FROM seen s WINDOW l AS (PARTITION BY s.profile_id,s.module,s.workspace_id,s.lid)
 )
 SELECT z.workspace_id,z.document_id,z.profile_id,z.kind,z.module,z.market_key,z.simulated,z.source,z.lid,z.sheet,
   row_number() OVER (PARTITION BY z.profile_id,z.module,z.workspace_id,z.lid ORDER BY z.sheet,z.document_id),
   z.newest_day,z.newest_at,z.sheets,z.held,z.known,
   -- A page that is missing in between makes a list an excerpt too.
   CASE WHEN z.delivery IS NULL THEN NOT z.partial
     ELSE z.sheets=z.last_sheet AND (NOT z.open_end OR coalesce(z.held>=z.known,false)) END,
   dense_rank() OVER (PARTITION BY z.target,z.kind,z.module,z.rival,z.domains,z.market_key
     ORDER BY z.newest_day DESC,z.newest_at DESC,(z.workspace_id=w) DESC,z.lid,z.workspace_id)
 FROM sized z
$$;

-- As in domain_months.sql and market_channels.sql, but per counts lists. The newest list
-- comes with its first depth pages. An older one comes whole while it is short, because
-- only a whole list proves a loss, else with its first page. A part is one page of the
-- newest list, for an export that walks through all of them.
DROP FUNCTION data.domain_documents(uuid,text[],text[],text,integer);
CREATE FUNCTION data.domain_documents(w uuid,targets text[],kinds text[],upto text,per integer,depth integer DEFAULT 1,
 part integer DEFAULT NULL)
RETURNS TABLE(workspace_id uuid,id uuid,kind text,body jsonb,updated_at bigint,list uuid,page integer,day text,parts integer,
 stored bigint,total integer,whole boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.workspace_id,d.id,d.kind,
   CASE WHEN l.module IN ('history','linkHistory')
     THEN data.domain_history_body(l.profile_id,l.module,l.market_key,coalesce(l.simulated,false),d.body)
     ELSE d.body END,
   d.updated_at,l.list,l.page,l.list_day,l.parts,l.stored,l.total,l.whole
 FROM data.domain_lists(w,targets,kinds,upto) l
 JOIN data.document d ON d.workspace_id=l.workspace_id AND d.id=l.document_id
 WHERE per BETWEEN 1 AND 200 AND depth BETWEEN 1 AND 10 AND l.place<=per AND CASE
   WHEN part IS NOT NULL THEN l.place=1 AND l.ordinal=part
   WHEN l.place=1 THEN l.ordinal<=depth
   ELSE l.ordinal=1 OR l.parts<=least(depth,3) END
 ORDER BY l.list_day DESC,l.list_at DESC,(l.workspace_id=w) DESC,l.list,l.workspace_id,l.page
$$;

-- As in domain_profile.sql and market_channels.sql, one row for every list. state_day is the
-- newest day of everything one check brought to the website: its lists are one state.
DROP FUNCTION data.domain_observations(uuid,text,integer);
CREATE FUNCTION data.domain_observations(w uuid,target text,size integer)
RETURNS TABLE(id uuid,domain text,module text,market_key text,rival text,observed_day text,fetched_at bigint,
 source text,rows integer,total integer,partial boolean,charged_cents integer,own boolean,document_id uuid,
 kind text,erased boolean,compacted boolean,state_day text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH v AS MATERIALIZED (SELECT * FROM data.domain_visible(w)),
 seen AS (
   SELECT o.*,p.domain AS target_name,v.manage,coalesce(o.delivery,o.id) AS lid,coalesce(o.page,1) AS sheet
   FROM v JOIN data.domain_profile p ON p.organization_id=v.organization_id AND p.customer_id=v.customer_id
   JOIN data.domain_observation o ON o.profile_id=p.id
   JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
   WHERE data.market_source(w,o) AND CASE WHEN data.domain_feature(o.module)='backlinks' THEN v.links ELSE v.words END
     AND size BETWEEN 1 AND 2000
     AND CASE WHEN target IS NOT NULL THEN p.domain=lower(target) ELSE
       p.domain=(SELECT data.rank_host('https://'||a.domain) FROM app.workspace a WHERE a.id=w)
       OR EXISTS(SELECT FROM data.domain_observation x WHERE x.profile_id=p.id AND x.workspace_id=w) END
 ), lists AS (
   SELECT (array_agg(s.id ORDER BY s.sheet,s.id))[1] AS id,s.workspace_id,s.lid,s.profile_id,s.target_name,s.module,s.market_key,
     s.rival,max(s.observed_day) AS day,max(s.fetched_at) AS at,s.source,s.kind,bool_or(s.manage) AS manage,
     -- What a person erased no longer counts, unless nothing else is left.
     coalesce(sum(s.rows) FILTER (WHERE s.erased_at IS NULL),sum(s.rows))::integer AS held,max(s.total) AS known,
     bool_or(s.delivery IS NOT NULL) AS taken,count(*) FILTER (WHERE s.erased_at IS NULL) AS sheets,max(s.sheet) AS last_sheet,
     (array_agg(s.partial ORDER BY s.sheet DESC,s.id))[1] AS open_end,sum(s.charged_cents)::integer AS cents,
     (array_agg(s.document_id ORDER BY s.sheet,s.id) FILTER (WHERE s.erased_at IS NULL AND s.compacted_at IS NULL))[1] AS doc,
     bool_and(s.erased_at IS NOT NULL) AS erased,bool_or(s.compacted_at IS NOT NULL) AS compacted
   FROM seen s
   GROUP BY s.workspace_id,s.lid,s.profile_id,s.target_name,s.module,s.market_key,s.rival,s.domains,s.source,s.kind
 )
 SELECT l.id,l.target_name,l.module,l.market_key,l.rival,l.day,l.at,l.source,l.held,l.known,
   CASE WHEN l.taken THEN NOT (l.sheets=l.last_sheet AND (NOT l.open_end OR coalesce(l.held>=l.known,false))) ELSE l.open_end END,
   CASE WHEN l.manage THEN l.cents END,l.workspace_id=w,l.doc,l.kind,l.erased,l.compacted,
   coalesce(max(l.day) FILTER (WHERE NOT l.erased) OVER (PARTITION BY l.workspace_id,l.lid),l.day)
 FROM lists l ORDER BY l.day DESC,l.at DESC,l.id LIMIT size
$$;

-- As in domain_profile.sql. The pages of one delivery never push each other out of the
-- latest list, and only all of them together prove that an entry is lost.
CREATE OR REPLACE FUNCTION data.domain_entities_add(oid uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE o data.domain_observation; doc data.document; target text; ek text; complete boolean; pages uuid[];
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
 -- The same delivery can be on several websites of the customer. All of it is one list.
 pages:=ARRAY(SELECT x.id FROM data.domain_observation x WHERE x.profile_id=o.profile_id AND x.module=o.module
   AND (x.id=o.id OR x.delivery=o.delivery));
 -- Only the newest observation of a series decides what is missing. A pool
 -- filter only asks for named domains, so it never proves an absence.
 IF o.domains IS NOT NULL OR EXISTS(SELECT FROM data.domain_observation x WHERE x.profile_id=o.profile_id
     AND x.module=o.module AND x.market_key=o.market_key AND x.rival IS NOT DISTINCT FROM o.rival
     AND x.domains IS NULL AND x.erased_at IS NULL AND x.id<>ALL(pages)
     AND (x.observed_day,x.fetched_at,x.id)>(o.observed_day,o.fetched_at,o.id)) THEN RETURN; END IF;
 complete:=CASE WHEN o.delivery IS NULL THEN NOT o.partial AND coalesce(o.total,o.rows)<=o.rows
   ELSE (SELECT count(*)=max(x.page) AND sum(x.rows)>=coalesce(max(x.total),CASE WHEN bool_and(NOT x.partial) THEN 0 END)
     FROM data.domain_observation x WHERE x.workspace_id=o.workspace_id AND x.delivery=o.delivery AND x.module=o.module
       AND x.profile_id=o.profile_id AND x.erased_at IS NULL) IS TRUE END;
 UPDATE data.domain_entity e SET state=CASE WHEN complete THEN 'lost' ELSE 'outside_latest_sample' END,
   lost_day=CASE WHEN complete THEN coalesce(e.lost_day,o.observed_day) END
 WHERE e.profile_id=o.profile_id AND e.kind=ek AND e.market_key=o.market_key AND e.scope=coalesce(o.rival,'')
   AND e.last_observation_id<>ALL(pages) AND e.last_seen<=o.observed_day
   AND e.state IN ('current','outside_latest_sample') AND (complete OR e.state='current');
END $$;

-- As in domain_profile.sql, by lists. The ten newest lists per module stay, everything younger
-- than six months and every list with a page that still evidences work. A list goes as a
-- whole: the limit ends a run before the next list, never inside one.
CREATE OR REPLACE FUNCTION data.domain_maintain() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); compacted integer:=0;
BEGIN
 IF session_user NOT IN ('cf_worker','cf_migrate') THEN RAISE insufficient_privilege; END IF;
 DELETE FROM data.domain_observation o WHERE o.fetched_at<at_ms-1096::bigint*86400000
   AND (o.delivery IS NULL OR NOT EXISTS(SELECT FROM data.domain_observation x WHERE x.workspace_id=o.workspace_id
     AND x.delivery=o.delivery AND x.module=o.module AND x.fetched_at>=at_ms-1096::bigint*86400000));
 DELETE FROM data.domain_entity
 WHERE last_seen<to_char((clock_timestamp() AT TIME ZONE 'UTC')::date-1096,'YYYY-MM-DD');
 PERFORM set_config('cf.domain_compact','on',true);
 FOR r IN
   WITH lists AS (
     SELECT o.workspace_id,coalesce(o.delivery,o.id) AS lid,o.profile_id,o.module,o.market_key,o.rival,o.domains,
       max(o.observed_day) AS day,max(o.fetched_at) AS at,count(*) AS sheets,array_agg(o.document_id) AS docs
     FROM data.domain_observation o WHERE o.erased_at IS NULL AND o.compacted_at IS NULL
     GROUP BY 1,2,3,4,5,6,7
   ), ranked AS (
     SELECT l.*,row_number() OVER (PARTITION BY l.profile_id,l.module,l.market_key,l.rival,l.domains
       ORDER BY l.day DESC,l.at DESC,l.lid,l.workspace_id) AS n FROM lists l
   ), due AS (
     SELECT x.workspace_id,x.docs,x.at,x.sheets,
       sum(x.sheets) OVER (ORDER BY x.at,x.lid,x.workspace_id,x.module,x.profile_id ROWS UNBOUNDED PRECEDING) AS upto
     FROM ranked x WHERE x.n>10 AND x.at<at_ms-183::bigint*86400000
       AND NOT EXISTS(SELECT FROM data.data_evidence e WHERE e.workspace_id=x.workspace_id AND e.document_id=ANY(x.docs))
   )
   SELECT d.workspace_id,u.doc AS document_id FROM due d CROSS JOIN LATERAL unnest(d.docs) AS u(doc)
   WHERE d.upto-d.sheets<500 ORDER BY d.upto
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

-- Deletes one saved state of a domain: everything that was fetched on that day, and a list
-- taken over with all its pages, whatever their days. The day of such a list is the newest
-- day of its delivery. Each document still needs the right of data.erase_document. The merged
-- lists of the domain are worked out again once at the end instead of after every page.
CREATE FUNCTION data.erase_link_state(w uuid,targets text[],day text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; removed integer:=0; profiles uuid[]:='{}'; pid uuid;
BEGIN
 IF NOT EXISTS(SELECT FROM data.domain_visible(w) v WHERE v.links AND v.manage) THEN RAISE insufficient_privilege; END IF;
 PERFORM app.lock_module(w,'backlinks');
 PERFORM set_config('cf.domain_rebuild','later',true);
 FOR r IN
   SELECT d.id,d.kind,d.version,o.profile_id FROM app.workspace s
   JOIN data.domain_profile p ON p.organization_id=s.organization_id AND p.customer_id=s.customer_id AND p.domain=ANY(targets)
   JOIN data.domain_observation o ON o.profile_id=p.id AND o.workspace_id=w AND o.kind IN ('linkReport','marketLinks')
     AND o.erased_at IS NULL
   JOIN data.document d ON d.workspace_id=w AND d.id=o.document_id AND d.kind=o.kind
   WHERE s.id=w AND $3=CASE WHEN o.delivery IS NULL THEN o.observed_day ELSE (SELECT max(x.observed_day)
     FROM data.domain_observation x WHERE x.workspace_id=w AND x.delivery=o.delivery AND x.erased_at IS NULL) END
   ORDER BY d.id
 LOOP
   IF data.erase_document(w,r.id,r.kind,r.version) ~ '^[a-f0-9]{64}$' THEN
     removed:=removed+1; profiles:=array_append(array_remove(profiles,r.profile_id),r.profile_id);
   -- Half a list must not stay behind and pass for a whole one.
   ELSE RAISE serialization_failure; END IF;
 END LOOP;
 PERFORM set_config('cf.domain_rebuild','',true);
 FOREACH pid IN ARRAY profiles LOOP PERFORM data.domain_rebuild(pid); END LOOP;
 RETURN removed;
END $$;

DO $change$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('data.domain_document()',
    $old$   IF EXISTS(SELECT FROM app.workspace WHERE id=OLD.workspace_id) THEN$old$,
    $new$   IF TG_OP='DELETE' AND current_setting('cf.domain_rebuild',true)='later' THEN RETURN NULL; END IF;
   IF EXISTS(SELECT FROM app.workspace WHERE id=OLD.workspace_id) THEN$new$),
   -- An export carries the newest list with every page, and what is missing since the list
   -- before it. The view compares both only when it has read them whole, as in
   -- data.domain_documents. Exactly those documents have to be released.
   ('data.market_export(uuid,jsonb)',
    $old$ RETURN (SELECT max(src.observed_day)=q->>'date' AND bool_and(selfhost_session OR src.source='library'
     OR billing.market_permitted(src.workspace_id,src.document_id,'export',recipient) IS TRUE) FROM (
   SELECT o.*,dense_rank() OVER (ORDER BY o.observed_day DESC) AS day_no
   FROM data.domain_seen(w,q->>'domain') o
    WHERE o.module=mod AND o.erased_at IS NULL AND o.compacted_at IS NULL
      AND o.observed_day<=q->>'date'
 ) src WHERE src.day_no<=CASE WHEN q->>'table' IN ('links','merged','domains') THEN 2 ELSE 1 END) IS TRUE;$old$,
    $new$ RETURN (WITH l AS MATERIALIZED (
     SELECT x.*,dense_rank() OVER (ORDER BY x.list_day DESC,x.list_at DESC,(x.workspace_id=w) DESC,x.list,x.workspace_id) AS n
     FROM data.domain_lists(w,CASE WHEN jsonb_typeof(q->'names')='array' THEN ARRAY(SELECT jsonb_array_elements_text(q->'names'))
       ELSE ARRAY[lower(q->>'domain')] END,ARRAY['linkReport','marketLinks'],q->>'date') x WHERE x.module=mod
   ), c AS (SELECT * FROM l WHERE n=1 LIMIT 1),
   b AS (SELECT l.* FROM l JOIN c ON l.list_day<c.list_day ORDER BY l.n LIMIT 1)
   SELECT max(l.list_day) FILTER (WHERE l.n=1)=q->>'date' AND bool_and(selfhost_session OR l.source='library'
     OR billing.market_permitted(l.workspace_id,l.document_id,'export',recipient) IS TRUE)
   FROM l WHERE l.n=1 OR (q->>'table' IN ('links','merged','domains') AND l.n=(
     SELECT b.n FROM b JOIN c ON c.whole AND c.parts<=10 AND b.whole AND b.parts<=3))) IS TRUE;$new$)
 ) changes(signature,prior,replacement) LOOP
   definition:=pg_get_functiondef(r.signature::regprocedure);
   IF cardinality(string_to_array(definition,r.prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.signature; END IF;
   EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $change$;

REVOKE ALL ON FUNCTION data.domain_lists(uuid,text[],text[],text),
 data.domain_documents(uuid,text[],text[],text,integer,integer,integer),data.domain_observations(uuid,text,integer),
 data.erase_link_state(uuid,text[],text) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.domain_documents(uuid,text[],text[],text,integer,integer,integer),
 data.domain_observations(uuid,text,integer),data.erase_link_state(uuid,text[],text) TO cf_app;
