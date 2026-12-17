-- Server-side read model for rankings (docs/rankings-read.md). Every saved
-- search result reading also lands in narrow tables at day grain. They outlive
-- the 400-day archive of full result lists in data.keyword_reading, so
-- competitor histories and SERP features stay readable without parsing jsonb.
-- Day sums per website and segment are written with every measurement.
-- Every key starts with the workspace and contains the UTC day, so the tables
-- can later be partitioned by day ranges without changing a key.

-- The host of a result without "www.", for competitor grouping.
CREATE FUNCTION data.rank_host(url text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT nullif(regexp_replace(lower(substring(url FROM '^[a-zA-Z][a-zA-Z0-9+.-]*://([^/:?#]+)')),'^www\.',''),'')
$$;

-- Estimated click share in hundredths of a percent by organic position, the
-- click curve of the keyword library (clickRates). Positions below 10 count
-- as no click, as in the ranking trends.
-- Without SET clauses so that queries inline it. It uses built-ins only.
CREATE FUNCTION data.rank_ctr(pos integer) RETURNS integer
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT CASE WHEN pos BETWEEN 1 AND 10 THEN (ARRAY[2760,1580,1100,840,630,490,390,330,270,240])[pos] ELSE 0 END
$$;

-- Compares a measurement with an earlier one of the same keyword. A missing,
-- shallower or failed measurement never yields a loss or a substitute rank.
-- "lost" needs a completed check to position 100 (plan 9.5).
-- Inlined like rank_ctr.
CREATE FUNCTION data.rank_status(pos integer,depth integer,before_pos integer,before_depth integer,known boolean)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT CASE
   WHEN NOT known THEN 'first'
   WHEN pos IS NOT NULL AND before_pos IS NOT NULL THEN
     CASE WHEN pos<before_pos THEN 'up' WHEN pos>before_pos THEN 'down' ELSE 'unchanged' END
   WHEN pos IS NOT NULL THEN CASE WHEN pos<=before_depth THEN 'new' ELSE 'unknown' END
   WHEN before_pos IS NOT NULL THEN
     CASE WHEN depth>=100 THEN 'lost' WHEN before_pos<=depth THEN 'down' ELSE 'unknown' END
   WHEN depth>=before_depth OR depth>=100 THEN 'unchanged'
   ELSE 'unknown' END
$$;

-- One measurement per keyword, UTC day and data profile. A later reading of
-- the same day replaces the earlier one. Segment columns copy the keyword's
-- fixed search context so that sums can be kept without reading the keyword.
CREATE TABLE data.rank_point (
 workspace_id uuid NOT NULL,
 keyword_id uuid NOT NULL,
 day integer NOT NULL,
 profile text NOT NULL DEFAULT '',
 observed_at bigint NOT NULL,
 source text NOT NULL,
 device text NOT NULL,
 market text NOT NULL,
 language text NOT NULL,
 location text NOT NULL,
 depth smallint NOT NULL,
 "position" smallint,
 absolute smallint,
 url text,
 ai text,
 snippet text,
 local text,
 results smallint NOT NULL DEFAULT 0,
 -- Position and depth ride along in the key, so lookups per keyword read the
 -- index only.
 CONSTRAINT rank_point_pk PRIMARY KEY (workspace_id,keyword_id,day,profile) INCLUDE (observed_at,"position",depth),
 CONSTRAINT rank_point_keyword FOREIGN KEY (workspace_id,keyword_id)
   REFERENCES data.keyword(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT rank_point_bound CHECK (
   source IN ('file','manual','provider')
   AND (profile='' OR (source='provider' AND profile ~ '^[0-9a-f]{64}$'))
   AND day=observed_at/86400000 AND day BETWEEN 0 AND 2147483
   AND depth BETWEEN 1 AND 100 AND "position" BETWEEN 1 AND depth
   AND absolute BETWEEN 1 AND 250 AND ("position" IS NULL OR absolute>="position")
   AND (url IS NULL OR length(url) BETWEEN 1 AND 2048)
   AND (ai IS NULL OR ai IN ('absent','own','other','present'))
   AND (snippet IS NULL OR snippet IN ('absent','own','other','present'))
   AND (local IS NULL OR local IN ('absent','own','other','present'))
   AND results BETWEEN 0 AND 250
   AND device IN ('mobile','desktop') AND market ~ '^[A-Z]{2}$' AND length(language) BETWEEN 2 AND 8
   AND length(location)<=64
 )
);
-- Index-only scans for day ranges of a website: the last days before a
-- reference date and timelines with list or topic filters.
CREATE INDEX rank_point_day ON data.rank_point(workspace_id,day)
 INCLUDE (keyword_id,profile,observed_at,"position",depth);

-- The stored results of a measurement: host, rank and address. Organic is
-- empty for other result types. Deleting the measurement removes its results.
CREATE TABLE data.rank_hit (
 workspace_id uuid NOT NULL,
 keyword_id uuid NOT NULL,
 day integer NOT NULL,
 profile text NOT NULL,
 absolute smallint NOT NULL,
 organic smallint,
 host text NOT NULL,
 url text NOT NULL,
 CONSTRAINT rank_hit_pk PRIMARY KEY (workspace_id,keyword_id,day,profile,absolute),
 CONSTRAINT rank_hit_point FOREIGN KEY (workspace_id,keyword_id,day,profile)
   REFERENCES data.rank_point(workspace_id,keyword_id,day,profile) ON DELETE CASCADE,
 CONSTRAINT rank_hit_bound CHECK (
   absolute BETWEEN 1 AND 250 AND (organic IS NULL OR organic BETWEEN 1 AND absolute)
   AND length(host) BETWEEN 1 AND 253 AND length(url) BETWEEN 1 AND 2048
 )
);
-- Positions of one domain across keywords and days (competitor histories).
CREATE INDEX rank_hit_host ON data.rank_hit(workspace_id,host,day)
 INCLUDE (keyword_id,profile,organic) WHERE organic IS NOT NULL;

-- Sums per website, data profile, UTC day and search segment. The eight rank
-- groups add up to the ranked measurements (plan 9.5). not_found needs a
-- check to position 100, beyond counts shallower checks without a hit.
CREATE TABLE data.rank_day (
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 day integer NOT NULL,
 profile text NOT NULL,
 device text NOT NULL,
 market text NOT NULL,
 language text NOT NULL,
 location text NOT NULL,
 measured integer NOT NULL DEFAULT 0,
 ranked integer NOT NULL DEFAULT 0,
 position_sum bigint NOT NULL DEFAULT 0,
 ctr_sum bigint NOT NULL DEFAULT 0,
 g1 integer NOT NULL DEFAULT 0,
 g2_3 integer NOT NULL DEFAULT 0,
 g4_10 integer NOT NULL DEFAULT 0,
 g11_20 integer NOT NULL DEFAULT 0,
 g21_30 integer NOT NULL DEFAULT 0,
 g31_40 integer NOT NULL DEFAULT 0,
 g41_50 integer NOT NULL DEFAULT 0,
 g51_100 integer NOT NULL DEFAULT 0,
 not_found integer NOT NULL DEFAULT 0,
 beyond integer NOT NULL DEFAULT 0,
 CONSTRAINT rank_day_pk PRIMARY KEY (workspace_id,day,profile,device,market,language,location),
 CONSTRAINT rank_day_bound CHECK (
   measured>=0 AND ranked>=0 AND ranked+not_found+beyond=measured
   AND g1+g2_3+g4_10+g11_20+g21_30+g31_40+g41_50+g51_100=ranked
   AND position_sum>=ranked AND ctr_sum>=0
 )
);

-- Domains a website follows as competitors in rankings, besides those derived
-- from measured results.
CREATE TABLE data.rank_competitor (
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 host text NOT NULL,
 label text,
 created_at bigint NOT NULL,
 created_by text NOT NULL,
 CONSTRAINT rank_competitor_pk PRIMARY KEY (workspace_id,host),
 CONSTRAINT rank_competitor_bound CHECK (
   length(host) BETWEEN 3 AND 253 AND host=lower(host) AND host !~ '^www\.'
   AND host ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
   AND (label IS NULL OR (length(label) BETWEEN 1 AND 80 AND label=btrim(label)))
   AND length(created_by) BETWEEN 1 AND 200
 )
);
CREATE FUNCTION data.rank_competitor_limit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (SELECT count(*) FROM data.rank_competitor WHERE workspace_id=NEW.workspace_id)>=10 THEN
   RAISE check_violation;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rank_competitor_limit BEFORE INSERT ON data.rank_competitor
 FOR EACH ROW EXECUTE FUNCTION data.rank_competitor_limit();

-- Adds or removes one measurement from its day sum. A removal updates the
-- existing row, because an insert would check the negative row first.
CREATE FUNCTION data.rank_day_add(p data.rank_point,s integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE pos integer:=p."position";
BEGIN
 IF s<0 THEN
   UPDATE data.rank_day d SET measured=d.measured-1,ranked=d.ranked-(pos IS NOT NULL)::integer,
     position_sum=d.position_sum-coalesce(pos,0),ctr_sum=d.ctr_sum-data.rank_ctr(pos),
     g1=d.g1-coalesce(pos=1,false)::integer,g2_3=d.g2_3-coalesce(pos BETWEEN 2 AND 3,false)::integer,
     g4_10=d.g4_10-coalesce(pos BETWEEN 4 AND 10,false)::integer,
     g11_20=d.g11_20-coalesce(pos BETWEEN 11 AND 20,false)::integer,
     g21_30=d.g21_30-coalesce(pos BETWEEN 21 AND 30,false)::integer,
     g31_40=d.g31_40-coalesce(pos BETWEEN 31 AND 40,false)::integer,
     g41_50=d.g41_50-coalesce(pos BETWEEN 41 AND 50,false)::integer,
     g51_100=d.g51_100-coalesce(pos BETWEEN 51 AND 100,false)::integer,
     not_found=d.not_found-(pos IS NULL AND p.depth>=100)::integer,
     beyond=d.beyond-(pos IS NULL AND p.depth<100)::integer
   WHERE d.workspace_id=p.workspace_id AND d.day=p.day AND d.profile=p.profile AND d.device=p.device
     AND d.market=p.market AND d.language=p.language AND d.location=p.location;
   DELETE FROM data.rank_day d WHERE d.workspace_id=p.workspace_id AND d.day=p.day AND d.profile=p.profile
     AND d.device=p.device AND d.market=p.market AND d.language=p.language AND d.location=p.location
     AND d.measured=0;
   RETURN;
 END IF;
 INSERT INTO data.rank_day AS d(workspace_id,day,profile,device,market,language,location,measured,ranked,
   position_sum,ctr_sum,g1,g2_3,g4_10,g11_20,g21_30,g31_40,g41_50,g51_100,not_found,beyond)
 VALUES (p.workspace_id,p.day,p.profile,p.device,p.market,p.language,p.location,1,
   (pos IS NOT NULL)::integer,coalesce(pos,0),data.rank_ctr(pos),coalesce(pos=1,false)::integer,
   coalesce(pos BETWEEN 2 AND 3,false)::integer,coalesce(pos BETWEEN 4 AND 10,false)::integer,
   coalesce(pos BETWEEN 11 AND 20,false)::integer,coalesce(pos BETWEEN 21 AND 30,false)::integer,
   coalesce(pos BETWEEN 31 AND 40,false)::integer,coalesce(pos BETWEEN 41 AND 50,false)::integer,
   coalesce(pos BETWEEN 51 AND 100,false)::integer,
   (pos IS NULL AND p.depth>=100)::integer,(pos IS NULL AND p.depth<100)::integer)
 ON CONFLICT ON CONSTRAINT rank_day_pk DO UPDATE SET measured=d.measured+1,
   ranked=d.ranked+excluded.ranked,position_sum=d.position_sum+excluded.position_sum,
   ctr_sum=d.ctr_sum+excluded.ctr_sum,g1=d.g1+excluded.g1,g2_3=d.g2_3+excluded.g2_3,
   g4_10=d.g4_10+excluded.g4_10,g11_20=d.g11_20+excluded.g11_20,g21_30=d.g21_30+excluded.g21_30,
   g31_40=d.g31_40+excluded.g31_40,g41_50=d.g41_50+excluded.g41_50,g51_100=d.g51_100+excluded.g51_100,
   not_found=d.not_found+excluded.not_found,beyond=d.beyond+excluded.beyond;
END $$;

CREATE FUNCTION data.rank_day_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') THEN PERFORM data.rank_day_add(OLD,-1); END IF;
 IF TG_OP IN ('UPDATE','INSERT') THEN PERFORM data.rank_day_add(NEW,1); END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER rank_day_change AFTER INSERT OR UPDATE OR DELETE ON data.rank_point
 FOR EACH ROW EXECUTE FUNCTION data.rank_day_change();

-- Recomputes the day sums of one website or of all. Idempotent, used by the
-- backfill and as a repair path.
CREATE FUNCTION data.rank_day_rebuild(w uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.rank_day WHERE w IS NULL OR workspace_id=w;
 INSERT INTO data.rank_day(workspace_id,day,profile,device,market,language,location,measured,ranked,
   position_sum,ctr_sum,g1,g2_3,g4_10,g11_20,g21_30,g31_40,g41_50,g51_100,not_found,beyond)
 SELECT workspace_id,day,profile,device,market,language,location,count(*),count("position"),
   coalesce(sum("position"),0),sum(data.rank_ctr("position")),
   count(*) FILTER (WHERE "position"=1),count(*) FILTER (WHERE "position" BETWEEN 2 AND 3),
   count(*) FILTER (WHERE "position" BETWEEN 4 AND 10),count(*) FILTER (WHERE "position" BETWEEN 11 AND 20),
   count(*) FILTER (WHERE "position" BETWEEN 21 AND 30),count(*) FILTER (WHERE "position" BETWEEN 31 AND 40),
   count(*) FILTER (WHERE "position" BETWEEN 41 AND 50),count(*) FILTER (WHERE "position" BETWEEN 51 AND 100),
   count(*) FILTER (WHERE "position" IS NULL AND depth>=100),count(*) FILTER (WHERE "position" IS NULL AND depth<100)
 FROM data.rank_point WHERE w IS NULL OR workspace_id=w
 GROUP BY workspace_id,day,profile,device,market,language,location;
$$;

-- The two newest points of each keyword and data profile and its first day.
-- Current states, the change since the previous measurement and the period
-- check read one small row per keyword instead of the point history.
CREATE TABLE data.rank_latest (
 workspace_id uuid NOT NULL,
 keyword_id uuid NOT NULL,
 profile text NOT NULL,
 first_day integer NOT NULL,
 day integer NOT NULL,
 observed_at bigint NOT NULL,
 "position" smallint,
 depth smallint NOT NULL,
 prev_day integer,
 prev_observed_at bigint,
 prev_position smallint,
 prev_depth smallint,
 CONSTRAINT rank_latest_pk PRIMARY KEY (workspace_id,keyword_id,profile),
 CONSTRAINT rank_latest_keyword FOREIGN KEY (workspace_id,keyword_id)
   REFERENCES data.keyword(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT rank_latest_bound CHECK (
   first_day<=day AND (prev_day IS NULL OR (first_day<=prev_day AND prev_day<day
     AND prev_observed_at IS NOT NULL AND prev_depth IS NOT NULL))
   AND (prev_day IS NOT NULL OR (prev_observed_at IS NULL AND prev_position IS NULL AND prev_depth IS NULL))
 )
);

-- Recomputes the rows of the given keys from their points. Each key costs a
-- few index lookups.
CREATE FUNCTION data.rank_latest_refresh(ws uuid[],kws uuid[],profiles text[]) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH keys AS (SELECT DISTINCT * FROM unnest(ws,kws,profiles) AS k(workspace_id,keyword_id,profile))
 DELETE FROM data.rank_latest l USING keys k
 WHERE l.workspace_id=k.workspace_id AND l.keyword_id=k.keyword_id AND l.profile=k.profile
   AND NOT EXISTS (SELECT FROM data.rank_point p WHERE p.workspace_id=k.workspace_id
     AND p.keyword_id=k.keyword_id AND p.profile=k.profile);
 WITH keys AS (SELECT DISTINCT * FROM unnest(ws,kws,profiles) AS k(workspace_id,keyword_id,profile))
 INSERT INTO data.rank_latest AS l(workspace_id,keyword_id,profile,first_day,day,observed_at,"position",depth,
   prev_day,prev_observed_at,prev_position,prev_depth)
 SELECT k.workspace_id,k.keyword_id,k.profile,f.day,a.day,a.observed_at,a."position",a.depth,
   b.day,b.observed_at,b."position",b.depth
 FROM keys k
 CROSS JOIN LATERAL (SELECT p.day,p.observed_at,p."position",p.depth FROM data.rank_point p
   WHERE p.workspace_id=k.workspace_id AND p.keyword_id=k.keyword_id AND p.profile=k.profile
   ORDER BY p.day DESC LIMIT 1) a
 CROSS JOIN LATERAL (SELECT p.day FROM data.rank_point p
   WHERE p.workspace_id=k.workspace_id AND p.keyword_id=k.keyword_id AND p.profile=k.profile
   ORDER BY p.day LIMIT 1) f
 LEFT JOIN LATERAL (SELECT p.day,p.observed_at,p."position",p.depth FROM data.rank_point p
   WHERE p.workspace_id=k.workspace_id AND p.keyword_id=k.keyword_id AND p.profile=k.profile AND p.day<a.day
   ORDER BY p.day DESC LIMIT 1) b ON true
 ON CONFLICT ON CONSTRAINT rank_latest_pk DO UPDATE SET first_day=excluded.first_day,day=excluded.day,
   observed_at=excluded.observed_at,"position"=excluded."position",depth=excluded.depth,
   prev_day=excluded.prev_day,prev_observed_at=excluded.prev_observed_at,
   prev_position=excluded.prev_position,prev_depth=excluded.prev_depth;
$$;
CREATE FUNCTION data.rank_latest_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ws uuid[]; kws uuid[]; profiles text[];
BEGIN
 SELECT array_agg(workspace_id),array_agg(keyword_id),array_agg(profile) INTO ws,kws,profiles
 FROM (SELECT DISTINCT workspace_id,keyword_id,profile FROM changed_rows) c;
 IF ws IS NOT NULL THEN PERFORM data.rank_latest_refresh(ws,kws,profiles); END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER rank_latest_insert AFTER INSERT ON data.rank_point
 REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_latest_change();
CREATE TRIGGER rank_latest_update AFTER UPDATE ON data.rank_point
 REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_latest_change();
CREATE TRIGGER rank_latest_delete AFTER DELETE ON data.rank_point
 REFERENCING OLD TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_latest_change();

-- Recomputes all rows of one website or of all websites.
CREATE FUNCTION data.rank_latest_rebuild(w uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ws uuid[]; kws uuid[]; profiles text[];
BEGIN
 DELETE FROM data.rank_latest WHERE w IS NULL OR workspace_id=w;
 SELECT array_agg(workspace_id),array_agg(keyword_id),array_agg(profile) INTO ws,kws,profiles
 FROM (SELECT DISTINCT workspace_id,keyword_id,profile FROM data.rank_point
   WHERE w IS NULL OR workspace_id=w) c;
 IF ws IS NOT NULL THEN PERFORM data.rank_latest_refresh(ws,kws,profiles); END IF;
END $$;

-- Search result readings at day grain: the latest reading of a key and day.
CREATE FUNCTION data.rank_incoming(fresh data.keyword_reading[])
RETURNS TABLE(workspace_id uuid,keyword_id uuid,day integer,profile text,observed_at bigint,source text,
 depth integer,"position" integer,absolute integer,url text,value jsonb)
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT ON (r.workspace_id,r.keyword_id,r.observed_at/86400000,r.profile)
   r.workspace_id,r.keyword_id,(r.observed_at/86400000)::integer,r.profile,r.observed_at,r.source,
   r.depth,r."position",r.absolute,CASE WHEN length(r.landing) BETWEEN 1 AND 2048 THEN r.landing END,r.value
 FROM unnest(fresh) r
 WHERE r.kind='serp' AND r.depth IS NOT NULL
 ORDER BY r.workspace_id,r.keyword_id,r.observed_at/86400000,r.profile,r.observed_at DESC
$$;

-- Stores readings as day points and results. The latest reading of a day
-- wins. The results of a replaced point are replaced as well.
CREATE FUNCTION data.rank_apply(fresh data.keyword_reading[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM data.rank_hit h USING data.rank_incoming(fresh) i, data.rank_point p
 WHERE p.workspace_id=i.workspace_id AND p.keyword_id=i.keyword_id AND p.day=i.day AND p.profile=i.profile
   AND p.observed_at<=i.observed_at
   AND h.workspace_id=p.workspace_id AND h.keyword_id=p.keyword_id AND h.day=p.day AND h.profile=p.profile;
 INSERT INTO data.rank_point AS p(workspace_id,keyword_id,day,profile,observed_at,source,device,market,language,
   location,depth,"position",absolute,url,ai,snippet,local,results)
 SELECT i.workspace_id,i.keyword_id,i.day,i.profile,i.observed_at,i.source,k.device,k.market,k.language,k.location,
   i.depth,i."position",i.absolute,i.url,
   nullif(i.value#>>'{features,ai}','unknown'),nullif(i.value#>>'{features,snippet}','unknown'),
   nullif(i.value#>>'{features,local}','unknown'),
   CASE WHEN jsonb_typeof(i.value->'results')='array' THEN least(jsonb_array_length(i.value->'results'),250) ELSE 0 END
 FROM data.rank_incoming(fresh) i JOIN data.keyword k ON k.workspace_id=i.workspace_id AND k.id=i.keyword_id
 ON CONFLICT ON CONSTRAINT rank_point_pk DO UPDATE SET observed_at=excluded.observed_at,source=excluded.source,
   depth=excluded.depth,"position"=excluded."position",absolute=excluded.absolute,url=excluded.url,
   ai=excluded.ai,snippet=excluded.snippet,local=excluded.local,results=excluded.results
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

-- Readings arrive in one statement per order or import. A rewritten reading,
-- for example a completed partial result, replaces its point. A reading that
-- moved to another profile leaves its former point.
CREATE FUNCTION data.rank_capture() RETURNS trigger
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
 RETURN NULL;
END $$;
CREATE TRIGGER rank_capture_insert AFTER INSERT ON data.keyword_reading
 REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_capture();
CREATE TRIGGER rank_capture_update AFTER UPDATE ON data.keyword_reading
 REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_capture();

-- Idempotent backfill from archived compact positions and stored readings,
-- one keyword at a time so that memory stays bounded. Archived positions carry
-- no result list, so they have no results and unknown features. The day sums
-- are recomputed once at the end.
CREATE FUNCTION data.rank_backfill() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid; kw uuid;
BEGIN
 ALTER TABLE data.rank_point DISABLE TRIGGER rank_day_change;
 ALTER TABLE data.rank_point DISABLE TRIGGER rank_latest_insert;
 ALTER TABLE data.rank_point DISABLE TRIGGER rank_latest_update;
 INSERT INTO data.rank_point(workspace_id,keyword_id,day,profile,observed_at,source,device,market,language,
   location,depth,"position",absolute,url,results)
 SELECT DISTINCT ON (a.workspace_id,a.keyword_id,a.observed_at/86400000,a.profile)
   a.workspace_id,a.keyword_id,(a.observed_at/86400000)::integer,a.profile,a.observed_at,a.source,k.device,k.market,
   k.language,k.location,a.depth,a."position",a.absolute,
   CASE WHEN length(a.landing) BETWEEN 1 AND 2048 THEN a.landing END,0
 FROM data.keyword_position a JOIN data.keyword k ON k.workspace_id=a.workspace_id AND k.id=a.keyword_id
 ORDER BY a.workspace_id,a.keyword_id,a.observed_at/86400000,a.profile,a.observed_at DESC
 ON CONFLICT ON CONSTRAINT rank_point_pk DO NOTHING;
 FOR w,kw IN SELECT DISTINCT r.workspace_id,r.keyword_id FROM data.keyword_reading r WHERE r.kind='serp' LOOP
   PERFORM data.rank_apply(ARRAY(SELECT r FROM data.keyword_reading r
     WHERE r.workspace_id=w AND r.keyword_id=kw AND r.kind='serp'));
 END LOOP;
 ALTER TABLE data.rank_point ENABLE TRIGGER rank_day_change;
 ALTER TABLE data.rank_point ENABLE TRIGGER rank_latest_insert;
 ALTER TABLE data.rank_point ENABLE TRIGGER rank_latest_update;
 PERFORM data.rank_latest_rebuild(NULL);
 PERFORM data.rank_day_rebuild(NULL);
END $$;
SELECT data.rank_backfill();

-- The data profile the current request may read, as in data.keyword_positions.
CREATE FUNCTION data.rank_profile() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(a.organization_id,a.customer_id,app.config('epoch')::uuid,
   app.config('keyword_scope'),app.config('keyword_channel'))::text,'UTF8')),'hex')
 FROM app.workspace a
 WHERE a.id=app.module_site('keywords',false) AND a.organization_id=app.config('org')::uuid
   AND app.config('keyword_scope') ~ '^[0-9a-f]{64}$'
   AND app.config('keyword_channel') IN ('cloud','connect','selfhost')
$$;

-- Search Console positions of saved keywords from the newest active row set.
-- Empty while Google Search is off for the website or nothing was imported.
CREATE FUNCTION data.rank_search_positions(w uuid,phrases text[])
RETURNS TABLE(phrase text,"position" double precision,clicks bigint,impressions bigint,period_from date,period_to date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH run AS (
   SELECT r.id,r.period_from,r.period_to FROM data.search_row_set r
   JOIN data.measurement_source s ON s.id=r.source_id AND s.workspace_id=r.workspace_id
   JOIN app.workspace a ON a.id=r.workspace_id
   WHERE r.workspace_id=w AND w=app.module_site('googleSearch',false) AND w=app.module_site('keywords',false)
     AND r.organization_id=app.config('org')::uuid AND s.organization_id=app.config('org')::uuid
     AND s.customer_id=a.customer_id AND s.feature='googleSearch' AND s.provider='gsc' AND r.state='active'
     AND cardinality(phrases)<=1000
   ORDER BY r.fetched_at DESC,r.id DESC LIMIT 1
 )
 SELECT q.key,q."position",q.clicks,q.impressions,run.period_from,run.period_to
 FROM run JOIN data.search_row q ON q.run_id=run.id AND q.dimension='query' AND q.page=''
 WHERE q.key=ANY(phrases)
$$;

ALTER TABLE data.rank_point ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.rank_point FORCE ROW LEVEL SECURITY;
ALTER TABLE data.rank_hit ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.rank_hit FORCE ROW LEVEL SECURITY;
ALTER TABLE data.rank_day ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.rank_day FORCE ROW LEVEL SECURITY;
ALTER TABLE data.rank_latest ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.rank_latest FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.rank_latest TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY rank_read ON data.rank_latest FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) AND (profile='' OR profile=(SELECT data.rank_profile())));
ALTER TABLE data.rank_competitor ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.rank_competitor FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.rank_point TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.rank_hit TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.rank_day TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.rank_competitor TO cf_migrate USING (true) WITH CHECK (true);
-- Reads follow the keyword module and the active data profile. Rows of another
-- supplier account stay hidden like their readings (keyword_reuse.sql).
CREATE POLICY rank_read ON data.rank_point FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) AND (profile='' OR profile=(SELECT data.rank_profile())));
CREATE POLICY rank_read ON data.rank_hit FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) AND (profile='' OR profile=(SELECT data.rank_profile())));
CREATE POLICY rank_read ON data.rank_day FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) AND (profile='' OR profile=(SELECT data.rank_profile())));
CREATE POLICY rank_read ON data.rank_competitor FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
CREATE POLICY rank_change ON data.rank_competitor FOR ALL TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',true)))
 WITH CHECK (workspace_id=(SELECT app.module_site('keywords',true)));
GRANT SELECT ON data.rank_point,data.rank_hit,data.rank_day,data.rank_latest TO cf_app;
GRANT SELECT,INSERT,UPDATE(label),DELETE ON data.rank_competitor TO cf_app;

REVOKE ALL ON FUNCTION data.rank_host(text),data.rank_ctr(integer),
 data.rank_status(integer,integer,integer,integer,boolean),data.rank_day_add(data.rank_point,integer),
 data.rank_day_change(),data.rank_day_rebuild(uuid),
 data.rank_latest_refresh(uuid[],uuid[],text[]),data.rank_latest_change(),data.rank_latest_rebuild(uuid),data.rank_incoming(data.keyword_reading[]),
 data.rank_apply(data.keyword_reading[]),
 data.rank_capture(),data.rank_backfill(),data.rank_profile(),data.rank_search_positions(uuid,text[]),
 data.rank_competitor_limit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.rank_host(text),data.rank_ctr(integer),
 data.rank_status(integer,integer,integer,integer,boolean),data.rank_profile(),
 data.rank_search_positions(uuid,text[]) TO cf_app;
