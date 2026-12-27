-- The two budget checks use the same UTC month as jobs.agent_used.
CREATE FUNCTION app.next_agent_month(stamp bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.utc_month_start(app.utc_month_start(stamp)+31::bigint*86400000)
$$;
REVOKE ALL ON FUNCTION app.next_agent_month(bigint) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Legacy pauses with no recorded cause stay manual. A known budget pause
-- whose charges belong to a previous month is due on the first sweep.
UPDATE app.agent SET paused_by='user'
 WHERE state='paused' AND (paused_by IS NULL OR (paused_by='budget' AND (
   app.organization_closure(organization_id) IS NOT NULL OR app.closure_state(workspace_id) IS NOT NULL)));
UPDATE app.agent a SET budget_pause_until=CASE
 WHEN jobs.agent_used(a.id,app.slug_now())>0 THEN app.next_agent_month(app.slug_now())
 ELSE app.utc_month_start(app.slug_now()) END
 WHERE a.state='paused' AND a.paused_by='budget' AND a.budget_pause_until IS NULL;

CREATE FUNCTION jobs.agent_pause_month() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.paused_by IS DISTINCT FROM 'budget' THEN NEW.budget_pause_until:=NULL; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION jobs.agent_pause_month() FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE TRIGGER agent_pause_month BEFORE UPDATE OF state,paused_by ON app.agent
 FOR EACH ROW EXECUTE FUNCTION jobs.agent_pause_month();

-- Run even without a configured schedule or an available model.
CREATE FUNCTION jobs.resume_budget_agents() RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE stamp bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 UPDATE app.agent a SET state='active',paused_by=NULL,revision=a.revision+1
 FROM (SELECT id,organization_id FROM app.agent
    WHERE state='paused' AND paused_by='budget' AND budget_pause_until<=stamp
      AND app.organization_closure(organization_id) IS NULL
      AND (workspace_id IS NULL OR app.closure_state(workspace_id) IS NULL)
    ORDER BY id FOR UPDATE SKIP LOCKED) due
 WHERE (a.id,a.organization_id)=(due.id,due.organization_id)
   AND a.state='paused' AND a.paused_by='budget' AND a.budget_pause_until<=stamp;
 IF FOUND THEN PERFORM pg_notify('cf_changes',''); END IF;
END $$;
REVOKE ALL ON FUNCTION jobs.resume_budget_agents() FROM PUBLIC,cf_app,cf_worker,cf_auth;

ALTER FUNCTION jobs.agent_starts(boolean) VOLATILE;
DO $edit$
DECLARE change record; source text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  ('app.closure_stop(uuid,text,boolean,bigint)',
   $old$UPDATE app.agent SET state='paused',paused_by='user',revision=revision+1 WHERE workspace_id=w AND state='active';$old$,
   $new$UPDATE app.agent SET state='paused',paused_by='user',revision=revision+1
   WHERE workspace_id=w AND (state='active' OR (state='paused' AND paused_by='budget'));$new$),
  ('app.closure_change(uuid,text,integer,jsonb,text)',
   $old$UPDATE app.agent SET state='paused',paused_by='user',revision=revision+1 WHERE organization_id=team AND state='active';$old$,
   $new$UPDATE app.agent SET state='paused',paused_by='user',revision=revision+1
       WHERE organization_id=team AND (state='active' OR (state='paused' AND paused_by='budget'));$new$),
  ('jobs.admit_agent_run(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,uuid,text,text,integer,text,integer,integer,bigint)',
   $old$SET state='paused',paused_by='budget',revision=$old$,
   $new$SET state='paused',paused_by='budget',budget_pause_until=app.next_agent_month(at_ms),revision=$new$),
  ('jobs.finish_agent_run(jobs.agent_run,text,integer,integer,integer,text,bigint)',
   $old$SET state='paused',paused_by='budget',revision=$old$,
   $new$SET state='paused',paused_by='budget',budget_pause_until=app.next_agent_month(at_ms),revision=$new$),
  ('app.configure_agent(uuid,uuid,uuid,jsonb,integer)',
   $old$WHEN old.state='paused' THEN old.paused_by ELSE 'user'$old$,
   $new$WHEN old.state='paused' AND settings->>'pause' IS DISTINCT FROM 'true' THEN old.paused_by ELSE 'user'$new$),
  ('app.agent_card(app.agent)',
   $old$'pausedBy',a.paused_by,$old$,
   $new$'pausedBy',a.paused_by,'budgetPauseUntil',a.budget_pause_until,$new$),
  ('jobs.expire_agent_starts()',
   $old$PERFORM data.worker_only();$old$,
   $new$PERFORM data.worker_only();
 PERFORM jobs.resume_budget_agents();$new$),
  ('jobs.agent_starts(boolean)',
   $old$PERFORM data.worker_only();$old$,
   $new$PERFORM data.worker_only();
 PERFORM jobs.resume_budget_agents();$new$)
 ) v(signature,marker,replacement) LOOP
  source:=pg_get_functiondef(change.signature::regprocedure);
  IF cardinality(string_to_array(source,change.marker))<>2 THEN
   RAISE EXCEPTION 'Unexpected definition of %',change.signature;
  END IF;
  EXECUTE replace(source,change.marker,change.replacement);
 END LOOP;
END $edit$;
