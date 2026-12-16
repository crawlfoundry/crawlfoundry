-- Management is always an interactive session. A scoped API or MCP grant
-- cannot enumerate credentials, change defaults or delegate its authority.
CREATE FUNCTION app.preferences(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('workspaceId',s.id,'name',s.display_name,'market',s.market,
   'language',s.language,'pageLimit',s.page_limit,'revision',s.preferences_revision,'offline',s.offline,
   'owner',m.role='owner','operator',coalesce(i.operator_id=p.actor,false),
   'canManage',m.role IN ('owner','admin') OR m.level='manage')
 FROM app.workspace s JOIN app.identity() p ON p.granted_site IS NULL
 JOIN app.membership m ON m.user_id=p.actor AND m.organization_id=s.organization_id
 CROSS JOIN app.installation i
 WHERE s.id=w AND session_user='cf_app' AND app.permits(w,false) AND m.active
$$;

CREATE FUNCTION app.lock_management(w uuid,owner_only boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.config('actor');
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM auth.session s WHERE s.id=app.config('credential')::jsonb->>'sessionId'
   AND s."userId"=subject AND app.config('credential')::jsonb->>'kind'='session' FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=subject AND m.organization_id=app.config('org')::uuid
   AND m.active AND (m.role='owner' OR (NOT owner_only AND (m.role='admin' OR m.level='manage'))) FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid FOR UPDATE;
 IF NOT FOUND OR app.permits(w,true) IS NOT TRUE OR NOT EXISTS(
   SELECT FROM auth.session s WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."expiresAt">clock_timestamp()
 ) THEN RAISE insufficient_privilege; END IF;
END $$;

CREATE FUNCTION app.save_preferences(w uuid,expected int,label text,market_code text,language_code text,cap int) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_management(w,false);
 IF (label IS NOT NULL AND (label<>btrim(label) OR label ~ '[[:cntrl:]]' OR length(label) NOT BETWEEN 1 AND 100))
    OR market_code NOT IN ('DE','AT','CH','GB','US','CA','AU','IE') OR language_code NOT IN ('de','en') OR cap NOT BETWEEN 1 AND 25
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.workspace SET display_name=label,market=market_code,language=language_code,page_limit=cap,
     preferences_revision=preferences_revision+1,revision=revision+1
    WHERE id=w AND preferences_revision=expected;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;

CREATE FUNCTION app.list_readers(w uuid) RETURNS TABLE(id uuid,kind text,client text,resource text,expires bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id,g.kind,g.client,g.resource,floor(extract(epoch FROM g.expires_at)*1000)::bigint
 FROM app.access_grant g WHERE session_user='cf_app' AND (app.preferences(w)->>'owner')::boolean
   AND g.workspace_id=w AND g.organization_id=app.config('org')::uuid AND g.user_id=app.config('actor')
   AND g.scope='audit:read' AND g.epoch=app.config('epoch')::uuid AND NOT g.revoked AND g.expires_at>statement_timestamp()
 ORDER BY g.expires_at DESC,g.id LIMIT 100
$$;

-- The offline operator and the authenticated owner share a single issuance policy.
CREATE FUNCTION app.issue_reader(subject text,w uuid,channel text,label text,endpoint text,fingerprint text,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; key_id uuid:=gen_random_uuid(); until_at timestamptz;
BEGIN
 IF session_user='cf_app' THEN
   IF subject IS DISTINCT FROM app.config('actor') THEN RAISE insufficient_privilege; END IF;
   PERFORM app.lock_management(w,true);
 ELSIF session_user='cf_migrate' THEN
   PERFORM FROM app.workspace WHERE id=w FOR UPDATE;
 ELSE RAISE insufficient_privilege; END IF;
 SELECT a.org INTO team FROM app.authority(subject,w) a JOIN app.membership m
 ON m.user_id=subject AND m.organization_id=a.org AND m.role='owner' AND m.active
 WHERE a.site=w AND a.writable;
 IF team IS NULL OR request_key IS NULL OR channel NOT IN ('mcp','api') OR label !~ '^[A-Za-z0-9._-]{1,80}$'
    OR fingerprint !~ '^[a-f0-9]{64}$' OR length(endpoint)>512
    OR endpoint !~ '^https?://[^/@?#[:space:]]+/(mcp|api/v1)$'
    OR (channel='mcp') IS DISTINCT FROM (right(endpoint,4)='/mcp')
 THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM app.access_grant g WHERE g.workspace_id=w AND g.user_id=subject
      AND (g.request_id=request_key OR (g.kind=channel AND g.client=label AND g.expires_at>clock_timestamp() AND NOT g.revoked)))
 THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF (SELECT count(*) FROM app.access_grant g WHERE g.workspace_id=w AND g.user_id=subject
    AND g.expires_at>clock_timestamp() AND NOT g.revoked)>=20
 THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
 until_at=clock_timestamp()+interval '1 hour';
 INSERT INTO app.access_grant(id,user_id,workspace_id,organization_id,kind,client,resource,scope,token_hash,epoch,expires_at,request_id)
 VALUES(key_id,subject,w,team,channel,label,endpoint,'audit:read',fingerprint,app.config('epoch')::uuid,until_at,request_key);
 INSERT INTO app.system_event(at,event,actor,target) VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'grant_created',subject,key_id);
 UPDATE app.workspace SET revision=revision+1 WHERE id=w;
 PERFORM pg_notify('cf_changes','');
 RETURN jsonb_build_object('id',key_id,'expires',floor(extract(epoch FROM until_at)*1000));
END $$;

CREATE FUNCTION app.revoke_reader(w uuid,key_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_management(w,true);
 UPDATE app.access_grant SET revoked=true
   WHERE workspace_id=w AND organization_id=app.config('org')::uuid AND user_id=app.config('actor')
   AND id=key_id AND NOT revoked;
 IF NOT FOUND THEN RETURN EXISTS(SELECT FROM app.access_grant WHERE workspace_id=w
    AND organization_id=app.config('org')::uuid AND user_id=app.config('actor') AND id=key_id AND revoked); END IF;
 INSERT INTO app.system_event(at,event,actor,target) VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'grant_revoked',app.config('actor'),key_id);
 PERFORM app.changed(w);
 RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION app.preferences(uuid),app.save_preferences(uuid,int,text,text,text,int),
 app.list_readers(uuid),app.issue_reader(text,uuid,text,text,text,text,uuid),app.revoke_reader(uuid,uuid) TO cf_app;
