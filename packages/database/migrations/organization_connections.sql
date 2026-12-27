-- History includes withdrawn customers. Access always checks the live grant.
CREATE OR REPLACE FUNCTION app.connection_members(key_id uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT key_id UNION ALL SELECT g.id FROM app.access_grant g WHERE g.parent_id=key_id $$;
-- The same for a grant of one customer: every grant of its connection.
CREATE FUNCTION app.connection_family(key_id uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.connection_members(coalesce(g.parent_id,g.id)) FROM app.access_grant g WHERE g.id=key_id $$;

CREATE OR REPLACE FUNCTION app.connection_scope(key_id uuid) RETURNS SETOF app.grant_site
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT t.* FROM (SELECT x.id FROM app.access_grant x WHERE (x.id=key_id OR x.parent_id=key_id) AND app.live_grant(x) OFFSET 0) g
 JOIN app.grant_site t ON t.grant_id=g.id $$;

-- The grant behind a sign-in. Its ID finds the row without reading all connections.
CREATE FUNCTION app.bound_grant(binding text) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE WHEN left(binding,6) IN ('grant:','group:') THEN substr(binding,7)::uuid END $$;

-- A group binding can list websites but cannot pass a grant check. The caller
-- supplies a website, never the ID of the customer grant.
CREATE OR REPLACE FUNCTION app.identity() RETURNS TABLE(actor text,granted_site uuid,granted_org uuid,binding text)
LANGUAGE sql STABLE SECURITY DEFINER ROWS 1 SET search_path=pg_catalog,pg_temp AS $$
 WITH c AS (SELECT app.config('credential')::jsonb AS value), signed AS (
 SELECT g.user_id,coalesce(g.workspace_id,app.grant_marker()) AS site,g.organization_id,g.id,g.selection
 FROM app.access_grant g,c WHERE session_user='cf_app' AND app.ready()
   AND (c.value->>'digest') ~ '^[a-f0-9]{64}$'
   AND g.kind=c.value->>'kind' AND g.token_hash=c.value->>'digest'
   AND g.resource=c.value->>'resource' AND NOT g.revoked AND g.parent_id IS NULL
   AND CASE WHEN g.customer_id IS NULL THEN g.client=c.value->>'client' AND g.scope='audit:read' ELSE app.grant_owner(g) END
   AND g.epoch::text=app.config('epoch') AND g.expires_at>statement_timestamp() AND app.account_open(g.user_id) AND app.person_closure(g.user_id) IS NULL
 UNION ALL
 SELECT g.user_id,coalesce(g.workspace_id,app.grant_marker()),g.organization_id,g.id,g.selection
 FROM app.oauth_access_token t
 JOIN app.oauth_connection oc ON oc.grant_id=t.grant_id
 JOIN app.access_grant g ON g.id=t.grant_id
 CROSS JOIN c
 WHERE session_user='cf_app' AND app.ready()
   AND c.value->>'kind'='mcp'
   AND c.value->>'digest' ~ '^oauth:[0-9a-f-]{36}:[a-f0-9]{64}$'
   AND t.grant_id::text=split_part(c.value->>'digest',':',2)
   AND t.token_hash=split_part(c.value->>'digest',':',3)
   AND g.kind='mcp' AND g.client=c.value->>'client'
   AND t.resource=c.value->>'resource' AND g.resource=c.value->>'resource'
   AND g.scope IN ('audit:read','mcp')
   AND NOT t.revoked AND NOT oc.revoked AND NOT g.revoked AND g.parent_id IS NULL
   AND t.epoch::text=app.config('epoch') AND oc.epoch::text=app.config('epoch') AND g.epoch::text=app.config('epoch')
   AND t.expires_at>statement_timestamp() AND g.expires_at>statement_timestamp()
   AND app.grant_owner(g) AND app.account_open(g.user_id) AND app.person_closure(g.user_id) IS NULL
 )
 SELECT s."userId", NULL::uuid, NULL::uuid, 'user:'||s."userId"
 FROM auth.session s,c WHERE session_user='cf_app' AND app.ready() AND c.value->>'kind'='session'
   AND c.value->>'sessionId'=s.id AND c.value->>'subject'=s."userId" AND app.account_open(s."userId") AND app.person_closure(s."userId") IS NULL AND s."expiresAt">statement_timestamp()
 UNION ALL
 SELECT g.user_id,g.site,g.organization_id,CASE WHEN g.selection IS NULL THEN 'grant:' ELSE 'group:' END||g.id
 FROM signed g,c WHERE g.selection IS NULL OR c.value->>'targetSite' IS NULL
 UNION ALL
 SELECT g.user_id,g.site,g.organization_id,'grant:'||x.id
 -- Starts from the one sign-in and looks up one row. Every sign-in runs this, also of people,
 -- so it must never read the grants of all connections, whatever the planner knows about them.
 FROM signed g CROSS JOIN c CROSS JOIN LATERAL (SELECT k.id,k.customer_id,t.workspace_id FROM app.access_grant k
   JOIN app.grant_site t ON t.grant_id=k.id AND t.workspace_id=(c.value->>'targetSite')::uuid
   WHERE k.parent_id=g.id AND k.customer_id=(c.value->>'targetCustomer')::uuid AND app.live_grant(k) OFFSET 0) x
 CROSS JOIN LATERAL app.authority(g.user_id,x.workspace_id) a
 WHERE g.selection IS NOT NULL AND a.org=g.organization_id AND a.customer=x.customer_id
$$;

CREATE OR REPLACE FUNCTION app.touch_reader() RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO app.access_grant_use AS u(grant_id,used_at)
 SELECT substr(i.binding,7)::uuid,floor(extract(epoch FROM clock_timestamp())*1000)::bigint
 FROM app.identity() i WHERE session_user='cf_app' AND left(i.binding,6) IN ('grant:','group:')
 ON CONFLICT (grant_id) DO UPDATE SET used_at=EXCLUDED.used_at WHERE u.used_at<=EXCLUDED.used_at-60000
$$;

CREATE OR REPLACE FUNCTION app.grant_alive(g app.access_grant) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.grant_owner(g) AND EXISTS(SELECT FROM (SELECT g.workspace_id AS id WHERE g.customer_id IS NULL
     UNION ALL SELECT t.workspace_id FROM app.connection_scope(g.id) t) w
   CROSS JOIN LATERAL app.authority(g.user_id,w.id) a
   WHERE a.org=g.organization_id AND (g.customer_id IS NULL OR g.selection IS NOT NULL OR a.customer=g.customer_id)) $$;

-- The websites a connection reaches now, with a name only this one. A few are checked
-- one by one, many in one pass over everything the person may see.
CREATE FUNCTION app.connection_reach(g app.access_grant,wanted text) RETURNS TABLE(site uuid,domain text,customer uuid)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH held AS MATERIALIZED (SELECT t.workspace_id,t.customer_id FROM app.connection_scope(g.id) t JOIN app.workspace w ON w.id=t.workspace_id
   WHERE wanted IS NULL OR wanted IN (w.id::text,w.domain)),
 few AS MATERIALIZED (SELECT count(*)<=50 AS yes FROM held)
 SELECT a.site,a.domain,a.customer FROM held h CROSS JOIN LATERAL app.authority(g.user_id,h.workspace_id) a
 WHERE (SELECT yes FROM few) AND a.org=g.organization_id AND a.customer=h.customer_id
 UNION ALL
 SELECT a.site,a.domain,a.customer FROM app.authority(g.user_id,NULL) a JOIN held h ON h.workspace_id=a.site
 WHERE NOT (SELECT yes FROM few) AND a.org=g.organization_id AND a.customer=h.customer_id $$;

DROP FUNCTION app.connection_view(app.access_grant);
CREATE FUNCTION app.connection_view(g app.access_grant,wanted text DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',g.id,'number',g.number,'client',app.connection_client(g.id),'kind',g.kind,'label',g.label,'preset',g.preset,'organizationId',g.organization_id,
   'customerId',CASE WHEN g.selection IS NULL THEN g.customer_id END,'createdAt',g.created_at,'createdBy',(SELECT u.name FROM auth."user" u WHERE u.id=g.user_id),
   'expiresAt',CASE WHEN isfinite(g.expires_at) THEN floor(extract(epoch FROM g.expires_at)*1000)::bigint END,
   'lastUsed',(SELECT u.used_at FROM app.access_grant_use u WHERE u.grant_id=g.id),
   'sites',coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.site,'domain',a.domain)||
       CASE WHEN g.selection IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('customerId',a.customer) END ORDER BY a.domain,a.site)
     FROM app.connection_reach(g,wanted) a),'[]'::jsonb),
   'rights',coalesce((SELECT jsonb_object_agg(r.area,r.needs) FROM (SELECT x.area,
     jsonb_agg(x.need ORDER BY array_position(ARRAY['read','write','delete','run','buy'],x.need)) AS needs
     FROM app.grant_right x WHERE x.grant_id=g.id GROUP BY x.area) r),'{}'::jsonb))||
   CASE WHEN g.selection IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('selection',g.selection) END $$;

-- Policies ask with each query whether a connection reads. They need none of its websites.
CREATE OR REPLACE FUNCTION app.current_connection() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.connection_view(g,'') FROM app.identity() i JOIN app.access_grant g ON g.id=app.bound_grant(i.binding)
 WHERE session_user='cf_app' AND i.granted_site=app.grant_marker() $$;

-- Every call opens its connection here. One for several customers names the website it
-- wants, so that a call costs the same with one website and with a thousand.
CREATE FUNCTION app.open_connection(wanted text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH opened AS MATERIALIZED (SELECT g.organization_id AS org,app.connection_view(g,CASE WHEN g.selection IS NOT NULL THEN wanted END) AS value
   FROM app.identity() i JOIN app.access_grant g ON g.id=app.bound_grant(i.binding)
   WHERE session_user='cf_app' AND i.granted_site=app.grant_marker())
 SELECT jsonb_build_object('connection',c.value,'organization',o.slug,'sites',coalesce((SELECT jsonb_object_agg(w.id,w.slug)
   FROM jsonb_array_elements(c.value->'sites') s JOIN app.workspace w ON w.id=(s->>'id')::uuid),'{}'::jsonb))
 FROM opened c JOIN app.organization o ON o.id=c.org $$;

CREATE OR REPLACE FUNCTION app.note_call(site uuid,field text,wanted text,capability_id text,code text,took integer,request uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO app.grant_call(grant_id,workspace_id,at,area,need,capability,outcome,milliseconds,request_id)
 SELECT g.id,(SELECT t.workspace_id FROM app.grant_site t WHERE t.grant_id=g.id AND t.workspace_id=site),
   floor(extract(epoch FROM clock_timestamp())*1000),field,wanted,capability_id,code,took,request
 FROM app.identity() i JOIN app.access_grant g ON g.id=app.bound_grant(i.binding)
 WHERE session_user='cf_app' AND i.granted_site=app.grant_marker() $$;

CREATE OR REPLACE FUNCTION app.connection_websites() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('organization',jsonb_build_object('id',o.id,'name',o.name),
   'customer',CASE WHEN g.selection IS NULL THEN jsonb_build_object('id',c.id,'name',c.name) END,
   'sites',coalesce((SELECT jsonb_agg(jsonb_build_object('id',w.id,'domain',w.domain,'name',w.display_name,
       'market',w.market,'language',w.language,
       'archived',app.closure_state(w.id) IS NOT DISTINCT FROM 'archived')||
       CASE WHEN g.selection IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('customer',jsonb_build_object('id',k.id,'name',k.name)) END
       ORDER BY w.domain,w.id)
     FROM app.connection_reach(g,NULL) a JOIN app.workspace w ON w.id=a.site
     JOIN app.customer k ON k.id=a.customer AND k.organization_id=g.organization_id
     WHERE EXISTS(SELECT FROM app.grant_right r WHERE r.grant_id=g.id AND r.area='sites' AND r.need='read')),'[]'::jsonb))
 FROM app.identity() i JOIN app.access_grant g ON g.id=app.bound_grant(i.binding)
 JOIN app.organization o ON o.id=g.organization_id JOIN app.customer c ON c.id=g.customer_id
 WHERE session_user='cf_app' AND i.granted_site=app.grant_marker() $$;

CREATE OR REPLACE FUNCTION app.connections(team uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.connection_owner(team,false);
 RETURN coalesce((SELECT jsonb_agg(app.connection_view(g) ORDER BY g.created_at DESC,g.id) FROM
   (SELECT x.* FROM app.access_grant x WHERE x.organization_id=team AND x.parent_id IS NULL AND app.live_grant(x) ORDER BY x.created_at DESC,x.id LIMIT 1000) g),'[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION app.connection_activity(team uuid,key_id uuid,since bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.connection_owner(team,false);
 IF NOT EXISTS(SELECT FROM app.access_grant g WHERE g.id=key_id AND g.organization_id=team AND g.customer_id IS NOT NULL)
 THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('id',key_id,
   'changes',coalesce((SELECT jsonb_agg(jsonb_build_object('at',c.at,'siteId',c.workspace_id,'area',c.area,'right',c.need,
       'capability',c.capability,'outcome',c.outcome,'milliseconds',c.milliseconds,'requestId',c.request_id) ORDER BY c.at DESC,c.id)
     FROM (SELECT * FROM app.grant_call x WHERE x.grant_id IN (SELECT app.connection_members(key_id)) AND x.need<>'read' AND x.at>=since ORDER BY x.at DESC,x.id LIMIT 200) c),'[]'),
   'reads',coalesce((SELECT jsonb_agg(jsonb_build_object('day',d.day,'count',d.n) ORDER BY d.day DESC)
     FROM (SELECT to_char(to_timestamp(x.at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,count(*) AS n
       FROM app.grant_call x WHERE x.grant_id IN (SELECT app.connection_members(key_id)) AND x.need='read' AND x.at>=since GROUP BY 1) d),'[]'));
END $$;

CREATE OR REPLACE FUNCTION app.connection_sites(who text,team uuid,client uuid,list jsonb) RETURNS uuid[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE chosen uuid[];
BEGIN
 SELECT array_agg(DISTINCT v::uuid) INTO chosen FROM jsonb_array_elements_text(list) v;
 IF coalesce(cardinality(chosen),0) NOT BETWEEN 1 AND 1000 OR cardinality(chosen)<>jsonb_array_length(list)
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.workspace w WHERE w.id=ANY(chosen) AND w.organization_id=team AND (client IS NULL OR w.customer_id=client) ORDER BY w.id FOR UPDATE;
 IF (SELECT count(*) FROM app.workspace w JOIN app.authority(who,NULL) a ON a.site=w.id
     WHERE w.id=ANY(chosen) AND a.org=team AND a.customer=w.customer_id AND (client IS NULL OR a.customer=client) AND a.writable)<>cardinality(chosen) THEN RETURN NULL; END IF;
 RETURN chosen;
END $$;

-- Reserve a place for each "all" connection, even in a new customer.
CREATE OR REPLACE FUNCTION app.connection_full(team uuid,who text,clients uuid[]) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH active AS (
   SELECT g.* FROM app.access_grant g WHERE g.organization_id=team AND g.user_id=who AND app.live_grant(g)
 ), shared AS (
   SELECT count(*) AS n FROM active WHERE selection IN ('allCurrent','allIncludingFuture')
 )
 SELECT n>=20 OR EXISTS(
   SELECT FROM active g LEFT JOIN active p ON p.id=g.parent_id
   WHERE g.selection IS NULL AND (g.parent_id IS NULL OR p.selection='selected')
     AND (clients IS NULL OR g.customer_id=ANY(clients))
   GROUP BY g.customer_id HAVING count(*)+n>=20)
 FROM shared $$;

-- Children have no usable credential. An explicitly withdrawn customer stays withdrawn.
CREATE OR REPLACE FUNCTION app.attach_sites(g app.access_grant,chosen uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 WITH added AS (
   INSERT INTO app.access_grant(id,parent_id,user_id,organization_id,customer_id,kind,client,resource,scope,token_hash,epoch,expires_at,preset,label,created_at)
   SELECT gen_random_uuid(),g.id,g.user_id,g.organization_id,c.id,g.kind,g.client,g.resource,g.scope,'child:'||gen_random_uuid(),
     g.epoch,g.expires_at,g.preset,g.label,g.created_at
   FROM (SELECT DISTINCT w.customer_id AS id FROM app.workspace w
     WHERE w.organization_id=g.organization_id AND w.id=ANY(chosen)) c
   WHERE NOT EXISTS(SELECT FROM app.access_grant x WHERE x.parent_id=g.id AND x.customer_id=c.id)
   ON CONFLICT(parent_id,customer_id) DO NOTHING RETURNING id
 )
 INSERT INTO app.grant_right(grant_id,area,need)
 SELECT a.id,r.area,r.need FROM added a CROSS JOIN app.grant_right r WHERE r.grant_id=g.id;
 INSERT INTO app.grant_site(grant_id,organization_id,customer_id,workspace_id)
 SELECT x.id,g.organization_id,w.customer_id,w.id FROM app.workspace w
 JOIN app.access_grant x ON x.parent_id=g.id AND x.customer_id=w.customer_id AND NOT x.revoked
 WHERE w.organization_id=g.organization_id AND w.id=ANY(chosen) ON CONFLICT DO NOTHING;
END $$;

CREATE OR REPLACE FUNCTION app.write_connection(who text,team uuid,ask jsonb,channel text,handle uuid,endpoint text,secret text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE customer uuid:=(ask->>'customerId')::uuid; days integer:=(ask->>'lifetimeDays')::integer; chosen uuid[]; g app.access_grant;
 mode text:=ask->>'selection'; clients uuid[];
BEGIN
 IF (channel IN ('mcp','api') AND length(endpoint)<=512) IS NOT TRUE OR days NOT IN (30,90,365)
   OR endpoint !~ (CASE channel WHEN 'mcp' THEN '^https?://[^/@?#[:space:]]+/mcp(/[0-9a-f-]{36})?$' ELSE '^https?://[^/@?#[:space:]]+/api/v1$' END)
   -- An address of one customer only takes a connection of this customer.
   OR (endpoint ~ '/mcp/' AND (mode IS NOT NULL OR right(endpoint,36) IS DISTINCT FROM customer::text))
   OR (mode IS NULL)<>(customer IS NOT NULL) OR mode NOT IN ('selected','allCurrent','allIncludingFuture')
 THEN RAISE insufficient_privilege; END IF;
 IF mode IN ('allCurrent','allIncludingFuture') THEN
   IF ask ? 'sites' THEN RAISE insufficient_privilege; END IF;
   PERFORM FROM app.organization WHERE id=team FOR UPDATE;
   PERFORM FROM app.workspace w WHERE w.organization_id=team ORDER BY w.id FOR UPDATE;
   SELECT array_agg(a.site ORDER BY a.site) INTO chosen FROM app.authority(who,NULL) a WHERE a.org=team AND a.writable;
 ELSE
   chosen:=app.connection_sites(who,team,customer,ask->'sites');
 END IF;
 IF chosen IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('connections:'||team||':'||who,0));
 SELECT array_agg(DISTINCT w.customer_id) INTO clients FROM app.workspace w WHERE w.id=ANY(chosen) AND w.organization_id=team;
 customer:=clients[1];
 IF EXISTS(SELECT FROM app.access_grant x WHERE x.user_id=who AND x.request_id=(ask->>'requestId')::uuid AND x.customer_id IS NOT NULL)
 THEN RETURN '{"error":"conflict"}'; END IF;
 IF app.connection_full(team,who,CASE WHEN mode IN ('allCurrent','allIncludingFuture') THEN NULL ELSE clients END)
 THEN RETURN '{"error":"limit_reached"}'; END IF;
 INSERT INTO app.access_grant(id,selection,user_id,organization_id,customer_id,kind,client,resource,scope,token_hash,epoch,expires_at,request_id,preset,label,created_at)
 VALUES(handle,mode,who,team,customer,channel,handle::text,endpoint,channel,secret,app.config('epoch')::uuid,
   CASE WHEN days IS NULL THEN 'infinity' ELSE clock_timestamp()+days*interval '1 day' END,(ask->>'requestId')::uuid,
   ask->>'preset',ask->>'label',floor(extract(epoch FROM clock_timestamp())*1000)) RETURNING * INTO g;
 PERFORM app.write_grant_rights(handle,ask->'rights');
 IF mode IS NULL THEN
   INSERT INTO app.grant_site(grant_id,organization_id,customer_id,workspace_id) SELECT handle,team,customer,unnest(chosen);
 ELSE
   PERFORM app.attach_sites(g,chosen);
 END IF;
 PERFORM app.connection_changed(g,'grant_created',who,chosen);
 RETURN app.connection_view(g);
END $$;

CREATE OR REPLACE FUNCTION app.oauth_connect_request(request text,team uuid,ask jsonb,salt text,code text,code_until bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.connection_owner(team,true); r app.oauth_auth_request; client app.oauth_client; result jsonb;
 key_id uuid:=gen_random_uuid();
BEGIN
 IF (request ~ '^[a-f0-9]{64}$' AND code ~ '^[a-f0-9]{64}$') IS NOT TRUE OR salt IS NULL OR code_until IS NULL THEN RAISE insufficient_privilege; END IF;
 -- Websites first, like every other change of a connection.
 IF ask->>'selection' IN ('allCurrent','allIncludingFuture') THEN
   PERFORM FROM app.organization WHERE id=team FOR UPDATE;
   PERFORM FROM app.workspace w WHERE w.organization_id=team ORDER BY w.id FOR UPDATE;
 ELSIF app.connection_sites(who,team,(ask->>'customerId')::uuid,ask->'sites') IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
 SELECT * INTO r FROM app.oauth_auth_request x WHERE x.request_hash=request AND x.scope='mcp offline_access' FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 IF r.consumed_at IS NOT NULL OR r.expires_at<=clock_timestamp() THEN RETURN '{"error":"expired"}'; END IF;
 SELECT * INTO STRICT client FROM app.oauth_client c WHERE c.client_id=r.client_id;
 result:=app.write_connection(who,team,ask-'requestId','mcp',key_id,r.resource,
   'oauth:'||encode(sha256(convert_to(key_id::text||':'||salt,'UTF8')),'hex'));
 IF result ? 'error' THEN RETURN result; END IF;
 UPDATE app.oauth_auth_request SET consumed_at=clock_timestamp() WHERE request_hash=request;
 INSERT INTO app.oauth_connection(grant_id,client_id,client_name,epoch,family_id,scope)
   VALUES(key_id,r.client_id,client.client_name,app.config('epoch')::uuid,gen_random_uuid(),'mcp offline_access');
 INSERT INTO app.oauth_code(code_hash,grant_id,client_id,redirect_uri,resource,scope,code_challenge,expires_at)
   VALUES(code,key_id,r.client_id,r.redirect_uri,r.resource,'mcp offline_access',r.code_challenge,to_timestamp(code_until/1000.0));
 RETURN jsonb_build_object('connection',result,'redirect_uri',r.redirect_uri,'state',r.state);
END $$;

-- OAuth revocation, loss of role and an explicit end all close the children.
CREATE OR REPLACE FUNCTION app.end_children() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE app.access_grant SET revoked=true WHERE parent_id=NEW.id AND NOT revoked;
 RETURN NULL;
END $$;
CREATE TRIGGER end_children AFTER UPDATE OF revoked ON app.access_grant FOR EACH ROW
 WHEN (NEW.selection IS NOT NULL AND NEW.revoked AND NOT OLD.revoked) EXECUTE FUNCTION app.end_children();

CREATE OR REPLACE FUNCTION app.end_empty_grant() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE root uuid;
BEGIN
 SELECT coalesce(parent_id,id) INTO root FROM app.access_grant WHERE id=OLD.grant_id;
 UPDATE app.access_grant g SET revoked=true WHERE g.id=root AND NOT g.revoked
   AND g.selection IS DISTINCT FROM 'allIncludingFuture'
   AND NOT EXISTS(SELECT FROM app.grant_site t WHERE t.grant_id IN (SELECT app.connection_members(root)));
 RETURN NULL;
END $$;

-- Only an existing membership follows a customer move. A domain change,
-- transfer or explicit site removal leaves nothing to follow.
CREATE OR REPLACE FUNCTION app.invalidate_grants() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant;
BEGIN
 IF TG_TABLE_NAME='installation' THEN
   IF NEW.policy IS DISTINCT FROM OLD.policy OR NEW.enabled IS DISTINCT FROM OLD.enabled THEN
     UPDATE app.access_grant SET revoked=true WHERE NOT revoked;
   END IF;
 ELSIF TG_TABLE_NAME='workspace' THEN
   UPDATE app.access_grant SET revoked=true WHERE workspace_id=OLD.id AND NOT revoked;
   IF (OLD.domain,OLD.customer_id,OLD.organization_id) IS DISTINCT FROM (NEW.domain,NEW.customer_id,NEW.organization_id) THEN
     IF NEW.organization_id=OLD.organization_id AND NEW.domain=OLD.domain THEN
       FOR g IN SELECT p.* FROM app.grant_site t JOIN app.access_grant x ON x.id=t.grant_id
         JOIN app.access_grant p ON p.id=x.parent_id
         WHERE t.workspace_id=OLD.id AND t.customer_id=OLD.customer_id AND NOT x.revoked AND NOT p.revoked
           AND p.selection IN ('allCurrent','allIncludingFuture') AND p.expires_at>clock_timestamp()
         ORDER BY p.id FOR UPDATE OF p LOOP
         PERFORM app.attach_sites(g,ARRAY[NEW.id]);
       END LOOP;
     END IF;
     DELETE FROM app.grant_site WHERE workspace_id=OLD.id AND customer_id=OLD.customer_id AND organization_id=OLD.organization_id;
   END IF;
 ELSE
   UPDATE app.access_grant SET revoked=true WHERE user_id=coalesce(NEW.user_id,OLD.user_id)
     AND organization_id=coalesce(NEW.organization_id,OLD.organization_id) AND NOT revoked;
 END IF;
 RETURN NULL;
END $$;

-- A new site may first have a temporary unnamed customer. Wait for its final owner.
-- One that comes from another organization is new here as well.
CREATE OR REPLACE FUNCTION app.include_new_site() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant;
BEGIN
 IF TG_OP='UPDATE' AND NEW.organization_id=OLD.organization_id
   OR NOT EXISTS(SELECT FROM app.workspace w WHERE w.id=NEW.id AND w.organization_id=NEW.organization_id AND w.domain=NEW.domain)
 THEN RETURN NULL; END IF;
 FOR g IN SELECT x.* FROM app.access_grant x JOIN app.installation i ON i.epoch=x.epoch
   WHERE x.organization_id=NEW.organization_id AND x.selection='allIncludingFuture' AND NOT x.revoked
     AND x.expires_at>clock_timestamp() AND app.grant_owner(x)
   ORDER BY x.id FOR UPDATE OF x LOOP
   PERFORM app.attach_sites(g,ARRAY[NEW.id]);
 END LOOP;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER include_new_site AFTER INSERT OR UPDATE OF organization_id ON app.workspace
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.include_new_site();

CREATE OR REPLACE FUNCTION app.connection_add_site(host text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant; site app.workspace; named boolean; empty uuid;
BEGIN
 IF app.export_host(host) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 -- The same first lock as app.organization_command.
 PERFORM FROM billing.wallet b JOIN app.identity() i ON i.granted_site=app.grant_marker() AND b.organization_id=i.granted_org
  WHERE b.price=0 FOR UPDATE OF b;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','conflict'); END IF;
 g:=app.lock_site_manager();
 SELECT c.name IS NOT NULL INTO named FROM app.customer c WHERE c.id=g.customer_id;
 SELECT * INTO site FROM app.workspace w WHERE w.organization_id=g.organization_id AND w.domain=host;
 IF site.id IS NOT NULL THEN
  -- Asking twice changes nothing. A website of another client stays unnamed.
  IF site.customer_id<>g.customer_id OR app.closure_state(site.id) IS NOT NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 ELSE
  IF (SELECT count(*) FROM app.workspace w WHERE w.organization_id=g.organization_id AND app.closure_state(w.id) IS NULL)>=100
   THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
  site.id:=app.make_org_site(g.organization_id,host);
  IF named THEN
   SELECT customer_id INTO empty FROM app.workspace WHERE id=site.id;
   PERFORM set_config('cf.moving_site',site.id::text,true);
   UPDATE app.workspace SET customer_id=g.customer_id WHERE id=site.id;
   PERFORM set_config('cf.moving_site','',true);
   DELETE FROM app.customer WHERE id=empty;
  END IF;
  IF g.parent_id IS NOT NULL THEN
    PERFORM app.attach_sites(p,ARRAY[site.id]) FROM app.access_grant p WHERE p.id=g.parent_id
      AND p.selection='allIncludingFuture' AND app.live_grant(p);
  END IF;
  INSERT INTO app.system_event(at,event,actor,target) VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'site_created',g.user_id,site.id);
  PERFORM app.org_event(g.organization_id,'addSite',g.user_id,site.id::text,host,NULL,NULL);
 END IF;
 RETURN jsonb_build_object('id',site.id,'domain',host,'connected',EXISTS(SELECT FROM app.grant_site t
   WHERE t.grant_id IN (SELECT app.connection_family(g.id)) AND t.workspace_id=site.id));
END $$;

CREATE OR REPLACE FUNCTION app.end_connection(team uuid,key_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.connection_owner(team,true); g app.access_grant; touched uuid[];
BEGIN
 touched:=ARRAY(SELECT t.workspace_id FROM app.grant_site t JOIN app.access_grant x ON x.id=t.grant_id
   WHERE t.grant_id IN (SELECT app.connection_members(key_id)) AND x.organization_id=team);
 PERFORM FROM app.workspace w WHERE w.id=ANY(touched) ORDER BY w.id FOR UPDATE;
 UPDATE app.access_grant SET revoked=true WHERE id=key_id AND parent_id IS NULL AND organization_id=team AND customer_id IS NOT NULL AND NOT revoked RETURNING * INTO g;
 IF NOT FOUND THEN
   RETURN EXISTS(SELECT FROM app.access_grant WHERE id=key_id AND parent_id IS NULL AND organization_id=team AND customer_id IS NOT NULL);
 END IF;
 PERFORM app.connection_changed(g,'grant_revoked',who,touched);
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION app.change_connection(team uuid,key_id uuid,ask jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.connection_owner(team,true); g app.access_grant; chosen uuid[]; before uuid[];
 removed uuid[]:=ARRAY(SELECT v::uuid FROM jsonb_array_elements_text(ask->'removeSites') v);
 clients uuid[]:=ARRAY(SELECT v::uuid FROM jsonb_array_elements_text(ask->'removeCustomers') v);
 child uuid;
BEGIN
 SELECT * INTO g FROM app.access_grant x WHERE x.id=key_id AND x.organization_id=team AND x.parent_id IS NULL AND app.live_grant(x);
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 before:=ARRAY(SELECT workspace_id FROM app.connection_scope(key_id));
 -- Websites before the connection, in the order of every other change.
 PERFORM FROM app.workspace w WHERE w.organization_id=team AND (w.id=ANY(before)
   OR w.id IN (SELECT v::uuid FROM jsonb_array_elements_text(coalesce(ask->'sites','[]')) v)) ORDER BY w.id FOR UPDATE;
 SELECT * INTO g FROM app.access_grant x WHERE x.id=key_id AND app.live_grant(x) FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 before:=ARRAY(SELECT workspace_id FROM app.connection_scope(key_id));
 PERFORM FROM app.access_grant x WHERE x.parent_id=key_id ORDER BY x.id FOR UPDATE;
 IF ask ? 'sites' THEN
   IF g.selection IN ('allCurrent','allIncludingFuture') THEN RETURN '{"error":"conflict"}'; END IF;
   chosen:=app.connection_sites(g.user_id,team,CASE WHEN g.selection IS NULL THEN g.customer_id END,ask->'sites');
   IF chosen IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
   IF g.selection IS NULL THEN
     INSERT INTO app.grant_site(grant_id,organization_id,customer_id,workspace_id)
       SELECT key_id,team,g.customer_id,unnest(chosen) ON CONFLICT DO NOTHING;
   ELSE
     PERFORM pg_advisory_xact_lock(hashtextextended('connections:'||team||':'||g.user_id,0));
     IF EXISTS(SELECT FROM app.workspace w JOIN app.access_grant x ON x.parent_id=key_id AND x.customer_id=w.customer_id
       WHERE w.id=ANY(chosen) AND x.revoked) THEN RETURN '{"error":"conflict"}'; END IF;
     IF app.connection_full(team,g.user_id,ARRAY(SELECT w.customer_id FROM app.workspace w WHERE w.id=ANY(chosen)
       AND NOT EXISTS(SELECT FROM app.access_grant x WHERE x.parent_id=key_id AND x.customer_id=w.customer_id)))
     THEN RETURN '{"error":"limit_reached"}'; END IF;
     PERFORM app.attach_sites(g,chosen);
   END IF;
   DELETE FROM app.grant_site WHERE grant_id IN (SELECT app.connection_members(key_id)) AND NOT workspace_id=ANY(chosen);
 ELSIF cardinality(removed)+cardinality(clients)>0 THEN
   IF NOT removed<@before OR NOT clients<@ARRAY(SELECT x.customer_id FROM app.access_grant x
       WHERE x.parent_id=key_id AND NOT x.revoked) THEN RETURN '{"error":"not_found"}'; END IF;
   UPDATE app.access_grant SET revoked=true WHERE parent_id=key_id AND customer_id=ANY(clients);
   DELETE FROM app.grant_site WHERE grant_id IN (SELECT app.connection_members(key_id))
     AND (workspace_id=ANY(removed) OR customer_id=ANY(clients));
 END IF;
 IF ask ? 'rights' THEN
   FOR child IN SELECT app.connection_members(key_id) LOOP
     PERFORM app.write_grant_rights(child,ask->'rights');
   END LOOP;
 END IF;
 UPDATE app.access_grant SET label=coalesce(ask->>'label',label),preset=coalesce(ask->>'preset',preset)
   WHERE (id=key_id OR parent_id=key_id) AND organization_id=team;
 SELECT * INTO g FROM app.access_grant WHERE id=key_id;
 PERFORM app.connection_changed(g,CASE WHEN g.revoked THEN 'grant_revoked' ELSE 'grant_changed' END,who,before||chosen);
 RETURN app.connection_view(g);
END $$;

-- One mandate and hence one pair of billing counters. take_agent_offer locks
-- this same row for every child before budget_refusal and reservation.
CREATE OR REPLACE FUNCTION app.newest_mandate(key_id uuid) RETURNS app.grant_mandate
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT m FROM app.grant_mandate m WHERE m.grant_id=(
   SELECT coalesce(g.parent_id,g.id) FROM app.access_grant g WHERE g.id=key_id) ORDER BY m.ended_at IS NULL DESC,m.starts_at DESC,m.id LIMIT 1 $$;

CREATE OR REPLACE FUNCTION app.lock_connection(team uuid,key_id uuid) RETURNS app.access_grant
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant;
BEGIN
 PERFORM FROM app.workspace w WHERE w.id IN (SELECT t.workspace_id FROM app.grant_site t JOIN app.access_grant x ON x.id=t.grant_id
   WHERE t.grant_id IN (SELECT app.connection_members(key_id)) AND x.organization_id=team) ORDER BY w.id FOR UPDATE;
 SELECT * INTO g FROM app.access_grant x WHERE x.id=key_id AND x.organization_id=team AND x.parent_id IS NULL AND app.live_grant(x) FOR UPDATE;
 PERFORM FROM app.access_grant x WHERE x.parent_id=g.id ORDER BY x.id FOR UPDATE;
 RETURN g;
END $$;

CREATE OR REPLACE FUNCTION app.write_mandate(g app.access_grant,who text,ask jsonb,sentence text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); days integer:=(ask->>'days')::integer;
BEGIN
 IF (days BETWEEN 1 AND 365 AND (ask->>'perPurchaseCents')::integer>=1 AND (ask->>'perPurchaseCents')::integer<=(ask->>'perPeriodCents')::integer
   AND (ask->>'perPeriodCents')::integer<=(ask->>'totalCents')::integer AND ask->'confirmed'='true'::jsonb) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.grant_mandate SET ended_at=at_ms WHERE grant_id=g.id AND ended_at IS NULL;
 INSERT INTO app.grant_mandate(grant_id,organization_id,sites,groups,payer,supply,per_purchase_cents,per_period_cents,total_cents,
   starts_at,ends_at,terms,wording,confirmed_by)
 VALUES(g.id,g.organization_id,ARRAY(SELECT t.workspace_id FROM app.connection_scope(g.id) t ORDER BY t.workspace_id),
   ARRAY(SELECT v FROM jsonb_array_elements_text(ask->'groups') v ORDER BY v),ask->>'payer',app.supply_source('data'),
   (ask->>'perPurchaseCents')::integer,(ask->>'perPeriodCents')::integer,(ask->>'totalCents')::integer,
   at_ms,at_ms+days*86400000::bigint,ask,sentence,who);
END $$;

CREATE OR REPLACE FUNCTION app.mandate_changed(g app.access_grant,what text,who text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.connection_changed(g,what,who,ARRAY(SELECT t.workspace_id FROM app.connection_scope(g.id) t)) $$;

CREATE OR REPLACE FUNCTION app.mandate_site(m app.grant_mandate,w uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT w=ANY(m.sites) OR EXISTS(SELECT FROM app.access_grant p JOIN app.access_grant x ON x.parent_id=p.id
   JOIN app.grant_site t ON t.grant_id=x.id AND t.workspace_id=w
   WHERE p.id=m.grant_id AND p.selection='allIncludingFuture' AND app.live_grant(p) AND app.live_grant(x)) $$;

CREATE OR REPLACE FUNCTION jobs.budget_refusal(o jobs.agent_offer,m app.grant_mandate,at_ms bigint) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE room jsonb:=app.mandate_left(m,at_ms);
BEGIN
 RETURN CASE
  WHEN m.id IS NULL THEN 'no_budget'
  WHEN m.ended_at IS NOT NULL OR m.ends_at<=at_ms THEN 'ended'
  WHEN m.paused_at IS NOT NULL THEN 'paused'
  WHEN o.payer<>m.payer OR m.supply IS DISTINCT FROM app.supply_source('data') THEN 'payer_changed'
  WHEN NOT app.mandate_site(m,o.workspace_id) OR NOT o.area=ANY(m.groups) THEN 'not_included'
  WHEN o.fresh THEN 'fresh'
  WHEN o.plan IS NOT NULL THEN CASE WHEN coalesce((o.plan->>'perRunCents')::bigint>m.per_purchase_cents
    OR (o.plan->>'perMonthCents')::bigint>m.per_period_cents OR o.maximum_cents>(room->>'totalLeftCents')::bigint
      +CASE WHEN o.terms#>>'{order,scheduleId}' IS NULL THEN 0 ELSE jobs.agent_plans_rest(o.grant_id,(o.terms#>>'{order,scheduleId}')::uuid) END
    OR (o.plan->>'endsAt')::bigint>m.ends_at,true) THEN 'schedule' END
  WHEN o.maximum_cents>m.per_purchase_cents THEN 'per_purchase'
  WHEN o.maximum_cents>(room->>'periodLeftCents')::bigint THEN 'per_period'
  WHEN o.maximum_cents>(room->>'totalLeftCents')::bigint THEN 'total'
  WHEN (SELECT count(*) FROM jobs.agent_offer x WHERE x.grant_id IN (SELECT app.connection_members(m.grant_id)) AND x.mandate_id IS NOT NULL
    AND x.accepted_at>=at_ms/86400000*86400000)>=50 THEN 'per_day' END;
END $$;

CREATE OR REPLACE FUNCTION jobs.agent_plans_rest(key_id uuid,only_one uuid DEFAULT NULL) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(greatest(0,least(o.maximum_cents,s.cap_total_cents)-u.charged-u.held)),0)::bigint
 FROM jobs.agent_offer o JOIN jobs.agent_order l ON l.offer_id=o.id AND l.source='schedule'
 LEFT JOIN jobs.automation_schedule s ON s.id=l.order_id
 CROSS JOIN LATERAL billing.budget_use('purchase',o.id::text) u
 WHERE o.grant_id IN (SELECT app.connection_members(key_id)) AND o.mandate_id IS NOT NULL AND (only_one IS NULL OR l.order_id=only_one)
   AND ((s.state='active' AND s.deleted_at IS NULL
       AND coalesce(jobs.automation_ends_at(s.rhythm)>extract(epoch FROM statement_timestamp())*1000,true))
     OR EXISTS(SELECT FROM jobs.area_schedule c WHERE c.id=l.order_id AND c.state='active')) $$;

CREATE OR REPLACE FUNCTION jobs.agent_grids_rest(key_id uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(greatest(0,o.maximum_cents-u.charged-u.held)),0)::bigint
 FROM jobs.agent_offer o JOIN jobs.agent_order l ON l.offer_id=o.id AND l.source='schedule'
 JOIN jobs.area_schedule c ON c.id=l.order_id AND c.state='active'
 CROSS JOIN LATERAL billing.budget_use('purchase',o.id::text) u
 WHERE o.grant_id IN (SELECT app.connection_members(key_id)) AND o.mandate_id IS NOT NULL AND o.plan IS NULL $$;

CREATE OR REPLACE FUNCTION jobs.agent_plans_month(w uuid,except_one uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('perPeriodCents',m.per_period_cents,'plans',coalesce((
   SELECT jsonb_agg(jsonb_build_object('rhythm',s.rhythm,'perRunCents',s.estimated_run_cents,'perMonthCents',s.cap_per_month_cents) ORDER BY s.id)
   FROM jobs.agent_offer o JOIN jobs.agent_order l ON l.offer_id=o.id AND l.source='schedule'
   JOIN jobs.automation_schedule s ON s.id=l.order_id AND s.id IS DISTINCT FROM except_one AND s.state='active' AND s.deleted_at IS NULL
     AND coalesce(jobs.automation_ends_at(s.rhythm)>extract(epoch FROM statement_timestamp())*1000,true)
   WHERE o.grant_id IN (SELECT app.connection_members(m.grant_id)) AND o.mandate_id IS NOT NULL),'[]'::jsonb))
 FROM app.newest_mandate((jobs.agent_buyer(w)).id) m WHERE m.id IS NOT NULL AND m.ended_at IS NULL $$;

CREATE OR REPLACE FUNCTION jobs.agent_order_stop(origin text,order_key uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer; g app.access_grant; m app.grant_mandate; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT x.* INTO o FROM jobs.agent_order l JOIN jobs.agent_offer x ON x.id=l.offer_id WHERE l.source=origin AND l.order_id=order_key;
 IF NOT FOUND THEN RETURN NULL; END IF;
 g:=jobs.connection_buys(o);
 IF g.id IS NULL THEN RETURN 'connection'; END IF;
 IF o.mandate_id IS NOT NULL THEN
   m:=app.newest_mandate(g.id);
   IF m.id IS NULL OR m.ended_at IS NOT NULL OR m.ends_at<=at_ms OR NOT app.mandate_site(m,o.workspace_id) OR NOT o.area=ANY(m.groups) THEN RETURN 'connection'; END IF;
   IF m.paused_at IS NOT NULL OR m.payer<>o.payer OR m.supply IS DISTINCT FROM app.supply_source('data')
     OR (o.plan->>'perRunCents')::bigint>m.per_purchase_cents THEN RETURN 'budget'; END IF;
   -- The order already holds its money, under the budget that allowed it. What schedules may
   -- still cost was set aside when they were confirmed, and each run counts on its own.
   IF g.parent_id IS NOT NULL AND (
     (o.plan IS NULL AND o.maximum_cents>m.per_purchase_cents) OR (o.plan->>'perMonthCents')::bigint>m.per_period_cents
     OR EXISTS(SELECT FROM billing.budget_use('grant',m.id::text) u WHERE u.charged+u.held>m.total_cents)
     OR EXISTS(SELECT FROM billing.budget_use('grant',m.id||':'||app.mandate_period(m,at_ms)) u
       WHERE u.charged+u.held>m.per_period_cents))
   THEN RETURN 'budget'; END IF;
 END IF;
 -- A schedule has no order yet. Its preview named whose data the runs bring.
 IF jobs.agent_shares(g,o.workspace_id,CASE WHEN origin='schedule' THEN '[]'
     ELSE jsonb_build_array(jsonb_build_object('source',origin,'id',order_key)) END,
     CASE WHEN origin='schedule' THEN o.terms->'needs' ELSE '[]' END) IS NOT TRUE THEN RETURN 'connection'; END IF;
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION app.connection_spending(team uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.connection_owner(team,false);
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('connectionId',g.id,'waiting',q.waiting,
   'budget',CASE WHEN m.id IS NOT NULL THEN jsonb_build_object('perPeriodCents',m.per_period_cents,'usedCents',u.charged+u.held+jobs.agent_grids_rest(g.id),
     'state',CASE WHEN m.paused_at IS NOT NULL THEN 'paused' WHEN m.supply IS DISTINCT FROM app.supply_source('data') OR m.payer IS DISTINCT FROM app.current_payer() THEN 'resting' ELSE 'active' END) END))
  FROM app.access_grant g LEFT JOIN app.grant_mandate m ON m.grant_id=g.id AND m.ended_at IS NULL AND m.ends_at>at_ms
  CROSS JOIN LATERAL billing.budget_use('grant',m.id||':'||app.mandate_period(m,at_ms)) u
  CROSS JOIN LATERAL (SELECT count(*) AS waiting FROM jobs.agent_offer o WHERE o.grant_id IN (SELECT app.connection_members(g.id)) AND o.state='waiting' AND o.open_until>at_ms) q
  WHERE g.organization_id=team AND g.parent_id IS NULL AND g.customer_id IS NOT NULL AND app.live_grant(g) AND (m.id IS NOT NULL OR q.waiting>0)),'[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION app.connection_budget(team uuid,key_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); m app.grant_mandate; started bigint; p record; t record;
BEGIN
 PERFORM app.connection_owner(team,false);
 IF NOT EXISTS(SELECT FROM app.access_grant g WHERE g.id=key_id AND g.parent_id IS NULL AND g.organization_id=team AND g.customer_id IS NOT NULL) THEN RETURN NULL; END IF;
 m:=app.newest_mandate(key_id);
 started:=m.starts_at+app.mandate_period(m,least(at_ms,m.ends_at-1))*2592000000;
 SELECT * INTO p FROM billing.budget_use('grant',m.id||':'||app.mandate_period(m,least(at_ms,m.ends_at-1)));
 SELECT * INTO t FROM billing.budget_use('grant',m.id::text);
 RETURN app.purchase_payer(team)||jsonb_build_object('connectionId',key_id,
  'budget',CASE WHEN m.id IS NOT NULL THEN jsonb_build_object('id',m.id,
    'state',CASE WHEN m.ended_at IS NOT NULL OR m.ends_at<=at_ms THEN 'ended' WHEN m.paused_at IS NOT NULL THEN 'paused'
      WHEN m.supply IS DISTINCT FROM app.supply_source('data') OR m.payer IS DISTINCT FROM app.current_payer() THEN 'resting' ELSE 'active' END,
    'groups',m.groups,'payer',m.payer,'perPurchaseCents',m.per_purchase_cents,'perPeriodCents',m.per_period_cents,'totalCents',m.total_cents,
    'sites',coalesce((SELECT jsonb_agg(jsonb_build_object('id',w.id,'domain',w.domain) ORDER BY w.domain,w.id) FROM app.connection_scope(key_id) s
      JOIN app.workspace w ON w.id=s.workspace_id WHERE app.mandate_site(m,w.id)),'[]'::jsonb),
    'period',jsonb_build_object('startsAt',started,'endsAt',least(m.ends_at,started+2592000000),'chargedCents',p.charged,'reservedCents',p.held+jobs.agent_grids_rest(key_id)),
    'total',jsonb_build_object('chargedCents',t.charged,'reservedCents',t.held+jobs.agent_plans_rest(key_id)),'confirmedAt',m.starts_at,
    'confirmedBy',(SELECT u.name FROM auth."user" u WHERE u.id=m.confirmed_by),'wording',m.wording,'endsAt',m.ends_at,'pausedAt',m.paused_at) END,
  'daily',coalesce((SELECT jsonb_agg(jsonb_build_object('day',d.day,'cents',d.cents) ORDER BY d.day) FROM (
    SELECT to_char(to_timestamp(o.accepted_at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,sum(u.charged+u.held)::bigint AS cents
    FROM jobs.agent_offer o CROSS JOIN LATERAL billing.budget_use('purchase',o.id::text) u
    WHERE o.grant_id IN (SELECT app.connection_members(key_id)) AND o.mandate_id IS NOT NULL AND o.accepted_at>=(at_ms/86400000-29)*86400000 GROUP BY 1) d),'[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION jobs.connection_purchases(team uuid,key_id uuid,before_ms bigint,before_id uuid,most integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.connection_owner(team,false);
 IF (most BETWEEN 1 AND 101) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM app.access_grant g WHERE g.id=key_id AND g.organization_id=team AND g.customer_id IS NOT NULL) THEN RETURN NULL; END IF;
 RETURN coalesce((SELECT jsonb_agg(jobs.agent_purchase_view(o,at_ms)-'budget'||jsonb_build_object('at',coalesce(o.asked_at,o.accepted_at),
     'site',jsonb_build_object('id',w.id,'domain',w.domain),'person',(SELECT u.name FROM auth."user" u WHERE u.id=o.decided_by),
     'allowedBy',CASE WHEN o.state='accepted' THEN CASE WHEN o.mandate_id IS NULL THEN 'person' ELSE 'budget' END END)
     ORDER BY coalesce(o.asked_at,o.accepted_at) DESC,o.id)
   FROM (SELECT x.* FROM jobs.agent_offer x WHERE x.grant_id IN (SELECT app.connection_members(key_id)) AND x.state<>'offered' AND (before_ms IS NULL
     OR coalesce(x.asked_at,x.accepted_at)<before_ms OR (coalesce(x.asked_at,x.accepted_at)=before_ms AND x.id>before_id))
     ORDER BY coalesce(x.asked_at,x.accepted_at) DESC,x.id LIMIT most) o JOIN app.workspace w ON w.id=o.workspace_id),'[]'::jsonb);
END $$;

-- Open previews and questions count per connection, not per customer. Rights are found by the
-- grant of the caller. Stops if one of these functions looks different by now.
DO $$
DECLARE r record; source text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('jobs.save_agent_offer(uuid,jsonb)','''agent-offers:''||g.id','''agent-offers:''||coalesce(g.parent_id,g.id)'),
  ('jobs.save_agent_offer(uuid,jsonb)','x.grant_id=g.id','x.grant_id IN (SELECT app.connection_family(g.id))'),
  ('jobs.save_agent_offer(uuid,jsonb)','y.grant_id=g.id','y.grant_id IN (SELECT app.connection_family(g.id))'),
  ('jobs.ask_person(jobs.agent_offer,text,text,bigint)','x.grant_id=o.grant_id AND x.state=''waiting''',
   'x.grant_id IN (SELECT app.connection_family(o.grant_id)) AND x.state=''waiting'''),
  -- Without OFFSET the planner reads the websites of all grants once per check.
  ('app.sites(uuid)','WHERE ''grant:''||t.grant_id::text=id.binding AND t.workspace_id=a.site AND t.customer_id=a.customer',
   'WHERE t.grant_id=app.bound_grant(id.binding) AND t.workspace_id=a.site AND t.customer_id=a.customer OFFSET 0'),
  ('app.grant_reads_kind(text)','i.binding=''grant:''||r.grant_id::text','r.grant_id=app.bound_grant(i.binding)'),
  ('app.team_reader(uuid)','''grant:''||r.grant_id=i.binding','r.grant_id=app.bound_grant(i.binding)'),
  ('billing.supplier_shown(uuid)','''grant:''||r.grant_id=i.binding','r.grant_id=app.bound_grant(i.binding)')) v(target,marker,next)
 LOOP
  source:=pg_get_functiondef(r.target::regprocedure);
  IF cardinality(string_to_array(source,r.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',r.target,r.marker; END IF;
  EXECUTE replace(source,r.marker,r.next);
 END LOOP;
END $$;

-- What a shared budget has left says something about the other customers. Only owners see it.
CREATE OR REPLACE FUNCTION jobs.approval_view(o jobs.agent_offer,at_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.agent_purchase_view(o,at_ms)||jsonb_build_object('shown',o.shown,'expiresAt',o.expires_at,'requestedAt',o.asked_at,'supplierUsd',o.supplier_usd,
   'plan',o.plan,'connection',jsonb_build_object('id',coalesce(g.parent_id,g.id),'label',g.label),
   'person',(SELECT u.name FROM auth."user" u WHERE u.id=o.decided_by),
   'decides',o.state='waiting' AND o.open_until>at_ms AND coalesce(app.preferences(o.workspace_id)->>'canBuy'='true',false))||
   CASE WHEN g.parent_id IS NULL OR EXISTS(SELECT FROM app.membership m WHERE m.user_id=app.config('actor')
     AND m.organization_id=o.organization_id AND m.active AND m.role='owner') THEN '{}'::jsonb ELSE '{"budget":null}' END
 FROM app.access_grant g WHERE g.id=o.grant_id $$;

REVOKE ALL ON FUNCTION app.connection_members(uuid),app.connection_family(uuid),app.connection_scope(uuid),app.bound_grant(text),
 app.connection_reach(app.access_grant,text),app.connection_view(app.access_grant,text),app.open_connection(text),
 app.connection_full(uuid,text,uuid[]),app.attach_sites(app.access_grant,uuid[]),app.end_children(),app.include_new_site(),
 app.mandate_site(app.grant_mandate,uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.open_connection(text) TO cf_app;
