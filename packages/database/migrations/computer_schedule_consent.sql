-- Consent belongs to the manager who issued this one-time code and this pairing.
ALTER TABLE app.agent_computer_code ADD COLUMN allow_scheduled boolean NOT NULL DEFAULT false;
ALTER TABLE app.agent_computer ADD COLUMN allow_scheduled boolean NOT NULL DEFAULT false;

-- Keep the old entry point (no consent) and all its manager and expiry checks.
CREATE FUNCTION app.computer_code(team uuid,hash text,chosen text,lang text,at_ms bigint,scheduled boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE expires jsonb:=app.computer_code(team,hash,chosen,lang,at_ms);
BEGIN
 IF scheduled IS TRUE AND chosen IN ('claude','codex') THEN
  UPDATE app.agent_computer_code SET allow_scheduled=true
   WHERE organization_id=team AND code_hash=hash AND program=chosen;
 END IF;
 RETURN expires;
END $$;
REVOKE ALL ON FUNCTION app.computer_code(uuid,text,text,text,bigint,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.computer_code(uuid,text,text,text,bigint,boolean) TO cf_app;

-- A manual start remains possible without permission to run on a schedule.
CREATE OR REPLACE FUNCTION jobs.computer_due(team uuid,w uuid,task uuid,target uuid,who text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH pending AS (
  SELECT k.reason,k.by_actor FROM jobs.task_wake k WHERE k.organization_id=team AND k.workspace_id=w
   AND k.package_id=task AND k.target_agent=target AND k.state='open' AND k.reason IN ('schedule','user_start_now')
 )
 SELECT (NOT EXISTS(SELECT FROM app.agent_schedule WHERE organization_id=team AND active)
          AND (who IS NULL OR NOT EXISTS(SELECT FROM pending)))
  OR EXISTS(SELECT FROM pending k WHERE who IS NULL OR (k.by_actor='user:'||who AND (
   k.reason='user_start_now' OR EXISTS(
    SELECT FROM app.agent_computer c JOIN app.agent_schedule s ON s.organization_id=c.organization_id
     JOIN app.agent a ON a.organization_id=c.organization_id AND a.id=target
    WHERE c.organization_id=team AND c.epoch=app.config('epoch') AND c.owner_id=who AND c.allow_scheduled
     AND s.active AND s.approved_by=who AND jobs.schedule_block(a,w) IS NULL
   )
  )))
$$;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('app.computer_pair(text,text,text,text,bigint)',
   'key_until,paired_at,seen_at)', 'key_until,paired_at,seen_at,allow_scheduled)'),
  ('app.computer_pair(text,text,text,text,bigint)',
   'at_ms,at_ms) RETURNING * INTO c;', 'at_ms,at_ms,k.allow_scheduled) RETURNING * INTO c;'),
  -- The scheduler skips this computer before reserving a task.
  ('jobs.computer_serves(app.agent,uuid,uuid,text)',
   'SELECT jobs.computer_takes(c,a,w,task,who)',
   $a$SELECT (c.method='key' OR (c.method IN ('subscription','other') AND c.allow_scheduled AND c.owner_id=who)) IS TRUE
     AND jobs.computer_takes(c,a,w,task,who)$a$),
  -- Release waiting starts after a new pairing or a change of sign-in.
  ('jobs.computer_admit(boolean,text,text,bigint)',
   'AND NOT jobs.computer_takes(c,a,k.workspace_id,k.package_id,substr(k.by_actor,6))',
   $a$AND a.organization_id=c.organization_id
       AND NOT jobs.computer_serves(a,k.workspace_id,k.package_id,substr(k.by_actor,6))$a$),
  ('jobs.computer_admit(boolean,text,text,bigint)',
   $a$(x.method='key' OR preview IS TRUE)$a$,
   $b$(x.method='key' OR (preview IS TRUE AND x.method IN ('subscription','other') AND x.program<>'gemini'))$b$),
  -- Never hand a run admitted for a team key to a new personal sign-in.
  ('app.computer_beat(text,text,jsonb,bigint)',
   'IF o.run_id=mine THEN',
   $a$IF o.run_id IS NOT NULL AND o.ended IS NULL AND (NOT o.taken OR beat->'signIn'->>'state'='in')
      AND c.method IS DISTINCT FROM (beat->'signIn'->>'method') THEN
    UPDATE jobs.computer_order SET ended=jsonb_build_object('outcome','failed','failure','device_lost')
     WHERE run_id=o.run_id AND organization_id=c.organization_id AND computer_id=c.id AND closed_at IS NULL;
    RETURN jsonb_build_object('renewed',renewed,'stop',mine IS NOT NULL,'run',NULL);
   END IF;
   IF o.run_id=mine THEN$a$)
 ) v(name,marker,replacement) LOOP
  source:=pg_get_functiondef(edit.name::regprocedure);
  IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
   RAISE EXCEPTION 'Unexpected definition of %',edit.name;
  END IF;
  EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
