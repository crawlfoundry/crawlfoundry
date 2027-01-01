-- Plan the broad scan and the short list of receipt IDs separately. The journal
-- has at most one row per (operation_id,entry) and only supplies receipt fields.
DO $speed$
DECLARE
 routine regprocedure:='jobs.run_entries(uuid,uuid[],text[],bigint,bigint,boolean,boolean)'::regprocedure;
 source text:=pg_get_functiondef(routine);
 body text;
 edit record;
BEGIN
 SELECT prosrc INTO STRICT body FROM pg_proc WHERE oid=routine;
 FOR edit IN SELECT * FROM (VALUES
   ('LANGUAGE sql','LANGUAGE plpgsql SET plan_cache_mode=force_custom_plan'),
   (body,E'BEGIN\n RETURN QUERY '||body||E';\nEND'),
   ('LEFT JOIN billing.journal c ON c.workspace_id=w',
    'LEFT JOIN billing.journal c ON brief_only IS NOT TRUE AND c.workspace_id=w'),
   ('LEFT JOIN billing.journal l ON l.workspace_id=w',
    'LEFT JOIN billing.journal l ON brief_only IS NOT TRUE AND l.workspace_id=w'),
   ($a$concat_ws(' ','Site Audit Website-Prüfung Website audit',j.grant_client)$a$,
    $b$CASE WHEN j.grant_client IS NULL THEN 'Site Audit Website-Prüfung Website audit'
      ELSE 'Site Audit Website-Prüfung Website audit '||j.grant_client END$b$)
 ) v(marker,replacement) LOOP
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',routine; END IF;
   source:=replace(source,edit.marker,edit.replacement);
 END LOOP;
 EXECUTE source;
END $speed$;

-- A brief row has no detail. Project its existing subject as searchable text
-- so that only the page needs progress, charges and cancellation details.
DO $subjects$
DECLARE
 edit record;
 source text;
 marker text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('jobs.work_entries(uuid,uuid[],text[],bigint,bigint,boolean,boolean)',
    $a$coalesce(c.config#>>'{business,name}',c.config->>'location',c.config#>>'{place,name}')$a$),
   ('jobs.work_entries(uuid,uuid[],text[],bigint,bigint,boolean,boolean)',
    $a$coalesce(d.seeds->>0,t.plan#>>'{requests,0,phrase}',t.plan->>'subject')$a$),
   ('jobs.link_check_entries(uuid,uuid[],text[],bigint,bigint,boolean,boolean)','c.domain'),
   ('jobs.check_entries(uuid,uuid,uuid[],text[],bigint,bigint,boolean,boolean)','c.domain')
 ) v(routine,subject) LOOP
   source:=pg_get_functiondef(edit.routine::regprocedure);
   marker:=$a$,
  CASE WHEN brief_only THEN NULL::jsonb ELSE jsonb_build_object('subject',$a$||edit.subject||',';
   IF cardinality(string_to_array(source,'NULL'||marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.routine; END IF;
   EXECUTE replace(source,'NULL'||marker,'CASE WHEN brief_only THEN '||edit.subject||' END'||marker);
 END LOOP;
END $subjects$;
