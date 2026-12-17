-- The state of a day (docs/rankings-read.md, "State of a day"): every day
-- shows the newest measurement of every keyword up to and including that day.
-- A keyword counts from its first measurement on and keeps its last known
-- state until the next one. The newest measurement of a day wins, a supplier
-- point wins a tie, and a reader sees manual points and the points of the
-- active data profile. The summary, the timeline, the distribution and the
-- competitors all read this state.
-- Also: search volume from keyword research, and "new" for a first ranking.

-- The identity of a keyword research row (keyword-discovery-text.ts fold) from
-- a normalized phrase: umlauts and accents folded, other characters than
-- letters and digits become one space. The database runs with the C locale,
-- so letters outside ASCII are named by range.
CREATE FUNCTION data.rank_fold(normalized text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $$
 SELECT btrim(regexp_replace(regexp_replace(normalize(
     replace(replace(replace(replace(replace(replace(normalized,'ä','ae'),'ö','oe'),'ü','ue'),'ß','ss'),'æ','ae'),'œ','oe'),
     NFD),'[̀-ͯ᪰-᫿᷀-᷿⃐-⃿︠-︯]','','g'),
   '([^0-9a-zªµºÀ-ÖØ-öø-˿Ͱ-ͽͿ-ΆΈ-῿Ⰰ-ⷿ぀-퟿豈-﷿ﹰ-﻾０-９Ａ-Ｚａ-ｚｦ-ￜ])+',
   ' ','g'))
$$;

-- The newest known search volume of a keyword: its metrics readings in the
-- same data profile or without one, and the keyword research data bought for
-- the website in the same market and language. Free to read.
CREATE FUNCTION data.rank_known_volume(w uuid,kw uuid,prof text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT x.volume FROM (
   SELECT data.rank_volume_of(m.value) AS volume,m.observed_at AS at FROM data.keyword_reading m
   WHERE m.workspace_id=w AND m.keyword_id=kw AND m.kind='metrics' AND (m.profile='' OR m.profile=prof)
     AND data.rank_volume_of(m.value) IS NOT NULL
   UNION ALL
   SELECT least(d.volume,2147483647)::integer,d.measured_at FROM data.keyword k
   JOIN data.discovery_metric d ON d.workspace_id=k.workspace_id AND d.market=k.market AND d.language=k.language
     AND d.key=data.rank_fold(k.normalized)
   WHERE k.workspace_id=w AND k.id=kw AND d.volume IS NOT NULL
 ) x ORDER BY x.at DESC LIMIT 1
$$;

-- Points store the volume known when they were stored, now from both sources.
CREATE OR REPLACE FUNCTION data.rank_apply(fresh data.keyword_reading[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM data.rank_hit h USING data.rank_incoming(fresh) i, data.rank_point p
 WHERE p.workspace_id=i.workspace_id AND p.keyword_id=i.keyword_id AND p.day=i.day AND p.profile=i.profile
   AND p.observed_at<=i.observed_at
   AND h.workspace_id=p.workspace_id AND h.keyword_id=p.keyword_id AND h.day=p.day AND h.profile=p.profile;
 INSERT INTO data.rank_point AS p(workspace_id,keyword_id,day,profile,observed_at,source,device,market,language,
   location,depth,"position",absolute,url,ai,snippet,local,results,topic,volume,own_urls)
 SELECT i.workspace_id,i.keyword_id,i.day,i.profile,i.observed_at,i.source,k.device,k.market,k.language,k.location,
   i.depth,i."position",i.absolute,i.url,
   nullif(i.value#>>'{features,ai}','unknown'),nullif(i.value#>>'{features,snippet}','unknown'),
   nullif(i.value#>>'{features,local}','unknown'),
   CASE WHEN jsonb_typeof(i.value->'results')='array' THEN least(jsonb_array_length(i.value->'results'),250) ELSE 0 END,
   coalesce(k.topic,''),data.rank_known_volume(i.workspace_id,i.keyword_id,i.profile),
   (SELECT count(DISTINCT e->>'url') FROM app.workspace a
     CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(i.value->'results')='array'
       THEN i.value->'results' ELSE '[]' END) e
     WHERE a.id=i.workspace_id AND jsonb_typeof(e->'organic')='number' AND length(e->>'url') BETWEEN 1 AND 2048
       AND data.rank_is_own(data.rank_host(e->>'url'),data.rank_host('https://'||a.domain)))
 FROM data.rank_incoming(fresh) i JOIN data.keyword k ON k.workspace_id=i.workspace_id AND k.id=i.keyword_id
 ON CONFLICT ON CONSTRAINT rank_point_pk DO UPDATE SET observed_at=excluded.observed_at,source=excluded.source,
   depth=excluded.depth,"position"=excluded."position",absolute=excluded.absolute,url=excluded.url,
   ai=excluded.ai,snippet=excluded.snippet,local=excluded.local,results=excluded.results,topic=excluded.topic,
   volume=excluded.volume,own_urls=excluded.own_urls
 WHERE p.observed_at<=excluded.observed_at;
 INSERT INTO data.rank_hit(workspace_id,keyword_id,day,profile,absolute,organic,host,url)
 SELECT i.workspace_id,i.keyword_id,i.day,i.profile,(e->>'absolute')::smallint,
   CASE WHEN jsonb_typeof(e->'organic')='number' THEN (e->>'organic')::smallint END,
   data.rank_host(e->>'url'),e->>'url'
 FROM data.rank_incoming(fresh) i
 JOIN data.rank_point p ON p.workspace_id=i.workspace_id AND p.keyword_id=i.keyword_id AND p.day=i.day
   AND p.profile=i.profile AND p.observed_at=i.observed_at
 CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(i.value->'results')='array'
   THEN i.value->'results' ELSE '[]' END) e
 WHERE jsonb_typeof(e->'absolute')='number' AND (e->>'absolute')::numeric BETWEEN 1 AND 250
   AND (jsonb_typeof(e->'organic') IS DISTINCT FROM 'number'
     OR (e->>'organic')::numeric BETWEEN 1 AND (e->>'absolute')::numeric)
   AND length(e->>'url') BETWEEN 1 AND 2048 AND data.rank_host(e->>'url') IS NOT NULL
 ON CONFLICT DO NOTHING;
END $$;

-- Newly bought keyword research data completes points without a volume.
CREATE FUNCTION data.rank_research_volume() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE data.rank_point p SET volume=v.volume
 FROM (SELECT DISTINCT ON (k.workspace_id,k.id) k.workspace_id,k.id,least(n.volume,2147483647)::integer AS volume
   FROM new_rows n JOIN data.keyword k ON k.workspace_id=n.workspace_id AND k.market=n.market
     AND k.language=n.language AND data.rank_fold(k.normalized)=n.key
   WHERE n.volume IS NOT NULL ORDER BY k.workspace_id,k.id,n.measured_at DESC) v
 WHERE p.workspace_id=v.workspace_id AND p.keyword_id=v.id AND p.volume IS NULL;
 RETURN NULL;
END $$;
CREATE TRIGGER rank_research_insert AFTER INSERT ON data.discovery_metric
 REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_research_volume();
CREATE TRIGGER rank_research_update AFTER UPDATE ON data.discovery_metric
 REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_research_volume();

-- A first measurement with a position is new: the keyword had no position
-- before. Without a position it stays "first".
CREATE OR REPLACE FUNCTION data.rank_status(pos integer,depth integer,before_pos integer,before_depth integer,known boolean)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT CASE
   WHEN NOT known THEN CASE WHEN pos IS NOT NULL THEN 'new' ELSE 'first' END
   WHEN pos IS NOT NULL AND before_pos IS NOT NULL THEN
     CASE WHEN pos<before_pos THEN 'up' WHEN pos>before_pos THEN 'down' ELSE 'unchanged' END
   WHEN pos IS NOT NULL THEN CASE WHEN pos<=before_depth THEN 'new' ELSE 'unknown' END
   WHEN before_pos IS NOT NULL THEN
     CASE WHEN depth>=100 THEN 'lost' WHEN before_pos<=depth THEN 'down' ELSE 'unknown' END
   WHEN depth>=before_depth OR depth>=100 THEN 'unchanged'
   ELSE 'unknown' END
$$;

-- Changes of the state per website, UTC day, segment and topic. The state of
-- a day is the sum of all rows up to that day. A row adds the measurement
-- that becomes current and removes the one it replaces. profile '' holds the
-- state from manual points. A supplier profile holds only the difference that
-- its points make, so a reader adds the rows it may see.
CREATE TABLE data.rank_step (
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 day integer NOT NULL,
 profile text NOT NULL,
 device text NOT NULL,
 market text NOT NULL,
 language text NOT NULL,
 location text NOT NULL,
 topic text NOT NULL,
 measured integer NOT NULL,
 ranked integer NOT NULL,
 position_sum bigint NOT NULL,
 ctr_sum bigint NOT NULL,
 g1 integer NOT NULL,
 g2_3 integer NOT NULL,
 g4_10 integer NOT NULL,
 g11_20 integer NOT NULL,
 g21_30 integer NOT NULL,
 g31_40 integer NOT NULL,
 g41_50 integer NOT NULL,
 g51_100 integer NOT NULL,
 not_found integer NOT NULL,
 beyond integer NOT NULL,
 listed integer NOT NULL,
 volume_known integer NOT NULL,
 volume_sum bigint NOT NULL,
 volume_ctr bigint NOT NULL,
 CONSTRAINT rank_step_pk PRIMARY KEY (workspace_id,profile,device,market,language,location,topic,day)
);

-- Applies the change of the state that removing gone and adding came makes.
-- Both sides are computed for the keywords concerned from their first changed
-- day on: the current points, and the points before the statement.
CREATE FUNCTION data.rank_step_diff(gone data.rank_point[],came data.rank_point[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF coalesce(cardinality(gone),0)+coalesce(cardinality(came),0)=0 THEN RETURN; END IF;
 WITH changed AS MATERIALIZED (
   SELECT x.workspace_id,x.keyword_id,min(x.day) AS since FROM (
     SELECT g.workspace_id,g.keyword_id,g.day FROM unnest(gone) g
     UNION ALL SELECT c.workspace_id,c.keyword_id,c.day FROM unnest(came) c) x
   WHERE EXISTS (SELECT FROM app.workspace a WHERE a.id=x.workspace_id)
   GROUP BY 1,2
 ), present AS MATERIALIZED (
   SELECT p.* FROM changed c JOIN data.rank_point p ON p.workspace_id=c.workspace_id AND p.keyword_id=c.keyword_id
 ), sides AS MATERIALIZED (
   SELECT 1 AS sign,n.* FROM present n
   UNION ALL
   SELECT -1,n.* FROM present n WHERE NOT EXISTS (SELECT FROM unnest(came) c WHERE c.workspace_id=n.workspace_id
     AND c.keyword_id=n.keyword_id AND c.day=n.day AND c.profile=n.profile)
   UNION ALL
   SELECT -1,g.* FROM unnest(gone) g JOIN changed c ON c.workspace_id=g.workspace_id AND c.keyword_id=g.keyword_id
 ), views AS MATERIALIZED (
   SELECT DISTINCT s.sign,s.workspace_id,s.keyword_id,v.view FROM sides s
   CROSS JOIN LATERAL (VALUES (''::text),(s.profile)) v(view)
 ), eff AS (
   SELECT DISTINCT ON (s.sign,s.workspace_id,s.keyword_id,v.view,s.day) s.sign,s.workspace_id,s.keyword_id,v.view,
     s.day,s.device,s.market,s.language,s.location,s.topic,s."position" AS pos,s.depth,s.results,s.volume
   FROM views v JOIN sides s ON s.sign=v.sign AND s.workspace_id=v.workspace_id AND s.keyword_id=v.keyword_id
     AND (s.profile='' OR s.profile=v.view)
   ORDER BY s.sign,s.workspace_id,s.keyword_id,v.view,s.day,s.observed_at DESC,s.profile DESC
 ), seq AS (
   SELECT e.*,lag(e.day) OVER w AS p_day,lag(e.device) OVER w AS p_device,lag(e.market) OVER w AS p_market,
     lag(e.language) OVER w AS p_language,lag(e.location) OVER w AS p_location,lag(e.topic) OVER w AS p_topic,
     lag(e.pos) OVER w AS p_pos,lag(e.depth) OVER w AS p_depth,lag(e.results) OVER w AS p_results,
     lag(e.volume) OVER w AS p_volume
   FROM eff e WINDOW w AS (PARTITION BY e.sign,e.workspace_id,e.keyword_id,e.view ORDER BY e.day)
 ), parts AS MATERIALIZED (
   SELECT q.sign AS side,q.sign AS s,q.workspace_id,q.keyword_id,q.view,q.day,q.device,q.market,q.language,
     q.location,q.topic,q.pos,q.depth,q.results,q.volume
   FROM seq q JOIN changed c ON c.workspace_id=q.workspace_id AND c.keyword_id=q.keyword_id WHERE q.day>=c.since
   UNION ALL
   SELECT q.sign,-q.sign,q.workspace_id,q.keyword_id,q.view,q.day,q.p_device,q.p_market,q.p_language,q.p_location,q.p_topic,
     q.p_pos,q.p_depth,q.p_results,q.p_volume
   FROM seq q JOIN changed c ON c.workspace_id=q.workspace_id AND c.keyword_id=q.keyword_id
   WHERE q.day>=c.since AND q.p_day IS NOT NULL
 ), stored AS (
   SELECT * FROM parts
   UNION ALL
   -- A supplier profile stores its series less the manual one.
   SELECT p.side,-p.s,p.workspace_id,p.keyword_id,v.view,p.day,p.device,p.market,p.language,p.location,p.topic,
     p.pos,p.depth,p.results,p.volume
   FROM parts p JOIN views v ON v.sign=p.side AND v.workspace_id=p.workspace_id AND v.keyword_id=p.keyword_id
     AND v.view<>''
   WHERE p.view=''
 ), sums AS (
   SELECT workspace_id,day,view,device,market,language,location,topic,sum(s)::integer AS measured,
     sum(CASE WHEN pos IS NOT NULL THEN s ELSE 0 END)::integer AS ranked,
     sum(s*coalesce(pos,0))::bigint AS position_sum,sum(s*data.rank_ctr(pos))::bigint AS ctr_sum,
     sum(CASE WHEN pos=1 THEN s ELSE 0 END)::integer AS g1,
     sum(CASE WHEN pos BETWEEN 2 AND 3 THEN s ELSE 0 END)::integer AS g2_3,
     sum(CASE WHEN pos BETWEEN 4 AND 10 THEN s ELSE 0 END)::integer AS g4_10,
     sum(CASE WHEN pos BETWEEN 11 AND 20 THEN s ELSE 0 END)::integer AS g11_20,
     sum(CASE WHEN pos BETWEEN 21 AND 30 THEN s ELSE 0 END)::integer AS g21_30,
     sum(CASE WHEN pos BETWEEN 31 AND 40 THEN s ELSE 0 END)::integer AS g31_40,
     sum(CASE WHEN pos BETWEEN 41 AND 50 THEN s ELSE 0 END)::integer AS g41_50,
     sum(CASE WHEN pos BETWEEN 51 AND 100 THEN s ELSE 0 END)::integer AS g51_100,
     sum(CASE WHEN pos IS NULL AND depth>=100 THEN s ELSE 0 END)::integer AS not_found,
     sum(CASE WHEN pos IS NULL AND depth<100 THEN s ELSE 0 END)::integer AS beyond,
     sum(CASE WHEN results>0 THEN s ELSE 0 END)::integer AS listed,
     sum(CASE WHEN volume IS NOT NULL THEN s ELSE 0 END)::integer AS volume_known,
     sum(s*coalesce(volume,0)::bigint)::bigint AS volume_sum,
     sum(s*coalesce(volume,0)::bigint*data.rank_ctr(pos))::bigint AS volume_ctr
   FROM stored GROUP BY workspace_id,day,view,device,market,language,location,topic
 )
 INSERT INTO data.rank_step AS d(workspace_id,day,profile,device,market,language,location,topic,measured,ranked,
     position_sum,ctr_sum,g1,g2_3,g4_10,g11_20,g21_30,g31_40,g41_50,g51_100,not_found,beyond,listed,volume_known,
     volume_sum,volume_ctr)
   SELECT * FROM sums
   ON CONFLICT ON CONSTRAINT rank_step_pk DO UPDATE SET measured=d.measured+excluded.measured,
     ranked=d.ranked+excluded.ranked,position_sum=d.position_sum+excluded.position_sum,
     ctr_sum=d.ctr_sum+excluded.ctr_sum,g1=d.g1+excluded.g1,g2_3=d.g2_3+excluded.g2_3,g4_10=d.g4_10+excluded.g4_10,
     g11_20=d.g11_20+excluded.g11_20,g21_30=d.g21_30+excluded.g21_30,g31_40=d.g31_40+excluded.g31_40,
     g41_50=d.g41_50+excluded.g41_50,g51_100=d.g51_100+excluded.g51_100,not_found=d.not_found+excluded.not_found,
     beyond=d.beyond+excluded.beyond,listed=d.listed+excluded.listed,volume_known=d.volume_known+excluded.volume_known,
     volume_sum=d.volume_sum+excluded.volume_sum,volume_ctr=d.volume_ctr+excluded.volume_ctr;
 DELETE FROM data.rank_step d USING (SELECT x.workspace_id,min(x.day) AS since FROM (
     SELECT p.workspace_id,p.day FROM unnest(came) p UNION ALL SELECT g.workspace_id,g.day FROM unnest(gone) g) x
   GROUP BY 1) c
 WHERE d.workspace_id=c.workspace_id AND d.day>=c.since AND d.measured=0 AND d.ranked=0 AND d.position_sum=0 AND d.ctr_sum=0 AND d.listed=0 AND d.volume_known=0
   AND d.volume_sum=0 AND d.volume_ctr=0 AND d.not_found=0 AND d.beyond=0 AND d.g1=0 AND d.g2_3=0 AND d.g4_10=0
   AND d.g11_20=0 AND d.g21_30=0 AND d.g31_40=0 AND d.g41_50=0 AND d.g51_100=0;
END $$;

-- The state of one website or of all, from the points.
CREATE FUNCTION data.rank_step_rebuild(w uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE site uuid;
BEGIN
 DELETE FROM data.rank_step WHERE w IS NULL OR workspace_id=w;
 FOR site IN SELECT DISTINCT workspace_id FROM data.rank_point WHERE w IS NULL OR workspace_id=w LOOP
   PERFORM data.rank_step_diff(NULL,ARRAY(SELECT p FROM data.rank_point p WHERE p.workspace_id=site));
 END LOOP;
END $$;

-- The statement triggers of rankings_model.sql, now with the state. A changed
-- measurement also changes the host sums of every later day with points,
-- because its results stay current until the next measurement.
CREATE OR REPLACE FUNCTION data.rank_point_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE gone data.rank_point[]; came data.rank_point[]; moved data.rank_point[];
 horizon integer:=data.rank_horizon(); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') THEN SELECT array_agg(o) INTO gone FROM old_rows o; END IF;
 IF TG_OP IN ('UPDATE','INSERT') THEN SELECT array_agg(n) INTO came FROM new_rows n; END IF;
 PERFORM data.rank_day_apply(gone,-1);
 PERFORM data.rank_day_apply(came,1);
 IF TG_OP='UPDATE' THEN
   -- Only changes that alter the state: a settled shadow does not.
   SELECT array_agg(o) INTO gone FROM old_rows o JOIN new_rows n ON o.workspace_id=n.workspace_id
     AND o.keyword_id=n.keyword_id AND o.day=n.day AND o.profile=n.profile
   WHERE (o.observed_at,o."position",o.depth,o.results,o.volume,o.topic,o.device,o.market,o.language,o.location)
     IS DISTINCT FROM (n.observed_at,n."position",n.depth,n.results,n.volume,n.topic,n.device,n.market,n.language,n.location);
   SELECT array_agg(n) INTO came FROM old_rows o JOIN new_rows n ON o.workspace_id=n.workspace_id
     AND o.keyword_id=n.keyword_id AND o.day=n.day AND o.profile=n.profile
   WHERE (o.observed_at,o."position",o.depth,o.results,o.volume,o.topic,o.device,o.market,o.language,o.location)
     IS DISTINCT FROM (n.observed_at,n."position",n.depth,n.results,n.volume,n.topic,n.device,n.market,n.language,n.location);
 END IF;
 PERFORM data.rank_step_diff(gone,came);
 IF TG_OP='UPDATE' THEN
   SELECT array_agg(n) INTO moved FROM new_rows n JOIN old_rows o ON o.workspace_id=n.workspace_id
     AND o.keyword_id=n.keyword_id AND o.day=n.day AND o.profile=n.profile
   WHERE (o.observed_at,o."position",o.depth,o.shadow) IS DISTINCT FROM (n.observed_at,n."position",n.depth,n.shadow);
 ELSE moved:=coalesce(gone,came);
 END IF;
 IF moved IS NULL THEN RETURN NULL; END IF;
 INSERT INTO data.rank_dirty(workspace_id,day,marked_at)
 SELECT DISTINCT m.workspace_id,m.day,at_ms FROM unnest(moved) m WHERE m.day>=horizon
 UNION
 SELECT DISTINCT d.workspace_id,d.day,at_ms FROM data.rank_day d
 JOIN (SELECT m.workspace_id,min(m.day) AS since FROM unnest(moved) m GROUP BY 1) x
   ON d.workspace_id=x.workspace_id AND d.day>x.since
 WHERE d.day>=horizon
 ON CONFLICT ON CONSTRAINT rank_dirty_pk DO NOTHING;
 UPDATE data.rank_point p SET shadow=x.shadow
 FROM (SELECT DISTINCT m.workspace_id,m.keyword_id,m.day FROM unnest(moved) m) k
 CROSS JOIN LATERAL (SELECT q.profile,data.rank_shadow(q.workspace_id,q.keyword_id,q.day,q.profile,q.observed_at)
   AS shadow FROM data.rank_point q
   WHERE q.workspace_id=k.workspace_id AND q.keyword_id=k.keyword_id AND q.day=k.day) x
 WHERE p.workspace_id=k.workspace_id AND p.keyword_id=k.keyword_id AND p.day=k.day AND p.profile=x.profile
   AND p.shadow IS DISTINCT FROM x.shadow;
 RETURN NULL;
END $$;

-- Host sums of one website as of one day: the hosts of the newest result list
-- of every keyword up to that day, once for manual points (profile '') and
-- once per supplier profile together with the manual points. A reader uses
-- the profile it may see, or ''. Hosts below half a percent of a segment's
-- keywords with result lists (at least two) are left out, except the own
-- website and fixed competitors. Results older than 400 days live on only in
-- the sums computed before.
CREATE OR REPLACE FUNCTION data.rank_host_refresh(w uuid,d integer) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.rank_host_day WHERE workspace_id=w AND day=d;
 WITH own AS (
   SELECT data.rank_host('https://'||domain) AS host FROM app.workspace WHERE id=w
 ), views AS (
   SELECT ''::text AS view UNION SELECT DISTINCT profile FROM data.rank_latest WHERE workspace_id=w AND profile<>''
 ), keys AS (
   SELECT DISTINCT keyword_id FROM data.rank_latest WHERE workspace_id=w AND first_day<=d
 ), pts AS MATERIALIZED (
   SELECT v.view,x.* FROM views v CROSS JOIN keys k CROSS JOIN LATERAL (
     SELECT p.keyword_id,p.day,p.profile,p.device,p.market,p.language,p.location,p."position",p.results
     FROM data.rank_point p WHERE p.workspace_id=w AND p.keyword_id=k.keyword_id AND p.day<=d
       AND (p.profile='' OR p.profile=v.view)
     ORDER BY p.day DESC,p.observed_at DESC,p.profile DESC LIMIT 1) x
   WHERE x.results>0
 ), best AS (
   SELECT p.view,p.keyword_id,
     CASE WHEN data.rank_is_own(h.host,own.host) THEN own.host ELSE h.host END AS host,min(h.organic) AS pos
   FROM pts p JOIN data.rank_hit h ON h.workspace_id=w AND h.keyword_id=p.keyword_id AND h.day=p.day
     AND h.profile=p.profile
   CROSS JOIN own WHERE h.organic IS NOT NULL GROUP BY 1,2,3
 ), agg AS (
   SELECT p.view,p.device,p.market,p.language,p.location,b.host,count(*) AS keywords,
     count(*) FILTER (WHERE p."position" IS NOT NULL) AS shared,count(*) FILTER (WHERE b.pos<=3) AS top3,
     count(*) FILTER (WHERE b.pos<=10) AS top10,sum(b.pos) AS position_sum,sum(data.rank_ctr(b.pos)) AS ctr_sum
   FROM best b JOIN pts p USING (view,keyword_id)
   GROUP BY p.view,p.device,p.market,p.language,p.location,b.host
 ), seg AS (
   SELECT view,device,market,language,location,count(*) AS listed FROM pts
   GROUP BY view,device,market,language,location
 )
 INSERT INTO data.rank_host_day(workspace_id,day,profile,shadow,device,market,language,location,host,keywords,
   shared,top3,top10,position_sum,ctr_sum)
 SELECT w,d,a.view,'',a.device,a.market,a.language,a.location,a.host,a.keywords,a.shared,a.top3,a.top10,
   a.position_sum,a.ctr_sum
 FROM agg a JOIN seg s USING (view,device,market,language,location) CROSS JOIN own
 WHERE a.keywords>=greatest(2,ceil(s.listed*0.005)) OR a.host=own.host
   OR a.host IN (SELECT c.host FROM data.rank_competitor c WHERE c.workspace_id=w);
$$;

-- The backfill of rankings_model.sql, now with the state.
CREATE OR REPLACE FUNCTION data.rank_backfill() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid; kw uuid;
BEGIN
 ALTER TABLE data.rank_point DISABLE TRIGGER rank_point_insert;
 ALTER TABLE data.rank_point DISABLE TRIGGER rank_point_update;
 ALTER TABLE data.rank_point DISABLE TRIGGER rank_latest_insert;
 ALTER TABLE data.rank_point DISABLE TRIGGER rank_latest_update;
 INSERT INTO data.rank_point(workspace_id,keyword_id,day,profile,observed_at,source,device,market,language,
   location,depth,"position",absolute,url,results,topic)
 SELECT DISTINCT ON (a.workspace_id,a.keyword_id,a.observed_at/86400000,a.profile)
   a.workspace_id,a.keyword_id,(a.observed_at/86400000)::integer,a.profile,a.observed_at,a.source,k.device,k.market,
   k.language,k.location,a.depth,a."position",a.absolute,
   CASE WHEN length(a.landing) BETWEEN 1 AND 2048 THEN a.landing END,0,coalesce(k.topic,'')
 FROM data.keyword_position a JOIN data.keyword k ON k.workspace_id=a.workspace_id AND k.id=a.keyword_id
 ORDER BY a.workspace_id,a.keyword_id,a.observed_at/86400000,a.profile,a.observed_at DESC
 ON CONFLICT ON CONSTRAINT rank_point_pk DO NOTHING;
 FOR w,kw IN SELECT DISTINCT r.workspace_id,r.keyword_id FROM data.keyword_reading r WHERE r.kind='serp' LOOP
   PERFORM data.rank_apply(ARRAY(SELECT r FROM data.keyword_reading r
     WHERE r.workspace_id=w AND r.keyword_id=kw AND r.kind='serp'));
 END LOOP;
 UPDATE data.rank_point p SET shadow=data.rank_shadow(p.workspace_id,p.keyword_id,p.day,p.profile,p.observed_at)
 WHERE EXISTS(SELECT FROM data.rank_point o WHERE o.workspace_id=p.workspace_id AND o.keyword_id=p.keyword_id
   AND o.day=p.day AND o.profile<>p.profile);
 ALTER TABLE data.rank_point ENABLE TRIGGER rank_point_insert;
 ALTER TABLE data.rank_point ENABLE TRIGGER rank_point_update;
 ALTER TABLE data.rank_point ENABLE TRIGGER rank_latest_insert;
 ALTER TABLE data.rank_point ENABLE TRIGGER rank_latest_update;
 PERFORM data.rank_latest_rebuild(NULL);
 PERFORM data.rank_day_rebuild(NULL);
 PERFORM data.rank_step_rebuild(NULL);
 INSERT INTO data.rank_dirty(workspace_id,day,marked_at)
 SELECT DISTINCT workspace_id,day,0 FROM data.rank_point WHERE day>=data.rank_horizon()
 ON CONFLICT ON CONSTRAINT rank_dirty_pk DO NOTHING;
END $$;

-- Keywords of the website in an accepted ranking order that is not settled
-- yet: they are being measured. Readers of the website may see this.
CREATE FUNCTION data.rank_measuring(w uuid) RETURNS TABLE(keyword_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT (i->>'id')::uuid FROM jobs.keyword_order j
 CROSS JOIN LATERAL jsonb_array_elements(j.plan#>'{quote,items}') i
 WHERE w=app.module_site('keywords',false) AND j.workspace_id=w AND j.organization_id=app.config('org')::uuid
   AND j.accepted_at IS NOT NULL AND j.settled_at IS NULL AND j.plan#>>'{quote,kind}' IN ('serp','tracking')
   AND jsonb_typeof(i->'id')='string'
$$;

CREATE INDEX rank_open_orders ON jobs.keyword_order(workspace_id) WHERE settled_at IS NULL AND accepted_at IS NOT NULL;

ALTER TABLE data.rank_step ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.rank_step FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.rank_step TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY rank_read ON data.rank_step FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) AND (profile='' OR profile=(SELECT data.rank_profile())));
GRANT SELECT ON data.rank_step TO cf_app;

REVOKE ALL ON FUNCTION data.rank_fold(text),data.rank_measuring(uuid),data.rank_known_volume(uuid,uuid,text),data.rank_research_volume(),
 data.rank_step_diff(data.rank_point[],data.rank_point[]),data.rank_step_rebuild(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.rank_fold(text),data.rank_measuring(uuid) TO cf_app;

-- Upgrade: volumes from keyword research for stored points, then the state
-- and the host sums of every day again. The worker computes the host sums
-- within minutes.
ALTER TABLE data.rank_point DISABLE TRIGGER rank_point_update;
ALTER TABLE data.rank_point DISABLE TRIGGER rank_latest_update;
UPDATE data.rank_point p SET volume=data.rank_known_volume(p.workspace_id,p.keyword_id,p.profile)
WHERE p.volume IS NULL;
ALTER TABLE data.rank_point ENABLE TRIGGER rank_point_update;
ALTER TABLE data.rank_point ENABLE TRIGGER rank_latest_update;
SELECT data.rank_latest_rebuild(NULL);
SELECT data.rank_day_rebuild(NULL);
SELECT data.rank_step_rebuild(NULL);
INSERT INTO data.rank_dirty(workspace_id,day,marked_at)
SELECT DISTINCT workspace_id,day,0 FROM data.rank_point WHERE day>=data.rank_horizon()
ON CONFLICT ON CONSTRAINT rank_dirty_pk DO NOTHING;
