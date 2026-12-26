-- Questions of one's own agent wait for a person like those of the team (updates.sql, task_work.sql).
-- Tasks a website keeps to itself after a transfer show up neither as news nor as a decision.
DO $$ DECLARE patch jsonb; part jsonb; source text; target regprocedure; BEGIN
 FOR patch IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
  jsonb_build_array('app.site_events(uuid,bigint,text,bigint,integer)',
   jsonb_build_array('AND app.module_site(''agents'',false)=w','AND app.module_site(''agents'',false)=w AND NOT data.withheld_work(w,p.id)')),
  jsonb_build_array('app.site_approvals(uuid)',
   jsonb_build_array('t.kind=''waitingForUser''','t.kind IN (''waitingForUser'',''asked'')'),
   jsonb_build_array('c.state=''ready'' AND c.approved_by IS NULL','c.state=''ready'' AND c.approved_by IS NULL AND NOT data.withheld_work(w,p.id)'),
   jsonb_build_array('WHERE s.waiting AND','WHERE s.waiting AND NOT data.withheld_work(w,p.id) AND'))
 )) LOOP
  target:=(patch->>0)::regprocedure;
  source:=pg_get_functiondef(target);
  FOR part IN SELECT value FROM jsonb_array_elements(patch-0) LOOP
   IF cardinality(string_to_array(source,part->>0))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   source:=replace(source,part->>0,part->>1);
  END LOOP;
  EXECUTE source;
 END LOOP;
END $$;
