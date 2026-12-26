-- The checks of a purchase that ended at a session in the browser now also know a
-- connection with the right to buy. Everything else a purchase checks stays as it
-- is: price, stock, limits of the organization and agreements.

-- Ties an offer to the way of signing in. A connection has no session, so its own name counts.
CREATE FUNCTION app.buying_connection() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT substr(i.binding,7)::uuid FROM app.identity() i WHERE session_user='cf_app' AND i.granted_site=app.grant_marker()
   AND app.config('credential')::jsonb->>'right'='buy' $$;
REVOKE ALL ON FUNCTION app.buying_connection() FROM PUBLIC,cf_app,cf_worker;
CREATE OR REPLACE FUNCTION app.session_digest() RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(coalesce(app.config('credential')::jsonb->>'sessionId','grant:'||app.buying_connection()::text),'UTF8')),'hex') $$;
CREATE OR REPLACE FUNCTION jobs.buyer_signed_off(buyer text,session_hash text,accepted_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.account_state a WHERE a.user_id=buyer AND a.access_ended_at>=accepted_ms)
  AND NOT EXISTS(SELECT FROM auth.session s WHERE s."userId"=buyer
    AND encode(sha256(convert_to(s.id,'UTF8')),'hex')=session_hash)
  AND NOT EXISTS(SELECT FROM app.access_grant g WHERE g.user_id=buyer AND app.live_grant(g)
    AND encode(sha256(convert_to('grant:'||g.id::text,'UTF8')),'hex')=session_hash) $$;

-- What the person behind a connection may buy, the connection may ask for. Nothing
-- else of that person passes on: a program never manages, owns or operates.
CREATE OR REPLACE FUNCTION app.preferences(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('workspaceId',s.id,'name',s.display_name,'market',s.market,
   'language',s.language,'pageLimit',s.page_limit,'crawl',s.crawl,'revision',s.preferences_revision,'offline',s.offline,
   'owner',person AND m.role='owner','operator',person AND coalesce(i.operator_id=p.actor,false),
   'canManage',person AND (m.role IN ('owner','admin') OR m.level='manage'),
   'canBuy',m.role IN ('owner','admin') OR m.level IN ('manage','edit'))
 FROM app.workspace s JOIN app.identity() p ON p.granted_site IS NULL OR p.binding='grant:'||app.buying_connection()::text
 CROSS JOIN LATERAL (SELECT p.granted_site IS NULL AS person) c
 JOIN app.membership m ON m.user_id=p.actor AND m.organization_id=s.organization_id
 CROSS JOIN app.installation i
 WHERE s.id=w AND session_user='cf_app' AND app.permits(w,false) AND m.active $$;

CREATE OR REPLACE FUNCTION app.lock_purchase(w uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.config('actor'); program uuid:=app.buying_connection(); held boolean;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF program IS NULL THEN
   PERFORM FROM auth.session s WHERE s.id=app.config('credential')::jsonb->>'sessionId'
     AND s."userId"=subject AND app.config('credential')::jsonb->>'kind'='session' FOR SHARE;
 ELSE PERFORM FROM app.access_grant g WHERE g.id=program FOR SHARE; END IF;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=subject AND m.organization_id=app.config('org')::uuid
   AND m.active AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit')) FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 held:=CASE WHEN program IS NULL THEN EXISTS(
   SELECT FROM auth.session s WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."expiresAt">clock_timestamp())
   ELSE EXISTS(SELECT FROM app.access_grant g WHERE g.id=program AND app.live_grant(g)) END;
 IF NOT held OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
END $$;

-- An order names the program it was made for, also when a person approved it.
CREATE OR REPLACE FUNCTION jobs.current_order_connection(w uuid,org uuid,subject text)
RETURNS TABLE(grant_id uuid,grant_client text,grant_kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id,g.client,g.kind FROM app.identity() i JOIN app.access_grant g ON i.binding='grant:'||g.id::text
 WHERE session_user='cf_app' AND app.config('credential') IS NOT NULL
   AND app.config('credential')::jsonb->>'kind' IN ('mcp','api') AND i.binding LIKE 'grant:%'
   AND i.granted_site=w AND i.granted_org=org AND g.workspace_id=w AND g.organization_id=org AND g.user_id=subject
   AND g.kind=app.config('credential')::jsonb->>'kind' AND g.client=app.config('credential')::jsonb->>'client' AND NOT g.revoked
 UNION ALL
 SELECT g.id,g.id::text,g.kind FROM jobs.agent_purchase() o JOIN app.access_grant g ON g.id=o.grant_id
 WHERE o.workspace_id=w AND o.organization_id=org $$;

-- The last look before something leaves the installation. The newest budget counts:
-- ending, pausing or narrowing it stops what was not sent yet, renewing it does not.
CREATE FUNCTION jobs.agent_may_send(origin text,order_key uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer; g app.access_grant; m app.grant_mandate; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT x.* INTO o FROM jobs.agent_order l JOIN jobs.agent_offer x ON x.id=l.offer_id WHERE l.source=origin AND l.order_id=order_key;
 IF NOT FOUND THEN RETURN true; END IF;
 PERFORM FROM app.access_grant x WHERE x.id=o.grant_id FOR SHARE;
 g:=jobs.connection_buys(o);
 IF g.id IS NULL THEN RETURN false; END IF;
 IF o.mandate_id IS NOT NULL THEN
   SELECT * INTO m FROM app.grant_mandate x WHERE x.id=(app.newest_mandate(g.id)).id FOR SHARE;
   IF m.ended_at IS NOT NULL OR m.ends_at<=at_ms OR m.paused_at IS NOT NULL OR m.payer<>o.payer
     OR m.supply IS DISTINCT FROM app.supply_source('data') OR NOT o.workspace_id=ANY(m.sites) OR NOT o.area=ANY(m.groups) THEN RETURN false; END IF;
 END IF;
 RETURN jobs.agent_shares(g,o.workspace_id,jsonb_build_array(jsonb_build_object('source',origin,'id',order_key)),'[]');
END $$;
REVOKE ALL ON FUNCTION jobs.agent_may_send(text,uuid) FROM PUBLIC,cf_app,cf_worker;
DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('billing.lock_buyer(uuid)','app.config(''credential'')::jsonb->>''kind'' IS DISTINCT FROM ''session''',
   '(app.config(''credential'')::jsonb->>''kind'' IS DISTINCT FROM ''session'' AND app.buying_connection() IS NULL)'),
  -- The balance decides whether a purchase is possible. The person behind a connection is an owner.
  ('billing.wallet_summary(uuid)',$old$ WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND i.granted_site IS NULL AND i.granted_org IS NULL$old$,$new$ WHERE session_user='cf_app'
   AND ((app.config('credential')::jsonb->>'kind'='session' AND i.granted_site IS NULL AND i.granted_org IS NULL)
     OR (i.granted_org=team AND i.binding='grant:'||app.buying_connection()::text))$new$),
  ('jobs.keyword_access_valid(jobs.keyword_order)',' IF j.sent_at IS NULL AND NOT jobs.buyer_may_spend(',
   ' IF j.sent_at IS NULL AND jobs.agent_may_send(''keyword'',j.id) IS NOT TRUE THEN RETURN false; END IF;
 IF j.sent_at IS NULL AND NOT jobs.buyer_may_spend('),
  ('jobs.market_allowed(jobs.market_order)',' IF j.sent_at IS NULL AND app.closed_to(',
   ' IF j.sent_at IS NULL AND jobs.agent_may_send(''market'',j.id) IS NOT TRUE THEN RETURN false; END IF;
 IF j.sent_at IS NULL AND app.closed_to('),
  ('jobs.local_volume_allowed(jobs.local_volume_order)',' IF billing.local_volume_lock(j) IS NOT NULL',
   ' IF jobs.agent_may_send(''local_volume'',j.id) IS NOT TRUE OR billing.local_volume_lock(j) IS NOT NULL'),
  ('data.discovery_record_intent(uuid,uuid,integer,integer,numeric)',' IF app.closed_to(t.workspace_id,t.actor)',
   ' IF jobs.agent_may_send(''discovery'',t.id) IS NOT TRUE OR app.closed_to(t.workspace_id,t.actor)'),
  -- A second measurement belongs to the purchase of the first one.
  ('jobs.spawn_recheck(uuid,uuid,uuid,integer,jsonb)',' IF NOT FOUND OR app.closed_to(w,o.actor)',
   ' IF NOT FOUND OR jobs.agent_may_send(''keyword'',o.id) IS NOT TRUE OR app.closed_to(w,o.actor)'),
  ('jobs.spawn_recheck(uuid,uuid,uuid,integer,jsonb)',' INSERT INTO jobs.keyword_order(id,',
   ' PERFORM jobs.follow_agent_order(''keyword'',o.id);
 INSERT INTO jobs.keyword_order(id,')
  ) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;

INSERT INTO app.grant_opening(area,need,feature) VALUES ('keywords','buy',''),('keywords','buy','keywords');

-- The orders that already fetch one of these keywords, also those of other people and programs.
CREATE FUNCTION jobs.keyword_pending_orders(w uuid,scope text,metrics boolean,keys text[]) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(SELECT j.id FROM jobs.keyword_order j JOIN app.workspace a ON a.id=j.workspace_id AND a.customer_id=j.customer_id
   WHERE cardinality(keys)<=1000 AND w=app.module_site('keywords',true) AND app.preferences(w)->>'canBuy'='true'
     AND j.workspace_id=w AND j.organization_id=app.config('org')::uuid AND j.scope_key=scope AND scope=app.config('keyword_scope')
     AND (j.plan#>>'{quote,kind}'='metrics')=metrics AND j.accepted_at IS NOT NULL AND (j.settled_at IS NULL OR j.state='unresolved')
     AND NOT jobs.recheck_released(j) AND EXISTS(SELECT FROM unnest(keys) k WHERE jobs.keyword_blocks(j,k))
   ORDER BY j.accepted_at DESC,j.id LIMIT 50) $$;
REVOKE ALL ON FUNCTION jobs.keyword_pending_orders(uuid,text,boolean,text[]) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.keyword_pending_orders(uuid,text,boolean,text[]) TO cf_app;
