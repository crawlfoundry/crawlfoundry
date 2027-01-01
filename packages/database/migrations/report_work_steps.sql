-- Both report readers already scope the website and mask work and impact together.
-- Keep the existing proofs for rechecks. A customer task has no free text.
CREATE FUNCTION data.report_task_entries(w uuid,enabled text[],at_ms bigint,lo bigint,hi bigint,
 numbers text[],areas text[]) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH candidates AS (
   SELECT p.id,p.number,p.created_at,p.decided_at,p.assignee,p.priority,s.domain,
     p.decision IS NULL AS pending,
     p.decided_at>=lo OR ('googleSearch'=ANY(enabled) AND m.state='done' AND m.read_at>=lo AND m.read_at<hi) AS reported,
     CASE WHEN 'googleSearch'=ANY(enabled) AND m.state<>'ended' THEN m.pages END AS pages
   FROM data.work_package p JOIN app.workspace s ON s.id=p.workspace_id
   LEFT JOIN data.impact_measurement m ON m.workspace_id=w AND m.package_id=p.id
   WHERE p.workspace_id=w AND p.created_at<hi AND p.received_audit_id IS NULL
     AND (numbers IS NULL OR p.number::text=ANY(numbers))
     AND (areas IS NULL OR 'actions'=ANY(areas))
     AND (p.decision IS NULL OR (p.decision='applied' AND p.decided_at<hi))
     AND NOT data.withheld_work(w,p.id) AND NOT p.id::text=ANY(app.trashed(w,'actions.task'))
     AND (app.channel()<>'agent' OR ARRAY[p.id] @> (SELECT app.agent_task_scope(w,false)))
     AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint
       AND d.revoked_at IS NULL AND (d.code<>'not_now' OR d.until>at_ms))
 ), proofs AS (
   SELECT p.id,'audit' AS source,(b).snapshot->>'rule' AS rule,
     app.report_audit_proof(b,b,at_ms) AS original,app.report_audit_proof(f,b,at_ms) AS latest
   FROM candidates p
   CROSS JOIN LATERAL (SELECT x FROM data.evidence x WHERE x.workspace_id=w AND x.package_id=p.id AND x.baseline
     ORDER BY x.position DESC,x.expires_at DESC LIMIT 1) bx(b)
   LEFT JOIN LATERAL (SELECT x FROM data.evidence x WHERE x.workspace_id=w AND x.package_id=p.id AND NOT x.baseline
     ORDER BY x.position DESC,x.expires_at DESC LIMIT 1) fx(f) ON true
   WHERE (p.pending OR p.reported OR ((f).checked_at>=lo AND (f).checked_at<hi))
     AND (areas IS NULL OR 'audit'=ANY(areas))
     AND (b).snapshot->>'domain'=p.domain AND (b).snapshot->>'source'<>'sample'
     AND NOT EXISTS(SELECT FROM data.transferred_audit t WHERE t.workspace_id=w AND t.audit_id=(b).audit_id)
   UNION ALL
   SELECT p.id,'search',NULL,data.search_proof(b,b),data.search_proof(f.observation,b)
   FROM candidates p JOIN data.search_evidence b ON b.workspace_id=w AND b.package_id=p.id AND b.baseline
   LEFT JOIN LATERAL (SELECT x AS observation FROM data.search_evidence x WHERE x.workspace_id=w
     AND x.package_id=p.id AND NOT x.baseline ORDER BY x.checked_at DESC LIMIT 1) f ON true
   WHERE (p.pending OR p.reported OR ((f.observation).checked_at>=lo AND (f.observation).checked_at<hi))
     AND p.assignee IS NOT NULL AND 'googleSearch'=ANY(enabled)
     AND (areas IS NULL OR 'search_console'=ANY(areas))
     AND b.binding=(SELECT data.search_binding(m) FROM data.measurement_source m JOIN app.workspace s ON s.id=m.workspace_id
       AND s.organization_id=m.organization_id AND s.customer_id=m.customer_id
       WHERE m.workspace_id=w AND m.feature='googleSearch')
   UNION ALL
   SELECT p.id,b.source,NULL,data.data_proof(b),data.data_proof(f.observation)
   FROM candidates p JOIN data.data_evidence b ON b.workspace_id=w AND b.package_id=p.id AND b.baseline
   LEFT JOIN LATERAL (SELECT x AS observation FROM data.data_evidence x WHERE x.workspace_id=w
     AND x.package_id=p.id AND NOT x.baseline ORDER BY x.checked_at DESC LIMIT 1) f ON true
   WHERE (p.pending OR p.reported) AND data.data_feature(b.source)=ANY(enabled)
     AND (b.source<>'gap' OR 'competition'=ANY(enabled))
     AND (areas IS NULL OR CASE WHEN b.source IN ('link','spam') THEN 'backlinks'=ANY(areas)
       WHEN b.source='market' THEN 'domains'=ANY(areas)
       WHEN b.source='gap' THEN areas @> ARRAY['rankings','competitors'] ELSE 'rankings'=ANY(areas) END)
   UNION ALL
   SELECT p.id,'free',NULL,NULL,NULL FROM candidates p
   WHERE (p.pending OR p.reported) AND 'agents'=ANY(enabled) AND data.free_task(w,p.id)
     AND EXISTS(SELECT FROM data.work_brief b WHERE b.workspace_id=w AND b.package_id=p.id)
 ), chosen AS (
   SELECT p.id,p.number,p.created_at,p.decided_at,p.pending,p.priority,p.pages,
     x.source,x.rule,x.original,x.latest FROM candidates p JOIN proofs x USING(id)
   WHERE (x.source='free' OR x.original->>'state'='retained')
     AND (x.latest IS NULL OR x.latest->>'state'='retained')
   ORDER BY p.pending,p.decided_at DESC,CASE WHEN p.pending THEN p.priority='high' END DESC,p.created_at DESC,p.id
   LIMIT 5000
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('entry',jsonb_build_object(
   'number',u.number,'source',u.source,'rule',u.rule,'createdAt',u.created_at,'decidedAt',u.decided_at,
   'path',regexp_replace(coalesce((data.impact_pages(w,u.pages))[1],(data.task_pages(w,u.id))[1]),'^https?://[^/]+','')))
   ||CASE WHEN NOT u.pending AND u.source IN ('audit','search') THEN jsonb_build_object(
     'packageId',u.id,'number',u.number,'kind',u.source,'decision','applied','decidedAt',u.decided_at,
     'before',u.original,'after',u.latest) ELSE '{}'::jsonb END
   ORDER BY u.pending,u.decided_at DESC,CASE WHEN u.pending THEN u.priority='high' END DESC,u.created_at DESC,u.id),'[]'::jsonb)
 FROM chosen u
$$;
REVOKE ALL ON FUNCTION data.report_task_entries(uuid,text[],bigint,bigint,bigint,text[],text[]) FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE OR REPLACE FUNCTION data.report_tasks(w uuid,enabled text[],at_ms bigint,lo bigint,hi bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.report_task_entries(w,enabled,at_ms,lo,hi,NULL,CASE WHEN app.channel()<>'app' THEN
   ARRAY(SELECT field FROM unnest(ARRAY['actions','audit','search_console','rankings','domains','competitors','backlinks']) field
     WHERE app.grant_allows(w,field,'read')) END)
$$;

-- Stored sections and their summaries need the same permissions as a preview.
CREATE FUNCTION data.report_work_allowed(w uuid,body jsonb,via text,recipient uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE enabled text[]; numbers text[]; available jsonb; areas text[]; at_ms bigint:=app.slug_now();
BEGIN
 IF NOT EXISTS(SELECT FROM jsonb_array_elements(body->'sections') s WHERE data.report_group(s)='work')
 THEN RETURN true; END IF;
 SELECT app.report_modules(s.organization_id,w) INTO STRICT enabled FROM app.workspace s WHERE s.id=w;
 IF session_user='cf_worker' AND via IN ('api','mcp') THEN
   areas:=ARRAY(SELECT area FROM app.grant_right WHERE grant_id=app.report_print_reader(w,via,recipient) AND need='read');
 ELSIF app.channel() IN ('api','mcp','agent') THEN
   areas:=ARRAY(SELECT field FROM unnest(ARRAY['actions','audit','search_console','rankings','domains','competitors','backlinks']) field
     WHERE app.grant_allows(w,field,'read'));
 END IF;
 IF areas IS NOT NULL AND NOT 'actions'=ANY(areas) THEN RETURN false; END IF;
 -- Generated rows start with the unchanged task number in either language.
 numbers:=ARRAY(SELECT DISTINCT substring(r->>0 FROM '^#([0-9]+) · ')
   FROM jsonb_array_elements(body->'sections') s, jsonb_array_elements(s#>'{table,rows}') r
   WHERE data.report_group(s)='work' AND r->>0 ~ '^#[0-9]+ · ');
 IF cardinality(numbers)=0 THEN RETURN true; END IF;
 IF NOT 'googleSearch'=ANY(enabled) OR (areas IS NOT NULL AND NOT 'search_console'=ANY(areas)) THEN
   IF EXISTS(SELECT FROM jsonb_array_elements(body->'sections') s WHERE data.report_group(s)='work'
      AND jsonb_array_length(s#>'{table,columns}')=5) THEN RETURN false; END IF;
 END IF;
 available:=data.report_task_entries(w,enabled,at_ms,0,at_ms+1,numbers,areas);
 RETURN NOT EXISTS(SELECT unnest(numbers) EXCEPT SELECT item#>>'{entry,number}' FROM jsonb_array_elements(available) item)
   AND NOT EXISTS(
   SELECT FROM data.work_package p JOIN data.data_evidence e ON e.workspace_id=p.workspace_id AND e.package_id=p.id
   WHERE p.workspace_id=w AND p.number::text=ANY(numbers) AND via IN ('report','export','api','mcp')
     AND CASE WHEN e.document_id IS NOT NULL THEN billing.market_permitted(w,e.document_id,via,recipient) IS NOT TRUE
       WHEN e.source='ranking' THEN NOT coalesce((SELECT bool_and(k.order_id IS NULL OR
         billing.keyword_permitted(w,k.order_id,via,recipient) IS TRUE) FROM data.keyword_reading k
         WHERE k.workspace_id=w AND k.keyword_id=e.keyword_id AND k.kind='serp' AND k.profile='' AND k.observed_at=e.checked_at),false)
       ELSE NOT coalesce((SELECT bool_and(o.source='library' OR
         billing.market_permitted(o.workspace_id,o.document_id,via,recipient) IS TRUE)
         FROM data.domain_observation o JOIN data.domain_profile d ON d.id=o.profile_id
         JOIN app.workspace s ON s.id=w AND s.organization_id=d.organization_id AND s.customer_id=d.customer_id
         WHERE d.domain=ANY(data.market_names(lower(s.domain))) AND o.erased_at IS NULL
           AND data.domain_entity_kind(o.module)=CASE e.source WHEN 'spam' THEN 'referrer' ELSE 'keyword' END
           AND o.observed_day=to_char(to_timestamp(e.checked_at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD')),false) END);
END $$;
REVOKE ALL ON FUNCTION data.report_work_allowed(uuid,jsonb,text,uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.report_group(jsonb)', $a$'health','audit','work') THEN ''$a$,
    $b$'health','audit') THEN '' WHEN c='work' THEN 'work'$b$),
   ('data.report_shown(uuid,jsonb,boolean)', $a$data.report_withheld(w,body->'period')$a$,
    $b$data.report_withheld(w,body->'period')||CASE WHEN data.report_work_allowed(w,body,app.sharing_channel(),NULL)
      THEN '{}'::text[] ELSE ARRAY['work'] END$b$),
   ('app.report_channel(uuid,jsonb,text,uuid)', $a$IF lo IS NULL OR hi IS NULL THEN$a$,
    $b$IF 'work'=ANY(parts) AND data.report_work_allowed(w,body,channel,recipient) IS NOT TRUE THEN RETURN false; END IF;
  IF lo IS NULL OR hi IS NULL THEN$b$),
   ('data.report_print_hidden(uuid,uuid)', $a$data.report_withheld(w,d.body->'period')$a$,
    $b$data.report_withheld(w,d.body->'period')||CASE WHEN data.report_work_allowed(w,d.body,app.sharing_channel(),NULL)
      THEN '{}'::text[] ELSE ARRAY['work'] END$b$),
   ('app.report_print_view(uuid)', $a$OR data.report_visible(t.hidden||$a$,
    $b$OR data.report_work_allowed(w.id,d.body,t.channel,t.grant_id) AND data.report_visible(t.hidden||$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
