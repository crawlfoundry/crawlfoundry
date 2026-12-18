-- One competitor pool per website (18 Dec 2026, docs/competitors.md). Rankings,
-- the competitor analysis and keyword research read and write the same rows.
-- confirmed: the user keeps the host in the pool. Rankings show it as a fixed
-- competitor. suggested: found in the result lists of tracked keywords or named
-- elsewhere, waiting for a decision. hidden: dismissed for good, discovery
-- never brings it back. Sources say who named the host. The evidence columns
-- describe the newest day with host sums, written by the worker only.
CREATE TABLE data.competitor (
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 host text NOT NULL,
 state text NOT NULL,
 sources text[] NOT NULL,
 label text,
 keywords integer NOT NULL DEFAULT 0,
 shared integer NOT NULL DEFAULT 0,
 top10 integer NOT NULL DEFAULT 0,
 overlap integer NOT NULL DEFAULT 0,
 visibility integer NOT NULL DEFAULT 0,
 seen_day integer,
 created_at bigint NOT NULL,
 updated_at bigint NOT NULL,
 confirmed_at bigint,
 changed_by text,
 CONSTRAINT competitor_pk PRIMARY KEY (workspace_id,host),
 CONSTRAINT competitor_bound CHECK (
   length(host) BETWEEN 3 AND 253 AND host=lower(host) AND host !~ '^www\.'
   AND host ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
   AND state IN ('confirmed','suggested','hidden')
   AND cardinality(sources) BETWEEN 1 AND 4
   AND sources <@ ARRAY['tracking','analysis','research','manual']::text[]
   AND (label IS NULL OR (length(label) BETWEEN 1 AND 80 AND label=btrim(label)))
   AND shared BETWEEN 0 AND keywords AND top10 BETWEEN 0 AND keywords
   AND overlap BETWEEN 0 AND 10000 AND visibility BETWEEN 0 AND 10000
   AND (state='confirmed')=(confirmed_at IS NOT NULL)
   AND updated_at>=created_at
   AND (changed_by IS NULL OR length(changed_by) BETWEEN 1 AND 200)
 )
);
CREATE INDEX competitor_list ON data.competitor(workspace_id,state,shared DESC,keywords DESC,host);

-- At most ten confirmed hosts per website, the fixed competitors of rankings.
-- The lock serializes concurrent confirmations of one website.
CREATE FUNCTION data.competitor_limit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.state='confirmed' AND (TG_OP='INSERT' OR OLD.state<>'confirmed') THEN
   PERFORM pg_advisory_xact_lock(hashtext('cf.competitor'),hashtext(NEW.workspace_id::text));
   IF (SELECT count(*) FROM data.competitor WHERE workspace_id=NEW.workspace_id AND state='confirmed'
       AND host<>NEW.host)>=10 THEN
     RAISE EXCEPTION 'competitor limit' USING ERRCODE='check_violation';
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER competitor_limit BEFORE INSERT OR UPDATE OF state ON data.competitor
 FOR EACH ROW EXECUTE FUNCTION data.competitor_limit();

-- A newly confirmed host needs host sums on every day with complete results.
CREATE FUNCTION data.competitor_confirmed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   INSERT INTO data.rank_dirty(workspace_id,day,marked_at)
   SELECT DISTINCT d.workspace_id,d.day,floor(extract(epoch FROM clock_timestamp())*1000)::bigint
   FROM data.rank_day d WHERE d.day>=data.rank_horizon()
     AND d.workspace_id IN (SELECT workspace_id FROM new_rows WHERE state='confirmed')
   ON CONFLICT ON CONSTRAINT rank_dirty_pk DO NOTHING;
 ELSE
   INSERT INTO data.rank_dirty(workspace_id,day,marked_at)
   SELECT DISTINCT d.workspace_id,d.day,floor(extract(epoch FROM clock_timestamp())*1000)::bigint
   FROM data.rank_day d WHERE d.day>=data.rank_horizon()
     AND d.workspace_id IN (SELECT n.workspace_id FROM new_rows n JOIN old_rows o USING (workspace_id,host)
       WHERE n.state='confirmed' AND o.state<>'confirmed')
   ON CONFLICT ON CONSTRAINT rank_dirty_pk DO NOTHING;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER competitor_added AFTER INSERT ON data.competitor
 REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION data.competitor_confirmed();
CREATE TRIGGER competitor_changed AFTER UPDATE ON data.competitor
 REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
 EXECUTE FUNCTION data.competitor_confirmed();

-- Adds one host with a source. A new host becomes confirmed when asked and
-- while there is room, otherwise a suggestion. An existing host gains the
-- source and keeps a confirmed state. Used by the document trigger and the backfill.
CREATE FUNCTION data.competitor_name(w uuid,h text,src text,want text,who text,at bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE room boolean;
BEGIN
 IF h IS NULL OR h !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' OR length(h)>253
   OR EXISTS(SELECT FROM app.workspace s WHERE s.id=w AND data.rank_is_own(h,data.rank_host('https://'||s.domain))) THEN
   RETURN;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.competitor'),hashtext(w::text));
 room:=want='confirmed' AND (SELECT count(*) FROM data.competitor WHERE workspace_id=w AND state='confirmed')<10;
 INSERT INTO data.competitor AS c(workspace_id,host,state,sources,created_at,updated_at,confirmed_at,changed_by)
 VALUES (w,h,CASE WHEN room THEN 'confirmed' ELSE 'suggested' END,ARRAY[src],at,at,CASE WHEN room THEN at END,who)
 ON CONFLICT ON CONSTRAINT competitor_pk DO UPDATE SET
   sources=CASE WHEN src=ANY(c.sources) THEN c.sources ELSE c.sources||src END,
   state=CASE WHEN c.state='confirmed' OR room THEN 'confirmed' ELSE c.state END,
   confirmed_at=CASE WHEN c.state='confirmed' THEN c.confirmed_at WHEN room THEN at END,
   updated_at=greatest(c.updated_at,at),changed_by=coalesce(who,c.changed_by);
END $$;

-- A saved competitor analysis puts its domain into the pool.
CREATE FUNCTION data.competitor_document() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.kind='competitor' AND (TG_OP='INSERT' OR OLD.body->>'domain' IS DISTINCT FROM NEW.body->>'domain') THEN
   PERFORM data.competitor_name(NEW.workspace_id,data.rank_host('https://'||(NEW.body->>'domain')),'analysis',
     'confirmed',NULL,NEW.updated_at);
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER competitor_document AFTER INSERT OR UPDATE OF body ON data.document
 FOR EACH ROW EXECUTE FUNCTION data.competitor_document();

-- Hosts found in the result lists of tracked keywords become suggestions with
-- their evidence. The newest day with host sums counts, in its view and
-- segment with the most hosts. Overlap is the share of the own ranking
-- keywords on which the host ranks too, visibility its estimated clicks against
-- position 1 on every listed keyword, both in hundredths of a percent. Up to
-- 40 hosts with at least two keywords; a suggestion that drops out leaves, a
-- host that was decided keeps its state with empty evidence.
CREATE FUNCTION data.competitor_discover(w uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH last AS (
   SELECT max(day) AS day FROM data.rank_host_day WHERE workspace_id=w AND shadow=''
 ), seg AS (
   SELECT h.day,h.profile,h.device,h.market,h.language,h.location
   FROM data.rank_host_day h JOIN last ON h.day=last.day WHERE h.workspace_id=w AND h.shadow=''
   GROUP BY 1,2,3,4,5,6 ORDER BY count(*) DESC,h.profile,h.device,h.market,h.language,h.location LIMIT 1
 ), own AS (
   SELECT data.rank_host('https://'||domain) AS host FROM app.workspace WHERE id=w
 ), hosts AS (
   SELECT h.* FROM data.rank_host_day h JOIN seg s USING (day,profile,device,market,language,location)
   WHERE h.workspace_id=w AND h.shadow=''
 ), mine AS (
   SELECT coalesce((SELECT r.keywords FROM hosts r, own WHERE r.host=own.host),0) AS keywords,
     (SELECT count(DISTINCT keyword_id) FROM data.rank_latest WHERE workspace_id=w) AS listed
 ), found AS (
   SELECT r.host,r.day,r.keywords,r.shared,r.top10,
     least(10000,(r.shared*10000/nullif(m.keywords,0))) AS overlap,
     least(10000,(r.ctr_sum*10000/nullif(m.listed::bigint*data.rank_ctr(1),0))) AS visibility
   FROM hosts r CROSS JOIN mine m CROSS JOIN own
   WHERE r.keywords>=2 AND NOT data.rank_is_own(r.host,own.host)
     AND r.host ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' AND length(r.host)<=253
   ORDER BY r.shared DESC,r.keywords DESC,r.host LIMIT 40
 ), stamp AS (
   SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS at
 ), gone AS (
   DELETE FROM data.competitor c WHERE c.workspace_id=w AND c.state='suggested' AND c.sources='{tracking}'
     AND NOT EXISTS(SELECT FROM found f WHERE f.host=c.host)
 ), stale AS (
   UPDATE data.competitor c SET keywords=0,shared=0,top10=0,overlap=0,visibility=0,seen_day=NULL
   WHERE c.workspace_id=w AND c.seen_day IS NOT NULL AND NOT (c.state='suggested' AND c.sources='{tracking}')
     AND NOT EXISTS(SELECT FROM found f WHERE f.host=c.host)
 )
 INSERT INTO data.competitor AS c(workspace_id,host,state,sources,keywords,shared,top10,overlap,visibility,
   seen_day,created_at,updated_at)
 SELECT w,f.host,'suggested','{tracking}',f.keywords,f.shared,f.top10,coalesce(f.overlap,0),
   coalesce(f.visibility,0),f.day,stamp.at,stamp.at
 FROM found f CROSS JOIN stamp
 ON CONFLICT ON CONSTRAINT competitor_pk DO UPDATE SET keywords=excluded.keywords,shared=excluded.shared,
   top10=excluded.top10,overlap=excluded.overlap,visibility=excluded.visibility,seen_day=excluded.seen_day,
   sources=CASE WHEN 'tracking'=ANY(c.sources) THEN c.sources ELSE c.sources||'tracking'::text END;
$$;

-- Host sums keep every confirmed host of the pool, then refresh the
-- suggestions when the newest day changed (rankings_weight.sql otherwise).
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
     SELECT p.keyword_id,p.day,p.profile,p.device,p.market,p.language,p.location,p."position",p.results,p.volume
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
     count(*) FILTER (WHERE b.pos<=10) AS top10,sum(b.pos) AS position_sum,sum(data.rank_ctr(b.pos)) AS ctr_sum,
     coalesce(sum(p.volume::bigint*data.rank_ctr(b.pos)),0) AS volume_ctr_sum
   FROM best b JOIN pts p USING (view,keyword_id)
   GROUP BY p.view,p.device,p.market,p.language,p.location,b.host
 ), seg AS (
   SELECT view,device,market,language,location,count(*) AS listed FROM pts
   GROUP BY view,device,market,language,location
 )
 INSERT INTO data.rank_host_day(workspace_id,day,profile,shadow,device,market,language,location,host,keywords,
   shared,top3,top10,position_sum,ctr_sum,volume_ctr_sum)
 SELECT w,d,a.view,'',a.device,a.market,a.language,a.location,a.host,a.keywords,a.shared,a.top3,a.top10,
   a.position_sum,a.ctr_sum,a.volume_ctr_sum
 FROM agg a JOIN seg s USING (view,device,market,language,location) CROSS JOIN own
 WHERE a.keywords>=greatest(2,ceil(s.listed*0.005)) OR a.host=own.host
   OR a.host IN (SELECT c.host FROM data.competitor c WHERE c.workspace_id=w AND c.state='confirmed');
 SELECT data.competitor_discover(w)
 WHERE d>=(SELECT coalesce(max(day),d) FROM data.rank_host_day WHERE workspace_id=w AND shadow='');
$$;

ALTER TABLE data.competitor ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.competitor FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.competitor TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY competitor_read ON data.competitor FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
CREATE POLICY competitor_change ON data.competitor FOR ALL TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',true)))
 WITH CHECK (workspace_id=(SELECT app.module_site('keywords',true)));
GRANT SELECT,DELETE ON data.competitor TO cf_app;
GRANT INSERT(workspace_id,host,state,sources,label,created_at,updated_at,confirmed_at,changed_by) ON data.competitor TO cf_app;
GRANT UPDATE(state,sources,label,updated_at,confirmed_at,changed_by) ON data.competitor TO cf_app;

REVOKE ALL ON FUNCTION data.competitor_limit(),data.competitor_confirmed(),
 data.competitor_name(uuid,text,text,text,text,bigint),data.competitor_document(),
 data.competitor_discover(uuid) FROM PUBLIC;

-- Backfill, idempotent: fixed competitors of rankings first, in the order they
-- were added, then the domains of saved competitor analyses, then the
-- suggestions from the stored host sums. The fixed list is read through the
-- pool from now on and takes no more writes.
DO $$
DECLARE r record;
BEGIN
 FOR r IN SELECT workspace_id,host,created_by,created_at FROM data.rank_competitor
   ORDER BY workspace_id,created_at,host LOOP
   PERFORM data.competitor_name(r.workspace_id,r.host,'tracking','confirmed',r.created_by,r.created_at);
 END LOOP;
 UPDATE data.competitor p SET label=c.label FROM data.rank_competitor c
 WHERE p.workspace_id=c.workspace_id AND p.host=c.host AND p.label IS NULL AND c.label IS NOT NULL;
 FOR r IN SELECT workspace_id,data.rank_host('https://'||(body->>'domain')) AS host,updated_at FROM data.document
   WHERE kind='competitor' AND body->>'domain' IS NOT NULL ORDER BY workspace_id,created_at,id LOOP
   PERFORM data.competitor_name(r.workspace_id,r.host,'analysis','confirmed',NULL,r.updated_at);
 END LOOP;
 FOR r IN SELECT DISTINCT workspace_id FROM data.rank_host_day LOOP
   PERFORM data.competitor_discover(r.workspace_id);
 END LOOP;
END $$;
REVOKE INSERT,UPDATE,DELETE ON data.rank_competitor FROM cf_app;
