-- What only the manage level may do, where the page and the server disagreed.
DO $$
DECLARE
 source text; target regprocedure; step jsonb;
 steps constant jsonb:=jsonb_build_array(
  -- The team of agents works on every website. A manager of selected websites sees
  -- it, but app.agent_manager refuses every change.
  jsonb_build_array('app.agent_overview(uuid)',
   $a$'canManage',card->>'role' IN ('owner','admin') OR card->>'level'='manage',$a$,
   $b$'canManage',card->>'role' IN ('owner','admin') OR (card->>'level'='manage' AND card->>'scope'='all'),$b$),
  -- Deleting belongs to manage. Edit can pause every schedule.
  jsonb_build_array('jobs.delete_automation_schedule(uuid,uuid)',
   $a$app.permits(w, true) IS NOT TRUE$a$,
   $b$app.permits(w, true) IS NOT TRUE OR jobs.automation_buyer(app.config('actor'), w) IS NOT TRUE$b$),
  -- Renaming a paid schedule keeps the member who buys and what that member agreed
  -- to. Otherwise the next run would fail, because edit may not buy.
  jsonb_build_array('jobs.guard_automation_schedule()',
   $a$   NEW.created_by:=subject;$a$,
   $b$   IF jobs.automation_paid(NEW.tool_kind) AND jobs.automation_buyer(subject,NEW.workspace_id) IS NOT TRUE
   THEN NEW.access_stamp:=OLD.access_stamp; NEW.modules_stamp:=OLD.modules_stamp;
   ELSE NEW.created_by:=subject; END IF;$b$));
BEGIN
 FOR step IN SELECT value FROM jsonb_array_elements(steps) LOOP
  target:=(step->>0)::regprocedure;
  source:=pg_get_functiondef(target);
  IF cardinality(string_to_array(source,step->>1))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
  EXECUTE replace(source,step->>1,step->>2);
 END LOOP;
END $$;
