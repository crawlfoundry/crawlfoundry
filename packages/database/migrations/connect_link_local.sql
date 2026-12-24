-- The installation side of a lasting Connect link. While the operator chose
-- Crawl Foundry as the source of SEO data, app.provider_setting holds one row
-- derived from the link in place of the own account. Quotes, admission, budgets
-- and receipts therefore stay the ones of an own account. The own account rests
-- on a shelf and returns unchanged.
CREATE TABLE billing.connect_local (
 grant_id uuid PRIMARY KEY REFERENCES billing.connect_grant(id),
 -- The last verified answer of Crawl Foundry and when it arrived.
 status jsonb CHECK (jsonb_typeof(status)='object'),
 status_at bigint,
 -- A smaller monthly limit chosen here. Only the payer can raise its own.
 cap integer CHECK (cap>0),
 -- The operator confirmed that no other copy of this installation is running.
 confirmed_epoch uuid,
 price_version integer NOT NULL DEFAULT 0,
 -- A renewed key, stored before Crawl Foundry hears of it.
 next_key jsonb CHECK (next_key IS NULL OR next_key ?& ARRAY['keyHash','publicKey','sealed']),
 key_at bigint NOT NULL,
 -- Crawl Foundry knows that this installation disconnected.
 left_at bigint
);
-- One started request that waits for the payer. It survives a restart.
CREATE TABLE billing.connect_attempt (
 one boolean PRIMARY KEY DEFAULT true CHECK (one),
 id uuid NOT NULL,
 sealed text NOT NULL CHECK (length(sealed) BETWEEN 40 AND 4000),
 url text NOT NULL CHECK (length(url)<=500),
 expires_at bigint NOT NULL,
 started_by text NOT NULL
);
CREATE TABLE app.provider_shelf (
 source text PRIMARY KEY CHECK (source IN ('own_key','connect')),
 profile jsonb NOT NULL,
 shelved_at bigint NOT NULL
);
DO $$
DECLARE name text;
BEGIN
 FOREACH name IN ARRAY ARRAY['billing.connect_local','billing.connect_attempt','app.provider_shelf'] LOOP
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',name);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',name);
  EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',name);
  EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',name);
 END LOOP;
END $$;

-- ---- The derived account -------------------------------------------------
CREATE FUNCTION app.connect_login(login text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT coalesce(login LIKE 'connect.%',false) $$;
CREATE FUNCTION app.connect_active() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.provider_setting WHERE kind='dataforseo' AND app.connect_login(settings->>'login'))
$$;
-- The provider form never writes, removes or imitates the derived row.
CREATE FUNCTION app.guard_connect_setting() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF current_setting('cf.supply_change',true) IS DISTINCT FROM 'on' AND (
    (TG_OP<>'INSERT' AND OLD.kind='dataforseo' AND app.connect_login(OLD.settings->>'login')) OR
    (TG_OP<>'DELETE' AND NEW.kind='dataforseo' AND app.connect_login(NEW.settings->>'login')))
 THEN RAISE insufficient_privilege; END IF;
 RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER guard_connect_setting BEFORE INSERT OR UPDATE OF settings OR DELETE ON app.provider_setting
 FOR EACH ROW EXECUTE FUNCTION app.guard_connect_setting();

-- A product is offered only while Crawl Foundry sells it and its supplier lets
-- the customer keep and export the data. A later disconnection therefore never
-- takes purchased data away.
CREATE FUNCTION billing.connect_offered(s jsonb,wanted text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jsonb_array_elements(s->'products') p WHERE p->>'product'=wanted AND p->'blocked'='false'::jsonb)
  AND coalesce((SELECT (r#>>'{right,keep}')::boolean AND (r#>>'{right,export}')::boolean FROM jsonb_array_elements(s->'rights') r
    WHERE r#>>'{right,product}'=wanted ORDER BY (r#>>'{right,version}')::integer DESC LIMIT 1),false)
$$;

-- Brings app.provider_setting in line with the choice and the link. Every
-- caller holds the advisory lock of the DataForSEO setting.
CREATE FUNCTION app.apply_supply() RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms(); p app.provider_setting; g billing.connect_grant; l billing.connect_local;
 wanted boolean:=app.supply_source('data')='connect'; mine boolean; s jsonb; terms jsonb; shelved app.provider_shelf;
BEGIN
 SELECT * INTO p FROM app.provider_setting WHERE kind='dataforseo' FOR UPDATE;
 mine:=p.kind IS NOT NULL AND app.connect_login(p.settings->>'login');
 SELECT * INTO g FROM billing.connect_grant WHERE side='local' AND term=2 AND revoked_at IS NULL;
 SELECT * INTO l FROM billing.connect_local WHERE grant_id=g.id FOR UPDATE;
 terms:=l.status->'tariff';
 PERFORM set_config('cf.supply_change','on',true);
 IF p.kind IS NOT NULL AND (mine AND (NOT wanted OR g.id IS NULL OR p.grant_id<>g.id) OR NOT mine AND wanted) THEN
  INSERT INTO app.provider_shelf AS x VALUES(CASE WHEN mine THEN 'connect' ELSE 'own_key' END,to_jsonb(p),at_ms)
   ON CONFLICT(source) DO UPDATE SET profile=excluded.profile,shelved_at=excluded.shelved_at;
  DELETE FROM app.provider_setting WHERE kind='dataforseo';
  p:=NULL;
 END IF;
 IF wanted AND jsonb_typeof(terms)='object' THEN
  s:=jsonb_build_object('login','connect.'||g.id,'eurPerUsd',terms->>'eurPerUsd',
   'keywords',billing.connect_offered(l.status,'keywordMetrics') AND billing.connect_offered(l.status,'organic'),
   'domainRows',CASE WHEN billing.connect_offered(l.status,'domainSnapshot') THEN 1000 END,
   'linkRows',CASE WHEN billing.connect_offered(l.status,'marketLinks') THEN 1000 END,
   'aiSearch',false,'dailyLimitCents',100000000,'monthlyLimitCents',100000000,
   'link',jsonb_build_object('installation',g.installation,'epoch',app.config('epoch'),'priceVersion',(terms->>'priceVersion')::integer));
  -- A new tariff ends open quotes and earlier approvals, as with an own account.
  IF p.kind IS NULL OR (p.settings-'link') IS DISTINCT FROM (s-'link') OR p.settings#>'{link,priceVersion}' IS DISTINCT FROM s#>'{link,priceVersion}'
    OR p.valid_until IS DISTINCT FROM (terms->>'validUntil')::bigint THEN
   UPDATE billing.connect_local SET price_version=price_version+1 WHERE grant_id=g.id RETURNING * INTO l;
  END IF;
  INSERT INTO app.provider_setting(kind,settings,sealed,grant_id,version,price_version,valid_until,updated_at)
  SELECT 'dataforseo',s,x.sealed,g.id,coalesce((SELECT (r.profile->>'version')::integer FROM app.provider_shelf r WHERE r.source='connect'),0)+1,l.price_version,(terms->>'validUntil')::bigint,at_ms FROM billing.connect_secret x
    JOIN billing.connect_credential c ON c.key_hash=x.key_hash WHERE c.grant_id=g.id ORDER BY c.generation DESC LIMIT 1
  ON CONFLICT(kind) DO UPDATE SET settings=excluded.settings,sealed=excluded.sealed,price_version=excluded.price_version,
    -- A renewed key alone keeps the version, so running research continues.
    valid_until=excluded.valid_until,version=app.provider_setting.version+(app.provider_setting.settings IS DISTINCT FROM excluded.settings)::integer,updated_at=excluded.updated_at
   WHERE (app.provider_setting.settings,app.provider_setting.sealed,app.provider_setting.price_version,app.provider_setting.valid_until)
    IS DISTINCT FROM (excluded.settings,excluded.sealed,excluded.price_version,excluded.valid_until);
 ELSIF NOT wanted AND p.kind IS NULL THEN
  DELETE FROM app.provider_shelf WHERE source='own_key' RETURNING * INTO shelved;
  IF FOUND THEN INSERT INTO app.provider_setting SELECT * FROM jsonb_populate_record(NULL::app.provider_setting,shelved.profile); END IF;
 END IF;
 PERFORM set_config('cf.supply_change','',true);
END $$;

-- The resting account finishes what was ordered with it.
CREATE FUNCTION app.provider_former() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('kind',p.kind,'version',p.version,'settings',p.settings,'sealed',p.sealed,
   'grantId',p.grant_id,'priceVersion',p.price_version,'validUntil',p.valid_until)
  FROM app.provider_shelf x CROSS JOIN LATERAL jsonb_populate_record(NULL::app.provider_setting,x.profile) p
  WHERE x.source=CASE WHEN app.connect_active() THEN 'own_key' ELSE 'connect' END);
END $$;
-- Was this order, or the open run of this schedule, bought through the link?
-- What is not bought yet uses the current source.
CREATE FUNCTION billing.connect_bought(oid uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE run uuid;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT r.id INTO run FROM jobs.area_run r WHERE r.schedule_id=oid AND r.state='running' LIMIT 1;
 IF run IS NULL AND NOT EXISTS(SELECT FROM jobs.keyword_order WHERE id=oid AND accepted_at IS NOT NULL) THEN RETURN app.connect_active(); END IF;
 RETURN EXISTS(SELECT FROM billing.connect_order WHERE id=coalesce(run,oid));
END $$;

-- The operator form shows the own account only, also while it rests.
ALTER FUNCTION app.provider_view() RENAME TO provider_view_all;
CREATE FUNCTION app.provider_view() RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.connect_active() THEN jsonb_build_object('items',coalesce((SELECT jsonb_agg(i ORDER BY i->>'kind')
   FROM jsonb_array_elements(app.provider_view_all()->'items') i WHERE i->>'kind'<>'dataforseo'),'[]')) ELSE app.provider_view_all() END
$$;

-- ---- Limits ----------------------------------------------------------------
-- What this organization may still buy this month. An open purchase counts with
-- its maximum. A held or ended link admits nothing new. What Crawl Foundry can
-- still sell counts too, less what was confirmed since it said so. Another buyer
-- may be faster, then the purchase is declined before anything is reserved there.
-- An outage does not
-- stop admission, confirmed purchases then wait.
CREATE FUNCTION billing.connect_left(team uuid,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT greatest(0,least(s.monthly_limit-u.team,g.monthly_limit-u.month,g.daily_limit-u.day,
   (l.status->>'sellableCents')::bigint-u.since))
  FROM billing.connect_grant g JOIN billing.connect_local l ON l.grant_id=g.id
   JOIN billing.connect_share s ON s.grant_id=g.id AND s.organization_id=connect_left.team
   CROSS JOIN LATERAL (SELECT coalesce(sum(x.cents),0) AS month,coalesce(sum(x.cents) FILTER(WHERE x.organization_id=connect_left.team),0) AS team,
      coalesce(sum(x.cents) FILTER(WHERE x.accepted_at/86400000=at_ms/86400000),0) AS day,
      coalesce(sum(x.cents) FILTER(WHERE x.accepted_at>l.status_at),0) AS since
     FROM (SELECT o.organization_id,o.accepted_at,coalesce(o.charged,o.maximum)::bigint AS cents FROM billing.connect_order o
       WHERE o.accepted_at>=billing.month_start(at_ms)) x) u
  WHERE g.side='local' AND l.status->>'state'='active' AND billing.connect_link_live(g)),0)::bigint
$$;
ALTER FUNCTION billing.direct_remaining(uuid,uuid,uuid,bigint,bigint) RENAME TO remaining_before_connect;
CREATE FUNCTION billing.direct_remaining(w uuid,team uuid,customer uuid,cap bigint,at_ms bigint)
RETURNS bigint LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r bigint:=billing.remaining_before_connect(w,team,customer,cap,at_ms);
BEGIN
 -- The call above holds the lock that serializes every admission.
 RETURN CASE WHEN app.connect_active() THEN least(r,billing.connect_left(team,at_ms)) ELSE r END;
END $$;
-- Purchases from the balance never use up the limit of the own account.
ALTER FUNCTION billing.installation_direct_spent(bigint) RENAME TO spent_before_connect;
CREATE FUNCTION billing.installation_direct_spent(from_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT greatest(0,billing.spent_before_connect(from_ms)-coalesce((SELECT sum(coalesce(charged,maximum)) FROM billing.connect_order
  WHERE accepted_at>=from_ms OR state IN ('open','unresolved')),0))::bigint
$$;
-- Keyword research reserves here. The reference is its task.
DO $$
DECLARE source text:=pg_get_functiondef('app.reserve_provider_usage(text,uuid,integer)'::regprocedure);
 marker text:='INSERT INTO app.provider_usage(';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected provider reservation'; END IF;
 EXECUTE replace(source,marker,$b$IF k='dataforseo' AND app.connect_active() AND maximum>coalesce(billing.connect_left(
   (SELECT t.organization_id FROM data.discovery_task t WHERE t.id=ref),at_ms),0) THEN RETURN 'limit'; END IF;
 $b$||marker);
END $$;

-- ---- One record for each purchase, in the transaction of its admission -----
CREATE FUNCTION billing.record_connect_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE kind text; wanted text; cents bigint; outcome text;
BEGIN
 IF app.connect_active() IS NOT TRUE THEN RETURN NULL; END IF;
 CASE TG_TABLE_NAME
  WHEN 'keyword_order' THEN
   IF NEW.plan#>'{rates,direct}' IS NULL OR NEW.plan#>>'{quote,channel}' IS DISTINCT FROM 'selfhost' THEN RETURN NULL; END IF;
   kind:='keyword'; wanted:=CASE NEW.plan#>>'{quote,kind}' WHEN 'metrics' THEN 'keywordMetrics' ELSE 'organic' END; cents:=NEW.exposure;
  WHEN 'market_order' THEN
   IF NEW.plan#>>'{pricing,externalUsd}' IS NULL OR billing.market_wallet(NEW.plan) THEN RETURN NULL; END IF;
   kind:='market'; wanted:=NEW.kind; cents:=NEW.price;
  WHEN 'discovery_task' THEN
   IF NEW.plan->>'meter' IS DISTINCT FROM 'dataforseo' OR data.discovery_wallet(NEW.plan) THEN RETURN NULL; END IF;
   kind:='discovery'; wanted:='keywordDiscovery'; cents:=NEW.maximum_cents;
  WHEN 'area_run' THEN kind:='area'; wanted:='area'; cents:=NEW.maximum_cents;
 END CASE;
 IF cents IS NULL OR cents=0 THEN RETURN NULL; END IF;
 outcome:=billing.connect_order_open(NEW.id,NEW.organization_id,kind,wanted,cents::integer,NEW.accepted_at);
 -- The admission has already compared the same limit under the same lock.
 IF outcome<>'ok' THEN RAISE EXCEPTION 'Connect purchase not covered' USING ERRCODE='CF409'; END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER connect_order_record AFTER UPDATE OF accepted_at ON jobs.keyword_order FOR EACH ROW
 WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL) EXECUTE FUNCTION billing.record_connect_order();
CREATE TRIGGER connect_order_record AFTER UPDATE OF accepted_at ON jobs.market_order FOR EACH ROW
 WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL) EXECUTE FUNCTION billing.record_connect_order();
CREATE TRIGGER connect_order_record AFTER UPDATE OF accepted_at ON data.discovery_task FOR EACH ROW
 WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL AND NEW.kind<>'collect') EXECUTE FUNCTION billing.record_connect_order();
CREATE TRIGGER connect_order_record AFTER INSERT ON jobs.area_run FOR EACH ROW EXECUTE FUNCTION billing.record_connect_order();

-- Finished orders whose real price Crawl Foundry has not booked yet. An order
-- that is still open keeps its answers there and is never closed early.
CREATE FUNCTION billing.connect_orders_due() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'link',t.grant_id)),'[]') FROM (SELECT o.id,o.grant_id FROM billing.connect_order o
   JOIN billing.connect_grant g ON g.id=o.grant_id AND g.epoch=app.config('epoch')::uuid
  WHERE o.state='open' AND NOT CASE o.source
   WHEN 'keyword' THEN EXISTS(SELECT FROM jobs.keyword_order k WHERE k.id=o.id AND k.settled_at IS NULL)
   WHEN 'market' THEN EXISTS(SELECT FROM jobs.market_order m WHERE m.id=o.id AND m.settled_at IS NULL)
   WHEN 'discovery' THEN EXISTS(SELECT FROM data.discovery_task d WHERE d.id=o.id AND d.finished_at IS NULL)
   WHEN 'area' THEN EXISTS(SELECT FROM jobs.area_run a WHERE a.id=o.id AND a.state='running')
   ELSE false END
  ORDER BY o.accepted_at,o.id LIMIT 50) t);
END $$;
CREATE FUNCTION billing.connect_order_settle(oid uuid,sale uuid,cents integer,outcome text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN billing.connect_order_close(oid,sale,cents,outcome,billing.now_ms());
END $$;

-- ---- Pairing and state -----------------------------------------------------
CREATE FUNCTION billing.connect_attempt_store(pid uuid,sealed_state text,target text,until_ms bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor();
BEGIN
 INSERT INTO billing.connect_attempt AS a(id,sealed,url,expires_at,started_by) VALUES(pid,sealed_state,target,until_ms,who)
  ON CONFLICT(one) DO UPDATE SET id=excluded.id,sealed=excluded.sealed,url=excluded.url,expires_at=excluded.expires_at,started_by=excluded.started_by;
END $$;
CREATE FUNCTION billing.connect_attempt_read() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.operator_actor();
 RETURN (SELECT jsonb_build_object('id',id,'sealed',sealed,'url',url,'expiresAt',expires_at) FROM billing.connect_attempt);
END $$;
CREATE FUNCTION billing.connect_attempt_drop(pid uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.operator_actor();
 DELETE FROM billing.connect_attempt WHERE id=pid;
END $$;

-- Everything a process with the provider key needs to call Crawl Foundry.
CREATE FUNCTION billing.connect_local_runtime(gid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('link',g.id,'installation',g.installation,'epoch',app.config('epoch'),'ended',g.revoked_at IS NOT NULL,
   'leaving',g.ended='installation' AND l.left_at IS NULL AND g.revoked_at IS NOT NULL,'sealed',x.sealed,'publicKey',c.public_key,'confirmed',coalesce(l.confirmed_epoch=app.config('epoch')::uuid,false),'keyAt',l.key_at,'statusAt',l.status_at,
   'state',l.status->>'state','next',l.next_key)
  FROM billing.connect_grant g JOIN billing.connect_local l ON l.grant_id=g.id JOIN billing.connect_credential c ON c.grant_id=g.id
   JOIN billing.connect_secret x ON x.key_hash=c.key_hash
  WHERE g.side='local' AND g.term=2 AND (gid IS NULL OR g.id=gid)
  ORDER BY g.revoked_at IS NULL DESC,g.revoked_at DESC,c.generation DESC LIMIT 1);
END $$;

-- Stores one verified answer. The payer's limits and the end of the link come
-- from there. Rights are proofs and stay for good.
CREATE FUNCTION billing.connect_local_status(gid uuid,s jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; l billing.connect_local; at_ms bigint:=billing.now_ms();
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.supply_source'));
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid AND side='local' AND term=2 AND revoked_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN 'ended'; END IF;
 UPDATE billing.connect_local SET status=s,status_at=at_ms WHERE grant_id=gid RETURNING * INTO l;
 INSERT INTO billing.connect_right(grant_id,product,version,effective_from,keep,export,signature,received_at)
  SELECT gid,r#>>'{right,product}',(r#>>'{right,version}')::integer,(r#>>'{right,effectiveFrom}')::bigint,(r#>>'{right,keep}')::boolean,
   (r#>>'{right,export}')::boolean,r->>'signature',at_ms FROM jsonb_array_elements(s->'rights') r ON CONFLICT DO NOTHING;
 IF s->>'state'='ended' THEN
  UPDATE billing.connect_grant SET revoked_at=at_ms,ended='payer' WHERE id=gid;
 ELSE
  UPDATE billing.connect_grant SET monthly_limit=least((s->>'monthlyLimit')::integer,l.cap),
    daily_limit=least((s->>'dailyLimit')::integer,least((s->>'monthlyLimit')::integer,l.cap)) WHERE id=gid
   AND (s->>'monthlyLimit') IS NOT NULL;
  -- Connected without an own account: SEO data comes from Crawl Foundry at once.
  IF NOT EXISTS(SELECT FROM app.supply_setting WHERE area='data') AND NOT EXISTS(SELECT FROM app.provider_setting WHERE kind='dataforseo') THEN
   INSERT INTO app.supply_setting VALUES('data','connect',1,g.approver,at_ms);
  END IF;
 END IF;
 PERFORM app.apply_supply();
 RETURN s->>'state';
END $$;

CREATE FUNCTION billing.connect_local_left(gid uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.connect_local l SET left_at=billing.now_ms() FROM billing.connect_grant g
  WHERE l.grant_id=gid AND g.id=gid AND g.revoked_at IS NOT NULL AND l.left_at IS NULL;
END $$;
CREATE FUNCTION billing.connect_local_next(gid uuid,next jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.connect_local SET next_key=next WHERE grant_id=gid AND next_key IS NULL;
 RETURN FOUND;
END $$;
CREATE FUNCTION billing.connect_local_rotated(gid uuid,key text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE l billing.connect_local; at_ms bigint:=billing.now_ms();
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
 SELECT * INTO l FROM billing.connect_local WHERE grant_id=gid FOR UPDATE;
 IF l.next_key->>'keyHash' IS DISTINCT FROM key THEN RETURN false; END IF;
 INSERT INTO billing.connect_credential(key_hash,grant_id,generation,public_key,created_at)
  SELECT key,gid,max(generation)+1,l.next_key->>'publicKey',at_ms FROM billing.connect_credential WHERE grant_id=gid;
 INSERT INTO billing.connect_secret(key_hash,sealed) VALUES(key,l.next_key->>'sealed');
 DELETE FROM billing.connect_secret s USING billing.connect_credential c WHERE c.key_hash=s.key_hash AND c.grant_id=gid AND c.key_hash<>key;
 UPDATE billing.connect_local SET next_key=NULL,key_at=at_ms WHERE grant_id=gid;
 PERFORM app.apply_supply();
 RETURN true;
END $$;

-- After a restore: this installation is the only one that keeps running.
CREATE FUNCTION billing.connect_local_confirm(gid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.operator_actor();
 UPDATE billing.connect_grant SET epoch=app.config('epoch')::uuid,peer_epoch=app.config('epoch')::uuid
  WHERE id=gid AND side='local' AND term=2 AND revoked_at IS NULL;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE billing.connect_local SET confirmed_epoch=app.config('epoch')::uuid WHERE grant_id=gid;
 RETURN true;
END $$;
-- Ends new purchases here at once, also while Crawl Foundry is unreachable.
CREATE FUNCTION billing.connect_local_end(gid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE done boolean;
BEGIN
 PERFORM app.operator_actor();
 PERFORM pg_advisory_xact_lock(hashtext('cf.supply_source'));
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
 UPDATE billing.connect_grant SET revoked_at=billing.now_ms(),ended='installation' WHERE id=gid AND side='local' AND term=2 AND revoked_at IS NULL;
 done:=FOUND;
 PERFORM app.apply_supply();
 RETURN done;
END $$;
-- Lowers the monthly limit of the installation. NULL returns to the payer's.
CREATE FUNCTION billing.connect_local_cap(gid uuid,cents integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE l billing.connect_local; remote integer;
BEGIN
 PERFORM app.operator_actor();
 PERFORM FROM billing.connect_grant WHERE id=gid AND side='local' AND term=2 AND revoked_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN 'ended'; END IF;
 SELECT * INTO l FROM billing.connect_local WHERE grant_id=gid FOR UPDATE;
 remote:=(l.status->>'monthlyLimit')::integer;
 IF remote IS NULL OR cents<=0 OR cents>remote THEN RETURN 'invalid'; END IF;
 UPDATE billing.connect_local SET cap=nullif(cents,remote) WHERE grant_id=gid;
 UPDATE billing.connect_grant SET monthly_limit=coalesce(cents,remote),
  daily_limit=least((l.status->>'dailyLimit')::integer,coalesce(cents,remote)) WHERE id=gid;
 RETURN 'changed';
END $$;

-- ---- Declined purchases ---------------------------------------------------
-- Crawl Foundry did not accept the purchase and reserved nothing. Unlike the
-- other reasons it also ends an order of the former profile, which was already
-- sent. There the signed receipt over zero cents is the proof.
ALTER TABLE jobs.market_order DROP CONSTRAINT market_failure;
ALTER TABLE jobs.market_order ADD CONSTRAINT market_failure CHECK (failure IS NULL OR (state='failed' AND failure IN
  ('unfunded','rejected','unreadable','oversized','late','tariff','balance','rates','account','busy',
   'expired','revoked','undelivered','declined')));
ALTER TABLE jobs.keyword_order DROP CONSTRAINT keyword_failure;
ALTER TABLE jobs.keyword_order ADD CONSTRAINT keyword_failure CHECK (failure IS NULL OR
 (state='blocked' AND failure IN ('tariff','balance','rates','account','busy','expired','revoked','declined'))
 OR (state='failed' AND failure='declined'));
DO $change$
DECLARE target constant regprocedure:='jobs.keyword_order_failure(uuid,text)'; source text:=pg_get_functiondef(target);
 prior constant text:=$old$state='blocked' AND sent_at IS NULL$old$;
BEGIN
 IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
 EXECUTE replace(source,prior,$new$(state='blocked' AND sent_at IS NULL
   OR reason='declined' AND state='failed' AND EXISTS(SELECT FROM billing.connect_receipt r
     WHERE r.order_id=oid AND r.charged=0 AND r.delivered=0 AND r.supplier_task IS NULL AND r.cost_usd='0'))$new$);
END $change$;

-- ---- What the operator sees ------------------------------------------------
-- The limit of the link that is used up, NULL while something is left.
CREATE FUNCTION billing.connect_limit_reached(g billing.connect_grant,at_ms bigint) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN coalesce(sum(coalesce(o.charged,o.maximum)),0)>=g.monthly_limit THEN 'month'
  WHEN coalesce(sum(coalesce(o.charged,o.maximum)) FILTER(WHERE o.accepted_at/86400000=at_ms/86400000),0)>=g.daily_limit THEN 'day' END
 FROM billing.connect_order o WHERE o.accepted_at>=billing.month_start(at_ms)
$$;
CREATE FUNCTION billing.connect_local_view() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000); from_ms bigint:=billing.month_start(at_ms);
 g billing.connect_grant; l billing.connect_local; own jsonb;
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO g FROM billing.connect_grant WHERE side='local' AND term=2 ORDER BY revoked_at IS NULL DESC,revoked_at DESC,issued_at DESC LIMIT 1;
 SELECT * INTO l FROM billing.connect_local WHERE grant_id=g.id;
 SELECT CASE WHEN p.kind IS NOT NULL THEN p.settings ELSE x.profile->'settings' END INTO own FROM (SELECT) z
  LEFT JOIN app.provider_setting p ON p.kind='dataforseo' AND NOT app.connect_login(p.settings->>'login')
  LEFT JOIN app.provider_shelf x ON x.source='own_key';
 RETURN jsonb_build_object('at',at_ms,'mode',app.service_mode(),
  'link',CASE WHEN g.id IS NOT NULL THEN jsonb_build_object('id',g.id,'payer',g.label,
    'state',CASE WHEN g.revoked_at IS NOT NULL THEN 'ended' WHEN g.peer_epoch<>app.config('epoch')::uuid THEN 'restored'
      ELSE coalesce(l.status->>'state','active') END,
    'ended',g.ended,'since',g.issued_at,'contactAt',l.status_at,'availableCents',l.status->'availableCents','stopped',CASE WHEN l.status->'sellableCents'='0'::jsonb THEN 'sales' ELSE coalesce(l.status->>'stopped',billing.connect_limit_reached(g,at_ms)) END,'fundsUrl',l.status->'fundsUrl',
    'monthlyLimit',g.monthly_limit,'payerLimit',coalesce(l.status->'monthlyLimit',to_jsonb(g.monthly_limit)),
    'products',coalesce((SELECT jsonb_agg(DISTINCT p->>'product') FROM jsonb_array_elements(l.status->'products') p
       WHERE billing.connect_offered(l.status,p->>'product')),'[]')) END,
  'monthCents',(SELECT coalesce(sum(coalesce(charged,maximum)),0) FROM billing.connect_order WHERE accepted_at>=from_ms),
  'waiting',(SELECT count(*) FROM billing.connect_order WHERE state='open'),
  'organizations',CASE WHEN g.id IS NULL OR g.revoked_at IS NOT NULL THEN '[]'::jsonb ELSE (SELECT coalesce(jsonb_agg(jsonb_build_object('id',o.id,'name',o.name,
     'limit',s.monthly_limit,'revision',coalesce(s.revision,0),'usedCents',(SELECT coalesce(sum(coalesce(c.charged,c.maximum)),0)
       FROM billing.connect_order c WHERE c.organization_id=o.id AND c.accepted_at>=from_ms)) ORDER BY o.name,o.id),'[]')
    FROM app.organization o LEFT JOIN billing.connect_share s ON s.grant_id=g.id AND s.organization_id=o.id) END,
  'uses',(SELECT coalesce(jsonb_object_agg(u.product,u.cents),'{}') FROM (SELECT product,sum(coalesce(charged,maximum)) AS cents
     FROM billing.connect_order WHERE accepted_at>=from_ms GROUP BY product) u),
  'sources',jsonb_build_object('data',jsonb_build_object('source',app.supply_source('data'),
     'revision',coalesce((SELECT revision FROM app.supply_setting WHERE area='data'),0),'login',own->>'login')));
END $$;
-- The balance in the header, for the same people who may see an own supplier account.
CREATE FUNCTION billing.connect_local_balance(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('availableCents',(l.status->>'availableCents')::integer,'checkedAt',l.status_at)
 FROM billing.connect_local l JOIN billing.connect_grant g ON g.id=l.grant_id AND g.side='local' AND g.term=2 AND g.revoked_at IS NULL
 WHERE billing.supplier_balance_visible(team) AND l.status->>'availableCents' IS NOT NULL
$$;
CREATE FUNCTION billing.connect_local_orders(before_ms bigint,count integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'organization',o.name,'product',t.product,'state',t.state,'maximumCents',t.maximum,
    'chargedCents',t.charged,'acceptedAt',t.accepted_at) ORDER BY t.accepted_at DESC,t.id),'[]')
  FROM (SELECT * FROM billing.connect_order WHERE before_ms IS NULL OR accepted_at<before_ms ORDER BY accepted_at DESC,id LIMIT least(count,5000)) t
   JOIN app.organization o ON o.id=t.organization_id);
END $$;

-- The choice of the source and the stored link now move the account as well.
ALTER FUNCTION app.set_supply_source(text,text,integer) RENAME TO choose_supply_source;
CREATE FUNCTION app.set_supply_source(wanted text,choice text,expected integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE outcome text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.supply_source'));
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
 outcome:=app.choose_supply_source(wanted,choice,expected);
 IF outcome='changed' THEN PERFORM app.apply_supply(); END IF;
 RETURN outcome;
END $$;
CREATE FUNCTION billing.connect_local_begun() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO billing.connect_local(grant_id,key_at) SELECT c.grant_id,c.created_at FROM billing.connect_credential c WHERE c.key_hash=NEW.key_hash
  ON CONFLICT(grant_id) DO UPDATE SET next_key=NULL,key_at=excluded.key_at,cap=NULL,confirmed_epoch=NULL,
    status=NULL,status_at=NULL,left_at=NULL
   WHERE billing.connect_local.next_key IS NULL OR billing.connect_local.next_key->>'keyHash'<>NEW.key_hash;
 RETURN NULL;
END $$;
CREATE TRIGGER connect_local_begun AFTER INSERT ON billing.connect_secret FOR EACH ROW EXECUTE FUNCTION billing.connect_local_begun();

-- The former buyer side can return to a normal self-host and then connect with
-- a lasting link. Nothing may be open and its pairing must have ended. Every
-- other change of the role stays impossible.
-- Only these places change. Other checks for open purchases stay in the function.
DO $change$
DECLARE target constant regprocedure:='app.guard_service_mode()'; source text:=pg_get_functiondef(target); step record;
BEGIN
 FOR step IN SELECT * FROM (VALUES
  ($old$BEGIN$old$,$new$DECLARE back boolean:=OLD.service_mode='connect-local' AND NEW.service_mode='selfhost';
BEGIN$new$),
  ($old$OLD.service_mode<>'selfhost'$old$,$new$(OLD.service_mode<>'selfhost' AND NOT back)$new$),
  ($old$NEW.service_mode NOT IN ('connect-local','connect-cloud')$old$,$new$(NEW.service_mode NOT IN ('connect-local','connect-cloud') AND NOT back)$new$),
  ($old$EXISTS(SELECT FROM billing.connect_grant WHERE price_version>1)$old$,$new$(back AND EXISTS(SELECT FROM jobs.agent_run WHERE state IN ('queued','running','claimed')))
    OR EXISTS(SELECT FROM billing.connect_grant WHERE price_version>1 AND NOT (back AND term=1 AND revoked_at IS NOT NULL))$new$)
 ) steps(prior,replacement) LOOP
   IF cardinality(string_to_array(source,step.prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',target,step.prior; END IF;
   source:=replace(source,step.prior,step.replacement);
 END LOOP;
 EXECUTE source;
END $change$;

REVOKE ALL ON FUNCTION app.connect_login(text),app.connect_active(),app.guard_connect_setting(),billing.connect_offered(jsonb,text),app.apply_supply(),
 app.provider_former(),billing.connect_bought(uuid),app.provider_view(),app.provider_view_all(),billing.connect_left(uuid,bigint),
 billing.remaining_before_connect(uuid,uuid,uuid,bigint,bigint),billing.direct_remaining(uuid,uuid,uuid,bigint,bigint),billing.spent_before_connect(bigint),
 billing.installation_direct_spent(bigint),billing.record_connect_order(),billing.connect_orders_due(),billing.connect_order_settle(uuid,uuid,integer,text),
 billing.connect_attempt_store(uuid,text,text,bigint),billing.connect_attempt_read(),billing.connect_attempt_drop(uuid),billing.connect_local_runtime(uuid),
 billing.connect_local_status(uuid,jsonb),billing.connect_local_left(uuid),billing.connect_local_next(uuid,jsonb),billing.connect_local_rotated(uuid,text),billing.connect_local_confirm(uuid),
 billing.connect_local_end(uuid),billing.connect_local_cap(uuid,integer),billing.connect_local_view(),billing.connect_local_orders(bigint,integer),
 billing.connect_limit_reached(billing.connect_grant,bigint),billing.connect_local_balance(uuid),app.choose_supply_source(text,text,integer),app.set_supply_source(text,text,integer),billing.connect_local_begun() FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_bought(uuid) TO cf_worker;
GRANT EXECUTE ON FUNCTION app.provider_former(),billing.connect_local_runtime(uuid),billing.connect_local_status(uuid,jsonb),
 billing.connect_local_left(uuid) TO cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_local_balance(uuid),billing.connect_attempt_store(uuid,text,text,bigint),billing.connect_attempt_read(),billing.connect_attempt_drop(uuid),
 billing.connect_local_confirm(uuid),billing.connect_local_end(uuid),billing.connect_local_cap(uuid,integer),billing.connect_local_view(),
 billing.connect_local_orders(bigint,integer),app.set_supply_source(text,text,integer) TO cf_app;
GRANT EXECUTE ON FUNCTION billing.connect_orders_due(),billing.connect_order_settle(uuid,uuid,integer,text),billing.connect_local_next(uuid,jsonb),
 billing.connect_local_rotated(uuid,text) TO cf_worker;
