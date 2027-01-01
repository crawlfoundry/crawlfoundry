-- Older plans inherited different defaults from the website and sample adapters.
CREATE FUNCTION jobs.audit_schedule_scope(s jobs.automation_schedule) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN s.tool_kind<>'audit' THEN s.scope ELSE
   '{"mode":"standard"}'::jsonb||s.scope
   ||CASE WHEN s.scope ? 'maxPages' THEN '{}'::jsonb
      WHEN EXISTS(SELECT FROM app.workspace w WHERE w.id=s.workspace_id AND w.organization_id=s.organization_id
         AND w.customer_id=s.customer_id AND NOT w.offline) THEN '{"maxPages":25}'::jsonb
      ELSE '{"maxPages":5000}'::jsonb END
   ||CASE WHEN s.file_checks THEN '{}'::jsonb ELSE '{"assets":false}'::jsonb END END
$$;
REVOKE ALL ON FUNCTION jobs.audit_schedule_scope(jobs.automation_schedule) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Only a choice understood by the regular website crawler can reach the queue.
CREATE OR REPLACE FUNCTION jobs.automation_crawl_input(s jobs.automation_schedule) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  cfg jsonb:=jobs.audit_schedule_scope(s);
  choice text:=cfg->>'mode'; pages integer;
  paths jsonb:=cfg-ARRAY['kind','mode','maxPages','assets','urls','sitemap','render'];
  result jsonb;
BEGIN
  IF (jobs.valid_automation_scope('audit',cfg) AND choice IN ('standard','sitemap','list')
      AND jsonb_typeof(cfg->'maxPages')='number' AND cfg->>'maxPages' ~ '^[0-9]{1,4}$') IS NOT TRUE
    OR (cfg ? 'render' AND cfg->'render'<>'false'::jsonb)
    OR (cfg ? 'assets' AND jsonb_typeof(cfg->'assets')<>'boolean')
    OR (cfg ? 'urls' AND jsonb_typeof(cfg->'urls')<>'array')
  THEN RETURN NULL; END IF;
  pages:=(cfg->>'maxPages')::integer;
  -- The laboratory and sample adapters only support a page limit.
  IF NOT EXISTS(SELECT FROM app.workspace w WHERE w.id=s.workspace_id
      AND w.organization_id=s.organization_id AND w.customer_id=s.customer_id
      AND CASE WHEN w.offline THEN w.origin IS NULL
        ELSE choice='standard' AND pages<=100 AND cfg->'assets' IS DISTINCT FROM 'true'::jsonb
          AND cfg-ARRAY['kind','mode','maxPages','assets']='{}'::jsonb END)
  THEN RETURN NULL; END IF;
  IF cfg ? 'sitemap' AND cfg->'sitemap'<>to_jsonb(choice='sitemap' OR (choice='standard' AND pages>1))
  THEN RETURN NULL; END IF;
  result:=jsonb_build_object('mode','http','pageLimit',pages);
  IF choice<>'standard' THEN result:=result||jsonb_build_object('crawl',choice);
  ELSIF pages>1 THEN result:=result||'{"sitemap":true}'::jsonb; END IF;
  IF cfg ? 'urls' THEN
    IF jsonb_array_length(cfg->'urls')>200 THEN RETURN NULL; END IF;
    result:=result||jsonb_build_object('urls',cfg->'urls');
  END IF;
  IF paths<>'{}'::jsonb THEN
    IF pages=1 OR paths ? 'maxDepth' OR jobs.valid_scope(paths) IS NOT TRUE THEN RETURN NULL; END IF;
    IF jsonb_array_length(paths->'include')>20 OR jsonb_array_length(paths->'exclude')>20
    THEN RETURN NULL; END IF;
    result:=result||jsonb_build_object('scope',paths);
  END IF;
  IF cfg ? 'render' THEN result:=result||'{"rendering":"off"}'::jsonb; END IF;
  IF s.file_checks AND cfg->'assets' IS DISTINCT FROM 'false'::jsonb
  THEN result:=result||'{"assets":true}'::jsonb; END IF;
  IF jobs.valid_crawl(result) IS NOT TRUE THEN RETURN NULL; END IF;
  RETURN result;
END $$;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   -- A folder filter can remove a reference from the sample without changing the page.
   ('data.asset_clear(uuid,uuid,uuid,uuid,text)',
    $a$WHEN item IS NULL THEN (SELECT count(*)$a$,
    $b$WHEN item IS NULL THEN EXISTS(
          SELECT FROM data.audit r JOIN jobs.operation j ON j.workspace_id=w AND j.id=r.operation_id
          WHERE r.workspace_id=w AND r.id=other AND (
            NOT coalesce(j.input->'scope' ?| ARRAY['include','exclude'],false)
            OR EXISTS(SELECT FROM data.audit a JOIN jobs.operation o ON o.workspace_id=w AND o.id=a.operation_id
              WHERE a.workspace_id=w AND a.id=affected AND o.input->'scope'=j.input->'scope')
            OR (position('%' IN (bad->>'path'))=0
              AND (NOT (j.input->'scope' ? 'include') OR EXISTS(
                SELECT FROM jsonb_array_elements_text(j.input#>'{scope,include}') prefix
                WHERE bad->>'path'=prefix OR starts_with(bad->>'path',prefix||'/')))
              AND NOT EXISTS(SELECT FROM jsonb_array_elements_text(j.input#>'{scope,exclude}') prefix
                WHERE bad->>'path'=prefix OR starts_with(bad->>'path',prefix||'/')))))
          AND (SELECT count(*)$b$),
   -- Keep the file choice of series created before file checks, also on rename.
   ('jobs._automation_schedule_json(jobs.automation_schedule,bigint,bigint)',
    $a$'scope',s.scope,$a$,
    $b$'scope',jobs.audit_schedule_scope(s),$b$),
   ('jobs.due_automation_schedules(bigint,integer)',
    $a$'scope', s.scope,$a$,
    $b$'scope',jobs.audit_schedule_scope(s::jobs.automation_schedule),$b$),
   ('jobs.due_automation_slot(uuid,bigint,bigint)',
    $a$'scope',s.scope,$a$,
    $b$'scope',jobs.audit_schedule_scope(s),$b$),
   ('jobs.update_automation_schedule(uuid,uuid,jsonb,bigint,integer,boolean,jsonb,bigint,bigint)',
    $a$file_checks = true,$a$,
    $b$file_checks = s.file_checks OR payload#>'{scope,assets}' IS NOT NULL,$b$),
   -- Keep pausing and deleting a legacy plan possible.
   ('jobs.guard_automation_schedule()',
    $a$IF TG_OP='UPDATE' AND NEW.access_stamp$a$,
    $b$IF NEW.tool_kind='audit' AND (TG_OP='INSERT' OR NEW.scope IS DISTINCT FROM OLD.scope
       OR (NEW.state='active' AND OLD.state<>'active')) THEN
     IF jobs.automation_crawl_input(NEW::jobs.automation_schedule) IS NULL THEN RAISE check_violation; END IF;
   END IF;
   IF TG_OP='UPDATE' AND NEW.access_stamp$b$),
   -- The same locked claim serves due, additional and recovered dates. Compare
   -- the validated job before acquiring a lease, reserving units or charging.
   ('jobs.claim_automation_slot(uuid,bigint,jsonb)',
    $a$IF w.offline AND w.origin IS NULL THEN$a$,
    $b$IF tracking_plans IS NULL OR tracking_plans IS DISTINCT FROM jobs.automation_crawl_input(s)
    THEN
      RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','crawl_scope_invalid');
    END IF;
    IF w.offline AND w.origin IS NULL THEN$b$),
   ('jobs.pin_scheduled_site_crawl()',
    $a$NEW.input<>jobs.automation_crawl_input(s)$a$,
    $b$NEW.input IS DISTINCT FROM jobs.automation_crawl_input(s)$b$),
   -- Only the automation branch, still requiring exact input equality.
   ('jobs.check_interactive_render()',
    $a$NEW.input-ARRAY['mode','pageLimit','sitemap','assets']$a$,
    $b$NEW.input-ARRAY['mode','pageLimit','sitemap','assets','scope','crawl','urls','rendering']$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
