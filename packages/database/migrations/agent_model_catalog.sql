-- Only the definer functions below touch these tables. The list and its rules
-- hold no customer data. A strategist may follow the automatic choice, because
-- every run now keeps the exact model and price it was ordered at.
DO $$
DECLARE relation regclass;
BEGIN
  FOREACH relation IN ARRAY ARRAY['app.agent_model_catalog','app.agent_model_probe','app.agent_model_rules',
    'app.agent_model_selection','jobs.agent_run_price']::regclass[] LOOP
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',relation);
    EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',relation);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',relation);
  END LOOP;
END $$;
CREATE TRIGGER fixed_run_price BEFORE UPDATE ON jobs.agent_run_price FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();

CREATE FUNCTION app.agent_model_rules() RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT jsonb_build_object('revision',r.revision,'blocked',to_jsonb(r.blocked),'maximumRunCents',r.maximum_run_cents,
    'allowStorage',r.allow_storage)
   FROM app.agent_model_rules r),'{"revision":0,"blocked":[],"maximumRunCents":null,"allowStorage":true}'::jsonb)
$$;
CREATE FUNCTION app.agent_model_choice(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT jsonb_build_object('revision',s.revision,'selection',CASE WHEN s.models IS NULL
     THEN '{"policy":"auto"}'::jsonb ELSE jsonb_build_object('policy','chosen','models',to_jsonb(s.models))
     ||CASE WHEN cardinality(s.stored)>0 THEN jsonb_build_object('stored',to_jsonb(s.stored)) ELSE '{}' END END)
   FROM app.agent_model_selection s WHERE s.organization_id=team),'{"revision":0,"selection":{"policy":"auto"}}'::jsonb)
$$;
-- NULL without a list. Then the built-in platform models still apply.
CREATE FUNCTION app.agent_model_desk(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('catalog',c.value,'rules',app.agent_model_rules())||app.agent_model_choice(team)
 FROM app.agent_model_catalog c
$$;
-- The last gate before a new run. Price ceiling and tiers are checked by the
-- server. A model that stores input needs the choice of this organization.
CREATE FUNCTION app.agent_model_open(team uuid,model_name text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.agent_model_catalog c, LATERAL (
       SELECT m#>>'{storage,kind}' AS kind FROM jsonb_array_elements(c.value->'models') m WHERE m->>'model'=model_name
       UNION ALL SELECT r#>>'{entry,storage,kind}' FROM jsonb_array_elements(c.value->'retired') r
         WHERE r->>'model'=model_name AND r->>'state'='superseded') x
   WHERE NOT c.value->'held' @> jsonb_build_array(jsonb_build_object('model',model_name))
     AND (x.kind='none' OR (NOT EXISTS(SELECT FROM app.agent_model_rules r WHERE NOT r.allow_storage)
       AND EXISTS(SELECT FROM app.agent_model_selection s WHERE s.organization_id=team AND model_name=ANY(s.stored)))))
  AND NOT EXISTS(SELECT FROM app.agent_model_rules r WHERE model_name=ANY(r.blocked))
  AND NOT EXISTS(SELECT FROM app.agent_model_selection s WHERE s.organization_id=team AND model_name<>ALL(s.models))
$$;

-- Organization ------------------------------------------------------------------

CREATE FUNCTION app.agent_model_view(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE card jsonb; who text;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' THEN RAISE insufficient_privilege; END IF;
 card:=app.org_info(team);
 SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL;
 IF card IS NULL OR who IS NULL OR NOT app.agents_enabled(team) THEN RAISE insufficient_privilege; END IF;
 RETURN app.agent_model_desk(team)||jsonb_build_object(
   'canManage',card->>'role' IN ('owner','admin') OR (card->>'level'='manage' AND card->>'scope'='all'),
   'used',coalesce((SELECT jsonb_agg(DISTINCT a.fixed_model) FROM app.agent a
     WHERE a.organization_id=team AND a.state<>'removed' AND a.fixed_provider='crawlfoundry' AND a.fixed_connection IS NULL
       AND (a.workspace_id IS NULL OR EXISTS(SELECT FROM app.authority(who,a.workspace_id) s WHERE s.org=team))),'[]'::jsonb));
END $$;

-- NULL models follow every offered model. Names are checked by the server.
CREATE FUNCTION app.set_agent_models(team uuid,names text[],storing text[],expected integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; old app.agent_model_selection; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 who:=app.agent_manager(team,NULL);
 IF names IS NOT NULL AND (cardinality(names) NOT BETWEEN 1 AND 20
    OR cardinality(names)<>(SELECT count(DISTINCT n) FROM unnest(names) n WHERE length(n) BETWEEN 1 AND 100))
 OR storing IS NULL OR NOT storing<@coalesce(names,'{}') OR cardinality(storing)>20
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

-- Operator of the installation ----------------------------------------------------

CREATE FUNCTION app.agent_model_operator() RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT i.operator_id FROM app.installation i JOIN app.identity() p ON p.actor=i.operator_id AND p.granted_site IS NULL
 WHERE session_user='cf_app' AND app.ready() AND app.config('credential')::jsonb->>'kind'='session'
$$;
CREATE FUNCTION app.agent_model_control() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.agent_model_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('rules',app.agent_model_rules(),'catalog',(SELECT value FROM app.agent_model_catalog),
   'probes',coalesce((SELECT jsonb_agg(value ORDER BY tested_at DESC) FROM app.agent_model_probe),'[]'::jsonb));
END $$;
CREATE FUNCTION app.set_agent_model_rules(names text[],ceiling integer,storing boolean,expected integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.agent_model_operator(); held integer; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF who IS NULL THEN RAISE insufficient_privilege; END IF;
 IF names IS NULL OR storing IS NULL OR cardinality(names)>200 OR ceiling NOT BETWEEN 1 AND 100000 THEN RETURN '{"status":"invalid"}'; END IF;
 PERFORM FROM app.installation FOR UPDATE;
 SELECT revision INTO held FROM app.agent_model_rules;
 IF coalesce(held,0) IS DISTINCT FROM expected THEN RETURN '{"status":"conflict"}'; END IF;
 INSERT INTO app.agent_model_rules AS r(blocked,maximum_run_cents,allow_storage,revision,changed_by,changed_at)
 VALUES(names,ceiling,storing,1,'user:'||who,at_ms)
 ON CONFLICT(id) DO UPDATE SET blocked=EXCLUDED.blocked,maximum_run_cents=EXCLUDED.maximum_run_cents,
   allow_storage=EXCLUDED.allow_storage,
   revision=r.revision+1,changed_by=EXCLUDED.changed_by,changed_at=EXCLUDED.changed_at;
 RETURN '{"status":"changed"}';
END $$;

-- Worker ------------------------------------------------------------------------

CREATE FUNCTION jobs.agent_model_state() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 RETURN jsonb_build_object('catalog',(SELECT value FROM app.agent_model_catalog),
   'probes',coalesce((SELECT jsonb_agg(value) FROM app.agent_model_probe),'[]'::jsonb),
   'used',coalesce((SELECT jsonb_agg(DISTINCT n) FROM (
      SELECT fixed_model AS n FROM app.agent WHERE state<>'removed' AND fixed_provider='crawlfoundry' AND fixed_connection IS NULL
      UNION SELECT unnest(models) FROM app.agent_model_selection) x),'[]'::jsonb));
END $$;
-- False when another worker stored a newer list meanwhile.
CREATE FUNCTION jobs.save_agent_models(list jsonb,expected bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE held bigint;
BEGIN
 PERFORM data.worker_only();
 PERFORM pg_advisory_xact_lock(hashtextextended('app.agent_model_catalog',0));
 SELECT fetched_at INTO held FROM app.agent_model_catalog;
 IF held IS DISTINCT FROM expected OR (list->>'fetchedAt')::bigint<=coalesce(held,0) THEN RETURN false; END IF;
 INSERT INTO app.agent_model_catalog(fetched_at,value) VALUES((list->>'fetchedAt')::bigint,list)
 ON CONFLICT(id) DO UPDATE SET fetched_at=EXCLUDED.fetched_at,value=EXCLUDED.value;
 RETURN true;
END $$;
CREATE FUNCTION jobs.save_agent_model_probe(probe jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 INSERT INTO app.agent_model_probe(release,tested_at,value) VALUES(probe->>'release',(probe->>'testedAt')::bigint,probe)
 ON CONFLICT(release) DO NOTHING;
 RETURN FOUND;
END $$;
-- What a new run of this website may use. A person's approval fixes the price.
CREATE FUNCTION jobs.agent_models(w uuid,wake uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 RETURN (SELECT app.agent_model_desk(s.organization_id)||jsonb_build_object('approved',
     (SELECT d.terms->'price' FROM billing.agent_direct d JOIN jobs.task_wake k ON k.id=d.wake_id
       WHERE d.wake_id=wake AND k.workspace_id=w))
   FROM app.workspace s WHERE s.id=w AND app.agents_enabled(s.organization_id));
END $$;
-- Written in the transaction that admits the run. A direct approval binds it.
CREATE FUNCTION jobs.keep_run_price(run uuid,kept jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run; approved jsonb;
BEGIN
 PERFORM data.worker_only();
 SELECT * INTO r FROM jobs.agent_run WHERE id=run AND state='queued' FOR UPDATE;
 IF NOT FOUND OR kept IS NULL OR r.provider<>'crawlfoundry' OR r.model IS DISTINCT FROM kept#>>'{price,model}'
    OR NOT app.agent_model_open(r.organization_id,r.model) THEN RETURN false; END IF;
 SELECT d.terms->'price' INTO approved FROM billing.agent_direct d WHERE d.wake_id=r.wake_id;
 IF FOUND AND approved IS DISTINCT FROM kept THEN RETURN false; END IF;
 INSERT INTO jobs.agent_run_price(run_id,proof) VALUES(run,kept) ON CONFLICT DO NOTHING;
 RETURN EXISTS(SELECT FROM jobs.agent_run_price p WHERE p.run_id=run AND p.proof=kept);
END $$;

-- An approval with a price names a model of the list. New orders need it to be
-- open. An admitted run keeps its price and finishes even when the model leaves
-- the list.
DO $$
DECLARE fn regprocedure; marker text; replacement text; source text;
BEGIN
 FOR fn,marker,replacement IN VALUES
 ('jobs.agent_terms(uuid,uuid,jsonb)'::regprocedure,
   $a$AND profile->'models' ? (terms->>'model')$a$,
   $b$AND CASE WHEN terms ? 'price' THEN terms#>>'{price,price,model}'=terms->>'model'
        ELSE profile->'models' ? (terms->>'model') END$b$),
 ('jobs.agent_direct_allowed(jobs.task_wake,text,text,integer,integer,integer,boolean)'::regprocedure,
   $a$AND jobs.agent_terms(k.workspace_id,k.package_id,d.terms)$a$,
   $b$AND (NOT d.terms ? 'price' OR NOT starting OR app.agent_model_open(k.organization_id,model_name)
      OR EXISTS(SELECT FROM jobs.agent_run_price p WHERE p.run_id=k.run_id))
    AND jobs.agent_terms(k.workspace_id,k.package_id,d.terms)$b$),
 ('data.direct_agent_start(uuid,uuid,integer,uuid,jsonb)'::regprocedure,
   $a$AND jobs.agent_terms(w,task,terms)) IS NOT TRUE$a$,
   $b$AND (NOT terms ? 'price' OR app.agent_model_open((profile->>'org')::uuid,terms->>'model'))
   AND jobs.agent_terms(w,task,terms)) IS NOT TRUE$b$),
 ('data.run_agenda(uuid,integer)'::regprocedure,
   $a$'createdAt',r.created_at)$a$,
   $b$'createdAt',r.created_at)
     ||coalesce((SELECT jsonb_build_object('price',p.proof) FROM jobs.agent_run_price p WHERE p.run_id=r.id),'{}'::jsonb)$b$),
 -- A planned start fixes model and price exactly like a click.
 ('jobs.begin_start(uuid,uuid,bigint,uuid,text,jsonb,integer,bigint)'::regprocedure,
   $a$AND profile->'models' ? model_name) IS NOT TRUE$a$,
   $b$AND CASE WHEN rates ? 'price' THEN rates#>>'{price,price,model}'=model_name AND app.agent_model_open(a.organization_id,model_name)
         ELSE profile->'models' ? model_name END) IS NOT TRUE$b$),
 ('jobs.begin_start(uuid,uuid,bigint,uuid,text,jsonb,integer,bigint)'::regprocedure,
   $a$'eurPerUsd',profile->'eurPerUsd','version',profile->'version');$a$,
   $b$'eurPerUsd',profile->'eurPerUsd','version',profile->'version')
       ||CASE WHEN rates ? 'price' THEN jsonb_build_object('price',rates->'price') ELSE '{}'::jsonb END;$b$)
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected model guard in %',fn; END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION app.agent_model_rules(),app.agent_model_choice(uuid),app.agent_model_desk(uuid),
 app.agent_model_open(uuid,text),app.agent_model_operator() FROM PUBLIC,cf_app,cf_worker;
REVOKE ALL ON FUNCTION app.agent_model_view(uuid),app.set_agent_models(uuid,text[],text[],integer),app.agent_model_control(),
 app.set_agent_model_rules(text[],integer,boolean,integer),jobs.agent_model_state(),jobs.save_agent_models(jsonb,bigint),
 jobs.save_agent_model_probe(jsonb),jobs.agent_models(uuid,uuid),jobs.keep_run_price(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_model_view(uuid),app.set_agent_models(uuid,text[],text[],integer),app.agent_model_control(),
 app.set_agent_model_rules(text[],integer,boolean,integer) TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.agent_model_state(),jobs.save_agent_models(jsonb,bigint),jobs.save_agent_model_probe(jsonb),
 jobs.agent_models(uuid,uuid),jobs.keep_run_price(uuid,jsonb) TO cf_worker;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='cf_agent') THEN
   GRANT EXECUTE ON FUNCTION jobs.agent_model_state(),jobs.save_agent_models(jsonb,bigint),
     jobs.agent_models(uuid,uuid),jobs.keep_run_price(uuid,jsonb) TO cf_agent;
 END IF;
END $$;
