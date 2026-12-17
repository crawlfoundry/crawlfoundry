-- Extends the rankings read model (rankings_read.sql, docs/rankings-read.md):
-- search volume at measurement time, topic sums, one count per keyword and
-- day, host day sums for competitors, hit retention, missing order items and
-- saved views.

-- A host of the own website: the domain itself or one of its subdomains.
CREATE FUNCTION data.rank_is_own(host text,own text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT host=own OR right(host,length(own)+1)='.'||own
$$;

-- A page address for comparisons: without scheme, "www." and closing slash.
CREATE FUNCTION data.rank_page(url text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT lower(regexp_replace(regexp_replace(url,'^https?://(www\.)?','','i'),'/$',''))
$$;

-- The search volume of a metrics reading, or null.
CREATE FUNCTION data.rank_volume_of(value jsonb) RETURNS integer
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT CASE WHEN jsonb_typeof(value->'volume')='number'
   AND (value->>'volume')::numeric BETWEEN 0 AND 2147483647 THEN round((value->>'volume')::numeric)::integer END
$$;

-- topic copies the keyword topic, so that day sums can be kept per topic.
-- volume is the search volume known when the point was stored: the newest
-- metrics reading of the keyword in the same data profile or without one.
-- own_urls counts the distinct own pages among the organic results.
-- shadow marks a point that another visible point of the same keyword and
-- day replaces: '~' for a supplier point after a newer manual one, the
-- profile of the newer supplier point for a manual one.
ALTER TABLE data.rank_point
 ADD COLUMN topic text NOT NULL DEFAULT '',
 ADD COLUMN volume integer,
 ADD COLUMN own_urls smallint NOT NULL DEFAULT 0,
 ADD COLUMN shadow text NOT NULL DEFAULT '',
 ADD CONSTRAINT rank_point_model CHECK ((volume IS NULL OR volume>=0) AND own_urls BETWEEN 0 AND 250
   AND (shadow IN ('','~') OR shadow ~ '^[0-9a-f]{64}$') AND (shadow<>'~' OR profile<>'')
   AND (shadow !~ '^[0-9a-f]' OR profile=''));

ALTER TABLE data.rank_latest
 ADD COLUMN url text,
 ADD COLUMN volume integer,
 ADD COLUMN own_urls smallint NOT NULL DEFAULT 0,
 ADD COLUMN prev_url text,
 ADD COLUMN prev_volume integer,
 ADD COLUMN prev_own_urls smallint;

-- Sums per topic as well. listed counts points with a stored result list,
-- the sample of competitor shares. The volume sums give the visibility
-- weighted by search volume: volume_ctr/(volume_sum*2760).
ALTER TABLE data.rank_day
 ADD COLUMN topic text NOT NULL DEFAULT '',
 ADD COLUMN shadow text NOT NULL DEFAULT '',
 ADD COLUMN listed integer NOT NULL DEFAULT 0,
 ADD COLUMN volume_known integer NOT NULL DEFAULT 0,
 ADD COLUMN volume_sum bigint NOT NULL DEFAULT 0,
 ADD COLUMN volume_ctr bigint NOT NULL DEFAULT 0,
 DROP CONSTRAINT rank_day_pk,
 ADD CONSTRAINT rank_day_pk PRIMARY KEY (workspace_id,day,profile,shadow,device,market,language,location,topic),
 ADD CONSTRAINT rank_day_model CHECK (listed BETWEEN 0 AND measured AND volume_known BETWEEN 0 AND measured
   AND volume_sum>=0 AND volume_ctr>=0);

-- Competitor sums per website, day, data profile and segment: each host with
-- its best organic position per keyword. Hosts below half a percent of the
-- segment's keywords with result lists (at least two) are left out, except
-- the own website and fixed competitors. The worker computes changed days
-- (data.rank_maintain), so new results appear within a minute.
CREATE TABLE data.rank_host_day (
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 day integer NOT NULL,
 profile text NOT NULL,
 shadow text NOT NULL,
 device text NOT NULL,
 market text NOT NULL,
 language text NOT NULL,
 location text NOT NULL,
 host text NOT NULL,
 keywords integer NOT NULL,
 shared integer NOT NULL,
 top3 integer NOT NULL,
 top10 integer NOT NULL,
 position_sum bigint NOT NULL,
 ctr_sum bigint NOT NULL,
 CONSTRAINT rank_host_day_pk PRIMARY KEY (workspace_id,day,profile,shadow,device,market,language,location,host),
 CONSTRAINT rank_host_day_bound CHECK (keywords>=1 AND shared BETWEEN 0 AND keywords AND top3 BETWEEN 0 AND top10
   AND top10 BETWEEN 0 AND keywords AND position_sum>=keywords AND ctr_sum>=0 AND length(host) BETWEEN 1 AND 253)
);
CREATE INDEX rank_host_day_host ON data.rank_host_day(workspace_id,host,day);

-- Days whose host sums must be computed again.
CREATE TABLE data.rank_dirty (
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 day integer NOT NULL,
 marked_at bigint NOT NULL,
 CONSTRAINT rank_dirty_pk PRIMARY KEY (workspace_id,day)
);

-- Results by website and day for host sums and retention. The host index
-- served the former per-request competitor scan.
DROP INDEX data.rank_hit_host;
CREATE INDEX rank_hit_day ON data.rank_hit(workspace_id,day) INCLUDE (keyword_id,profile,organic,host);

-- The first UTC day whose results stay complete: 400 days, as for full readings.
CREATE FUNCTION data.rank_horizon() RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (floor(extract(epoch FROM clock_timestamp())*1000)::bigint/86400000)::integer-400
$$;

-- The shadow of one point from the other points of its keyword and day. Ties
-- go to the supplier point, as in the current state of a keyword.
CREATE FUNCTION data.rank_shadow(w uuid,kw uuid,d integer,prof text,at bigint) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN prof='' THEN coalesce((SELECT o.profile FROM data.rank_point o
     WHERE o.workspace_id=w AND o.keyword_id=kw AND o.day=d AND o.profile<>'' AND o.observed_at>=at
     ORDER BY o.observed_at DESC,o.profile DESC LIMIT 1),'')
   WHEN EXISTS(SELECT FROM data.rank_point o WHERE o.workspace_id=w AND o.keyword_id=kw AND o.day=d
     AND o.profile='' AND o.observed_at>at) THEN '~' ELSE '' END
$$;

-- Adds (sign 1) or removes (sign -1) whole points from their day sums.
-- Removal updates existing rows first, because an insert checks the
-- negative row before it meets the conflict.
CREATE FUNCTION data.rank_day_apply(pts data.rank_point[],sign integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF pts IS NULL OR cardinality(pts)=0 THEN RETURN; END IF;
 IF sign<0 THEN
   UPDATE data.rank_day d SET measured=d.measured-a.measured,ranked=d.ranked-a.ranked,
     position_sum=d.position_sum-a.position_sum,ctr_sum=d.ctr_sum-a.ctr_sum,g1=d.g1-a.g1,g2_3=d.g2_3-a.g2_3,
     g4_10=d.g4_10-a.g4_10,g11_20=d.g11_20-a.g11_20,g21_30=d.g21_30-a.g21_30,g31_40=d.g31_40-a.g31_40,
     g41_50=d.g41_50-a.g41_50,g51_100=d.g51_100-a.g51_100,not_found=d.not_found-a.not_found,
     beyond=d.beyond-a.beyond,listed=d.listed-a.listed,volume_known=d.volume_known-a.volume_known,
     volume_sum=d.volume_sum-a.volume_sum,volume_ctr=d.volume_ctr-a.volume_ctr
   FROM data.rank_day_sums(pts) a
   WHERE d.workspace_id=a.workspace_id AND d.day=a.day AND d.profile=a.profile AND d.shadow=a.shadow
     AND d.device=a.device AND d.market=a.market AND d.language=a.language AND d.location=a.location
     AND d.topic=a.topic;
   DELETE FROM data.rank_day d USING (SELECT DISTINCT p.workspace_id,p.day FROM unnest(pts) p) a
   WHERE d.workspace_id=a.workspace_id AND d.day=a.day AND d.measured=0;
   RETURN;
 END IF;
 INSERT INTO data.rank_day AS d(workspace_id,day,profile,shadow,device,market,language,location,topic,measured,
   ranked,position_sum,ctr_sum,g1,g2_3,g4_10,g11_20,g21_30,g31_40,g41_50,g51_100,not_found,beyond,listed,
   volume_known,volume_sum,volume_ctr)
 SELECT * FROM data.rank_day_sums(pts)
 ON CONFLICT ON CONSTRAINT rank_day_pk DO UPDATE SET measured=d.measured+excluded.measured,
   ranked=d.ranked+excluded.ranked,position_sum=d.position_sum+excluded.position_sum,
   ctr_sum=d.ctr_sum+excluded.ctr_sum,g1=d.g1+excluded.g1,g2_3=d.g2_3+excluded.g2_3,
   g4_10=d.g4_10+excluded.g4_10,g11_20=d.g11_20+excluded.g11_20,g21_30=d.g21_30+excluded.g21_30,
   g31_40=d.g31_40+excluded.g31_40,g41_50=d.g41_50+excluded.g41_50,g51_100=d.g51_100+excluded.g51_100,
   not_found=d.not_found+excluded.not_found,beyond=d.beyond+excluded.beyond,listed=d.listed+excluded.listed,
   volume_known=d.volume_known+excluded.volume_known,volume_sum=d.volume_sum+excluded.volume_sum,
   volume_ctr=d.volume_ctr+excluded.volume_ctr;
END $$;

-- The day sums of a set of points, in the column order of data.rank_day.
CREATE FUNCTION data.rank_day_sums(pts data.rank_point[])
RETURNS TABLE(workspace_id uuid,day integer,profile text,shadow text,device text,market text,language text,
 location text,topic text,measured integer,ranked integer,position_sum bigint,ctr_sum bigint,g1 integer,
 g2_3 integer,g4_10 integer,g11_20 integer,g21_30 integer,g31_40 integer,g41_50 integer,g51_100 integer,
 not_found integer,beyond integer,listed integer,volume_known integer,volume_sum bigint,volume_ctr bigint)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.workspace_id,p.day,p.profile,p.shadow,p.device,p.market,p.language,p.location,p.topic,
   count(*)::integer,count(p."position")::integer,coalesce(sum(p."position"),0)::bigint,
   coalesce(sum(data.rank_ctr(p."position")),0)::bigint,
   (count(*) FILTER (WHERE p."position"=1))::integer,(count(*) FILTER (WHERE p."position" BETWEEN 2 AND 3))::integer,
   (count(*) FILTER (WHERE p."position" BETWEEN 4 AND 10))::integer,
   (count(*) FILTER (WHERE p."position" BETWEEN 11 AND 20))::integer,
   (count(*) FILTER (WHERE p."position" BETWEEN 21 AND 30))::integer,
   (count(*) FILTER (WHERE p."position" BETWEEN 31 AND 40))::integer,
   (count(*) FILTER (WHERE p."position" BETWEEN 41 AND 50))::integer,
   (count(*) FILTER (WHERE p."position" BETWEEN 51 AND 100))::integer,
   (count(*) FILTER (WHERE p."position" IS NULL AND p.depth>=100))::integer,
   (count(*) FILTER (WHERE p."position" IS NULL AND p.depth<100))::integer,
   (count(*) FILTER (WHERE p.results>0))::integer,count(p.volume)::integer,coalesce(sum(p.volume),0)::bigint,
   coalesce(sum(p.volume::bigint*data.rank_ctr(p."position")),0)::bigint
 FROM unnest(pts) p
 GROUP BY p.workspace_id,p.day,p.profile,p.shadow,p.device,p.market,p.language,p.location,p.topic
$$;

-- Statement triggers replace the row trigger: one aggregate per statement.
-- They keep the day sums, mark days for new host sums and settle shadows of
-- keywords measured more than once on a day.
DROP TRIGGER rank_day_change ON data.rank_point;
DROP FUNCTION data.rank_day_change();
DROP FUNCTION data.rank_day_add(data.rank_point,integer);

CREATE FUNCTION data.rank_point_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE gone data.rank_point[]; came data.rank_point[]; moved data.rank_point[];
 horizon integer:=data.rank_horizon(); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') THEN SELECT array_agg(o) INTO gone FROM old_rows o; END IF;
 IF TG_OP IN ('UPDATE','INSERT') THEN SELECT array_agg(n) INTO came FROM new_rows n; END IF;
 PERFORM data.rank_day_apply(gone,-1);
 PERFORM data.rank_day_apply(came,1);
 -- Points whose measurement or shadow changed. A topic or volume change
 -- leaves the results and their host sums as they are.
 IF TG_OP='UPDATE' THEN
   SELECT array_agg(n) INTO moved FROM new_rows n JOIN old_rows o ON o.workspace_id=n.workspace_id
     AND o.keyword_id=n.keyword_id AND o.day=n.day AND o.profile=n.profile
   WHERE (o.observed_at,o."position",o.depth,o.shadow) IS DISTINCT FROM (n.observed_at,n."position",n.depth,n.shadow);
 ELSE moved:=coalesce(gone,came);
 END IF;
 IF moved IS NULL THEN RETURN NULL; END IF;
 INSERT INTO data.rank_dirty(workspace_id,day,marked_at)
 SELECT DISTINCT m.workspace_id,m.day,at_ms FROM unnest(moved) m WHERE m.day>=horizon
 ON CONFLICT ON CONSTRAINT rank_dirty_pk DO NOTHING;
 -- Another point of the same keyword and day may now replace this one or
 -- stop doing so. The nested update runs these triggers once more.
 UPDATE data.rank_point p SET shadow=x.shadow
 FROM (SELECT DISTINCT m.workspace_id,m.keyword_id,m.day FROM unnest(moved) m) k
 CROSS JOIN LATERAL (SELECT q.profile,data.rank_shadow(q.workspace_id,q.keyword_id,q.day,q.profile,q.observed_at)
   AS shadow FROM data.rank_point q
   WHERE q.workspace_id=k.workspace_id AND q.keyword_id=k.keyword_id AND q.day=k.day) x
 WHERE p.workspace_id=k.workspace_id AND p.keyword_id=k.keyword_id AND p.day=k.day AND p.profile=x.profile
   AND p.shadow IS DISTINCT FROM x.shadow;
 RETURN NULL;
END $$;
CREATE TRIGGER rank_point_insert AFTER INSERT ON data.rank_point
 REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_point_change();
CREATE TRIGGER rank_point_update AFTER UPDATE ON data.rank_point
 REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_point_change();
CREATE TRIGGER rank_point_delete AFTER DELETE ON data.rank_point
 REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_point_change();

-- Recomputes the day sums of one website or of all.
CREATE OR REPLACE FUNCTION data.rank_day_rebuild(w uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE site uuid;
BEGIN
 DELETE FROM data.rank_day WHERE w IS NULL OR workspace_id=w;
 FOR site IN SELECT DISTINCT workspace_id FROM data.rank_point WHERE w IS NULL OR workspace_id=w LOOP
   PERFORM data.rank_day_apply(ARRAY(SELECT p FROM data.rank_point p WHERE p.workspace_id=site),1);
 END LOOP;
END $$;

-- The latest rows carry the ranking page, volume and own pages as well.
CREATE OR REPLACE FUNCTION data.rank_latest_refresh(ws uuid[],kws uuid[],profiles text[]) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH keys AS (SELECT DISTINCT * FROM unnest(ws,kws,profiles) AS k(workspace_id,keyword_id,profile))
 DELETE FROM data.rank_latest l USING keys k
 WHERE l.workspace_id=k.workspace_id AND l.keyword_id=k.keyword_id AND l.profile=k.profile
   AND NOT EXISTS (SELECT FROM data.rank_point p WHERE p.workspace_id=k.workspace_id
     AND p.keyword_id=k.keyword_id AND p.profile=k.profile);
 WITH keys AS (SELECT DISTINCT * FROM unnest(ws,kws,profiles) AS k(workspace_id,keyword_id,profile))
 INSERT INTO data.rank_latest AS l(workspace_id,keyword_id,profile,first_day,day,observed_at,"position",depth,
   url,volume,own_urls,prev_day,prev_observed_at,prev_position,prev_depth,prev_url,prev_volume,prev_own_urls)
 SELECT k.workspace_id,k.keyword_id,k.profile,f.day,a.day,a.observed_at,a."position",a.depth,a.url,a.volume,
   a.own_urls,b.day,b.observed_at,b."position",b.depth,b.url,b.volume,b.own_urls
 FROM keys k
 CROSS JOIN LATERAL (SELECT p.day,p.observed_at,p."position",p.depth,p.url,p.volume,p.own_urls FROM data.rank_point p
   WHERE p.workspace_id=k.workspace_id AND p.keyword_id=k.keyword_id AND p.profile=k.profile
   ORDER BY p.day DESC LIMIT 1) a
 CROSS JOIN LATERAL (SELECT p.day FROM data.rank_point p
   WHERE p.workspace_id=k.workspace_id AND p.keyword_id=k.keyword_id AND p.profile=k.profile
   ORDER BY p.day LIMIT 1) f
 LEFT JOIN LATERAL (SELECT p.day,p.observed_at,p."position",p.depth,p.url,p.volume,p.own_urls FROM data.rank_point p
   WHERE p.workspace_id=k.workspace_id AND p.keyword_id=k.keyword_id AND p.profile=k.profile AND p.day<a.day
   ORDER BY p.day DESC LIMIT 1) b ON true
 ON CONFLICT ON CONSTRAINT rank_latest_pk DO UPDATE SET first_day=excluded.first_day,day=excluded.day,
   observed_at=excluded.observed_at,"position"=excluded."position",depth=excluded.depth,url=excluded.url,
   volume=excluded.volume,own_urls=excluded.own_urls,prev_day=excluded.prev_day,
   prev_observed_at=excluded.prev_observed_at,prev_position=excluded.prev_position,prev_depth=excluded.prev_depth,
   prev_url=excluded.prev_url,prev_volume=excluded.prev_volume,prev_own_urls=excluded.prev_own_urls;
$$;

-- Updates refresh only keys whose stored measurement changed, so a topic
-- change or a settled shadow costs no lookups.
CREATE FUNCTION data.rank_latest_moved() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ws uuid[]; kws uuid[]; profiles text[];
BEGIN
 SELECT array_agg(workspace_id),array_agg(keyword_id),array_agg(profile) INTO ws,kws,profiles
 FROM (SELECT DISTINCT n.workspace_id,n.keyword_id,n.profile FROM new_rows n JOIN old_rows o
   ON o.workspace_id=n.workspace_id AND o.keyword_id=n.keyword_id AND o.day=n.day AND o.profile=n.profile
   WHERE (o.observed_at,o."position",o.depth,o.url,o.volume,o.own_urls)
     IS DISTINCT FROM (n.observed_at,n."position",n.depth,n.url,n.volume,n.own_urls)) c;
 IF ws IS NOT NULL THEN PERFORM data.rank_latest_refresh(ws,kws,profiles); END IF;
 RETURN NULL;
END $$;
DROP TRIGGER rank_latest_update ON data.rank_point;
CREATE TRIGGER rank_latest_update AFTER UPDATE ON data.rank_point
 REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_latest_moved();

-- Stores readings as day points and results, now with topic, volume and the
-- count of own pages.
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
   coalesce(k.topic,''),
   (SELECT data.rank_volume_of(m.value) FROM data.keyword_reading m
     WHERE m.workspace_id=i.workspace_id AND m.keyword_id=i.keyword_id AND m.kind='metrics'
       AND (m.profile='' OR m.profile=i.profile) AND data.rank_volume_of(m.value) IS NOT NULL
     ORDER BY m.observed_at DESC LIMIT 1),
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

-- A metrics reading completes the volume of points that had none yet.
CREATE OR REPLACE FUNCTION data.rank_capture() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE batch data.keyword_reading[];
BEGIN
 IF TG_OP='UPDATE' THEN
   DELETE FROM data.rank_point p USING old_rows o
   WHERE o.kind='serp' AND p.workspace_id=o.workspace_id AND p.keyword_id=o.keyword_id
     AND p.day=o.observed_at/86400000 AND p.profile=o.profile AND p.observed_at=o.observed_at
     AND NOT EXISTS(SELECT FROM new_rows n WHERE n.workspace_id=o.workspace_id AND n.keyword_id=o.keyword_id
       AND n.kind='serp' AND n.observed_at=o.observed_at AND n.profile=o.profile);
 END IF;
 SELECT array_agg(n) INTO batch FROM new_rows n WHERE n.kind='serp';
 IF batch IS NOT NULL THEN PERFORM data.rank_apply(batch); END IF;
 UPDATE data.rank_point p SET volume=v.volume
 FROM (SELECT DISTINCT ON (n.workspace_id,n.keyword_id,n.profile) n.workspace_id,n.keyword_id,n.profile,
     data.rank_volume_of(n.value) AS volume FROM new_rows n
   WHERE n.kind='metrics' AND data.rank_volume_of(n.value) IS NOT NULL
   ORDER BY n.workspace_id,n.keyword_id,n.profile,n.observed_at DESC) v
 WHERE p.workspace_id=v.workspace_id AND p.keyword_id=v.keyword_id AND p.volume IS NULL
   AND (v.profile='' OR v.profile=p.profile);
 RETURN NULL;
END $$;

-- A changed keyword topic moves the keyword's points to the new topic sums.
CREATE FUNCTION data.rank_topic_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE data.rank_point p SET topic=coalesce(n.topic,'')
 FROM new_rows n JOIN old_rows o ON o.workspace_id=n.workspace_id AND o.id=n.id
 WHERE coalesce(n.topic,'') IS DISTINCT FROM coalesce(o.topic,'')
   AND p.workspace_id=n.workspace_id AND p.keyword_id=n.id;
 RETURN NULL;
END $$;
CREATE TRIGGER rank_topic_change AFTER UPDATE ON data.keyword
 REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_topic_change();

-- Host sums of one website and day from its results.
CREATE FUNCTION data.rank_host_refresh(w uuid,d integer) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.rank_host_day WHERE workspace_id=w AND day=d;
 WITH own AS (
   SELECT data.rank_host('https://'||domain) AS host FROM app.workspace WHERE id=w
 ), pts AS (
   SELECT keyword_id,profile,shadow,device,market,language,location,"position" FROM data.rank_point
   WHERE workspace_id=w AND day=d AND results>0
 ), best AS (
   SELECT h.keyword_id,h.profile,
     CASE WHEN data.rank_is_own(h.host,own.host) THEN own.host ELSE h.host END AS host,min(h.organic) AS pos
   FROM data.rank_hit h CROSS JOIN own
   WHERE h.workspace_id=w AND h.day=d AND h.organic IS NOT NULL GROUP BY 1,2,3
 ), agg AS (
   SELECT p.profile,p.shadow,p.device,p.market,p.language,p.location,b.host,count(*) AS keywords,
     count(*) FILTER (WHERE p."position" IS NOT NULL) AS shared,count(*) FILTER (WHERE b.pos<=3) AS top3,
     count(*) FILTER (WHERE b.pos<=10) AS top10,sum(b.pos) AS position_sum,sum(data.rank_ctr(b.pos)) AS ctr_sum
   FROM best b JOIN pts p USING (keyword_id,profile)
   GROUP BY p.profile,p.shadow,p.device,p.market,p.language,p.location,b.host
 ), seg AS (
   SELECT profile,shadow,device,market,language,location,count(*) AS listed FROM pts
   GROUP BY profile,shadow,device,market,language,location
 )
 INSERT INTO data.rank_host_day(workspace_id,day,profile,shadow,device,market,language,location,host,keywords,
   shared,top3,top10,position_sum,ctr_sum)
 SELECT w,d,a.profile,a.shadow,a.device,a.market,a.language,a.location,a.host,a.keywords,a.shared,a.top3,a.top10,
   a.position_sum,a.ctr_sum
 FROM agg a JOIN seg s USING (profile,shadow,device,market,language,location) CROSS JOIN own
 WHERE a.keywords>=greatest(2,ceil(s.listed*0.005)) OR a.host=own.host
   OR a.host IN (SELECT c.host FROM data.rank_competitor c WHERE c.workspace_id=w);
$$;

-- A new fixed competitor needs host sums on every day with complete results.
CREATE FUNCTION data.rank_competitor_added() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO data.rank_dirty(workspace_id,day,marked_at)
 SELECT DISTINCT d.workspace_id,d.day,floor(extract(epoch FROM clock_timestamp())*1000)::bigint
 FROM data.rank_day d WHERE d.workspace_id IN (SELECT workspace_id FROM new_rows) AND d.day>=data.rank_horizon()
 ON CONFLICT ON CONSTRAINT rank_dirty_pk DO NOTHING;
 RETURN NULL;
END $$;
CREATE TRIGGER rank_competitor_added AFTER INSERT ON data.rank_competitor
 REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_competitor_added();

-- Worker maintenance, called every minute: host sums of changed days, then
-- retention. Results older than 400 days live on as host sums and as the
-- compact point. Each call stops after about five seconds.
CREATE FUNCTION data.rank_maintain() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; w uuid; d integer; done integer:=0; started timestamptz:=clock_timestamp();
 horizon integer:=data.rank_horizon();
BEGIN
 FOR r IN SELECT workspace_id,day FROM data.rank_dirty ORDER BY marked_at,workspace_id,day LIMIT 200
   FOR UPDATE SKIP LOCKED LOOP
   IF r.day>=horizon THEN PERFORM data.rank_host_refresh(r.workspace_id,r.day); END IF;
   DELETE FROM data.rank_dirty WHERE workspace_id=r.workspace_id AND day=r.day;
   done:=done+1;
   IF clock_timestamp()-started>interval '5 seconds' THEN RETURN done; END IF;
 END LOOP;
 FOR w IN SELECT id FROM app.workspace LOOP
   LOOP
     SELECT min(h.day) INTO d FROM data.rank_hit h WHERE h.workspace_id=w;
     EXIT WHEN d IS NULL OR d>=horizon;
     -- Fold the day once. A rewritten old day keeps its earlier sums.
     IF NOT EXISTS(SELECT FROM data.rank_host_day x WHERE x.workspace_id=w AND x.day=d) THEN
       PERFORM data.rank_host_refresh(w,d);
     END IF;
     DELETE FROM data.rank_hit h WHERE h.workspace_id=w AND h.day=d;
     done:=done+1;
     IF clock_timestamp()-started>interval '5 seconds' THEN RETURN done; END IF;
   END LOOP;
 END LOOP;
 RETURN done;
END $$;

-- Missing items of a finished ranking order: keywords whose purchased unit
-- delivered no search result reading for this order and that have no newer
-- one. Null when the order is not a finished ranking order of the website.
CREATE FUNCTION data.rank_order_missing(w uuid,o uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('depth',(j.plan#>>'{quote,depth}')::integer,'ids',coalesce((
   SELECT jsonb_agg(DISTINCT i->>'id') FROM jsonb_array_elements(j.plan#>'{quote,items}') i
   WHERE jsonb_typeof(i->'unit')='string'
     AND EXISTS(SELECT FROM data.keyword k WHERE k.workspace_id=w AND k.id=(i->>'id')::uuid)
     AND NOT EXISTS(SELECT FROM data.keyword_reading r WHERE r.workspace_id=w AND r.kind='serp'
       AND r.keyword_id=(i->>'id')::uuid AND (r.order_id=o OR r.observed_at>=coalesce(j.sent_at,j.accepted_at)))
 ),'[]'))
 FROM jobs.keyword_order j JOIN app.workspace a ON a.id=j.workspace_id
 WHERE j.id=o AND j.workspace_id=w AND w=app.module_site('keywords',true)
   AND j.organization_id=app.config('org')::uuid AND j.customer_id=a.customer_id
   AND j.epoch=app.config('epoch')::uuid AND j.accepted_at IS NOT NULL
   AND app.preferences(w)->>'canManage'='true'
   AND j.state IN ('completed','partial','failed','blocked','unresolved')
   AND j.plan#>>'{quote,kind}' IN ('serp','tracking')
$$;

-- Saved table views of one person per website and area. The area names the
-- table and decides which module grants access.
CREATE FUNCTION app.view_module(area text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT CASE area WHEN 'rankings' THEN 'keywords' WHEN 'keywordResearch' THEN 'keywords' END
$$;
CREATE TABLE app.saved_view (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 user_id text NOT NULL REFERENCES auth."user"(id) ON DELETE CASCADE,
 area text NOT NULL,
 name text NOT NULL,
 state jsonb NOT NULL,
 created_at bigint NOT NULL,
 updated_at bigint NOT NULL,
 version integer NOT NULL DEFAULT 1,
 CONSTRAINT saved_view_name UNIQUE (workspace_id,user_id,area,name),
 CONSTRAINT saved_view_bound CHECK (app.view_module(area) IS NOT NULL
   AND length(name) BETWEEN 1 AND 80 AND name=btrim(name) AND name !~ '[[:cntrl:]]'
   AND jsonb_typeof(state)='object' AND octet_length(state::text)<=16384
   AND updated_at>=created_at AND version>=1)
);
CREATE INDEX saved_view_person ON app.saved_view(workspace_id,user_id,area);
CREATE FUNCTION app.saved_view_limit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (SELECT count(*) FROM app.saved_view WHERE workspace_id=NEW.workspace_id AND user_id=NEW.user_id
     AND area=NEW.area)>=50 THEN RAISE check_violation; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER saved_view_limit BEFORE INSERT ON app.saved_view
 FOR EACH ROW EXECUTE FUNCTION app.saved_view_limit();
ALTER TABLE app.saved_view ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.saved_view FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.saved_view TO cf_migrate USING (true) WITH CHECK (true);
-- Only the signed-in person, only with read access to the area's module.
-- module_site admits sessions only, so the bound actor is that person.
CREATE POLICY saved_view_own ON app.saved_view FOR ALL TO cf_app
 USING (user_id=app.config('actor') AND workspace_id=app.module_site(app.view_module(area),false))
 WITH CHECK (user_id=app.config('actor') AND workspace_id=app.module_site(app.view_module(area),false));
GRANT SELECT,DELETE ON app.saved_view TO cf_app;
GRANT INSERT(workspace_id,user_id,area,name,state,created_at,updated_at),
 UPDATE(name,state,updated_at,version) ON app.saved_view TO cf_app;

ALTER TABLE data.rank_host_day ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.rank_host_day FORCE ROW LEVEL SECURITY;
ALTER TABLE data.rank_dirty ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.rank_dirty FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.rank_host_day TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.rank_dirty TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY rank_read ON data.rank_host_day FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) AND (profile='' OR profile=(SELECT data.rank_profile())));
GRANT SELECT ON data.rank_host_day TO cf_app;
CREATE POLICY rank_read ON data.rank_dirty FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
GRANT SELECT ON data.rank_dirty TO cf_app;

REVOKE ALL ON FUNCTION data.rank_is_own(text,text),data.rank_page(text),data.rank_volume_of(jsonb),data.rank_horizon(),
 data.rank_shadow(uuid,uuid,integer,text,bigint),data.rank_day_apply(data.rank_point[],integer),
 data.rank_day_sums(data.rank_point[]),data.rank_point_change(),data.rank_latest_moved(),
 data.rank_topic_change(),data.rank_host_refresh(uuid,integer),data.rank_competitor_added(),
 data.rank_maintain(),data.rank_order_missing(uuid,uuid),app.view_module(text),app.saved_view_limit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.rank_is_own(text,text),data.rank_page(text),data.rank_order_missing(uuid,uuid),
 app.view_module(text) TO cf_app;
GRANT EXECUTE ON FUNCTION data.rank_maintain() TO cf_worker;

-- Upgrade: fill the new point columns without the triggers, then rebuild.
ALTER TABLE data.rank_point DISABLE TRIGGER rank_point_update;
ALTER TABLE data.rank_point DISABLE TRIGGER rank_latest_update;
UPDATE data.rank_point p SET topic=coalesce(k.topic,'')
FROM data.keyword k WHERE k.workspace_id=p.workspace_id AND k.id=p.keyword_id AND coalesce(k.topic,'')<>'';
UPDATE data.rank_point p SET volume=(SELECT data.rank_volume_of(m.value) FROM data.keyword_reading m
   WHERE m.workspace_id=p.workspace_id AND m.keyword_id=p.keyword_id AND m.kind='metrics'
     AND (m.profile='' OR m.profile=p.profile) AND data.rank_volume_of(m.value) IS NOT NULL
   ORDER BY m.observed_at DESC LIMIT 1);
UPDATE data.rank_point p SET own_urls=x.n FROM (
   SELECT h.workspace_id,h.keyword_id,h.day,h.profile,count(DISTINCT h.url) AS n FROM data.rank_hit h
   JOIN app.workspace a ON a.id=h.workspace_id
   WHERE h.organic IS NOT NULL AND data.rank_is_own(h.host,data.rank_host('https://'||a.domain))
   GROUP BY 1,2,3,4) x
WHERE p.workspace_id=x.workspace_id AND p.keyword_id=x.keyword_id AND p.day=x.day AND p.profile=x.profile;
UPDATE data.rank_point p SET shadow=data.rank_shadow(p.workspace_id,p.keyword_id,p.day,p.profile,p.observed_at)
WHERE EXISTS(SELECT FROM data.rank_point o WHERE o.workspace_id=p.workspace_id AND o.keyword_id=p.keyword_id
  AND o.day=p.day AND o.profile<>p.profile);
ALTER TABLE data.rank_point ENABLE TRIGGER rank_point_update;
ALTER TABLE data.rank_point ENABLE TRIGGER rank_latest_update;
SELECT data.rank_latest_rebuild(NULL);
SELECT data.rank_day_rebuild(NULL);
INSERT INTO data.rank_dirty(workspace_id,day,marked_at)
SELECT DISTINCT workspace_id,day,0 FROM data.rank_point WHERE day>=data.rank_horizon();

-- The backfill of rankings_read.sql, with the statement triggers of this file.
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
 INSERT INTO data.rank_dirty(workspace_id,day,marked_at)
 SELECT DISTINCT workspace_id,day,0 FROM data.rank_point WHERE day>=data.rank_horizon()
 ON CONFLICT ON CONSTRAINT rank_dirty_pk DO NOTHING;
END $$;
