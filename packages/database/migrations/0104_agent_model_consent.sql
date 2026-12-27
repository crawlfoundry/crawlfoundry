ALTER TABLE "app"."agent_model_selection" DROP CONSTRAINT "agent_model_selection_bound";
ALTER TABLE "app"."agent_model_selection" ADD CONSTRAINT "agent_model_selection_bound" CHECK (cardinality("app"."agent_model_selection"."models") between 1 and 20 and ("app"."agent_model_selection"."models" is null or "app"."agent_model_selection"."stored"<@"app"."agent_model_selection"."models") and cardinality("app"."agent_model_selection"."stored")<=20 and "app"."agent_model_selection"."revision">0);

-- Automatic may keep the consent to single models too. It never takes one of them itself:
-- only an agent somebody fixed to exactly this model may use it.
CREATE OR REPLACE FUNCTION app.agent_model_choice(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT jsonb_build_object('revision',s.revision,'selection',CASE WHEN s.models IS NULL
     THEN '{"policy":"auto"}'::jsonb ELSE jsonb_build_object('policy','chosen','models',to_jsonb(s.models)) END
     ||CASE WHEN cardinality(s.stored)>0 THEN jsonb_build_object('stored',to_jsonb(s.stored)) ELSE '{}' END)
   FROM app.agent_model_selection s WHERE s.organization_id=team),'{"revision":0,"selection":{"policy":"auto"}}'::jsonb)
$$;

CREATE OR REPLACE FUNCTION app.set_agent_models(team uuid,names text[],storing text[],expected integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; old app.agent_model_selection; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 who:=app.agent_manager(team,NULL);
 IF names IS NOT NULL AND (cardinality(names) NOT BETWEEN 1 AND 20
    OR cardinality(names)<>(SELECT count(DISTINCT n) FROM unnest(names) n WHERE length(n) BETWEEN 1 AND 100))
 OR storing IS NULL OR cardinality(storing)>20 OR NOT storing<@coalesce(names,storing)
 OR cardinality(storing)<>(SELECT count(DISTINCT n) FROM unnest(storing) n WHERE length(n) BETWEEN 1 AND 100)
 THEN RETURN '{"status":"invalid"}'; END IF;
 SELECT * INTO old FROM app.agent_model_selection WHERE organization_id=team FOR UPDATE;
 IF coalesce(old.revision,0) IS DISTINCT FROM expected THEN RETURN '{"status":"conflict"}'; END IF;
 IF old.models IS NOT DISTINCT FROM names AND coalesce(old.stored,'{}')=storing THEN RETURN '{"status":"same"}'; END IF;
 INSERT INTO app.agent_model_selection AS s(organization_id,models,stored,revision,changed_by,changed_at)
 VALUES(team,names,storing,1,'user:'||who,at_ms)
 ON CONFLICT(organization_id) DO UPDATE SET models=EXCLUDED.models,stored=EXCLUDED.stored,revision=s.revision+1,
   changed_by=EXCLUDED.changed_by,changed_at=EXCLUDED.changed_at;
 RETURN '{"status":"changed"}';
END $$;
