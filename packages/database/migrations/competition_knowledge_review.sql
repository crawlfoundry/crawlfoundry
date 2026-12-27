-- Keep rule text whole. Long documents remain readable by ID and part.
CREATE FUNCTION data.company_notes(w uuid, search text, skipped integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH n AS MATERIALIZED (
   SELECT d.id,d.version,d.title,d.updated_at,d.body,
     coalesce(d.body->>'category','other') AS topic,
     coalesce(d.body->>'chamber','unknown') AS chamber
   FROM data.company_ready(w) d
   WHERE d.kind='note' AND data.company_available(w)
     AND (search IS NULL OR strpos(lower(concat_ws(' ',d.title,d.body->>'content',d.body->>'tags')),lower(search))>0)
 ), ranked AS (
   SELECT n.*,CASE WHEN topic='rule' AND chamber IN ('client','unknown') THEN 0
     WHEN topic='tone' AND chamber IN ('client','unknown') THEN 1 ELSE 2 END AS priority FROM n
   ORDER BY priority,updated_at DESC,id LIMIT 50 OFFSET greatest(skipped,0)
 ), entries AS (
   -- Each escaped angle bracket adds five characters inside the untrusted block.
   SELECT priority,updated_at,id,
     jsonb_build_object('id',id,'version',version,'title',title,'category',topic,
       'chamber',chamber,'origin',body->'origin') ||
     CASE WHEN priority<2 AND length((body->'content')::text)+5*regexp_count(body->>'content','[<>]')<=8002
       AND octet_length(body->>'content')<=16000
       THEN jsonb_build_object('content',body->>'content') ELSE '{}'::jsonb END AS item
   FROM ranked
 ), sized AS (
   SELECT *,sum(length(item::text)+5*regexp_count(item::text,'[<>]')+2) OVER (ORDER BY priority,updated_at DESC,id) AS used FROM entries
 )
 SELECT jsonb_build_object('noteTotal',(SELECT count(*) FROM n),
   'notes',coalesce(jsonb_agg(item ORDER BY priority,updated_at DESC,id),'[]'))
 FROM sized WHERE used<=12000
$$;
REVOKE ALL ON FUNCTION data.company_notes(uuid,text,integer) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION data.run_company_notes(run uuid,gen integer,search text,skipped integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen);
BEGIN
 RETURN data.company_notes(r.workspace_id,nullif(btrim(left(search,200)),''),skipped);
END $$;
REVOKE ALL ON FUNCTION data.run_company_notes(uuid,integer,text,integer) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION data.run_company_notes(uuid,integer,text,integer) TO cf_worker;
DO $$ BEGIN
 IF to_regrole('cf_agent') IS NOT NULL THEN
   GRANT EXECUTE ON FUNCTION data.run_company_notes(uuid,integer,text,integer) TO cf_agent;
 END IF;
END $$;

CREATE OR REPLACE FUNCTION data.company_state(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH r AS MATERIALIZED (SELECT * FROM data.company_ready(w) WHERE data.company_available(w)),
 n AS (SELECT r.*,coalesce(r.body->>'category','other') AS topic,coalesce(r.body->>'chamber','unknown') AS chamber
   FROM r WHERE r.kind='note')
 SELECT jsonb_build_object('available',data.company_available(w),
   'stamp',CASE WHEN data.company_available(w) THEN data.company_stamp(w) END,
   'profile',(SELECT jsonb_build_object('id',r.id,'version',r.version,'updatedAt',r.updated_at,'brand',r.body->'brand',
       'audience',r.body->'audience','offer',r.body->'offer','tone',r.body->'tone') FROM r WHERE r.kind='profile' LIMIT 1),
   'goals',coalesce((SELECT jsonb_agg(jsonb_build_object('id',g.id,'version',g.version,'title',g.title,
       'content',left(g.body->>'content',1500)) ORDER BY g.updated_at DESC,g.id)
     FROM (SELECT * FROM n WHERE n.topic='goal' AND n.chamber IN ('client','unknown') ORDER BY n.updated_at DESC,n.id LIMIT 3) g),'[]'::jsonb)) || data.company_notes(w,NULL,0)
$$;

ALTER TABLE jobs.knowledge_analysis DROP CONSTRAINT knowledge_analysis_reason_check,
 ADD CONSTRAINT knowledge_analysis_reason_check CHECK(reason IN
 ('no_access','unreachable','no_text','invalid_response','unknown_receipt','interrupted'));

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.knowledge_list(uuid,text,text,integer,integer,uuid,text)',$a$FROM selected ORDER BY updated_at DESC,id,field$a$,
    $b$FROM selected ORDER BY (field IS NULL),updated_at DESC,id,field$b$),
   ('data.knowledge_list(uuid,text,text,integer,integer,uuid,text)',$a$ORDER BY s.updated_at DESC,s.id,s.field$a$,
    $b$ORDER BY (s.field IS NULL),s.updated_at DESC,s.id,s.field$b$),
   ('jobs.next_knowledge()',$a$'quote',c.quote) ORDER BY c.id$a$,
    $b$'quote',c.quote,'proposed',c.state='proposed') ORDER BY c.id$b$),
   ('jobs.next_knowledge()',$a$c.state='confirmed' AND c.quote IS NOT NULL$a$,
    $b$(c.state='confirmed' OR (c.state='proposed' AND c.origin='analysis' AND c.document_id IS NULL)) AND c.quote IS NOT NULL$b$),
   ('jobs.finish_knowledge(uuid,uuid,uuid,uuid,jsonb)',$a$   more:=data.add_claims(w,batch->'items','analysis');
   UPDATE data.knowledge_claim c SET gone=(batch->'gone') ? c.id::text WHERE c.workspace_id=w AND c.state='confirmed'
     AND c.quote IS NOT NULL AND (batch->'fingerprints') ? c.page AND c.gone<>((batch->'gone') ? c.id::text);$a$,
    $b$   PERFORM pg_advisory_xact_lock(hashtext('cf.knowledge'),hashtext(w::text));
   DELETE FROM data.knowledge_claim c WHERE c.workspace_id=w AND c.state='proposed'
     AND c.origin='analysis' AND c.document_id IS NULL AND (batch->'fingerprints') ? c.page
     AND (batch->'gone') ? c.id::text;
   more:=data.add_claims(w,batch->'items','analysis');
   UPDATE data.knowledge_claim c SET gone=(batch->'gone') ? c.id::text
   WHERE c.workspace_id=w AND c.state='confirmed' AND c.quote IS NOT NULL
     AND (batch->'fingerprints') ? c.page
     AND ((batch->'gone') ? c.id::text OR (batch->'found') ? c.id::text)
     AND c.gone<>((batch->'gone') ? c.id::text);$b$),
   ('jobs.finish_knowledge(uuid,uuid,uuid,uuid,jsonb)',$a$problem:='unreachable';$a$,
    $b$problem:=CASE WHEN coalesce((batch->>'short')::integer,0)>0
     THEN 'no_text' ELSE 'unreachable' END;$b$),
   ('jobs.finish_knowledge(uuid,uuid,uuid,uuid,jsonb)',$a$ IF ending<>'queued' THEN PERFORM jobs.settle_knowledge$a$,
    $b$ IF ending='completed' AND may THEN
   WITH latest AS (
     SELECT r.id FROM data.audit r JOIN app.workspace s ON s.id=r.workspace_id AND s.domain=r.domain
     WHERE r.workspace_id=w AND s.organization_id=team ORDER BY r.checked_at DESC,r.revision DESC LIMIT 1
   ), lost AS MATERIALIZED (
     SELECT u.path FROM latest l JOIN data.audit_page p ON p.audit_id=l.id AND p.workspace_id=w
     JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id AND u.host=0
     WHERE p.status IN (404,410)
     UNION ALL
     SELECT redirect->>'path' FROM latest l JOIN data.audit_page p ON p.audit_id=l.id AND p.workspace_id=w
     JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id AND u.host=0
     CROSS JOIN LATERAL jsonb_array_elements(p.facts#>'{relations,redirects}') redirect
   ), obsolete AS (
     DELETE FROM data.knowledge_claim c WHERE c.workspace_id=w AND c.origin='analysis'
       AND c.state='proposed' AND c.document_id IS NULL AND c.page IN (SELECT path FROM lost)
   )
   UPDATE data.knowledge_claim c SET gone=true WHERE c.workspace_id=w AND c.state='confirmed'
     AND NOT c.gone AND c.quote IS NOT NULL AND c.page IN (SELECT path FROM lost);
 END IF;
 IF ending<>'queued' THEN PERFORM jobs.settle_knowledge$b$),
   ('jobs.knowledge_status(uuid,uuid,boolean)',$a$'processed',a.processed$a$,
    $b$'canCancel',coalesce(app.channel()='app' AND a.state IN ('queued','running','cancelling') AND
      (app.preferences(w)->>'canManage'='true' OR b.actor=app.config('actor')),false),
    'processed',a.processed$b$),
   ('data.knowledge_entries(uuid,boolean,uuid)',$a$coalesce(c.page,d.head->>'origin'),c.quote,$a$,
    $b$CASE WHEN d.kind='note' AND d.head->>'origin' IS NOT NULL THEN d.head->>'origin' ELSE c.page END,
   CASE WHEN d.kind='profile' OR d.head->>'origin' IS NULL OR d.head->>'origin'=c.page THEN c.quote END,$b$),
   ('data.knowledge_list(uuid,text,text,integer,integer,uuid,text)',$a$SELECT * FROM data.knowledge_entries(w,app.channel()='app',lookup)$a$,
    $b$SELECT e.*,d.body->>'validUntil' AS until_day
   FROM data.knowledge_entries(w,app.channel()='app',lookup) e
   LEFT JOIN data.document d ON d.workspace_id=w AND d.id=e.id AND d.kind='note'$b$),
   ('data.knowledge_list(uuid,text,text,integer,integer,uuid,text)',$a$'updatedAt',s.updated_at,$a$,
    $b$'updatedAt',s.updated_at,'validUntil',s.until_day,$b$),
   ('data.knowledge_list(uuid,text,text,integer,integer,uuid,text)',$a$'count',g.n) ORDER BY g.area,g.state),'[]')
     FROM (SELECT area,state,count(*) AS n FROM all_rows GROUP BY area,state$a$,
    $b$'count',g.n)
       || CASE WHEN g.changes>0 THEN jsonb_build_object('changed',g.changes) ELSE '{}'::jsonb END
       || CASE WHEN g.expired>0 THEN jsonb_build_object('expired',g.expired) ELSE '{}'::jsonb END
       ORDER BY g.area,g.state),'[]')
     FROM (SELECT e.area,e.state,count(*) AS n,
       count(*) FILTER (WHERE e.state='proposed' AND p.claim IS NOT NULL) AS changes,
       count(*) FILTER (WHERE e.state='confirmed' AND e.until_day<to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD')) AS expired
       FROM all_rows e LEFT JOIN all_rows p ON p.claim=e.replaces AND p.state='confirmed' AND p.gone AND p.area=e.area
       GROUP BY e.area,e.state$b$)) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
