-- Successor of structured_profiles.sql with the same signature and fields plus http.
-- http counts the final stored status of each checked page once, so the groups add up
-- to checked. Redirect hops are no pages. An export measures no status, so its pages
-- and any status outside 200-599 stay unknown, as in the inventory HTTP filters.
CREATE OR REPLACE FUNCTION data.insight_overview(w uuid,a uuid,error_rules text[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN (WITH measured AS MATERIALIZED (
   SELECT p.issues,p.incoming,p.facts->'structured' AS markup,
     CASE WHEN r.source<>'export' THEN p.status END AS status
   FROM data.audit_page p JOIN data.audit r ON r.workspace_id=w AND r.id=a
   WHERE p.workspace_id=w AND p.audit_id=a
 ), groups AS (
   SELECT k.rule,count(*) AS affected FROM measured m CROSS JOIN LATERAL unnest(m.issues) AS k(rule) GROUP BY k.rule
 )
 SELECT jsonb_build_object(
   'checked',count(*),'errors',count(*) FILTER(WHERE issues && error_rules),
   'affected',count(*) FILTER(WHERE cardinality(issues)>0),
   'links',coalesce(sum(incoming),0),'broken',coalesce(sum(incoming) FILTER(WHERE 'http_error'=ANY(issues)),0),
   'measured',count(markup),'withMarkup',count(*) FILTER(WHERE (markup->>'blocks')::int>0),
   'attention',count(*) FILTER(WHERE (markup->>'malformed')::int+(markup->>'untyped')::int+(markup->>'skipped')::int>0
     OR (markup#>>'{profiles,version}'='1' AND ((markup#>>'{profiles,affected}')::int>0 OR (markup#>>'{profiles,limited}')::int>0))),
   'fieldNotices',count(*) FILTER(WHERE markup#>>'{profiles,version}'='1' AND (markup#>>'{profiles,affected}')::int>0),
   'fieldCoverage',count(*) FILTER(WHERE markup#>>'{profiles,version}'='1' AND
     ((markup#>>'{profiles,checked}')::int>0 OR (markup#>>'{profiles,limited}')::int>0)),
   'fieldLimited',count(*) FILTER(WHERE markup#>>'{profiles,version}'='1' AND (markup#>>'{profiles,limited}')::int>0),
   'http',jsonb_build_object(
     'ok',count(*) FILTER(WHERE status BETWEEN 200 AND 299),
     'redirect',count(*) FILTER(WHERE status BETWEEN 300 AND 399),
     'clientError',count(*) FILTER(WHERE status BETWEEN 400 AND 499),
     'serverError',count(*) FILTER(WHERE status BETWEEN 500 AND 599),
     'unknown',count(*) FILTER(WHERE status IS NULL OR status NOT BETWEEN 200 AND 599)),
   'rules',coalesce((SELECT jsonb_object_agg(rule,affected) FROM groups),'{}'::jsonb)
 ) FROM measured);
END $$;
