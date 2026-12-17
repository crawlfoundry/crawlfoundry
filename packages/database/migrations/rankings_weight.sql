-- Visibility by search volume for competitors (docs/rankings-read.md,
-- "Visibility by search volume"). Host sums also keep the clicks weighted by
-- the volume of each keyword, so every host is weighted like the own website.
ALTER TABLE data.rank_host_day ADD COLUMN volume_ctr_sum bigint NOT NULL DEFAULT 0
 CONSTRAINT rank_host_day_volume CHECK (volume_ctr_sum>=0);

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
   OR a.host IN (SELECT c.host FROM data.rank_competitor c WHERE c.workspace_id=w);
$$;

-- A changed volume, result count or segment also computes the host sums of its days again.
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
   WHERE (o.observed_at,o."position",o.depth,o.shadow,o.results,o.volume,o.device,o.market,o.language,o.location)
     IS DISTINCT FROM (n.observed_at,n."position",n.depth,n.shadow,n.results,n.volume,n.device,n.market,n.language,n.location);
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

-- Upgrade: the worker computes the host sums of every stored day again.
INSERT INTO data.rank_dirty(workspace_id,day,marked_at)
SELECT DISTINCT workspace_id,day,0 FROM data.rank_point WHERE day>=data.rank_horizon()
ON CONFLICT ON CONSTRAINT rank_dirty_pk DO NOTHING;
