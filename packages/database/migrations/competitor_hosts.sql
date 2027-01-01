-- Aggregate before dropping keyword identities. Historical sums cannot be added
-- across hosts because one keyword may have ranked on several subdomains.
DO $change$
DECLARE
 definition text:=replace(pg_get_functiondef('data.rank_host_refresh(uuid,integer)'::regprocedure),chr(13),'');
 marker text:=$old$ ), best AS (
   SELECT p.view,p.keyword_id,
     CASE WHEN data.rank_is_own(h.host,own.host) THEN own.host ELSE h.host END AS host,min(h.organic) AS pos
   FROM pts p JOIN data.rank_hit h ON h.workspace_id=w AND h.keyword_id=p.keyword_id AND h.day=p.day
     AND h.profile=p.profile
   CROSS JOIN own WHERE h.organic IS NOT NULL GROUP BY 1,2,3$old$;
BEGIN
 IF cardinality(string_to_array(definition,marker))<>2 THEN
   RAISE EXCEPTION 'Unexpected rank_host_refresh definition';
 END IF;
 EXECUTE replace(definition,marker,$new$ ), names AS MATERIALIZED (
   SELECT DISTINCT h.host FROM pts p JOIN data.rank_hit h ON h.workspace_id=w
     AND h.keyword_id=p.keyword_id AND h.day=p.day AND h.profile=p.profile
   WHERE h.organic IS NOT NULL
 ), mapped AS MATERIALIZED (
   SELECT n.host AS actual,CASE WHEN data.rank_is_own(n.host,o.host) THEN o.host
     ELSE coalesce(c.host,n.host) END AS host
   FROM names n CROSS JOIN own o LEFT JOIN data.competitor c ON c.workspace_id=w
     AND c.state='confirmed' AND NOT data.rank_is_own(n.host,o.host) AND data.rank_is_own(n.host,c.host)
 ), best AS (
   SELECT p.view,p.keyword_id,m.host,min(h.organic) AS pos
   FROM pts p JOIN data.rank_hit h ON h.workspace_id=w AND h.keyword_id=p.keyword_id AND h.day=p.day
     AND h.profile=p.profile
   JOIN mapped m ON m.actual=h.host WHERE h.organic IS NOT NULL GROUP BY 1,2,3$new$);
END
$change$;

-- Refresh the current snapshot through the usual worker. Keep archived days intact.
INSERT INTO data.rank_dirty(workspace_id,day,marked_at)
SELECT c.workspace_id,h.day,floor(extract(epoch FROM clock_timestamp())*1000)::bigint
FROM (SELECT DISTINCT workspace_id FROM data.competitor WHERE state='confirmed') c
CROSS JOIN LATERAL (
 SELECT day FROM data.rank_day
 WHERE workspace_id=c.workspace_id AND day>=data.rank_horizon()
 ORDER BY day DESC LIMIT 1
) h
ON CONFLICT ON CONSTRAINT rank_dirty_pk DO NOTHING;
