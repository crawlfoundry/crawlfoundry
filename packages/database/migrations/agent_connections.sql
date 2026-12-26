-- Opening, changing and ending connections. Only an owner in the browser gets
-- here, so no program can grant or widen a right, not even its own.
CREATE FUNCTION app.connection_owner(team uuid,writing boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text;
BEGIN
 SELECT i.actor INTO who FROM app.identity() i WHERE i.granted_site IS NULL AND app.channel()='app';
 IF session_user<>'cf_app' OR who IS NULL OR team IS NULL THEN RAISE insufficient_privilege; END IF;
 IF writing THEN
   PERFORM FROM auth.session s WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."userId"=who
     AND s."expiresAt">clock_timestamp() FOR SHARE;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   PERFORM FROM app.membership m WHERE m.user_id=who AND m.organization_id=team AND m.active AND m.role='owner' FOR SHARE;
 ELSE
   PERFORM FROM app.membership m WHERE m.user_id=who AND m.organization_id=team AND m.active AND m.role='owner';
 END IF;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN who;
END $$;
-- Locks the named websites in one order. NULL when one of them is unknown,
-- belongs to another customer or is closed to this person.
CREATE FUNCTION app.connection_sites(who text,team uuid,client uuid,list jsonb) RETURNS uuid[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE chosen uuid[];
BEGIN
 SELECT array_agg(DISTINCT v::uuid) INTO chosen FROM jsonb_array_elements_text(list) v;
 IF coalesce(cardinality(chosen),0) NOT BETWEEN 1 AND 100 OR cardinality(chosen)<>jsonb_array_length(list)
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.workspace w WHERE w.id=ANY(chosen) AND w.organization_id=team AND w.customer_id=client ORDER BY w.id FOR UPDATE;
 IF (SELECT count(*) FROM app.workspace w CROSS JOIN LATERAL app.authority(who,w.id) a
     WHERE w.id=ANY(chosen) AND a.org=team AND a.customer=client AND a.writable)<>cardinality(chosen) THEN RETURN NULL; END IF;
 RETURN chosen;
END $$;
CREATE FUNCTION app.write_grant_rights(key_id uuid,rights jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 -- Every other right shows what it changes, so it includes reading.
 IF jsonb_typeof(rights) IS DISTINCT FROM 'object' OR rights='{}' OR EXISTS(SELECT FROM jsonb_each(rights) r WHERE NOT r.value ? 'read')
 THEN RAISE insufficient_privilege; END IF;
 DELETE FROM app.grant_right WHERE grant_id=key_id;
 INSERT INTO app.grant_right(grant_id,area,need)
   SELECT key_id,r.key,v FROM jsonb_each(rights) r CROSS JOIN LATERAL jsonb_array_elements_text(r.value) v;
END $$;
CREATE FUNCTION app.connection_view(g app.access_grant) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',g.id,'kind',g.kind,'label',g.label,'preset',g.preset,'organizationId',g.organization_id,
   'customerId',g.customer_id,'createdAt',g.created_at,'createdBy',(SELECT u.name FROM auth."user" u WHERE u.id=g.user_id),
   'expiresAt',CASE WHEN isfinite(g.expires_at) THEN floor(extract(epoch FROM g.expires_at)*1000)::bigint END,
   'lastUsed',(SELECT u.used_at FROM app.access_grant_use u WHERE u.grant_id=g.id),
   'sites',coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.site,'domain',a.domain) ORDER BY a.domain,a.site)
     FROM app.grant_site t CROSS JOIN LATERAL app.authority(g.user_id,t.workspace_id) a
     WHERE t.grant_id=g.id AND a.org=g.organization_id AND a.customer=g.customer_id),'[]'::jsonb),
   'rights',coalesce((SELECT jsonb_object_agg(r.area,r.needs) FROM (SELECT x.area,
     jsonb_agg(x.need ORDER BY array_position(ARRAY['read','write','delete','run','buy'],x.need)) AS needs
     FROM app.grant_right x WHERE x.grant_id=g.id GROUP BY x.area) r),'{}'::jsonb)) $$;
CREATE FUNCTION app.live_grant(g app.access_grant) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.customer_id IS NOT NULL AND NOT g.revoked AND g.epoch::text=app.config('epoch') AND g.expires_at>clock_timestamp() $$;

-- Shared by keys and by signing in from a program (oauth_connect_request).
CREATE FUNCTION app.write_connection(who text,team uuid,ask jsonb,channel text,handle uuid,endpoint text,secret text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE customer uuid:=(ask->>'customerId')::uuid; days integer:=(ask->>'lifetimeDays')::integer; chosen uuid[]; g app.access_grant;
BEGIN
 IF (channel IN ('mcp','api') AND length(endpoint)<=512) IS NOT TRUE OR days NOT IN (30,90,365)
   OR endpoint !~ (CASE channel WHEN 'mcp' THEN '^https?://[^/@?#[:space:]]+/mcp(/[0-9a-f-]{36})?$' ELSE '^https?://[^/@?#[:space:]]+/api/v1$' END)
   -- An address of one customer only takes a connection of this customer.
   OR (endpoint ~ '/mcp/' AND right(endpoint,36)<>customer::text)
 THEN RAISE insufficient_privilege; END IF;
 chosen:=app.connection_sites(who,team,customer,ask->'sites');
 IF chosen IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
 IF EXISTS(SELECT FROM app.access_grant x WHERE x.user_id=who AND x.request_id=(ask->>'requestId')::uuid AND x.customer_id IS NOT NULL)
 THEN RETURN '{"error":"conflict"}'; END IF;
 IF (SELECT count(*) FROM app.access_grant x WHERE x.organization_id=team AND x.customer_id=customer AND x.user_id=who
   AND app.live_grant(x))>=20 THEN RETURN '{"error":"limit_reached"}'; END IF;
 INSERT INTO app.access_grant(id,user_id,organization_id,customer_id,kind,client,resource,scope,token_hash,epoch,expires_at,request_id,preset,label,created_at)
 VALUES(handle,who,team,customer,channel,handle::text,endpoint,channel,secret,app.config('epoch')::uuid,
   CASE WHEN days IS NULL THEN 'infinity' ELSE clock_timestamp()+days*interval '1 day' END,(ask->>'requestId')::uuid,
   ask->>'preset',ask->>'label',floor(extract(epoch FROM clock_timestamp())*1000)) RETURNING * INTO g;
 INSERT INTO app.grant_site(grant_id,organization_id,customer_id,workspace_id) SELECT handle,team,customer,unnest(chosen);
 PERFORM app.write_grant_rights(handle,ask->'rights');
 PERFORM app.connection_changed(g,'grant_created',who,chosen);
 RETURN app.connection_view(g);
END $$;
CREATE FUNCTION app.connection_changed(g app.access_grant,what text,who text,touched uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO app.system_event(at,event,actor,target) VALUES(floor(extract(epoch FROM clock_timestamp())*1000),what,who,g.id);
 UPDATE app.workspace SET revision=revision+1 WHERE id=ANY(touched);
 PERFORM pg_notify('cf_changes','');
END $$;

CREATE FUNCTION app.create_connection(team uuid,ask jsonb,endpoint text,fingerprint text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.connection_owner(team,true);
BEGIN
 IF (fingerprint ~ '^[a-f0-9]{64}$') IS NOT TRUE OR ask->>'requestId' IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN app.write_connection(who,team,ask,ask->>'kind',gen_random_uuid(),endpoint,fingerprint);
END $$;
CREATE FUNCTION app.connections(team uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.connection_owner(team,false);
 RETURN coalesce((SELECT jsonb_agg(app.connection_view(g) ORDER BY g.created_at DESC,g.id) FROM
   (SELECT x.* FROM app.access_grant x WHERE x.organization_id=team AND app.live_grant(x) ORDER BY x.created_at DESC,x.id LIMIT 1000) g),'[]'::jsonb);
END $$;
-- ask: label, preset with rights, and sites. What is missing stays.
CREATE FUNCTION app.change_connection(team uuid,key_id uuid,ask jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.connection_owner(team,true); g app.access_grant; chosen uuid[]; before uuid[];
BEGIN
 SELECT * INTO g FROM app.access_grant x WHERE x.id=key_id AND x.organization_id=team AND app.live_grant(x);
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 before:=ARRAY(SELECT workspace_id FROM app.grant_site WHERE grant_id=key_id);
 -- Websites before the connection, in the order of every other change.
 PERFORM FROM app.workspace w WHERE w.id=ANY(before)
   OR w.id IN (SELECT v::uuid FROM jsonb_array_elements_text(coalesce(ask->'sites','[]')) v) ORDER BY w.id FOR UPDATE;
 SELECT * INTO g FROM app.access_grant x WHERE x.id=key_id AND app.live_grant(x) FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 IF ask ? 'sites' THEN
   -- The person behind the connection has to reach them, not the one who changes it.
   chosen:=app.connection_sites(g.user_id,team,g.customer_id,ask->'sites');
   IF chosen IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
   INSERT INTO app.grant_site(grant_id,organization_id,customer_id,workspace_id)
     SELECT key_id,team,g.customer_id,unnest(chosen) ON CONFLICT DO NOTHING;
   DELETE FROM app.grant_site WHERE grant_id=key_id AND NOT workspace_id=ANY(chosen);
 END IF;
 IF ask ? 'rights' THEN PERFORM app.write_grant_rights(key_id,ask->'rights'); END IF;
 UPDATE app.access_grant SET label=coalesce(ask->>'label',label),preset=coalesce(ask->>'preset',preset)
   WHERE id=key_id RETURNING * INTO g;
 PERFORM app.connection_changed(g,'grant_changed',who,before||chosen);
 RETURN app.connection_view(g);
END $$;
CREATE FUNCTION app.end_connection(team uuid,key_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.connection_owner(team,true); g app.access_grant; touched uuid[];
BEGIN
 touched:=ARRAY(SELECT t.workspace_id FROM app.grant_site t JOIN app.access_grant x ON x.id=t.grant_id
   WHERE t.grant_id=key_id AND x.organization_id=team);
 PERFORM FROM app.workspace w WHERE w.id=ANY(touched) ORDER BY w.id FOR UPDATE;
 UPDATE app.access_grant SET revoked=true WHERE id=key_id AND organization_id=team AND customer_id IS NOT NULL AND NOT revoked RETURNING * INTO g;
 IF NOT FOUND THEN
   RETURN EXISTS(SELECT FROM app.access_grant WHERE id=key_id AND organization_id=team AND customer_id IS NOT NULL);
 END IF;
 PERFORM app.connection_changed(g,'grant_revoked',who,touched);
 RETURN true;
END $$;

-- Customers and websites that this owner can connect a program to.
CREATE FUNCTION app.connection_targets() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH open AS (SELECT a.org,a.organization,a.customer,c.name,a.site,a.domain,w.display_name
   FROM app.identity() i CROSS JOIN LATERAL app.authority(i.actor,NULL) a
   JOIN app.membership m ON m.user_id=i.actor AND m.organization_id=a.org AND m.active AND m.role='owner'
   JOIN app.customer c ON c.id=a.customer AND c.organization_id=a.org JOIN app.workspace w ON w.id=a.site
   WHERE session_user='cf_app' AND i.granted_site IS NULL AND app.channel()='app' AND a.writable),
 clients AS (SELECT org,organization,customer,name,jsonb_agg(jsonb_build_object('id',site,'domain',domain,'displayName',display_name)
   ORDER BY domain,site) AS sites FROM open GROUP BY org,organization,customer,name)
 SELECT coalesce(jsonb_agg(t.value ORDER BY t.organization,t.org),'[]'::jsonb) FROM (SELECT org,organization,
   jsonb_build_object('organizationId',org,'name',organization,'customers',jsonb_agg(jsonb_build_object('customerId',customer,
     'name',name,'sites',sites) ORDER BY name,customer)) AS value FROM clients GROUP BY org,organization) t $$;
-- The connection of this call. NULL for a session and for a key of one website.
CREATE FUNCTION app.current_connection() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.connection_view(g) FROM app.identity() i JOIN app.access_grant g ON i.binding='grant:'||g.id::text
 WHERE session_user='cf_app' AND i.granted_site=app.grant_marker() $$;
-- The websites of the connection that is signed in, as far as it may still see them.
CREATE FUNCTION app.connection_websites() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('organization',jsonb_build_object('id',o.id,'name',o.name),
   'customer',jsonb_build_object('id',c.id,'name',c.name),
   'sites',coalesce((SELECT jsonb_agg(jsonb_build_object('id',w.id,'domain',w.domain,'name',w.display_name,
       'market',w.market,'language',w.language,
       'archived',app.closure_state(w.id) IS NOT DISTINCT FROM 'archived') ORDER BY w.domain,w.id)
     FROM app.grant_site t JOIN app.workspace w ON w.id=t.workspace_id
     WHERE t.grant_id=g.id AND app.grant_allows(w.id,'sites','read')),'[]'::jsonb))
 FROM app.identity() i JOIN app.access_grant g ON i.binding='grant:'||g.id::text
 JOIN app.organization o ON o.id=g.organization_id JOIN app.customer c ON c.id=g.customer_id
 WHERE session_user='cf_app' AND i.granted_site=app.grant_marker() $$;
-- A website that the connection does not name stays unnamed in the record too.
CREATE FUNCTION app.note_call(site uuid,field text,wanted text,capability_id text,code text,took integer,request uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO app.grant_call(grant_id,workspace_id,at,area,need,capability,outcome,milliseconds,request_id)
 SELECT g.id,(SELECT t.workspace_id FROM app.grant_site t WHERE t.grant_id=g.id AND t.workspace_id=site),
   floor(extract(epoch FROM clock_timestamp())*1000),field,wanted,capability_id,code,took,request
 FROM app.identity() i JOIN app.access_grant g ON i.binding='grant:'||g.id::text
 WHERE session_user='cf_app' AND i.granted_site=app.grant_marker() $$;
CREATE FUNCTION app.connection_activity(team uuid,key_id uuid,since bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.connection_owner(team,false);
 IF NOT EXISTS(SELECT FROM app.access_grant g WHERE g.id=key_id AND g.organization_id=team AND g.customer_id IS NOT NULL)
 THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('id',key_id,
   'changes',coalesce((SELECT jsonb_agg(jsonb_build_object('at',c.at,'siteId',c.workspace_id,'area',c.area,'right',c.need,
       'capability',c.capability,'outcome',c.outcome,'milliseconds',c.milliseconds,'requestId',c.request_id) ORDER BY c.at DESC,c.id)
     FROM (SELECT * FROM app.grant_call x WHERE x.grant_id=key_id AND x.need<>'read' AND x.at>=since ORDER BY x.at DESC,x.id LIMIT 200) c),'[]'),
   'reads',coalesce((SELECT jsonb_agg(jsonb_build_object('day',d.day,'count',d.n) ORDER BY d.day DESC)
     FROM (SELECT to_char(to_timestamp(x.at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,count(*) AS n
       FROM app.grant_call x WHERE x.grant_id=key_id AND x.need='read' AND x.at>=since GROUP BY 1) d),'[]'));
END $$;
CREATE FUNCTION app.sweep_grant_calls() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 DELETE FROM app.grant_call WHERE id IN (SELECT id FROM app.grant_call
   WHERE at<floor(extract(epoch FROM clock_timestamp())*1000)-7776000000 ORDER BY at LIMIT 20000 FOR UPDATE SKIP LOCKED);
END $$;

REVOKE ALL ON FUNCTION app.connection_owner(uuid,boolean),app.connection_sites(text,uuid,uuid,jsonb),app.write_grant_rights(uuid,jsonb),
 app.connection_view(app.access_grant),app.live_grant(app.access_grant),app.write_connection(text,uuid,jsonb,text,uuid,text,text),
 app.connection_changed(app.access_grant,text,text,uuid[]),app.create_connection(uuid,jsonb,text,text),app.connections(uuid),
 app.change_connection(uuid,uuid,jsonb),app.end_connection(uuid,uuid),app.connection_targets(),app.current_connection(),app.connection_websites(),
 app.note_call(uuid,text,text,text,text,integer,uuid),app.connection_activity(uuid,uuid,bigint),app.sweep_grant_calls() FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.create_connection(uuid,jsonb,text,text),app.connections(uuid),app.change_connection(uuid,uuid,jsonb),
 app.end_connection(uuid,uuid),app.connection_targets(),app.current_connection(),app.connection_websites(),app.note_call(uuid,text,text,text,text,integer,uuid),
 app.connection_activity(uuid,uuid,bigint) TO cf_app;
GRANT EXECUTE ON FUNCTION app.sweep_grant_calls() TO cf_worker;
