-- A matter that comes back. A task stays one task while it is open. Once it is done, data measured
-- after that opens the next one, as soon as its effect is known. A later task has the fingerprint
-- of the first one with its number behind: "…", "…:2", "…:3".

-- The last task of a matter: "open", "removed" by people, "settling" while it is done and nothing
-- new is known, or "over". "next" is the fingerprint of a new task.
CREATE FUNCTION data.task_series(w uuid,matter text,measured bigint,at_ms bigint)
RETURNS TABLE(task uuid,state text,next text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.id,CASE
   WHEN p.decision='declined' OR EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint
     AND d.revoked_at IS NULL) THEN 'removed'
   WHEN p.decision IS NULL THEN 'open'
   WHEN measured IS NULL OR measured<=greatest(p.decided_at,m.live_at) OR measured>at_ms THEN 'settling'
   WHEN m.state='done' THEN 'over'
   -- A running measurement ends by itself 28 days after its due day at the latest.
   WHEN at_ms<CASE WHEN m.state='measuring' AND m.before_read_at IS NOT NULL THEN m.due_at
     ELSE greatest(p.decided_at,m.live_at) END+2419200000 THEN 'settling'
   ELSE 'over' END,
  matter||':'||(p.n+1)
 FROM (SELECT x.*,coalesce(nullif(substr(x.fingerprint,length(matter)+2),'')::integer,1) AS n FROM data.work_package x
   WHERE x.workspace_id=w AND x.fingerprint ~ ('^'||matter||'(:[0-9]+)?$') ORDER BY n DESC LIMIT 1) p
 LEFT JOIN data.impact_measurement m ON m.workspace_id=w AND m.package_id=p.id
$$;
CREATE FUNCTION data.previous_task(w uuid,own text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('packageId',p.id,'number',p.number) FROM regexp_match(own,'^((?:free:)?[0-9a-f]{64}):([0-9]+)$') part
 JOIN data.work_package p ON p.workspace_id=w AND p.fingerprint=part[1]||CASE WHEN part[2]::integer>2 THEN ':'||(part[2]::integer-1) ELSE '' END
 WHERE NOT data.withheld_work(w,p.id)
$$;

-- "measured" says when the data behind a task was read. Without it a done task stays the answer.
DO $$ DECLARE source text; BEGIN
 source:=pg_get_functiondef('data.task_create(uuid,text,jsonb,text)'::regprocedure);
 DROP FUNCTION data.task_create(uuid,text,jsonb,text);
 IF cardinality(string_to_array(source,'priority_name text)'))<>2 THEN RAISE EXCEPTION 'Unexpected definition'; END IF;
 EXECUTE replace(source,'priority_name text)','priority_name text, measured bigint DEFAULT NULL)');
END $$;
DO $$ DECLARE patch jsonb; part jsonb; source text; target regprocedure; BEGIN
 FOR patch IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
  jsonb_build_array('data.task_create(uuid,text,jsonb,text,bigint)',
   jsonb_build_array('p data.work_package; task uuid;','last record; task uuid;'),
   jsonb_build_array(E' SELECT * INTO p FROM data.work_package x WHERE x.workspace_id=w AND x.fingerprint=fingerprint_text;\n IF FOUND THEN\n',
    E' SELECT * INTO last FROM data.task_series(w,fingerprint_text,measured,at_ms);\n IF last.state=''over'' THEN fingerprint_text:=last.next;\n ELSIF FOUND THEN\n'),
   jsonb_build_array('CASE WHEN p.decision=''declined'' THEN ''dismissed'' ELSE ''same'' END,''packageId'',p.id)',
    'CASE WHEN last.state=''removed'' THEN ''dismissed'' ELSE ''same'' END,''packageId'',last.task)'),
   jsonb_build_array('RETURN jsonb_build_object(''status'',''created'',''packageId'',task);',
    'RETURN jsonb_strip_nulls(jsonb_build_object(''status'',''created'',''packageId'',task,''previousId'',last.task));')),
  jsonb_build_array('data.task_opened(uuid,uuid,text,text)',
   jsonb_build_array('(x.id=task OR x.fingerprint=ref)','(x.id=task OR x.id=(SELECT s.task FROM data.task_series(w,ref,NULL,at_ms) s))'),
   jsonb_build_array('RETURN jsonb_build_object(''status'',''created'',''packageId'',p.id);',
    'RETURN jsonb_strip_nulls(jsonb_build_object(''status'',''created'',''packageId'',p.id,''previousId'',data.previous_task(w,p.fingerprint)->''packageId''));')),
  jsonb_build_array('data.derive_data_work(uuid,text[])',
   jsonb_build_array('OR EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.fingerprint=c.fingerprint)',
    'OR EXISTS(SELECT FROM data.task_series(w,c.fingerprint,c.checked_at,moment) s WHERE s.state<>''over'')'),
   jsonb_build_array('app.config(''actor''),c.fingerprint,moment)',
    'app.config(''actor''),coalesce((SELECT s.next FROM data.task_series(w,c.fingerprint,c.checked_at,moment) s),c.fingerprint),moment)')),
  jsonb_build_array('data.task_suggestions(uuid)',
   jsonb_build_array('NOT EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.fingerprint=c.fingerprint)',
    'NOT EXISTS(SELECT FROM data.task_series(w,c.fingerprint,c.checked_at,floor(extract(epoch FROM clock_timestamp())*1000)::bigint) s WHERE s.state<>''over'')')),
  jsonb_build_array('data.task_record(uuid,uuid)',
   jsonb_build_array(E' ''steps'',coalesce(',E' ''previous'',data.previous_task(w,p.fingerprint),\n   ''steps'',coalesce(')))) LOOP
  target:=(patch->>0)::regprocedure; source:=pg_get_functiondef(target);
  FOR part IN SELECT value FROM jsonb_array_elements(patch-0) LOOP
   IF cardinality(string_to_array(source,part->>0))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   source:=replace(source,part->>0,part->>1);
  END LOOP;
  EXECUTE source;
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION data.task_series(uuid,text,bigint,bigint),data.previous_task(uuid,text),
 data.task_create(uuid,text,jsonb,text,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.task_create(uuid,text,jsonb,text,bigint) TO cf_app;
