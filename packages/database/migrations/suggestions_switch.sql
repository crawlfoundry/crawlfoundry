-- The switch permits an existing source. It never selects one.
ALTER TABLE app.autocomplete_pace
 ADD COLUMN enabled boolean NOT NULL DEFAULT true,
 ADD COLUMN paused_until bigint NOT NULL DEFAULT 0;

CREATE FUNCTION app.operator_suggestions(active boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.mail_operator() IS NULL
 THEN RAISE insufficient_privilege; END IF;
 IF active IS NOT NULL THEN
   UPDATE app.autocomplete_pace SET enabled=active WHERE id;
 END IF;
 RETURN (SELECT enabled FROM app.autocomplete_pace WHERE id);
END $$;

CREATE FUNCTION app.suggestion_state() RETURNS TABLE(enabled boolean,retry_after integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.enabled,greatest(0,ceil(p.paused_until/1000.0-extract(epoch FROM statement_timestamp())))::integer
 FROM app.autocomplete_pace p WHERE p.id
$$;

-- A refusal stops all senders, including those already waiting for a slot.
CREATE FUNCTION app.pause_suggestions() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE app.autocomplete_pace SET paused_until=floor(extract(epoch FROM statement_timestamp())*1000)+60000
 WHERE id AND enabled AND paused_until<=extract(epoch FROM statement_timestamp())*1000
$$;

REVOKE ALL ON FUNCTION app.operator_suggestions(boolean),app.suggestion_state(),app.pause_suggestions()
 FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.operator_suggestions(boolean) TO cf_app;
GRANT EXECUTE ON FUNCTION app.suggestion_state(),app.pause_suggestions() TO cf_app,cf_worker;

DO $$
DECLARE
 target constant regprocedure:='app.take_autocomplete_slot(integer,integer)';
 source text:=pg_get_functiondef(target);
 marker constant text:='WHERE greatest(next_at,now_ms)-now_ms<=patience';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
 EXECUTE replace(source,marker,marker||' AND enabled AND paused_until<=now_ms');
END $$;
