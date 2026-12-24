-- Keyword lists of whole domains (docs/domain-profile.md). A list says how the supplier
-- chose its rows, and an address whose path may not be published keeps its row with the
-- host alone. What is missing from a list follows one rule, whatever the order in which
-- lists arrive.

-- How a list chose its rows. Null is by position, as every list before this file.
ALTER TABLE data.domain_observation ADD COLUMN list_order text
 CONSTRAINT domain_observation_order CHECK (list_order IN ('traffic','strength'));

-- The lists of a profile with their place in time. All pages of one delivery are one list,
-- also when several websites of the customer hold it. A list ends on the newest day of its
-- pages, as in domain_deliveries.sql. Without a website every list counts, else only what
-- that website may show.
CREATE FUNCTION data.series_lists(w uuid,pid uuid,wanted text)
RETURNS TABLE(module text,market_key text,rival text,named boolean,lid uuid,list_order text,day text,at bigint,
 complete boolean,pages uuid[])
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH seen AS MATERIALIZED (
   SELECT o.*,coalesce(o.delivery,o.id) AS list FROM data.domain_observation o
   WHERE o.profile_id=pid AND o.module=wanted AND o.erased_at IS NULL
     AND CASE WHEN w IS NULL THEN true ELSE data.market_source(w,o) END
 ), copies AS (
   SELECT s.module,s.market_key,s.rival,s.domains IS NOT NULL AS named,s.list,max(s.list_order) AS chosen,
     max(s.observed_day) AS day,max(s.fetched_at) AS at,
     -- Links are the strongest ones at most. A missing link proves nothing.
     s.module<>'links' AND CASE WHEN bool_and(s.delivery IS NULL)
       THEN bool_and(NOT s.partial AND coalesce(s.total,s.rows)<=s.rows)
       ELSE (count(*)=max(s.page) AND sum(s.rows)>=coalesce(max(s.total),CASE WHEN bool_and(NOT s.partial) THEN 0 END)) IS TRUE
       END AS whole
   FROM seen s GROUP BY s.workspace_id,s.module,s.market_key,s.rival,s.domains IS NOT NULL,s.list
 )
 SELECT c.module,c.market_key,c.rival,c.named,c.list,max(c.chosen),max(c.day),max(c.at),bool_or(c.whole),
   ARRAY(SELECT s.id FROM seen s WHERE s.list=c.list)
 FROM copies c GROUP BY c.module,c.market_key,c.rival,c.named,c.list
$$;

-- What the later lists of a series say about an entry last seen in one observation. The
-- first complete list chosen the same way proves the loss. Any other list only leaves the
-- entry out of its sample. A pool filter asks for named domains and says nothing.
CREATE FUNCTION data.domain_standing(w uuid,pid uuid,wanted text)
RETURNS TABLE(observation uuid,day text,at bigint,lid uuid,state text,lost_day text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH lists AS MATERIALIZED (SELECT * FROM data.series_lists(w,pid,wanted))
 SELECT p.id,own.day,own.at,own.lid,
   CASE WHEN later.lost IS NOT NULL THEN 'lost' WHEN later.n>0 THEN 'outside_latest_sample' ELSE 'current' END,later.lost
 FROM lists own CROSS JOIN LATERAL unnest(own.pages) AS p(id)
 CROSS JOIN LATERAL (
   SELECT count(*) AS n,min(l.day) FILTER (WHERE l.complete AND l.list_order IS NOT DISTINCT FROM own.list_order) AS lost
   FROM lists l WHERE l.market_key=own.market_key AND l.rival IS NOT DISTINCT FROM own.rival AND NOT l.named
     AND (l.day,l.at,l.lid)>(own.day,own.at,own.lid)) later
$$;

-- As in domain_deliveries.sql, but a list that arrives late never shows anything as current
-- that a newer one no longer has, and two lists of one day keep their order.
CREATE OR REPLACE FUNCTION data.domain_entities_add(oid uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE o data.domain_observation; doc data.document; target text; ek text; own record; ahead uuid[]; turned uuid[];
BEGIN
 SELECT * INTO STRICT o FROM data.domain_observation WHERE id=oid;
 ek:=data.domain_entity_kind(o.module);
 IF ek IS NULL OR o.erased_at IS NOT NULL THEN RETURN; END IF;
 SELECT * INTO doc FROM data.document d WHERE d.workspace_id=o.workspace_id AND d.id=o.document_id;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT p.domain INTO STRICT target FROM data.domain_profile p WHERE p.id=o.profile_id;
 SELECT s.* INTO STRICT own FROM data.series_lists(NULL,o.profile_id,o.module) s WHERE o.id=ANY(s.pages);
 ahead:=ARRAY(SELECT unnest(s.pages) FROM data.series_lists(NULL,o.profile_id,o.module) s
   WHERE s.market_key=o.market_key AND s.rival IS NOT DISTINCT FROM o.rival AND (s.day,s.at,s.lid)>(own.day,own.at,own.lid));
 -- A later page can move its whole list past another one. Then the rows of the pages that
 -- were here before count as newer too.
 turned:=ARRAY[o.id];
 IF o.delivery IS NOT NULL AND (SELECT o.observed_day>max(x.observed_day) OR o.fetched_at>max(x.fetched_at)
     FROM data.domain_observation x WHERE x.id=ANY(own.pages) AND x.id<>o.id AND x.workspace_id=o.workspace_id)
 THEN turned:=own.pages; END IF;
 INSERT INTO data.domain_entity AS e(profile_id,kind,market_key,scope,key,first_seen,last_seen,seen_count,
   last_observation_id,state,lost_day,value)
 SELECT o.profile_id,ek,o.market_key,coalesce(o.rival,''),r.key,o.observed_day,o.observed_day,1,o.id,
   CASE WHEN r.lost IS NOT NULL THEN 'lost' ELSE 'current' END,r.lost,r.value
 FROM data.domain_entity_rows(o.module,target,data.domain_items(o.kind,doc.body)) r
 ON CONFLICT ON CONSTRAINT domain_entity_pk DO UPDATE SET
   first_seen=least(e.first_seen,excluded.first_seen),
   last_seen=greatest(e.last_seen,excluded.last_seen),
   seen_count=e.seen_count+1;
 -- State and values come from the newest list that has the entry. Its last sighting can be
 -- gone after three years, then the day decides.
 UPDATE data.domain_entity e SET last_observation_id=r.id,state=CASE WHEN r.lost IS NOT NULL THEN 'lost' ELSE 'current' END,
   lost_day=r.lost,value=r.value
 FROM (SELECT DISTINCT ON (i.key) x.id,x.observed_day,i.key,i.lost,i.value
   FROM data.domain_observation x JOIN data.document d ON d.workspace_id=x.workspace_id AND d.id=x.document_id
   CROSS JOIN LATERAL data.domain_entity_rows(x.module,target,data.domain_items(x.kind,d.body)) i
   WHERE x.id=ANY(turned) ORDER BY i.key,(x.id=o.id) DESC,x.page DESC,x.id) r
 WHERE e.profile_id=o.profile_id AND e.kind=ek AND e.market_key=o.market_key AND e.scope=coalesce(o.rival,'') AND e.key=r.key
   AND e.last_observation_id<>r.id AND e.last_observation_id<>ALL(ahead) AND (r.id=o.id OR e.last_observation_id<>ALL(own.pages))
   AND (r.observed_day>=e.last_seen OR EXISTS(SELECT FROM data.domain_observation x WHERE x.id=e.last_observation_id));
 UPDATE data.domain_entity e SET state=s.state,lost_day=s.lost_day
 FROM data.domain_standing(NULL,o.profile_id,o.module) s
 WHERE e.profile_id=o.profile_id AND e.kind=ek AND e.market_key=o.market_key AND e.scope=coalesce(o.rival,'')
   AND s.observation=e.last_observation_id
   -- A list that arrives late can prove a loss earlier. The supplier's own dates stay, they
   -- exist for links only, whose lists never prove one. A list that moved past another one is
   -- the newer of the two now, so what the other one no longer had is back.
   AND ((s.observation=ANY(turned) AND NOT (o.module='links' AND e.state='lost')
       AND (e.state,e.lost_day) IS DISTINCT FROM (s.state,s.lost_day))
     OR (s.state='lost' AND (e.state<>'lost' OR e.lost_day>s.lost_day))
     OR (s.state='outside_latest_sample' AND e.state='current'));
END $$;

-- As in market_channels.sql. A series with a list this website may not show is worked out
-- from the others alone, by the same rule.
CREATE OR REPLACE FUNCTION data.market_entities(w uuid,pid uuid)
RETURNS SETOF data.domain_entity LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH hidden AS MATERIALIZED (
   SELECT DISTINCT o.module,data.domain_entity_kind(o.module) AS kind,o.market_key,coalesce(o.rival,'') AS scope
   FROM data.domain_observation o
   WHERE o.profile_id=pid AND o.erased_at IS NULL AND o.source='purchase'
     AND data.domain_entity_kind(o.module) IS NOT NULL AND data.market_source(w,o) IS NOT TRUE
 ), standing AS MATERIALIZED (
   SELECT s.* FROM (SELECT DISTINCT h.module FROM hidden h) m CROSS JOIN LATERAL data.domain_standing(w,pid,m.module) s
 ), seen AS (
   SELECT h.kind,h.market_key,h.scope,r.key,r.value,r.lost,o.observed_day,o.page,o.id,s.day,s.at,s.lid,s.state,s.lost_day
   FROM hidden h JOIN data.domain_observation o ON o.profile_id=pid
     AND o.module=h.module AND o.market_key=h.market_key AND coalesce(o.rival,'')=h.scope
   JOIN standing s ON s.observation=o.id
   JOIN data.domain_profile p ON p.id=o.profile_id
   JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id AND d.kind=o.kind
   CROSS JOIN LATERAL data.domain_entity_rows(o.module,p.domain,data.domain_items(d.kind,d.body)) r
   WHERE o.erased_at IS NULL AND data.market_source(w,o)
 )
 SELECT e.* FROM data.domain_entity e WHERE e.profile_id=pid
   AND NOT EXISTS(SELECT FROM hidden h WHERE (e.kind,e.market_key,e.scope)=(h.kind,h.market_key,h.scope))
 UNION ALL
 (SELECT DISTINCT ON (kind,market_key,scope,key)
   pid,kind,market_key,scope,key,min(observed_day) OVER series,max(observed_day) OVER series,
   (count(*) OVER series)::int,id,CASE WHEN lost IS NULL THEN state ELSE 'lost' END,coalesce(lost,lost_day),value
   FROM seen WINDOW series AS (PARTITION BY kind,market_key,scope,key)
   ORDER BY kind,market_key,scope,key,day DESC,at DESC,lid DESC,page DESC,id DESC)
$$;

REVOKE ALL ON FUNCTION data.series_lists(uuid,uuid,text),data.domain_standing(uuid,uuid,text) FROM PUBLIC,cf_app,cf_worker;

-- A row whose address is cut keeps its figures. The host alone is not the start page, so no
-- reader may take it for one.
DO $change$
DECLARE r record; definition text; opened text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   (1,'data.domain_entity_rows(text,text,jsonb)',1,
    $old$'absolute',h.hit->'absolute','url',h.hit->'url',$old$,
    $new$'absolute',h.hit->'absolute','url',h.hit->'url','cut',h.hit->'cut',$new$),
   (2,'data.market_hits(jsonb)',1,
    $old$'absolute',hit->'absolute','url',hit->'url'$old$,
    $new$'absolute',hit->'absolute','url',hit->'url','cut',hit->'cut'$new$),
   (3,'data.market_page(uuid,text,uuid,integer,integer)',1,
    $old$'total',d.body->'total','depth',d.body->'depth'$old$,
    $new$'total',d.body->'total','depth',d.body->'depth','order',d.body->'order'$new$),
   (4,'data.data_market_row(data.domain_entity,text)',2,
    $old$data.data_page(e.value->>'url')$old$,
    $new$CASE WHEN NOT e.value ? 'cut' THEN data.data_page(e.value->>'url') END$new$),
   (5,'data.data_followup(uuid,data.data_evidence,bigint,text)',1,
    $old$CASE WHEN e.state<>'lost' THEN data.data_page(e.value->>'url') END$old$,
    $new$CASE WHEN e.state<>'lost' AND NOT e.value ? 'cut' THEN data.data_page(e.value->>'url') END$new$),
   (6,'data.domain_observe(uuid,uuid)',1,
    $old$observed_day,fetched_at,source,label,rows,total,partial)$old$,
    $new$observed_day,fetched_at,source,label,rows,total,partial,list_order)$new$),
   (7,'data.domain_observe(uuid,uuid)',1,
    $old$coalesce(d.body->'partial'='true'::jsonb,true))$old$,
    $new$coalesce(d.body->'partial'='true'::jsonb,true),CASE WHEN d.body->>'order' IN ('traffic','strength') THEN d.body->>'order' END)$new$)
 ) changes(n,signature,times,prior,replacement) ORDER BY n LOOP
   -- All changes of one function are collected before it is replaced.
   IF opened IS DISTINCT FROM r.signature THEN
     IF opened IS NOT NULL THEN EXECUTE definition; END IF;
     opened:=r.signature; definition:=pg_get_functiondef(r.signature::regprocedure);
   END IF;
   IF cardinality(string_to_array(definition,r.prior))<>r.times+1 THEN
     RAISE EXCEPTION 'Unexpected definition of %',r.signature; END IF;
   definition:=replace(definition,r.prior,r.replacement);
 END LOOP;
 EXECUTE definition;
END $change$;
