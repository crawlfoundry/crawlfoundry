-- The public catalog needs only historical exclusions. Keep old orders and receipts intact.
CREATE OR REPLACE FUNCTION jobs.agent_model_state() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.model_service();
 RETURN jsonb_build_object('catalog',(SELECT value FROM app.agent_model_catalog),
   'excluded',coalesce((SELECT jsonb_agg(release) FROM app.agent_model_probe WHERE value->'passed'='false'::jsonb),'[]'::jsonb),
   'used',coalesce((SELECT jsonb_agg(DISTINCT n) FROM (
      SELECT fixed_model AS n FROM app.agent WHERE state<>'removed' AND fixed_provider='crawlfoundry' AND fixed_connection IS NULL
      UNION SELECT value FROM app.agent_model_rules, LATERAL jsonb_each_text(by_role)
      UNION SELECT unnest(models) FROM app.agent_model_selection) x),'[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION app.agent_model_control() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.agent_model_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('rules',app.agent_model_rules(),'catalog',(SELECT value FROM app.agent_model_catalog));
END $$;

-- Keep the profile of earlier orders byte-for-byte. An empty visibility list is valid for agents.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('jobs.agent_profile(uuid)',
    $a$AND jsonb_typeof(p.settings->'models')='array' AND p.settings->'models'<>'[]'::jsonb$a$,
    $b$AND jsonb_typeof(p.settings->'models')='array'$b$),
   ('jobs.open_wakes(integer)',
    $a$'briefVersion',b.version)$a$,
    $b$'briefVersion',b.version)||coalesce((SELECT jsonb_build_object('legacyModel',d.terms->>'model')
      FROM billing.agent_direct d WHERE d.wake_id=k.id AND NOT (d.terms ? 'price')),'{}'::jsonb)$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
