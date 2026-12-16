-- A comparison can outlive the source page as well as the target.
-- Expire sensitive detail in bounded batches. Do not retain URL content just
-- because the proof once existed. A retained proof carries its own excerpt.
CREATE OR REPLACE FUNCTION data.compact(w uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 WITH recent AS (
    SELECT r.id,r.checked_at,r.coverage,
        row_number() OVER (PARTITION BY r.coverage ORDER BY r.checked_at DESC,r.revision DESC) AS position
    FROM data.audit r WHERE r.workspace_id=w AND r.rule_version IS NOT NULL
      AND EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=r.id)
 ), discarded AS (
    SELECT id FROM recent WHERE position>CASE coverage WHEN 'complete' THEN 3 ELSE 1 END
       OR data.expiry(checked_at)<=extract(epoch FROM statement_timestamp())*1000
    ORDER BY checked_at LIMIT 10
 )
 DELETE FROM data.audit_page p USING discarded d WHERE p.workspace_id=w AND p.audit_id=d.id;
 UPDATE data.evidence SET snapshot=NULL,audit_id=NULL,checked_at=NULL,outcome=NULL WHERE id IN
  (SELECT e.id FROM data.evidence e WHERE e.workspace_id=w AND e.audit_id IS NOT NULL
    AND e.expires_at<=extract(epoch FROM statement_timestamp())*1000 ORDER BY e.expires_at LIMIT 100);
 DELETE FROM data.url_ref u WHERE u.workspace_id=w AND u.id IN (
   SELECT z.id FROM data.url_ref z WHERE z.workspace_id=w AND NOT EXISTS (
   SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.url_id=z.id)
   AND NOT EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.baseline AND z.id::text IN (e.snapshot->>'urlId',e.snapshot->>'fromUrlId'))
   LIMIT 1000
 );
END $$;

-- Include all occurrences, including repeated links and shared navigation.
-- Only a unique, sanitized label at a specific source and placement can
-- establish that a different destination belongs to the same link.
CREATE FUNCTION data.source_links(w uuid,a uuid,source_id uuid,location text)
RETURNS TABLE(destination uuid,requested text,label text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT dest.url_id,coalesce(item.requested,u.path),item.label
 FROM data.audit_page src JOIN data.graph g
   ON (g.workspace_id,g.audit_id,g.src)=(src.workspace_id,src.audit_id,src.ordinal)
 JOIN data.audit_page dest ON (dest.workspace_id,dest.audit_id,dest.ordinal)=(w,a,g.dst)
 JOIN data.url_ref u ON u.workspace_id=w AND u.id=dest.url_id
 CROSS JOIN LATERAL (
   SELECT g.requested,g.anchor AS label
   UNION ALL SELECT x->>'requested',x->>'anchor' FROM jsonb_array_elements(g.extra) x
 ) item
 WHERE src.workspace_id=w AND src.audit_id=a AND src.url_id=source_id AND g.placement=location
$$;

ALTER FUNCTION data.observation(uuid,uuid,uuid,text,jsonb) RENAME TO page_observation;
CREATE FUNCTION data.observation(w uuid,a uuid,u uuid,rule text,prior jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb; anchor text;
BEGIN
 result:=data.page_observation(w,a,u,rule,prior);
 IF rule='http_error' AND result->>'fromUrlId' IS NOT NULL THEN
   SELECT label INTO anchor FROM (
     SELECT *,count(*) OVER(PARTITION BY label) AS labels,count(*) OVER(PARTITION BY requested) AS paths
     FROM data.source_links(w,a,(result->>'fromUrlId')::uuid,result->>'placement')
   ) links WHERE labels=1 AND paths=1 AND destination=u AND requested=result->>'requested';
   IF anchor IS NOT NULL THEN result:=result||jsonb_build_object('excerpt',anchor); END IF;
 END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION data.assess(w uuid,prior jsonb,a data.audit)
RETURNS TABLE(verdict text,observed jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.audit_page; k text:=prior->>'rule'; actual text; alternative record;
BEGIN
 SELECT * INTO p FROM data.audit_page WHERE workspace_id=w AND audit_id=a.id AND url_id=(prior->>'urlId')::uuid;
 IF FOUND THEN
   actual:=k;
   IF k IN ('title_missing','title_multiple','heading_missing','heading_multiple','description_missing','description_multiple')
     AND p.status=200 THEN
     actual:=coalesce((SELECT r FROM unnest(p.issues) r WHERE split_part(r,'_',1)=split_part(k,'_',1)),k);
   END IF;
   observed:=data.observation(w,a.id,p.url_id,actual,prior);
 END IF;
 IF a.rule_version IS DISTINCT FROM (prior->>'ruleVersion')::integer OR a.coverage<>prior->>'coverage'
     OR a.normalization IS DISTINCT FROM (prior->>'normalization')::integer OR a.domain<>prior->>'domain'
     OR a.source<>prior->>'source' OR a.page_limit<>(prior->>'pageLimit')::integer THEN
   verdict:='not_comparable';
   RETURN NEXT;
   RETURN;
 END IF;
 verdict:=CASE
   WHEN observed IS NULL OR (p.status<>200 AND k<>'http_error') THEN 'not_checked'
   WHEN k='http_error' AND (
     observed->>'from' IS DISTINCT FROM prior->>'from' OR observed->>'placement' IS DISTINCT FROM prior->>'placement'
     OR observed->>'requested' IS DISTINCT FROM prior->>'requested'
     OR observed->>'fromUrlId' IS DISTINCT FROM prior->>'fromUrlId') THEN 'not_comparable'
   WHEN actual=ANY(p.issues) THEN 'still_present'
   WHEN k IN ('title_missing','title_multiple','heading_missing','heading_multiple','description_missing','description_multiple')
     AND (observed->>'count')::int<>1 THEN 'still_present'
   ELSE 'fixed' END;
 IF k='http_error' AND prior->>'excerpt' IS NOT NULL AND prior->>'fromUrlId' IS NOT NULL
    AND a.coverage='complete'
    AND verdict IN ('not_checked','not_comparable') THEN
   WITH links AS MATERIALIZED (
     SELECT * FROM data.source_links(w,a.id,(prior->>'fromUrlId')::uuid,prior->>'placement')
   )
   SELECT l.destination,l.requested INTO alternative FROM links l
   JOIN data.audit_page d ON d.workspace_id=w AND d.audit_id=a.id AND d.url_id=l.destination
   WHERE d.status=200 AND l.label=prior->>'excerpt'
     AND (SELECT count(*) FROM links WHERE label=l.label)=1
     AND (SELECT count(*) FROM links WHERE requested=l.requested)=1
     AND NOT EXISTS(SELECT FROM links WHERE requested=prior->>'requested' AND destination<>l.destination);
   IF FOUND THEN
     observed:=data.page_observation(w,a.id,alternative.destination,k)||jsonb_build_object(
       'requested',alternative.requested,'from',prior->>'from','fromUrlId',prior->>'fromUrlId',
       'placement',prior->>'placement','excerpt',prior->>'excerpt');
     verdict:='fixed';
   END IF;
 END IF;
 RETURN NEXT;
END $$;
