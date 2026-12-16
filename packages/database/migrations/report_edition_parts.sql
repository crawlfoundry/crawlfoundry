-- A scheduled edition repeats the sections its template selected. This reads
-- the stored aggregates for rankings, competition, backlinks, AI answers, work
-- packages and vitals. It never fetches or purchases data. Phrases, URLs,
-- link lists and package details stay in the database. Answers leave it only
-- so the worker can apply the shared brand-mention rule, and only counts
-- enter the edition.
CREATE FUNCTION app.report_host(address text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT lower(substring(address FROM '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^/?#@]*@)?([^/?#:]+)'))
$$;
CREATE FUNCTION app.report_belongs(host text,domain text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(host=domain OR right(host,length(domain)+1)='.'||domain,false)
$$;

-- The same projection as data.read_proofs without its interactive session
-- check. Only the fields that decide whether a task counts are kept.
CREATE FUNCTION app.report_audit_proof(e data.evidence,original data.evidence,at_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('evidenceId',e.id)||
  CASE WHEN e.expires_at<=at_ms OR e.audit_id IS NULL THEN jsonb_build_object('state','expired')
  ELSE jsonb_build_object('state','retained','auditId',e.audit_id,'checkedAt',e.checked_at,
   'outcome',CASE WHEN NOT e.baseline AND e.outcome IN ('fixed','still_present')
      AND original.snapshot->>'source'='export' AND original.snapshot->>'coverage'='partial'
      AND (original.selection_digest IS NULL OR original.selection_digest IS DISTINCT FROM e.selection_digest)
      THEN 'not_comparable' ELSE e.outcome END,
   'snapshot',CASE WHEN e.snapshot IS NOT NULL THEN jsonb_build_object('domain',e.snapshot->>'domain','source',e.snapshot->>'source') END)
  END
 WHERE e.id IS NOT NULL
$$;

CREATE FUNCTION app.report_edition_parts(message uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e app.report_edition; r app.report_schedule; d data.document; s app.workspace; enabled text[];
 lo bigint; hi bigint; at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
 rival data.document; inventory data.document; live text;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO e FROM app.report_edition WHERE delivery=message;
 IF NOT FOUND OR e.state<>'pending' THEN RETURN NULL; END IF;
 SELECT * INTO STRICT r FROM app.report_schedule WHERE id=e.schedule_id;
 IF NOT app.report_schedule_valid(r) THEN RETURN NULL; END IF;
 SELECT * INTO STRICT d FROM data.document WHERE workspace_id=r.workspace_id AND id=r.document_id AND kind='report';
 SELECT * INTO STRICT s FROM app.workspace WHERE id=r.workspace_id AND organization_id=r.organization_id;
 SELECT ARRAY(SELECT f FROM unnest(app.features()) f WHERE NOT f=ANY(i.disabled_modules||o.disabled_modules))
   INTO enabled FROM app.installation i CROSS JOIN app.organization o WHERE o.id=s.organization_id;
 lo:=(extract(epoch FROM e.period_from::timestamp AT TIME ZONE 'UTC')*1000)::bigint;
 hi:=(extract(epoch FROM (e.period_to+1)::timestamp AT TIME ZONE 'UTC')*1000)::bigint;
 -- The editor compares with the most recently changed competitor.
 SELECT * INTO rival FROM data.document x WHERE x.workspace_id=s.id AND x.kind='competitor'
 ORDER BY x.updated_at DESC,x.id LIMIT 1;
 -- The newest inventory dated in the period. A complete list wins over a partial one of the same day.
 SELECT * INTO inventory FROM data.document x WHERE x.workspace_id=s.id AND x.kind='links'
   AND x.body->>'domain'=s.domain AND x.body->>'date' BETWEEN e.period_from::text AND e.period_to::text
 ORDER BY x.body->>'date' DESC,(x.body->>'partial')::boolean,x.updated_at DESC,x.id LIMIT 1;
 SELECT data.search_binding(m) INTO live FROM data.measurement_source m
 WHERE m.workspace_id=s.id AND m.organization_id=s.organization_id AND m.customer_id=s.customer_id
   AND m.feature='googleSearch';
 RETURN jsonb_build_object(
  'modules',to_jsonb(enabled),
  'template',coalesce((SELECT jsonb_agg(x->>'heading' ORDER BY i)
    FROM jsonb_array_elements(d.body->'sections') WITH ORDINALITY t(x,i)),'[]'::jsonb),
  'keywords',CASE WHEN 'keywords'=ANY(enabled) THEN (
    SELECT jsonb_build_object('tracked',count(*),'measured',count(p.observed_at),
      'top',count(*) FILTER(WHERE p.position<=10),'from',min(p.observed_at),'to',max(p.observed_at))
    FROM data.keyword k LEFT JOIN LATERAL (
      SELECT x.observed_at,x.position FROM data.keyword_reading x
      WHERE x.workspace_id=s.id AND x.keyword_id=k.id AND x.kind='serp' AND x.observed_at>=lo AND x.observed_at<hi
      ORDER BY x.observed_at DESC,(x.source='provider') DESC LIMIT 1) p ON true
    WHERE k.workspace_id=s.id AND k.tracked) END,
  'competition',CASE WHEN 'competition'=ANY(enabled) AND 'keywords'=ANY(enabled) AND rival.id IS NOT NULL
      AND NOT app.report_belongs(rival.body->>'domain',s.domain)
      AND NOT app.report_belongs(s.domain,rival.body->>'domain') THEN (
    WITH sample AS (
      SELECT k.id,k.normalized FROM data.keyword k
      WHERE k.workspace_id=s.id AND k.market=rival.body->>'market' AND k.language=s.language
        AND k.device='desktop' AND k.location=''
        AND EXISTS(SELECT FROM data.keyword_reading x WHERE x.workspace_id=s.id AND x.keyword_id=k.id
          AND x.kind='serp' AND x.observed_at>=lo AND x.observed_at<hi)),
    shown AS (SELECT id FROM sample ORDER BY normalized,id LIMIT 200),
    ranks AS (
      SELECT p.observed_at,
       (SELECT (h->>'organic')::int FROM jsonb_array_elements(p.value->'results') WITH ORDINALITY y(h,n)
        WHERE h->>'organic' IS NOT NULL AND app.report_belongs(app.report_host(h->>'url'),s.domain) ORDER BY n LIMIT 1) AS own,
       (SELECT (h->>'organic')::int FROM jsonb_array_elements(p.value->'results') WITH ORDINALITY y(h,n)
        WHERE h->>'organic' IS NOT NULL AND app.report_belongs(app.report_host(h->>'url'),rival.body->>'domain') ORDER BY n LIMIT 1) AS other
      FROM shown k CROSS JOIN LATERAL (
        SELECT x.observed_at,x.value FROM data.keyword_reading x
        WHERE x.workspace_id=s.id AND x.keyword_id=k.id AND x.kind='serp' AND x.observed_at>=lo AND x.observed_at<hi
        ORDER BY x.observed_at DESC,(x.source='provider') DESC LIMIT 1) p)
    SELECT jsonb_build_object('domain',rival.body->>'domain','market',rival.body->>'market','language',s.language,
      'count',count(*),'shown',count(*),'total',(SELECT count(*) FROM sample),
      'shared',count(*) FILTER(WHERE own IS NOT NULL AND other IS NOT NULL),
      'ahead',count(*) FILTER(WHERE own<other),'behind',count(*) FILTER(WHERE own>other),
      'onlyRival',count(*) FILTER(WHERE own IS NULL AND other IS NOT NULL),
      'from',min(observed_at),'to',max(observed_at))
    FROM ranks) END,
  'backlinks',CASE WHEN 'backlinks'=ANY(enabled) AND inventory.id IS NOT NULL THEN (
    SELECT jsonb_build_object('date',inventory.body->>'date','partial',(inventory.body->>'partial')::boolean,
      'domains',count(DISTINCT q.origin),'active',count(*) FILTER(WHERE q.lost IS NULL),
      'recent',count(*) FILTER(WHERE q.lost IS NULL AND q.first>=e.period_from::text),
      'lost',count(*) FILTER(WHERE q.lost IS NOT NULL))
    FROM (SELECT l->>'first' AS first,l->>'lost' AS lost,app.report_host(l->>'from') AS origin,
        app.report_host(l->>'to') AS target
      FROM jsonb_array_elements(inventory.body->'links') l) q
    WHERE (q.first IS NULL OR q.first<=inventory.body->>'date') AND (q.lost IS NULL OR q.lost<=inventory.body->>'date')
      AND (q.lost IS NULL OR q.lost>=e.period_from::text)
      AND app.report_belongs(q.target,s.domain) AND NOT app.report_belongs(q.origin,s.domain)) END,
  'visibility',CASE WHEN 'visibility'=ANY(enabled) THEN (
    WITH latest AS (
      SELECT DISTINCT ON (a.body->>'prompt',lower(a.body->>'model'))
        (a.body->>'observedAt')::bigint AS observed,a.body->>'response' AS response,
        a.body->'citations' AS citations,q.body->>'brand' AS brand
      FROM data.document a JOIN data.document q ON q.workspace_id=a.workspace_id AND q.kind='prompt'
        AND q.id::text=a.body->>'prompt'
      WHERE a.workspace_id=s.id AND a.kind='answer'
        AND (a.body->>'observedAt')::bigint>=lo AND (a.body->>'observedAt')::bigint<hi
      ORDER BY a.body->>'prompt',lower(a.body->>'model'),(a.body->>'observedAt')::bigint DESC,a.id)
    SELECT jsonb_build_object('total',(SELECT count(*) FROM latest),'domain',s.domain,
      'answers',coalesce(jsonb_agg(jsonb_build_object('observedAt',observed,'response',response,
        'citations',citations,'brand',brand) ORDER BY observed DESC),'[]'::jsonb))
    FROM (SELECT * FROM latest ORDER BY observed DESC LIMIT 200) z) END,
  'work',(SELECT coalesce(jsonb_agg(w.item ORDER BY w.created_at DESC,w.id),'[]'::jsonb) FROM (
    SELECT * FROM (
      SELECT p.id,p.created_at,jsonb_build_object('kind','audit','decision',p.decision,'decidedAt',p.decided_at,
        'before',app.report_audit_proof(b,b,at_ms),'after',app.report_audit_proof(f,b,at_ms)) AS item
      FROM data.work_package p
      CROSS JOIN LATERAL (SELECT x FROM data.evidence x WHERE x.workspace_id=s.id AND x.package_id=p.id AND x.baseline
        ORDER BY x.position DESC,x.expires_at DESC LIMIT 1) bx(b)
      LEFT JOIN LATERAL (SELECT x FROM data.evidence x WHERE x.workspace_id=s.id AND x.package_id=p.id AND NOT x.baseline
        ORDER BY x.position DESC,x.expires_at DESC LIMIT 1) fx(f) ON true
      WHERE p.workspace_id=s.id AND NOT data.withheld_work(s.id,p.id)
        AND NOT coalesce((b).audit_id=ANY(data.received_audits(s.id)),false)
      UNION ALL
      SELECT p.id,p.created_at,jsonb_build_object('kind','search','decision',p.decision,'decidedAt',p.decided_at,
        'before',data.search_proof(b,b),'after',data.search_proof(f.observation,b))
      FROM data.work_package p
      JOIN data.search_evidence b ON b.workspace_id=s.id AND b.package_id=p.id AND b.baseline
      LEFT JOIN LATERAL (SELECT x AS observation FROM data.search_evidence x WHERE x.workspace_id=s.id
        AND x.package_id=p.id AND NOT x.baseline ORDER BY x.checked_at DESC LIMIT 1) f ON true
      WHERE p.workspace_id=s.id AND p.assignee IS NOT NULL AND 'googleSearch'=ANY(enabled) AND b.binding=live
    ) u ORDER BY created_at DESC,id LIMIT 100) w),
  'vitals',CASE WHEN 'monitoring'=ANY(enabled) THEN (
    SELECT jsonb_build_object('fetchedAt',m.fetched_at,'period',m.snapshot#>'{current,period}','vitals',m.snapshot->'vitals')
    FROM data.measurement_source m
    WHERE m.workspace_id=s.id AND m.organization_id=s.organization_id AND m.customer_id=s.customer_id
      AND m.epoch=r.epoch AND m.feature='monitoring' AND m.snapshot->>'kind'='traffic'
      AND jsonb_typeof(m.snapshot->'vitals')='object' AND m.fetched_at>=m.created_at
      AND m.snapshot#>>'{current,period,from}'>=e.period_from::text
      AND m.snapshot#>>'{current,period,to}'<=e.period_to::text
    ORDER BY m.fetched_at DESC LIMIT 1) END);
END $$;

REVOKE ALL ON FUNCTION app.report_host(text),app.report_belongs(text,text),
 app.report_audit_proof(data.evidence,data.evidence,bigint),app.report_edition_parts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_edition_parts(uuid) TO cf_worker;
