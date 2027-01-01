-- Keep fair scheduling, leases, revocation and terminal transitions shared.
CREATE FUNCTION data.discovery_ai_process() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.config('credential') IS NULL AND app.ready()
$$;
REVOKE ALL ON FUNCTION data.discovery_ai_process() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.discovery_ai_process() TO cf_app,cf_worker;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('data.claim_discovery_task(uuid,uuid)',
   $a$WHERE (wanted IS NULL OR c.id=wanted)$a$,
   $b$WHERE (wanted IS NULL OR c.id=wanted) AND c.kind<>'fanout'$b$),
  ('data.discovery_lease_site()',
   $a$WHERE session_user='cf_worker'$a$,
   $b$WHERE ((session_user='cf_worker' AND t.kind<>'fanout') OR (data.discovery_ai_process() AND t.kind='fanout'))$b$),
  ('data.hold_discovery_lease()',
   $a$WHERE session_user='cf_worker'$a$,
   $b$WHERE ((session_user='cf_worker' AND t.kind<>'fanout') OR (data.discovery_ai_process() AND t.kind='fanout'))$b$),
  ('data.discovery_beat(uuid,uuid,jsonb,integer)',
   $a$IF session_user<>'cf_worker' THEN$a$,
   $b$IF session_user<>'cf_worker' AND NOT data.discovery_ai_process() THEN$b$),
  ('data.discovery_beat(uuid,uuid,jsonb,integer)',
   $a$WHERE id=task AND lease=held_lease$a$,
   $b$WHERE id=task AND lease=held_lease AND (kind='fanout')=(session_user='cf_app')$b$),
  ('data.finish_discovery(uuid,uuid,text,integer,text,jsonb)',
   $a$IF session_user<>'cf_worker' OR outcome$a$,
   $b$IF (session_user<>'cf_worker' AND NOT data.discovery_ai_process()) OR outcome$b$),
  ('data.finish_discovery(uuid,uuid,text,integer,text,jsonb)',
   $a$WHERE id=task AND lease=held_lease$a$,
   $b$WHERE id=task AND lease=held_lease AND (kind='fanout')=(session_user='cf_app')$b$),
  ('data.discovery_record_intent(uuid,uuid,integer,integer,numeric)',
   $a$IF session_user<>'cf_worker' OR NOT app.ready()$a$,
   $b$IF (session_user<>'cf_worker' AND NOT data.discovery_ai_process()) OR NOT app.ready()$b$),
  ('data.discovery_record_intent(uuid,uuid,integer,integer,numeric)',
   $a$IF t.kind='collect'$a$,
   $b$IF (t.kind='fanout')<>(session_user='cf_app') OR t.kind='collect'$b$),
  ('data.record_discovery_send(uuid,uuid,integer,integer,numeric,jsonb)',
   $a$IF session_user<>'cf_worker' OR (cost IS NULL$a$,
   $b$IF (session_user<>'cf_worker' AND NOT data.discovery_ai_process()) OR (cost IS NULL$b$),
  ('data.record_discovery_send(uuid,uuid,integer,integer,numeric,jsonb)',
   $a$archived:=NOT FOUND;$a$,
   $b$archived:=NOT FOUND;
 IF session_user='cf_worker' AND NOT archived AND t.kind='fanout' THEN RAISE insufficient_privilege; END IF;
 IF session_user='cf_app' AND NOT EXISTS(
   SELECT FROM data.discovery_task x WHERE x.id=task AND x.kind='fanout' AND x.plan->>'channel'<>'connect'
   UNION ALL SELECT FROM billing.discovery_archive x WHERE x.id=task AND x.kind='fanout')
 THEN RAISE insufficient_privilege; END IF;$b$),
  ('data.discovery_size(uuid)',
   $a$ELSE app.module_site('keywords',false) END$a$,
   $b$ELSE coalesce(app.module_site('keywords',false),data.discovery_lease_site()) END$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
 -- Derive the app entry point from the same scheduler, including all setup guards.
 source:=pg_get_functiondef('data.claim_discovery_task(uuid,uuid)'::regprocedure);
 FOR edit IN SELECT * FROM (VALUES
  ('FUNCTION data.claim_discovery_task(', 'FUNCTION data.claim_discovery_ai('),
  ($a$session_user<>'cf_worker'$a$, 'NOT data.discovery_ai_process()'),
  ($a$c.kind<>'fanout'$a$, $b$c.kind='fanout' AND c.run_id IS NOT NULL AND EXISTS(
    SELECT FROM data.discovery_run r JOIN app.workspace w ON w.id=r.workspace_id
    WHERE r.id=c.run_id AND r.workspace_id=c.workspace_id AND r.organization_id=c.organization_id AND w.organization_id=c.organization_id)$b$)
 ) v(marker,replacement) LOOP
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected discovery scheduler'; END IF;
   source:=replace(source,edit.marker,edit.replacement);
 END LOOP;
 EXECUTE source;
END $$;

CREATE FUNCTION data.discovery_ai_run() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT t.run_id FROM data.discovery_task t
 WHERE data.discovery_ai_process() AND t.kind='fanout' AND t.id=app.config('discovery_task')::uuid
   AND t.workspace_id=data.discovery_lease_site()
$$;
REVOKE ALL ON FUNCTION data.discovery_ai_run(),data.claim_discovery_ai(uuid,uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.discovery_ai_run(),data.claim_discovery_ai(uuid,uuid),
 data.discovery_lease_site(),data.hold_discovery_lease(),data.discovery_beat(uuid,uuid,jsonb,integer),
 data.discovery_answer(uuid,uuid,integer,integer,numeric),data.discovery_receipt(uuid,uuid,integer,integer,numeric,jsonb),
 data.finish_discovery(uuid,uuid,text,integer,text,jsonb) TO cf_app;
CREATE POLICY ai_run ON data.discovery_run FOR SELECT TO cf_app
 USING (id=(SELECT data.discovery_ai_run()) AND workspace_id=(SELECT data.discovery_lease_site()));
CREATE POLICY ai_run_update ON data.discovery_run FOR UPDATE TO cf_app
 USING (id=(SELECT data.discovery_ai_run()) AND workspace_id=(SELECT data.discovery_lease_site()));
CREATE POLICY ai_candidate ON data.discovery_candidate TO cf_app
 USING (run_id=(SELECT data.discovery_ai_run()) AND workspace_id=(SELECT data.discovery_lease_site()));
CREATE POLICY ai_cell ON data.discovery_fanout FOR INSERT TO cf_app
 WITH CHECK (run_id=(SELECT data.discovery_ai_run()) AND workspace_id=(SELECT data.discovery_lease_site())
   AND order_id=app.config('discovery_task')::uuid);
GRANT INSERT ON data.discovery_fanout TO cf_app;
