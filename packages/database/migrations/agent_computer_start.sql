-- Starts on the connected computer (agent_computer.sql). Its program brings the
-- model, so a due start there needs none. A fixed model must be one that the
-- program offers. Every other own place keeps its rule: without a computer an
-- external client serves only a fixed or assigned model.
CREATE FUNCTION jobs.computer_serves(a app.agent) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.computer_fits(c,a) FROM app.agent_computer c
 WHERE c.organization_id=a.organization_id AND c.epoch=app.config('epoch')
  AND app.environment_card(a.organization_id)->>'kind'='own_computer'
$$;
REVOKE ALL ON FUNCTION jobs.computer_serves(app.agent) FROM PUBLIC;

DO $$
DECLARE fn constant regprocedure:='jobs.start_candidate(app.agent,uuid,bigint)';
 source constant text:=pg_get_functiondef(fn);
 marker constant text:=$a$(a.model_policy='fixed' OR jsonb_typeof(b.body->'assignment')='object')$a$;
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected start rule in %',fn; END IF;
 EXECUTE replace(source,marker,$b$(coalesce(jobs.computer_serves(a),false)
        OR ((jobs.computer_serves(a) IS NULL OR app.agent_device_seen(a.organization_id) IS NOT NULL)
          AND (a.model_policy='fixed' OR jsonb_typeof(b.body->'assignment')='object')))$b$);
END $$;
