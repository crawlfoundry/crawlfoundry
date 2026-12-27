-- The child grant remains the customer switch. Keep only the exceptions and
-- the part of a snapshot to put back when its customer is enabled again.
ALTER TABLE app.access_grant
 ADD COLUMN included_customers uuid[] NOT NULL DEFAULT '{}'::uuid[],
 ADD COLUMN excluded_sites uuid[] NOT NULL DEFAULT '{}'::uuid[],
 ADD COLUMN paused_sites uuid[] NOT NULL DEFAULT '{}'::uuid[];

CREATE OR REPLACE FUNCTION app.lock_grant() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE free text[]:=ARRAY['revoked','expires_at']||CASE WHEN OLD.customer_id IS NULL THEN '{}'::text[] ELSE ARRAY['label','preset'] END;
 allow_child boolean:=false;
BEGIN
 IF OLD.selection IS NOT NULL AND NEW.selection IS NOT NULL AND NOT OLD.revoked
   AND (OLD.selection,OLD.excluded_sites,OLD.included_customers) IS DISTINCT FROM
       (NEW.selection,NEW.excluded_sites,NEW.included_customers) THEN
   IF OLD.selection<>NEW.selection OR OLD.included_customers<>NEW.included_customers
     OR NOT OLD.excluded_sites<@NEW.excluded_sites THEN
     PERFORM app.connection_owner(OLD.organization_id,true);
   END IF;
   free:=free||ARRAY['selection','excluded_sites','included_customers'];
 ELSIF OLD.revoked=NEW.revoked AND NEW.paused_sites<@OLD.paused_sites THEN
   free:=array_append(free,'paused_sites');
 ELSIF OLD.parent_id IS NOT NULL AND (OLD.paused_sites<>NEW.paused_sites OR (OLD.revoked AND NOT NEW.revoked)) THEN
   PERFORM app.connection_owner(OLD.organization_id,true);
   allow_child:=EXISTS(SELECT FROM app.access_grant p WHERE p.id=OLD.parent_id AND app.live_grant(p)
     AND app.grant_owner(p) AND OLD.expires_at>clock_timestamp() AND OLD.epoch=p.epoch);
   IF allow_child THEN free:=array_append(free,'paused_sites'); END IF;
 END IF;
 IF (to_jsonb(OLD)-free)<>(to_jsonb(NEW)-free) OR (OLD.revoked AND NOT NEW.revoked AND NOT allow_child)
   OR NEW.expires_at>OLD.expires_at
 THEN RAISE EXCEPTION 'A new grant is required' USING ERRCODE='CF403'; END IF;
 RETURN NEW;
END $$;

-- Older removals have no site log. Preserve missing sites on edited grants
-- rather than silently granting them on the next restore or move.
UPDATE app.access_grant p SET excluded_sites=ARRAY(
 SELECT w.id FROM app.workspace w WHERE w.organization_id=p.organization_id
   AND NOT EXISTS(SELECT FROM app.access_grant x WHERE x.parent_id=p.id AND x.customer_id=w.customer_id
     AND (x.revoked OR EXISTS(SELECT FROM app.grant_site t WHERE t.grant_id=x.id AND t.workspace_id=w.id))))
 WHERE p.selection='allIncludingFuture' AND NOT p.revoked AND p.expires_at>clock_timestamp()
   AND cardinality(p.excluded_sites)=0
   AND EXISTS(SELECT FROM app.system_event e WHERE e.target=p.id AND e.event='grant_changed');

-- Removing the last site by hand must not end the credential.
CREATE OR REPLACE FUNCTION app.end_empty_grant() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE root uuid;
BEGIN
 SELECT coalesce(parent_id,id) INTO root FROM app.access_grant WHERE id=OLD.grant_id;
 UPDATE app.access_grant g SET revoked=true WHERE g.id=root AND NOT g.revoked
   AND g.selection IS DISTINCT FROM 'allIncludingFuture'
   AND cardinality(g.excluded_sites)=0 AND cardinality(g.included_customers)=0
   AND NOT EXISTS(SELECT FROM app.access_grant x WHERE x.parent_id=root AND x.revoked)
   AND NOT EXISTS(SELECT FROM app.grant_site t WHERE t.grant_id IN (SELECT app.connection_members(root)));
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION app.grant_alive(g app.access_grant) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.grant_owner(g) AND (EXISTS(SELECT FROM (SELECT g.workspace_id AS id WHERE g.customer_id IS NULL
     UNION ALL SELECT t.workspace_id FROM app.connection_scope(g.id) t) w
   CROSS JOIN LATERAL app.authority(g.user_id,w.id) a
   WHERE a.org=g.organization_id AND (g.customer_id IS NULL OR g.selection IS NOT NULL OR a.customer=g.customer_id))
   OR (g.selection IS NOT NULL AND app.live_grant(g) AND NOT EXISTS(SELECT FROM app.connection_scope(g.id)))) $$;

-- A confirmed budget may lose websites, never gain one.
CREATE OR REPLACE FUNCTION app.guard_mandate() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (NEW.id,NEW.grant_id,NEW.organization_id,NEW.payer,NEW.supply,NEW.starts_at,NEW.terms,NEW.wording,NEW.confirmed_by)
     IS DISTINCT FROM (OLD.id,OLD.grant_id,OLD.organization_id,OLD.payer,OLD.supply,OLD.starts_at,OLD.terms,OLD.wording,OLD.confirmed_by)
   OR (NEW.sites<@OLD.sites) IS NOT TRUE
   OR NOT NEW.groups<@OLD.groups OR NEW.per_purchase_cents>OLD.per_purchase_cents OR NEW.per_period_cents>OLD.per_period_cents
   OR NEW.total_cents>OLD.total_cents OR NEW.ends_at>OLD.ends_at OR (OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at)
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;

-- Admission and dispatch both use the sites recorded at confirmation.
CREATE OR REPLACE FUNCTION app.mandate_site(m app.grant_mandate,w uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT w=ANY(m.sites) $$;

CREATE FUNCTION app.connection_ids(items jsonb) RETURNS uuid[]
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE ids uuid[]:=ARRAY(SELECT DISTINCT v::uuid FROM jsonb_array_elements_text(items) v);
BEGIN
 IF items IS NOT NULL AND (cardinality(ids) NOT BETWEEN 1 AND 1000 OR cardinality(ids)<>jsonb_array_length(items)
   OR array_position(ids,NULL) IS NOT NULL) THEN RAISE insufficient_privilege; END IF;
 RETURN ids;
END $$;

-- Both consent paths and a replacement selection resolve the same snapshot.
CREATE FUNCTION app.connection_choice(who text,team uuid,ask jsonb) RETURNS uuid[]
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE mode text:=ask->>'selection'; clients uuid[]:=app.connection_ids(ask->'customers');
 omitted uuid[]:=app.connection_ids(ask->'excludedCustomers'); excluded uuid[]:=app.connection_ids(ask->'excludedSites');
 explicit_sites uuid[]:='{}'; chosen uuid[];
BEGIN
 IF mode IS NULL THEN
   IF ask ?| ARRAY['customers','excludedCustomers','excludedSites'] THEN RAISE insufficient_privilege; END IF;
   RETURN app.connection_sites(who,team,(ask->>'customerId')::uuid,ask->'sites');
 END IF;
 -- What is archived can still be named, otherwise a new set of rules would lose its exception.
 IF mode NOT IN ('selected','allCurrent','allIncludingFuture')
   OR (mode='selected' AND (NOT (ask ?| ARRAY['sites','customers']) OR ask ? 'excludedCustomers'))
   OR (mode<>'selected' AND ask ?| ARRAY['sites','customers']) THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.organization WHERE id=team FOR UPDATE;
 PERFORM FROM app.workspace w WHERE w.organization_id=team ORDER BY w.id FOR UPDATE;
 IF ask ? 'sites' THEN
   explicit_sites:=app.connection_sites(who,team,NULL,ask->'sites');
   IF explicit_sites IS NULL THEN RETURN NULL; END IF;
 END IF;
 IF (SELECT count(*) FROM app.customer c WHERE c.organization_id=team AND c.id=ANY(clients||omitted)
     AND NOT EXISTS(SELECT FROM app.closure d WHERE d.kind='customer' AND d.target=c.id::text AND d.state<>'archived'))
     <>cardinality(clients||omitted) THEN RETURN NULL; END IF;
 chosen:=ARRAY(SELECT a.site FROM app.authority(who,NULL) a WHERE a.org=team AND a.writable
   AND (mode<>'selected' OR a.customer=ANY(clients) OR a.site=ANY(explicit_sites)) ORDER BY a.site);
 IF (cardinality(chosen)=0 AND cardinality(clients)=0) OR NOT excluded<@ARRAY(SELECT a.site FROM app.authority(who,NULL) a
     WHERE a.org=team AND (mode<>'selected' OR a.customer=ANY(clients) OR a.site=ANY(explicit_sites))) THEN RETURN NULL; END IF;
 RETURN chosen;
END $$;

-- A replacement counts once, including when a selected connection becomes global.
-- A customer whose last website moved away no longer counts.
CREATE FUNCTION app.connection_capacity(team uuid,who text,clients uuid[],except_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH active AS (
   SELECT g.* FROM app.access_grant g WHERE g.organization_id=team AND g.user_id=who AND app.live_grant(g)
     AND g.id IS DISTINCT FROM except_id AND (except_id IS NULL OR g.parent_id IS DISTINCT FROM except_id)
 ), shared AS (
   SELECT count(*) AS n FROM active WHERE selection IN ('allCurrent','allIncludingFuture')
 )
 SELECT n>=20 OR EXISTS(
   SELECT FROM active g LEFT JOIN active p ON p.id=g.parent_id
   WHERE g.selection IS NULL AND (g.parent_id IS NULL OR (p.selection='selected' AND (g.customer_id=ANY(p.included_customers)
       OR EXISTS(SELECT FROM app.grant_site t WHERE t.grant_id=g.id))))
     AND (clients IS NULL OR g.customer_id=ANY(clients))
   GROUP BY g.customer_id HAVING count(*)+n>=20)
 FROM shared $$;

CREATE OR REPLACE FUNCTION app.connection_full(team uuid,who text,clients uuid[]) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.connection_capacity(team,who,clients,NULL) $$;

-- Children have no usable credential. An explicitly withdrawn customer stays withdrawn.
CREATE FUNCTION app.ensure_children(g app.access_grant,clients uuid[]) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 WITH added AS (
   INSERT INTO app.access_grant(id,parent_id,user_id,organization_id,customer_id,kind,client,resource,scope,token_hash,epoch,expires_at,preset,label,created_at)
   SELECT gen_random_uuid(),g.id,g.user_id,g.organization_id,c.id,g.kind,g.client,g.resource,g.scope,'child:'||gen_random_uuid(),
     g.epoch,g.expires_at,g.preset,g.label,g.created_at
   FROM app.customer c WHERE c.organization_id=g.organization_id AND c.id=ANY(clients)
   AND NOT EXISTS(SELECT FROM app.access_grant x WHERE x.parent_id=g.id AND x.customer_id=c.id)
   ON CONFLICT(parent_id,customer_id) DO NOTHING RETURNING id
 )
 INSERT INTO app.grant_right(grant_id,area,need)
 SELECT a.id,r.area,r.need FROM added a CROSS JOIN app.grant_right r WHERE r.grant_id=g.id $$;

CREATE OR REPLACE FUNCTION app.attach_sites(g app.access_grant,chosen uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.ensure_children(g,g.included_customers||ARRAY(SELECT DISTINCT w.customer_id FROM app.workspace w
   WHERE w.organization_id=g.organization_id AND w.id=ANY(chosen)));
 INSERT INTO app.grant_site(grant_id,organization_id,customer_id,workspace_id)
 SELECT x.id,g.organization_id,w.customer_id,w.id FROM app.workspace w
 JOIN app.access_grant x ON x.parent_id=g.id AND x.customer_id=w.customer_id AND NOT x.revoked
 WHERE w.organization_id=g.organization_id AND w.id=ANY(chosen) AND NOT w.id=ANY(g.excluded_sites)
 ON CONFLICT DO NOTHING;
END $$;

CREATE FUNCTION app.pause_customers(g app.access_grant,clients uuid[]) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE app.access_grant x SET revoked=true,paused_sites=ARRAY(
   SELECT t.workspace_id FROM app.grant_site t WHERE t.grant_id=x.id AND g.selection<>'allIncludingFuture'
     AND NOT x.customer_id=ANY(g.included_customers))
 WHERE x.parent_id=g.id AND x.organization_id=g.organization_id AND x.customer_id=ANY(clients) AND NOT x.revoked $$;

-- What lies in the trash is not shown. Its exceptions survive every change made meanwhile.
CREATE FUNCTION app.customer_trashed(client uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.closure d WHERE d.kind='customer' AND d.target=client::text AND d.state<>'archived') $$;
CREATE FUNCTION app.shown_exceptions(g app.access_grant) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(SELECT w.id FROM app.workspace w WHERE w.organization_id=g.organization_id AND w.id=ANY(g.excluded_sites)
   AND coalesce(app.closure_state(w.id),'archived')='archived' ORDER BY w.id) $$;

CREATE FUNCTION app.apply_selection(g app.access_grant,chosen uuid[],omitted uuid[]) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF g.selection IS NULL THEN
   INSERT INTO app.grant_site(grant_id,organization_id,customer_id,workspace_id)
     SELECT g.id,g.organization_id,g.customer_id,unnest(chosen) ON CONFLICT DO NOTHING;
 ELSE
   UPDATE app.access_grant SET revoked=false,paused_sites='{}'
     WHERE parent_id=g.id AND organization_id=g.organization_id AND revoked AND NOT app.customer_trashed(customer_id);
   -- Also create a grant for an empty customer before switching it off.
   PERFORM app.ensure_children(g,omitted);
   PERFORM app.attach_sites(g,chosen);
   PERFORM app.pause_customers(g,omitted);
 END IF;
 DELETE FROM app.grant_site WHERE organization_id=g.organization_id AND grant_id IN (SELECT app.connection_members(g.id))
   AND (NOT workspace_id=ANY(chosen) OR workspace_id=ANY(g.excluded_sites) OR customer_id=ANY(omitted));
END $$;

-- Details for people only. Never return exceptions to the program itself.
CREATE FUNCTION app.connection_rules(g app.access_grant) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('customers',ARRAY(SELECT v FROM unnest(g.included_customers) v WHERE NOT app.customer_trashed(v)),
   'excludedCustomers',ARRAY(SELECT x.customer_id FROM app.access_grant x WHERE x.parent_id=g.id AND x.revoked
     AND NOT app.customer_trashed(x.customer_id) ORDER BY x.customer_id),
   'excludedSites',app.shown_exceptions(g),
   'budgetCoversAll',(SELECT NOT EXISTS(SELECT t.workspace_id FROM app.connection_scope(g.id) t EXCEPT SELECT unnest(m.sites))
     FROM app.grant_mandate m WHERE m.grant_id=g.id AND m.ended_at IS NULL AND m.ends_at>extract(epoch FROM statement_timestamp())*1000)) $$;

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
 chosen:=app.connection_choice(who,team,ask);
 IF chosen IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('connections:'||team||':'||who,0));
 SELECT array_agg(DISTINCT w.customer_id) INTO clients FROM app.workspace w WHERE w.id=ANY(chosen) AND w.organization_id=team;
 clients:=coalesce(clients,'{}')||app.connection_ids(ask->'customers');
 customer:=clients[1];
 IF EXISTS(SELECT FROM app.access_grant x WHERE x.user_id=who AND x.request_id=(ask->>'requestId')::uuid AND x.customer_id IS NOT NULL)
 THEN RETURN '{"error":"conflict"}'; END IF;
 IF app.connection_full(team,who,CASE WHEN mode IN ('allCurrent','allIncludingFuture') THEN NULL ELSE clients END)
 THEN RETURN '{"error":"limit_reached"}'; END IF;
 INSERT INTO app.access_grant(id,selection,included_customers,excluded_sites,user_id,organization_id,customer_id,kind,client,resource,scope,token_hash,epoch,expires_at,request_id,preset,label,created_at)
 VALUES(handle,mode,app.connection_ids(ask->'customers'),app.connection_ids(ask->'excludedSites'),who,team,customer,channel,handle::text,endpoint,channel,secret,app.config('epoch')::uuid,
   CASE WHEN days IS NULL THEN 'infinity' ELSE clock_timestamp()+days*interval '1 day' END,(ask->>'requestId')::uuid,
   ask->>'preset',ask->>'label',floor(extract(epoch FROM clock_timestamp())*1000)) RETURNING * INTO g;
 PERFORM app.write_grant_rights(handle,ask->'rights');
 PERFORM app.apply_selection(g,chosen,app.connection_ids(ask->'excludedCustomers'));
 PERFORM app.connection_changed(g,'grant_created',who,chosen);
 RETURN app.connection_view(g)||app.connection_rules(g);
END $$;

CREATE OR REPLACE FUNCTION app.oauth_connect_request(request text,team uuid,ask jsonb,salt text,code text,code_until bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.connection_owner(team,true); r app.oauth_auth_request; client app.oauth_client; result jsonb;
 key_id uuid:=gen_random_uuid();
BEGIN
 IF (request ~ '^[a-f0-9]{64}$' AND code ~ '^[a-f0-9]{64}$') IS NOT TRUE OR salt IS NULL OR code_until IS NULL THEN RAISE insufficient_privilege; END IF;
 -- Websites first, like every other change of a connection.
 IF ask ? 'selection' THEN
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

CREATE OR REPLACE FUNCTION app.change_connection(team uuid,key_id uuid,ask jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.connection_owner(team,true); g app.access_grant; chosen uuid[]; before uuid[];
 removed uuid[]:=app.connection_ids(ask->'removeSites'); clients uuid[]:=app.connection_ids(ask->'removeCustomers');
 restored uuid[]:=app.connection_ids(ask->'restoreSites'); resumed uuid[]:=app.connection_ids(ask->'restoreCustomers');
 replacing boolean:=ask ?| ARRAY['selection','sites']; child uuid; named uuid[];
BEGIN
 IF (replacing AND cardinality(removed||clients||restored||resumed)>0)
   OR (cardinality(removed||clients)>0 AND cardinality(restored||resumed)>0)
   OR (NOT ask ? 'selection' AND ask ?| ARRAY['customers','excludedCustomers','excludedSites'])
 THEN RAISE insufficient_privilege; END IF;
 -- Serialize scope changes with website creation, moves and other switches.
 PERFORM FROM app.organization WHERE id=team FOR UPDATE;
 PERFORM FROM app.workspace w WHERE w.organization_id=team ORDER BY w.id FOR UPDATE;
 g:=app.lock_connection(team,key_id);
 IF g.id IS NULL OR NOT app.grant_owner(g) THEN RETURN '{"error":"not_found"}'; END IF;
 before:=ARRAY(SELECT workspace_id FROM app.connection_scope(key_id));
 -- Websites that the rules name, reached or not. Some wait for a transfer or came back from the trash.
 named:=ARRAY(SELECT a.site FROM app.authority(g.user_id,NULL) a WHERE a.org=team
   AND (g.selection='allIncludingFuture' OR a.customer=ANY(g.included_customers)));
 PERFORM pg_advisory_xact_lock(hashtextextended('connections:'||team||':'||g.user_id,0));
 IF replacing THEN
   IF g.selection IS NULL THEN
     IF ask ? 'selection' THEN RETURN '{"error":"conflict"}'; END IF;
     chosen:=app.connection_sites(g.user_id,team,g.customer_id,ask->'sites');
   ELSE
     IF NOT ask ? 'selection' THEN
       IF g.selection<>'selected' THEN RETURN '{"error":"conflict"}'; END IF;
       ask:=ask||'{"selection":"selected"}'::jsonb;
     END IF;
     chosen:=app.connection_choice(g.user_id,team,ask);
   END IF;
   IF chosen IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
   IF g.selection IS NOT NULL THEN
     IF ask->>'selection'='selected' THEN
       clients:=app.connection_ids(ask->'customers')||ARRAY(SELECT w.customer_id FROM app.workspace w
         WHERE w.organization_id=team AND w.id=ANY(chosen));
     ELSE clients:=NULL; END IF;
     IF app.connection_capacity(team,g.user_id,clients,key_id) THEN RETURN '{"error":"limit_reached"}'; END IF;
     UPDATE app.access_grant SET selection=ask->>'selection',included_customers=app.connection_ids(ask->'customers'),
       excluded_sites=app.connection_ids(ask->'excludedSites')||ARRAY(
         SELECT unnest(g.excluded_sites) EXCEPT SELECT unnest(app.shown_exceptions(g)))
       WHERE id=key_id AND organization_id=team RETURNING * INTO g;
   END IF;
   PERFORM app.apply_selection(g,chosen,app.connection_ids(ask->'excludedCustomers'));
 ELSIF cardinality(removed||clients)>0 THEN
   IF NOT removed<@(before||named) OR NOT clients<@ARRAY(SELECT c.id FROM app.customer c WHERE c.organization_id=team
       AND (g.selection='allIncludingFuture' OR EXISTS(SELECT FROM app.access_grant x
         WHERE x.parent_id=key_id AND x.customer_id=c.id AND app.live_grant(x)))) THEN RETURN '{"error":"not_found"}'; END IF;
   IF g.selection IS NOT NULL THEN
     UPDATE app.access_grant SET excluded_sites=ARRAY(SELECT DISTINCT unnest(excluded_sites||removed)) WHERE id=key_id AND organization_id=team;
     PERFORM app.ensure_children(g,clients);
     PERFORM app.pause_customers(g,clients);
   END IF;
   DELETE FROM app.grant_site WHERE organization_id=team AND grant_id IN (SELECT app.connection_members(key_id))
     AND (workspace_id=ANY(removed) OR customer_id=ANY(clients));
 ELSIF cardinality(restored||resumed)>0 THEN
   IF g.selection IS NULL OR NOT restored<@(g.excluded_sites||named) OR NOT resumed<@ARRAY(
     SELECT x.customer_id FROM app.access_grant x WHERE x.parent_id=key_id AND x.organization_id=team AND x.revoked
       AND x.expires_at>clock_timestamp() AND x.epoch=g.epoch) THEN RETURN '{"error":"not_found"}'; END IF;
   -- An archived website can be switched on too. Like everywhere it stays closed for changes.
   chosen:=ARRAY(SELECT a.site FROM app.authority(g.user_id,NULL) a
     LEFT JOIN app.access_grant x ON x.parent_id=key_id AND x.customer_id=a.customer
     WHERE a.org=team AND (x.revoked IS NOT TRUE OR a.customer=ANY(resumed))
       AND (a.site=ANY(restored) OR (a.customer=ANY(resumed) AND
         ((a.writable AND a.site=ANY(named)) OR a.site=ANY(x.paused_sites)))));
   IF NOT restored<@chosen THEN RETURN '{"error":"not_found"}'; END IF;
   IF g.selection='selected' AND app.connection_capacity(team,g.user_id,resumed||ARRAY(
     SELECT w.customer_id FROM app.workspace w WHERE w.organization_id=team AND w.id=ANY(chosen)),key_id)
   THEN RETURN '{"error":"limit_reached"}'; END IF;
   UPDATE app.access_grant SET excluded_sites=ARRAY(SELECT v FROM unnest(excluded_sites) v WHERE NOT v=ANY(restored))
     WHERE id=key_id AND organization_id=team RETURNING * INTO g;
   UPDATE app.access_grant SET revoked=false,paused_sites='{}' WHERE parent_id=key_id AND organization_id=team AND customer_id=ANY(resumed);
   PERFORM app.attach_sites(g,chosen);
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
 RETURN app.connection_view(g)||app.connection_rules(g);
END $$;

-- New websites, restores and moves all pass through the same exclusions.
CREATE FUNCTION app.follow_site(site uuid,previous uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE w app.workspace; g app.access_grant;
BEGIN
 SELECT * INTO w FROM app.workspace WHERE id=site;
 IF NOT FOUND OR app.closure_state(site) IS NOT NULL OR app.transfer_pending(site) THEN RETURN; END IF;
 FOR g IN SELECT p.* FROM app.access_grant p JOIN app.installation i ON i.epoch=p.epoch
   WHERE p.organization_id=w.organization_id AND NOT p.revoked AND p.expires_at>clock_timestamp()
     AND (p.selection='allIncludingFuture' OR w.customer_id=ANY(p.included_customers)
       OR (p.selection='allCurrent' AND previous IS NOT NULL AND EXISTS(
         SELECT FROM app.access_grant x JOIN app.grant_site t ON t.grant_id=x.id
         WHERE x.parent_id=p.id AND NOT x.revoked AND t.customer_id=previous AND t.workspace_id=site)))
     AND NOT site=ANY(p.excluded_sites) AND app.grant_owner(p) AND app.account_open(p.user_id)
     AND app.person_closure(p.user_id) IS NULL AND i.enabled AND NOT i.paused
     AND i.policy::jsonb->'read' ? 'owner' AND i.policy::jsonb->'start' ? 'owner'
     AND (session_user='cf_migrate' OR EXISTS(SELECT FROM app.authority(p.user_id,w.id) a
       WHERE a.org=w.organization_id AND a.customer=w.customer_id AND a.writable))
     AND NOT EXISTS(SELECT FROM app.access_grant x WHERE x.parent_id=p.id AND x.customer_id=w.customer_id
       AND (x.revoked OR x.expires_at<=clock_timestamp() OR EXISTS(
         SELECT FROM app.grant_site t WHERE t.grant_id=x.id AND t.workspace_id=site)))
   ORDER BY p.id FOR UPDATE OF p LOOP
   PERFORM app.attach_sites(g,ARRAY[site]);
   PERFORM app.connection_changed(g,'grant_changed',g.user_id,ARRAY[site]);
 END LOOP;
END $$;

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
       -- A customer that is off keeps its websites off. Admins move them, only owners switch them on.
       FOR g IN UPDATE app.access_grant p SET excluded_sites=array_append(p.excluded_sites,NEW.id)
         WHERE p.organization_id=NEW.organization_id AND NOT p.revoked AND NOT NEW.id=ANY(p.excluded_sites)
           AND (p.selection='allIncludingFuture' OR NEW.customer_id=ANY(p.included_customers))
           AND EXISTS(SELECT FROM app.access_grant x WHERE x.parent_id=p.id AND x.customer_id=OLD.customer_id AND x.revoked)
           AND NOT EXISTS(SELECT FROM app.access_grant x WHERE x.parent_id=p.id AND x.customer_id=NEW.customer_id AND x.revoked)
         RETURNING p.* LOOP
         PERFORM app.connection_changed(g,'grant_changed',g.user_id,'{}');
       END LOOP;
       PERFORM app.follow_site(NEW.id,OLD.customer_id);
     ELSIF NEW.organization_id=OLD.organization_id THEN
       -- A later restore must not grant a replacement domain.
       UPDATE app.access_grant p SET excluded_sites=array_append(p.excluded_sites,OLD.id)
         WHERE p.organization_id=OLD.organization_id AND NOT p.revoked AND NOT OLD.id=ANY(p.excluded_sites)
           AND (p.selection='allIncludingFuture' OR OLD.customer_id=ANY(p.included_customers));
     END IF;
     IF (OLD.domain,OLD.organization_id) IS DISTINCT FROM (NEW.domain,NEW.organization_id) THEN
       -- From here on it is another website. Neither a former selection nor a budget still means it.
       UPDATE app.access_grant SET paused_sites=array_remove(paused_sites,OLD.id)
         WHERE organization_id=OLD.organization_id AND OLD.id=ANY(paused_sites);
       UPDATE app.grant_mandate SET sites=array_remove(sites,OLD.id)
         WHERE organization_id=OLD.organization_id AND ended_at IS NULL AND OLD.id=ANY(sites);
     END IF;
     FOR g IN SELECT p.* FROM app.grant_site t JOIN app.access_grant x ON x.id=t.grant_id
       JOIN app.access_grant p ON p.id=x.parent_id
       WHERE t.workspace_id=OLD.id AND t.customer_id=OLD.customer_id AND NOT p.revoked
         AND NOT EXISTS(SELECT FROM app.grant_site a JOIN app.access_grant b ON b.id=a.grant_id
           WHERE b.parent_id=p.id AND a.workspace_id=OLD.id AND a.customer_id<>OLD.customer_id)
       ORDER BY p.id FOR UPDATE OF p LOOP
       PERFORM app.connection_changed(g,'grant_changed',g.user_id,'{}');
     END LOOP;
     DELETE FROM app.grant_site WHERE workspace_id=OLD.id AND customer_id=OLD.customer_id AND organization_id=OLD.organization_id;
   END IF;
 ELSE
   UPDATE app.access_grant SET revoked=true WHERE user_id=coalesce(NEW.user_id,OLD.user_id)
     AND organization_id=coalesce(NEW.organization_id,OLD.organization_id) AND NOT revoked;
 END IF;
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION app.include_new_site() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.organization_id=OLD.organization_id
   OR NOT EXISTS(SELECT FROM app.workspace w WHERE w.id=NEW.id AND w.organization_id=NEW.organization_id AND w.domain=NEW.domain)
 THEN RETURN NULL; END IF;
 PERFORM app.follow_site(NEW.id);
 RETURN NULL;
END $$;

CREATE FUNCTION app.reopen_connection_sites() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE site uuid;
BEGIN
 IF TG_TABLE_NAME='site_transfer' THEN
   IF EXISTS(SELECT FROM app.workspace w WHERE w.id=OLD.workspace_id AND w.organization_id=OLD.source)
   THEN PERFORM app.follow_site(OLD.workspace_id); END IF;
 ELSIF OLD.state='archived' THEN
   FOR site IN SELECT w.id FROM app.workspace w WHERE w.organization_id=OLD.organization_id
     AND (OLD.kind,OLD.target) IN (('site',w.id::text),('customer',w.customer_id::text),('organization',w.organization_id::text))
     ORDER BY w.id LOOP
     PERFORM app.follow_site(site);
   END LOOP;
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER reopen_connections AFTER DELETE ON app.closure
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.reopen_connection_sites();
CREATE CONSTRAINT TRIGGER cancelled_transfer_connections AFTER DELETE ON app.site_transfer
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.reopen_connection_sites();

-- An offer nobody accepted ends after a day without a command. Removing it brings the website
-- back to the connections made meanwhile, like cancelling does.
CREATE OR REPLACE FUNCTION app.sweep_grant_calls() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 DELETE FROM app.grant_call WHERE id IN (SELECT id FROM app.grant_call
   WHERE at<at_ms-7776000000 ORDER BY at LIMIT 20000 FOR UPDATE SKIP LOCKED);
 PERFORM FROM app.organization o WHERE o.id IN (SELECT t.source FROM app.site_transfer t
   WHERE t.token_hash IS NULL AND t.expires_at<=at_ms) ORDER BY o.id FOR UPDATE;
 DELETE FROM app.site_transfer WHERE token_hash IS NULL AND expires_at<=at_ms;
END $$;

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
    PERFORM app.follow_site(site.id);
  END IF;
  INSERT INTO app.system_event(at,event,actor,target) VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'site_created',g.user_id,site.id);
  PERFORM app.org_event(g.organization_id,'addSite',g.user_id,site.id::text,host,NULL,NULL);
 END IF;
 RETURN jsonb_build_object('id',site.id,'domain',host,'connected',EXISTS(SELECT FROM app.grant_site t
   WHERE t.grant_id IN (SELECT app.connection_family(g.id)) AND t.workspace_id=site.id));
END $$;

CREATE OR REPLACE FUNCTION app.connection_view(g app.access_grant,wanted text DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',g.id,'number',g.number,'client',app.connection_client(g.id),'kind',g.kind,'label',g.label,'preset',g.preset,'organizationId',g.organization_id,
   'customerId',CASE WHEN g.selection IS NULL THEN g.customer_id END,'createdAt',g.created_at,'createdBy',(SELECT u.name FROM auth."user" u WHERE u.id=g.user_id),
   'expiresAt',CASE WHEN isfinite(g.expires_at) THEN floor(extract(epoch FROM g.expires_at)*1000)::bigint END,
   'lastUsed',(SELECT u.used_at FROM app.access_grant_use u WHERE u.grant_id=g.id),
   'sites',CASE WHEN wanted='' THEN '[]'::jsonb ELSE coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.site,'domain',a.domain)||
       CASE WHEN g.selection IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('customerId',a.customer) END ORDER BY a.domain,a.site)
     FROM app.connection_reach(g,wanted) a),'[]'::jsonb) END,
   'rights',coalesce((SELECT jsonb_object_agg(r.area,r.needs) FROM (SELECT x.area,
     jsonb_agg(x.need ORDER BY array_position(ARRAY['read','write','delete','run','buy'],x.need)) AS needs
     FROM app.grant_right x WHERE x.grant_id=g.id GROUP BY x.area) r),'{}'::jsonb))||
   CASE WHEN g.selection IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('selection',g.selection) END $$;

-- One visibility pass for the entire tree. A non-owner only sees grants
-- reaching a visible site and never the shared spend or sign-in details.
CREATE FUNCTION app.connection_overview(team uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; manages boolean; result jsonb;
BEGIN
 SELECT i.actor,m.role='owner' INTO who,manages FROM app.identity() i
 JOIN app.membership m ON m.user_id=i.actor AND m.organization_id=team AND m.active
 WHERE session_user='cf_app' AND i.granted_site IS NULL AND app.channel()='app';
 IF who IS NULL THEN RAISE insufficient_privilege; END IF;
 WITH visible AS MATERIALIZED (
   SELECT a.site,a.customer,a.domain,w.display_name FROM app.authority(who,NULL) a
   JOIN app.workspace w ON w.id=a.site WHERE w.organization_id=team
 ), clients AS (
   SELECT c.id,c.name,coalesce(jsonb_agg(jsonb_build_object('id',v.site,'domain',v.domain,'displayName',v.display_name)
     ORDER BY v.domain,v.site) FILTER(WHERE v.site IS NOT NULL),'[]') AS sites
   FROM app.customer c LEFT JOIN visible v ON v.customer=c.id
   -- Without a name a customer is only the frame of its website.
   WHERE c.organization_id=team AND (v.site IS NOT NULL OR (manages AND c.name IS NOT NULL AND NOT app.customer_trashed(c.id)))
   GROUP BY c.id,c.name
 ), live AS MATERIALIZED (
   SELECT x.id,x.parent_id FROM app.access_grant x WHERE x.organization_id=team AND app.live_grant(x)
 ), reached AS MATERIALIZED (
   SELECT coalesce(x.parent_id,x.id) AS root,jsonb_agg(jsonb_build_object('id',v.site,'domain',v.domain)||
     CASE WHEN x.parent_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('customerId',v.customer) END
     ORDER BY v.domain,v.site) AS sites
   FROM live x JOIN app.grant_site t ON t.grant_id=x.id AND t.organization_id=team
   JOIN visible v ON v.site=t.workspace_id AND v.customer=t.customer_id
   GROUP BY coalesce(x.parent_id,x.id)
 ), entries AS (
   SELECT g.id,g.created_at,app.connection_view(g,'')||jsonb_build_object('sites',coalesce(r.sites,'[]'))||
     CASE WHEN manages THEN app.connection_rules(g)||jsonb_build_object('lastUsed',(
       SELECT max(u.used_at) FROM app.access_grant_use u WHERE u.grant_id IN (SELECT app.connection_members(g.id))))
     ELSE jsonb_build_object('createdBy',NULL,'lastUsed',NULL,'client',NULL,
       'customers',ARRAY(SELECT c.id FROM clients c WHERE c.id=ANY(g.included_customers)),
       'excludedSites',ARRAY(SELECT v.site FROM visible v WHERE v.site=ANY(g.excluded_sites)),
       'excludedCustomers',ARRAY(SELECT c.id FROM clients c JOIN app.access_grant x ON x.customer_id=c.id AND x.parent_id=g.id AND x.revoked))
     END AS item
   FROM live l JOIN app.access_grant g ON g.id=l.id LEFT JOIN reached r ON r.root=g.id
   WHERE l.parent_id IS NULL AND (manages OR r.root IS NOT NULL)
     AND app.grant_owner(g) AND app.account_open(g.user_id) AND app.person_closure(g.user_id) IS NULL
 )
 SELECT jsonb_build_object('canChange',manages,
   'customers',coalesce((SELECT jsonb_agg(jsonb_build_object('customerId',c.id,'name',c.name,'sites',c.sites)
     ORDER BY c.name,c.id) FROM clients c),'[]'),
   'connections',coalesce((SELECT jsonb_agg(e.item ORDER BY e.created_at DESC,e.id) FROM entries e),'[]'),
   'spending',CASE WHEN manages THEN app.connection_spending(team) ELSE '[]'::jsonb END)
 INTO result;
 IF NOT manages AND result->'customers'='[]'::jsonb THEN RAISE insufficient_privilege; END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION app.connection_activity(team uuid,key_id uuid,since bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.connection_owner(team,false);
 IF NOT EXISTS(SELECT FROM app.access_grant g WHERE g.id=key_id AND g.organization_id=team AND g.customer_id IS NOT NULL)
 THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('id',key_id,
   'events',coalesce((SELECT jsonb_agg(jsonb_build_object('at',e.at,'event',e.event) ORDER BY e.at DESC,e.id)
     FROM (SELECT x.at,x.id,x.event FROM app.system_event x WHERE x.target=key_id AND x.at>=since
       AND x.event IN ('grant_created','grant_changed','grant_revoked') ORDER BY x.at DESC,x.id LIMIT 200) e),'[]'),
   'changes',coalesce((SELECT jsonb_agg(jsonb_build_object('at',c.at,'siteId',c.workspace_id,'area',c.area,'right',c.need,
       'capability',c.capability,'outcome',c.outcome,'milliseconds',c.milliseconds,'requestId',c.request_id) ORDER BY c.at DESC,c.id)
     FROM (SELECT * FROM app.grant_call x WHERE x.grant_id IN (SELECT app.connection_members(key_id)) AND x.need<>'read' AND x.at>=since ORDER BY x.at DESC,x.id LIMIT 200) c),'[]'),
   'reads',coalesce((SELECT jsonb_agg(jsonb_build_object('day',d.day,'count',d.n) ORDER BY d.day DESC)
     FROM (SELECT to_char(to_timestamp(x.at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,count(*) AS n
       FROM app.grant_call x WHERE x.grant_id IN (SELECT app.connection_members(key_id)) AND x.need='read' AND x.at>=since GROUP BY 1) d),'[]'));
END $$;

REVOKE ALL ON FUNCTION app.connection_ids(jsonb),app.connection_choice(text,uuid,jsonb),app.connection_capacity(uuid,text,uuid[],uuid),
 app.ensure_children(app.access_grant,uuid[]),app.pause_customers(app.access_grant,uuid[]),app.apply_selection(app.access_grant,uuid[],uuid[]),
 app.connection_rules(app.access_grant),app.customer_trashed(uuid),app.shown_exceptions(app.access_grant),app.follow_site(uuid,uuid),app.reopen_connection_sites(),app.connection_overview(uuid)
 FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.connection_overview(uuid) TO cf_app;
