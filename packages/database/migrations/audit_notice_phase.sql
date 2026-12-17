-- Comparisons across rule sets (17 Dec 2026). A later run calls a finding fixed only
-- when it still judges the page under that rule. A page that left the scope of a rule
-- for indexable pages (noindex or a canonical link to another URL) is not fixed, the
-- same rule data.rule_settled applies to single findings (rule_set_ten.sql).
-- tests/fast/audit-notice-phase.test.ts keeps both rule lists equal.
CREATE FUNCTION data.rule_left_scope(k text,facts jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE
   WHEN k IN ('content_thin','content_short','content_script_only','link_body_missing',
     'links_orphan','links_weak','links_dead_end','sitemap_missing','links_navigation_only','depth_high')
     THEN coalesce((facts->>'noindex')::boolean,false) OR facts#>>'{technical,canonical}' IN ('internal','external')
   WHEN k='canonical_missing' THEN coalesce((facts->>'noindex')::boolean,false)
   ELSE false END,false)
$$;
REVOKE ALL ON FUNCTION data.rule_left_scope(text,jsonb) FROM PUBLIC;

-- Successor of the rule_set_nine.sql reader. Still only rules both runs checked alike
-- (data.rule_versions_match). `fixed` leaves out pages that left the rule's scope.
CREATE OR REPLACE FUNCTION data.insight_rule_changes(w uuid,earlier uuid,later uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH x AS (SELECT data.rule_changes_base(w,earlier,later) AS v), gone AS (
   SELECT k.rule,count(*) AS n FROM x, data.audit_page b CROSS JOIN LATERAL unnest(b.issues) AS k(rule)
   JOIN data.audit_page p ON p.workspace_id=b.workspace_id AND p.audit_id=later AND p.url_id=b.url_id
   WHERE x.v IS NOT NULL AND b.workspace_id=w AND b.audit_id=earlier AND NOT k.rule=ANY(p.issues)
     AND data.rule_left_scope(k.rule,p.facts)
   GROUP BY k.rule
 )
 SELECT CASE WHEN x.v IS NULL THEN NULL ELSE coalesce((SELECT jsonb_object_agg(c.key,
     c.value||jsonb_build_object('fixed',greatest((c.value->>'fixed')::bigint-coalesce(g.n,0),0)))
   FROM jsonb_each(x.v) c LEFT JOIN gone g ON g.rule=c.key
   WHERE data.rule_versions_match(w,earlier,later,c.key)),'{}'::jsonb) END
 FROM x
$$;

-- The pages behind those counts. Same checks as audit_run_stats.sql, the rule set
-- match of rule_set_nine.sql and the scope rule above for fixed pages.
CREATE OR REPLACE FUNCTION data.insight_rule_pages(w uuid,earlier uuid,later uuid,rule_key text,state text,page_number int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF state IS NULL OR state NOT IN ('new','fixed','unchanged') OR page_number IS NULL
    OR page_number NOT BETWEEN 1 AND 500 OR rule_key IS NULL THEN RAISE insufficient_privilege; END IF;
 IF data.insight_visible(w,earlier) IS NOT TRUE OR data.insight_visible(w,later) IS NOT TRUE THEN RETURN NULL; END IF;
 IF (SELECT count(DISTINCT r.normalization)=1 AND count(r.normalization)=2 FROM data.audit r
     WHERE r.workspace_id=w AND r.id IN (earlier,later)) IS NOT TRUE THEN RETURN NULL; END IF;
 IF data.rule_versions_match(w,earlier,later,rule_key) IS NOT TRUE THEN
   RETURN jsonb_build_object('total',0,'rows','[]'::jsonb);
 END IF;
 RETURN (WITH b AS (
   SELECT p.url_id FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=earlier AND rule_key=ANY(p.issues)
 ), c AS (
   SELECT p.url_id FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=later AND rule_key=ANY(p.issues)
 ), present AS (
   SELECT p.url_id,p.facts FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=later
 ), picked AS (
   SELECT c.url_id FROM c WHERE state='new' AND NOT EXISTS(SELECT FROM b WHERE b.url_id=c.url_id)
   UNION ALL
   SELECT b.url_id FROM b WHERE state='fixed' AND NOT EXISTS(SELECT FROM c WHERE c.url_id=b.url_id)
     AND EXISTS(SELECT FROM present x WHERE x.url_id=b.url_id AND NOT data.rule_left_scope(rule_key,x.facts))
   UNION ALL
   SELECT c.url_id FROM c WHERE state='unchanged' AND EXISTS(SELECT FROM b WHERE b.url_id=c.url_id)
 ), listed AS (
   SELECT u.id,u.path FROM picked k JOIN data.url_ref u ON u.workspace_id=w AND u.id=k.url_id
 )
 SELECT jsonb_build_object('total',(SELECT count(*) FROM listed),
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('urlId',l.id,'path',l.path) ORDER BY l.path,l.id)
     FROM (SELECT * FROM listed ORDER BY path,id OFFSET (page_number-1)*20 LIMIT 20) l),'[]'::jsonb)));
END $$;
DROP FUNCTION data.rule_pages_base(uuid,uuid,uuid,text,text,int);

-- Cloud quota across the organization (17 Dec 2026). The account limit counts the
-- planned audit runs of every website of the organization, also those the member
-- cannot open. Only rhythm and next date leave the function, no name or domain.
CREATE FUNCTION jobs.audit_org_plans(w uuid,month_start bigint,month_end bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE org uuid;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR app.config('action') NOT IN ('read','start') OR app.permits(w,false) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 SELECT a.organization_id INTO org FROM app.workspace a
 WHERE a.id=w AND a.organization_id=app.config('org')::uuid;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN coalesce((SELECT jsonb_agg(p) FROM (
   SELECT jsonb_build_object('id',s.id::text,'rhythm',s.rhythm,'nextRunAt',s.next_run_at) p
   FROM jobs.automation_schedule s
   WHERE s.organization_id=org AND s.tool_kind='audit' AND s.state='active'
   UNION ALL
   SELECT jsonb_build_object('id',ps.approval_id::text,'rhythm',NULL,'nextRunAt',
     (SELECT min(sl.planned_at) FROM jobs.public_https_slot sl
      WHERE sl.approval_id=ps.approval_id AND sl.state='planned'
        AND sl.planned_at>=month_start AND sl.planned_at<month_end))
   FROM app.public_https_schedule ps
   JOIN app.public_https_approval g ON g.id=ps.approval_id
   WHERE g.organization_id=org AND g.revoked_at IS NULL) plans),'[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION jobs.audit_org_plans(uuid,bigint,bigint) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.audit_org_plans(uuid,bigint,bigint) TO cf_app;
