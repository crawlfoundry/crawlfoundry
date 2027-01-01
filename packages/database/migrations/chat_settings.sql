-- Existing installations start with chat off. Never infer the original
-- customer of a legacy empty conversation from today's assignment.
ALTER TABLE app.organization ADD COLUMN chat_settings jsonb;
ALTER TABLE app.installation ADD COLUMN local_chat jsonb,
 ADD COLUMN local_chat_version integer NOT NULL DEFAULT 0;
ALTER TABLE app.chat ADD COLUMN customer_id uuid;
UPDATE app.chat c SET customer_id=split_part(t.access_stamp,':',1)::uuid
 FROM app.chat_turn t WHERE t.chat_id=c.id AND t.number=1 AND c.customer_id IS NULL;

CREATE FUNCTION app.local_chat() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.channel() IS DISTINCT FROM 'app' OR app.mail_operator() IS NULL
    OR app.service_mode() IS DISTINCT FROM 'selfhost' THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('version',local_chat_version,'endpoint',local_chat->'endpoint',
     'contextTokens',local_chat->'contextTokens') FROM app.installation);
END $$;

CREATE FUNCTION app.set_local_chat(expected integer,setting jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE address text:=setting#>>'{endpoint,host}'; who text;
BEGIN
 PERFORM app.local_chat();
 who:=app.operator_change();
 IF app.service_mode() IS DISTINCT FROM 'selfhost' OR who IS NULL THEN RAISE insufficient_privilege; END IF;
 IF setting IS NOT NULL AND (
   setting-ARRAY['endpoint','contextTokens']='{}'::jsonb
   AND (setting->'endpoint')-ARRAY['host','port','model']='{}'::jsonb
   AND (setting->>'contextTokens')::integer>=108191
   AND setting#>>'{endpoint,model}' ~ '^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$'
   AND (setting#>>'{endpoint,port}')::integer BETWEEN 1024 AND 65535
   AND address=host(address::inet) AND (address='127.0.0.1' OR address::inet <<= inet '10.0.0.0/8'
     OR address::inet <<= inet '172.16.0.0/12' OR address::inet <<= inet '192.168.0.0/16')
 ) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 UPDATE app.installation SET local_chat=setting,local_chat_version=local_chat_version+1
 WHERE operator_id=who AND service_mode='selfhost' AND local_chat_version=expected;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN app.local_chat();
END $$;

-- Only the operator sees the address. A changed endpoint requires fresh selection.
CREATE FUNCTION app.chat_model_allowed(team uuid,name text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN name='local' THEN EXISTS(SELECT FROM app.installation
     WHERE service_mode='selfhost' AND local_chat IS NOT NULL)
   WHEN (app.service_mode() IN ('selfhost','cloud') AND app.agent_source() IN ('cloud','own_key')) IS NOT TRUE THEN false
   WHEN EXISTS(SELECT FROM app.agent_model_catalog) THEN
     app.agent_model_open(team,name) AND app.agent_sale_price(name) IS NOT NULL
     AND EXISTS(SELECT FROM app.agent_model_catalog c, LATERAL jsonb_array_elements(c.value->'models') m
        WHERE m->>'model'=name AND m#>>'{storage,kind}'='none')
   ELSE name IN ('anthropic/claude-opus-5.5','anthropic/claude-sonnet-5.6',
                  'anthropic/claude-haiku-5.5','anthropic/claude-sonnet-5.5')
     AND NOT EXISTS(SELECT FROM app.agent_model_rules WHERE name=ANY(blocked))
     AND NOT EXISTS(SELECT FROM app.agent_model_selection WHERE organization_id=team AND name<>ALL(models))
   END
$$;

CREATE FUNCTION app.chat_provider_ready() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.provider_setting p WHERE p.kind='openrouter' AND app.agent_provider_ready(p))
$$;

CREATE FUNCTION app.chat_settings(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (app.personal_actor() IS NOT NULL AND app.org_info(team)->>'role' IN ('owner','admin')
     AND app.organization_closure(team) IS NULL) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('settings',o.chat_settings-ARRAY['version','localVersion'],
   'desk',app.agent_model_desk(team),'local',app.chat_model_allowed(team,'local'),
   'direct',coalesce(app.agent_source() IN ('cloud','own_key') AND app.service_mode() IN ('selfhost','cloud'),false),
   'remoteReady',app.chat_provider_ready() AND (app.service_mode()='cloud' OR EXISTS(
     SELECT FROM app.sites(NULL) s WHERE s.org=team AND s.writable
       AND jobs.agent_profile(s.site)->>'operator'=s.actor)),
   'localCurrent',EXISTS(SELECT FROM app.installation i WHERE i.local_chat_version=(o.chat_settings->>'localVersion')::integer),
   'eurPerUsd',(SELECT settings->>'eurPerUsd' FROM app.provider_setting WHERE kind='openrouter'),
   'blocked',app.agent_model_rules()->'blocked',
   'chosen',(SELECT models FROM app.agent_model_selection WHERE organization_id=team))
   FROM app.organization o WHERE o.id=team);
END $$;

CREATE FUNCTION app.set_chat_settings(team uuid,stamp text,expected integer,settings jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE member app.membership; days integer:=(settings->>'retentionDays')::integer;
 cap integer:=(settings->>'conversationCents')::integer;
 monthly integer:=(settings->>'organizationMonthlyCents')::integer;
 at_ms bigint; endpoint_version integer;
BEGIN
 PERFORM app.chat_settings(team);
 member:=app.lock_org(team,stamp,expected);
 IF member.user_id IS NULL THEN RETURN false; END IF;
 IF member.role NOT IN ('owner','admin') OR app.organization_closure(team) IS NOT NULL
   OR member.user_id IS DISTINCT FROM app.personal_actor() THEN RAISE insufficient_privilege; END IF;
 SELECT local_chat_version INTO endpoint_version FROM app.installation FOR SHARE;
 IF (settings-ARRAY['enabled','fast','deep','retentionDays','conversationCents','organizationMonthlyCents']='{}'::jsonb
   AND jsonb_typeof(settings->'enabled')='boolean' AND days IN (30,90,365)
   AND cap BETWEEN 1 AND 100 AND monthly BETWEEN 1 AND 2000
   AND settings->>'fast' ~ '^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$'
   AND settings->>'deep' ~ '^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$'
   AND (settings->'enabled'='false' OR (app.chat_model_allowed(team,settings->>'fast')
     AND app.chat_model_allowed(team,settings->>'deep')))) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 UPDATE app.organization SET revision=revision+1,
   chat_settings=settings||jsonb_build_object('version',revision+1,'localVersion',endpoint_version)
 WHERE id=team AND revision=expected;
 IF NOT FOUND THEN RETURN false; END IF;
 -- Never revive expired conversations or raise a previously confirmed ceiling.
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 UPDATE app.chat SET retention_days=days,expires_at=last_at+days*86400000::bigint,
   limit_cents=least(limit_cents,cap,monthly)
 WHERE organization_id=team AND expires_at>at_ms AND (retention_days<>days OR limit_cents>least(cap,monthly));
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION app.chat_access(target uuid,writing boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.chat c JOIN app.workspace w ON w.id=c.workspace_id
   LEFT JOIN app.chat_turn t ON t.chat_id=c.id AND t.number=1
   WHERE c.id=target AND (t.id IS NULL OR split_part(t.access_stamp,':',1)=w.customer_id::text)
     AND c.customer_id=w.customer_id AND c.organization_id=w.organization_id
     AND c.expires_at>extract(epoch FROM statement_timestamp())*1000
     AND app.chat_owner(c.workspace_id,c.organization_id,c.user_id,writing))
$$;

CREATE FUNCTION app.chat_model(team uuid,tier text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT o.chat_settings->>tier FROM app.organization o CROSS JOIN app.installation i
 WHERE o.id=team AND tier IN ('fast','deep') AND o.chat_settings->'enabled'='true'
   AND app.chat_model_allowed(team,o.chat_settings->>tier)
   AND (o.chat_settings->>tier<>'local' OR (o.chat_settings->>'localVersion')::integer=i.local_chat_version)
$$;

-- Members need the selected models, never the address or organization limits.
CREATE FUNCTION app.chat_availability(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_object_agg(tier,CASE WHEN model='local' OR (app.chat_provider_ready() AND
   CASE WHEN app.service_mode()='cloud' THEN app.preferences(w)->>'canBuy'='true'
     ELSE jobs.agent_profile(w)->>'operator'=s.actor END) THEN model END)
 FROM app.sites(w) s CROSS JOIN unnest(ARRAY['fast','deep']) tier
 CROSS JOIN LATERAL (SELECT app.chat_model(s.org,tier) AS model) selected
 WHERE s.site=w AND s.writable AND app.chat_owner(w,s.org,s.actor,false)
$$;

CREATE OR REPLACE FUNCTION app.create_chat(w uuid,details jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 cfg jsonb; days integer; result uuid; team uuid;
BEGIN
 SELECT o.id,o.chat_settings INTO team,cfg FROM app.sites(w) s JOIN app.organization o ON o.id=s.org
 WHERE s.site=w AND app.chat_owner(w,s.org,s.actor,true) FOR SHARE OF o;
 IF NOT FOUND OR app.chat_model(team,details->>'tier') IS NULL THEN RAISE insufficient_privilege; END IF;
 days:=(cfg->>'retentionDays')::integer;
 INSERT INTO app.chat(organization_id,workspace_id,customer_id,user_id,title,area,tier,limit_cents,
   retention_days,last_at,expires_at)
 SELECT s.org,w,s.customer,s.actor,details->>'title',details->>'area',details->>'tier',
   least((details->>'limitCents')::integer,(cfg->>'conversationCents')::integer,
      (cfg->>'organizationMonthlyCents')::integer),days,at_ms,at_ms+days*86400000::bigint
 FROM app.sites(w) s WHERE s.site=w AND s.org=team AND app.chat_owner(w,s.org,s.actor,true)
 RETURNING id INTO result;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN result;
END $$;

REVOKE ALL ON FUNCTION app.chat_provider_ready(),app.chat_availability(uuid),
 app.chat_model_allowed(uuid,text),app.chat_model(uuid,text),
 app.local_chat(),app.set_local_chat(integer,jsonb),app.chat_settings(uuid),
 app.set_chat_settings(uuid,text,integer,jsonb) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.chat_availability(uuid),app.local_chat(),app.set_local_chat(integer,jsonb),
 app.chat_settings(uuid),app.set_chat_settings(uuid,text,integer,jsonb) TO cf_app;

-- Keep the session, membership and generation gates in the original functions.
DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('app.forget_person(text,text)',$a$DELETE FROM app.chat WHERE user_id=person;$a$,
    $b$DELETE FROM app.chat WHERE user_id=person;
 DELETE FROM data.domain_visit WHERE user_id=person;$b$),
   ('app.erase_finish(app.closure)',$a$UPDATE app.organization SET name='Gelöschte Organisation'$a$,
    $b$UPDATE app.organization SET chat_settings=NULL,name='Gelöschte Organisation'$b$),
   ('app.chat_stamp(uuid,text,text)',$a$access_key,sid,w.setup_hidden$a$,
    $b$access_key,sid,o.chat_settings->'version',w.setup_hidden$b$),
   ('app.accept_chat(uuid,jsonb)',$a$SELECT * INTO c FROM app.chat a$a$,
    $b$PERFORM FROM app.organization o JOIN app.chat a ON a.organization_id=o.id
 WHERE a.id=target AND app.chat_access(a.id,true) FOR SHARE OF o;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO c FROM app.chat a$b$),
   -- No paid admission without the chat funding ledger.
   ('app.accept_chat(uuid,jsonb)',$a$UPDATE app.chat a SET last_at=at_ms$a$,
    $b$IF app.chat_model(c.organization_id,c.tier) IS DISTINCT FROM details->>'model'
    OR details->>'model' IS NULL OR details->>'priceReceipt' IS NOT NULL
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.chat a SET last_at=at_ms$b$),
   ('app.chat_live(app.chat,app.chat_turn)',$a$AND app.person_closure(c.user_id) IS NULL$a$,
    $b$AND c.customer_id::text=split_part(t.access_stamp,':',1)
   AND t.model=app.chat_model(c.organization_id,c.tier) AND t.price_receipt IS NULL
   AND app.person_closure(c.user_id) IS NULL$b$),
   ('jobs.claim_chat(uuid,uuid,uuid,integer,text)',$a$'limitCents',c.limit_cents,$a$,
    $b$'limitCents',c.limit_cents,
   'organizationMonthlyCents',(SELECT chat_settings->'organizationMonthlyCents' FROM app.organization WHERE id=team),
   'local',CASE WHEN t.model='local' THEN (SELECT local_chat->'endpoint' FROM app.installation WHERE service_mode='selfhost') END,$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.name;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;
