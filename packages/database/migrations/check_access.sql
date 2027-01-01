-- Keep both run projections and the stop command on the same grant.
CREATE FUNCTION jobs.check_granted(c data.domain_check,home uuid,wanted text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.channel()='app' THEN true
   WHEN home IS NOT NULL THEN app.grant_allows(home,jobs.run_area('domainCheck',c.kind),wanted)
   ELSE EXISTS(SELECT FROM app.connected_customer() k JOIN app.grant_right r ON r.grant_id=k.grant_id
     WHERE k.organization_id=c.organization_id AND k.customer_id=c.customer_id
       AND r.area=jobs.run_area('domainCheck',c.kind) AND r.need=wanted) END
$$;
REVOKE ALL ON FUNCTION jobs.check_granted(data.domain_check,uuid,text) FROM PUBLIC,cf_app,cf_worker;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('app.operator_status()', $a$WHERE session_user='cf_app' AND app.ready()$a$,
    $b$WHERE session_user='cf_app' AND app.ready() AND app.mail_operator()=p.actor$b$),
   ('jobs.check_entries(uuid,uuid)', $a$'cancellable',coalesce((app.channel()<>'app' OR EXISTS($a$,
    $b$'cancellable',coalesce(jobs.check_granted(c,home,'run') AND (app.channel()<>'app' OR EXISTS($b$),
   ('jobs.check_entries(uuid,uuid,uuid[],text[],bigint,bigint,boolean,boolean)',
    $a$'cancellable',coalesce((app.channel()<>'app' OR EXISTS($a$,
    $b$'cancellable',coalesce(jobs.check_granted(c,home,'run') AND (app.channel()<>'app' OR EXISTS($b$),
   ('jobs.check_entries(uuid,uuid)', 'AND data.check_visible(c)',
    $b$AND data.check_visible(c) AND jobs.check_granted(c,home,'read')$b$),
   ('jobs.check_entries(uuid,uuid,uuid[],text[],bigint,bigint,boolean,boolean)', 'AND data.check_visible(c)',
    $b$AND data.check_visible(c) AND jobs.check_granted(c,home,'read')$b$),
   ('jobs.stop_check(uuid,integer)', $a$WHERE id=c.purchase_id AND state='accepted'$a$,
    $b$WHERE id=c.purchase_id AND organization_id=team AND check_id=c.id AND state='accepted'$b$),
   -- The dedicated link command uses write. Run cancellation uses run.
   ('jobs.stop_check_run(uuid,integer,uuid)', $a$IF session_user<>'cf_app' THEN$a$,
    $b$IF session_user<>'cf_app' OR (app.channel()<>'app'
      AND app.config('credential')::jsonb->>'right' IS DISTINCT FROM 'run') THEN$b$),
   ('jobs.stop_check(uuid,integer)', 'm:=data.check_member(team,c.kind,true);',
    $b$IF app.channel()<>'app' AND (
   (app.config('credential')::jsonb->>'right'='run'
     OR (c.kind='links' AND app.config('credential')::jsonb->>'right'='write')) IS NOT TRUE
   OR app.config('credential')::jsonb->>'area' IS DISTINCT FROM jobs.run_area('domainCheck',c.kind)
   OR jobs.check_granted(c,coalesce(c.workspace_id,(SELECT o.workspace_id FROM jobs.check_order o
     WHERE o.id=c.purchase_id AND o.organization_id=team AND o.check_id=c.id)),app.config('credential')::jsonb->>'right') IS NOT TRUE
 ) THEN RAISE insufficient_privilege; END IF;
 m:=data.check_member(team,c.kind,true);$b$)
 ) v(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.routine::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.routine; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
