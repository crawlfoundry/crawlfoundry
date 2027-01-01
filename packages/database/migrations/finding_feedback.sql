-- Freeze the reading when the task opens. The existing decision survives its task.
ALTER TABLE data.work_package ADD COLUMN finding_key text;
ALTER TABLE data.work_dismissal ADD COLUMN finding_key text;
-- @online
CREATE INDEX dismissed_finding ON data.work_dismissal(workspace_id,finding_key)
 WHERE finding_key IS NOT NULL AND revoked_at IS NULL;

-- content_score[0] is the fingerprint of the visible text. Older runs have only facts.
CREATE FUNCTION data.reading_key(p data.audit_page,version integer) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.data_fingerprint(jsonb_build_array(p.url_id,version,p.status,p.content_score->0,
   p.facts->'title',p.facts->'description',p.facts->'content',p.facts->'headings',p.facts->'missingAlt'))
$$;
CREATE FUNCTION data.audit_key(w uuid,a uuid,u uuid,k text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.data_fingerprint(jsonb_build_array('audit',k,data.reading_key(p,r.rule_version)))
 FROM data.audit_page p JOIN data.audit r ON r.workspace_id=p.workspace_id AND r.id=p.audit_id
 WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=u
$$;

-- Rankings retain their keyword identity even when the landing page changes.
CREATE FUNCTION data.rank_key(w uuid,word uuid,landing text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.data_fingerprint(jsonb_build_array('ranking',1,word,landing,(
   SELECT data.reading_key(p,a.rule_version)
   FROM app.workspace s JOIN data.url_ref u ON u.workspace_id=s.id
   LEFT JOIN data.site_host h ON h.workspace_id=w AND h.id=u.host AND u.host<>0
   JOIN data.audit_page p ON p.workspace_id=w AND p.url_id=u.id
   JOIN data.audit a ON a.workspace_id=w AND a.id=p.audit_id
   JOIN jobs.operation j ON j.workspace_id=w AND j.id=a.operation_id AND j.organization_id=s.organization_id
     AND j.customer_id IS NOT DISTINCT FROM s.customer_id AND j.status='completed'
   WHERE s.id=w AND u.path=coalesce(nullif(regexp_replace(landing,'^https?://[^/]+',''),''),'/')
     AND split_part(landing,'/',3)=coalesce(h.name,s.domain)
   ORDER BY a.checked_at DESC,a.revision DESC LIMIT 1
 )))
$$;

-- Reuse the series, including its open task, cooldown and previous task number.
CREATE FUNCTION data.finding_series(w uuid,matter text,measured bigint,at_ms bigint,reading text)
RETURNS TABLE(task uuid,state text,next text)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF reading IS NOT NULL THEN
   RETURN QUERY SELECT d.package_id,'removed'::text,NULL::text FROM data.work_dismissal d
     WHERE d.workspace_id=w AND d.finding_key=reading AND d.revoked_at IS NULL AND d.code='wrong_finding'
       AND (d.fingerprint=matter OR starts_with(d.fingerprint,matter||':')) LIMIT 1;
   IF FOUND THEN RETURN; END IF;
 END IF;
 RETURN QUERY SELECT s.task,CASE WHEN s.state='removed' AND reading IS NOT NULL AND EXISTS(
   SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.package_id=s.task
     AND d.code='wrong_finding' AND d.finding_key IS NOT NULL AND d.finding_key<>reading AND d.revoked_at IS NULL)
   THEN 'over' ELSE s.state END,s.next FROM data.task_series(w,matter,measured,at_ms) s;
END $$;

-- Only the task IDs already visible to this website, never the text of the feedback.
CREATE FUNCTION data.changed_findings(w uuid,a uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.agent_team(w,false);
 IF data.accessible_audit(w,a) IS NOT TRUE THEN RETURN '[]'; END IF;
 RETURN coalesce((SELECT jsonb_agg(d.package_id) FROM data.work_dismissal d
   JOIN data.evidence e ON e.workspace_id=w AND e.package_id=d.package_id AND e.baseline
   WHERE d.workspace_id=w AND d.revoked_at IS NULL AND d.code='wrong_finding'
     AND NOT data.withheld_work(w,d.package_id) AND d.finding_key<>
       data.audit_key(w,a,(e.snapshot->>'urlId')::uuid,e.snapshot->>'rule')),'[]');
END $$;

REVOKE ALL ON FUNCTION data.reading_key(data.audit_page,integer),data.audit_key(uuid,uuid,uuid,text),
 data.rank_key(uuid,uuid,text),data.finding_series(uuid,text,bigint,bigint,text),data.changed_findings(uuid,uuid)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.changed_findings(uuid,uuid) TO cf_app;

-- Existing audit tasks can still name their original reading.
UPDATE data.work_package p SET finding_key=data.audit_key(p.workspace_id,e.audit_id,
 (e.snapshot->>'urlId')::uuid,e.snapshot->>'rule')
FROM data.evidence e WHERE e.workspace_id=p.workspace_id AND e.package_id=p.id AND e.baseline
 AND e.snapshot IS NOT NULL AND p.finding_key IS NULL;
UPDATE data.work_package p SET finding_key=data.rank_key(p.workspace_id,e.keyword_id,e.snapshot->>'url')
FROM data.data_evidence e WHERE e.workspace_id=p.workspace_id AND e.package_id=p.id AND e.baseline
 AND e.source='ranking' AND e.snapshot IS NOT NULL AND p.finding_key IS NULL;
UPDATE data.work_dismissal d SET finding_key=p.finding_key,source_notified_at=d.at
FROM data.work_package p WHERE d.workspace_id=p.workspace_id AND d.package_id=p.id
 AND d.code='wrong_finding' AND d.revoked_at IS NULL AND d.note IS NOT NULL AND p.finding_key IS NOT NULL;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.dismiss_work(uuid,uuid,text,text,uuid)',
    $a$code_name IS DISTINCT FROM 'not_now' AND app.config$a$,
    $b$code_name IS DISTINCT FROM 'not_now'
   AND NOT (code_name='wrong_finding' AND app.channel() IN ('api','mcp')
     AND (app.config('credential')::jsonb->>'right') IS NOT DISTINCT FROM 'write'
     AND app.grant_allows(w,'actions','write') IS TRUE)
   AND app.config$b$),
   ('data.dismiss_work(uuid,uuid,text,text,uuid)',
    $a$OR length(note_text)>500$a$,
    $b$OR length(note_text)>500 OR (code_name='wrong_finding' AND note_text IS NULL)$b$),
   ('data.dismiss_work(uuid,uuid,text,text,uuid)',
    $a$IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;$a$,
    $b$IF NOT FOUND OR data.withheld_work(w,task) THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF code_name='wrong_finding' AND EXISTS(SELECT FROM data.data_evidence e WHERE e.workspace_id=w
   AND e.package_id=task AND e.baseline AND (app.module_site(data.data_feature(e.source),false) IS DISTINCT FROM w
   OR data.finding_shared(w,e.source,e.keyword_id,e.document_id,e.checked_at) IS NOT TRUE))
 THEN RETURN jsonb_build_object('status','not_found'); END IF;$b$),
   ('data.dismiss_work(uuid,uuid,text,text,uuid)',
    $a$IF code_name<>'not_now' THEN$a$,
    $b$UPDATE data.work_dismissal SET
   finding_key=CASE WHEN code_name='wrong_finding' THEN p.finding_key END,
   source_notified_at=CASE WHEN code_name='wrong_finding' AND p.finding_key IS NOT NULL THEN at_ms END
 WHERE workspace_id=w AND package_id=task AND fingerprint=p.fingerprint AND revoked_at IS NULL;
 IF code_name<>'not_now' THEN$b$),
   ('data.dismiss_work(uuid,uuid,text,text,uuid)',
    $a$code_name||coalesce(': '||note_text,'')$a$,
    $b$left(code_name||coalesce(': '||note_text,''),500)$b$),
   ('data.create_package(uuid,uuid,uuid,text)',
    $a$initial:=data.observation(w,a,u,k);$a$,
    $b$SELECT d.package_id INTO task FROM data.work_dismissal d
   WHERE d.workspace_id=w AND d.finding_key=data.audit_key(w,a,u,k) AND d.revoked_at IS NULL
     AND d.code='wrong_finding' AND NOT data.withheld_work(w,d.package_id) LIMIT 1;
 IF FOUND THEN
   IF NOT EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.id=task) THEN RETURN 'conflict'; END IF;
   RETURN task::text;
 END IF;
 initial:=data.observation(w,a,u,k);$b$),
   ('data.create_package(uuid,uuid,uuid,text)',
    $a$INSERT INTO data.evidence($a$,
    $b$UPDATE data.work_package SET finding_key=data.audit_key(w,a,u,k) WHERE workspace_id=w AND id=task;
 INSERT INTO data.evidence($b$),
   -- The join comes first. SQL functions check their names when they are created.
   ('data.content_pages(uuid,uuid)',
    $a$WHERE p.workspace_id=w AND p.audit_id=a$a$,
    $b$LEFT JOIN (
   SELECT split_part(d.fingerprint,':',2) AS subject,jsonb_agg(d.finding_key) AS keys
   FROM data.work_dismissal d WHERE d.workspace_id=w AND d.code='wrong_finding'
     AND d.revoked_at IS NULL AND d.finding_key IS NOT NULL AND d.fingerprint LIKE 'free:%'
   GROUP BY 1
 ) ignored ON ignored.subject=encode(sha256(convert_to('care:'||p.url_id,'UTF8')),'hex')
 WHERE p.workspace_id=w AND p.audit_id=a$b$),
   ('data.content_pages(uuid,uuid)',
    $a$'urlId',p.url_id,$a$,
    $b$'urlId',p.url_id,'readingKey',data.reading_key(p,r.rule_version),
   'ignoredCare',coalesce(ignored.keys,'[]'::jsonb),$b$),
   ('data.task_create(uuid,text,jsonb,text,bigint)',
    $a$SELECT * INTO d FROM data.work_dismissal x WHERE x.workspace_id=w AND x.fingerprint=fingerprint_text AND x.revoked_at IS NULL;$a$,
    $b$-- A legacy content task did not keep its original reading. Bind the first confirmed repeat.
 IF body->>'findingKey' ~ '^[0-9a-f]{64}$' THEN
   UPDATE data.work_dismissal x SET finding_key=body->>'findingKey',source_notified_at=at_ms
   WHERE x.workspace_id=w AND x.fingerprint=fingerprint_text AND x.revoked_at IS NULL
     AND x.code='wrong_finding' AND x.finding_key IS NULL;
 END IF;
 SELECT * INTO d FROM data.work_dismissal x WHERE x.workspace_id=w AND x.fingerprint=fingerprint_text AND x.revoked_at IS NULL
   AND (x.code<>'wrong_finding' OR x.finding_key IS NULL OR body->>'findingKey' IS NULL);$b$),
   ('data.task_create(uuid,text,jsonb,text,bigint)',
    $a$data.task_series(w,fingerprint_text,measured,at_ms)$a$,
    $b$data.finding_series(w,fingerprint_text,measured,at_ms,body->>'findingKey')$b$),
   ('data.task_create(uuid,text,jsonb,text,bigint)',
    $a$IF data.write_brief(w,task,'created',$a$,
    $b$IF body->>'findingKey' ~ '^[0-9a-f]{64}$' THEN
   UPDATE data.work_package SET finding_key=body->>'findingKey' WHERE workspace_id=w AND id=task;
 END IF;
 IF data.write_brief(w,task,'created',$b$),
   ('data.task_suggestions(uuid)',
    $a$data.task_series(w,c.fingerprint,c.checked_at,floor(extract(epoch FROM clock_timestamp())*1000)::bigint)$a$,
    $b$data.finding_series(w,c.fingerprint,c.checked_at,floor(extract(epoch FROM clock_timestamp())*1000)::bigint,
     CASE WHEN c.source='ranking' THEN data.rank_key(w,c.keyword_id,c.snapshot->>'url') END)$b$),
   ('data.task_suggestions(uuid)',
    $a$d.fingerprint=c.fingerprint AND d.revoked_at IS NULL$a$,
    $b$d.fingerprint=c.fingerprint AND d.revoked_at IS NULL
     AND (c.source<>'ranking' OR d.code<>'wrong_finding' OR d.finding_key IS NULL)$b$),
   ('data.derive_data_work(uuid,text[])',
    $a$data.task_series(w,c.fingerprint,c.checked_at,moment) s WHERE$a$,
    $b$data.finding_series(w,c.fingerprint,c.checked_at,moment,
       CASE WHEN c.source='ranking' THEN data.rank_key(w,c.keyword_id,c.snapshot->>'url') END) s WHERE$b$),
   ('data.derive_data_work(uuid,text[])',
    $a$INSERT INTO data.data_evidence($a$,
    $b$IF c.source='ranking' THEN
     UPDATE data.work_package SET finding_key=data.rank_key(w,c.keyword_id,c.snapshot->>'url')
       WHERE workspace_id=w AND id=task;
   END IF;
   INSERT INTO data.data_evidence($b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
