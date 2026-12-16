ALTER TABLE jobs.market_series FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.market_series TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON jobs.market_series FROM PUBLIC,cf_app,cf_worker;

-- An approval survives a browser logout, never an installation restore,
-- customer reassignment, membership change or disabled domain feature.
CREATE FUNCTION jobs.series_authorized(c jobs.market_series) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.epoch=app.config('epoch')::uuid AND EXISTS(
   SELECT FROM app.authority(c.actor,c.workspace_id) p JOIN app.organization o ON o.id=p.org
   JOIN app.membership m ON m.organization_id=p.org AND m.user_id=c.actor CROSS JOIN app.installation i
   WHERE p.site=c.workspace_id AND p.org=c.organization_id AND p.customer=c.customer_id
     AND p.writable AND p.stamp=c.access_stamp AND i.enabled AND m.active
     AND (m.role IN ('owner','admin') OR m.level='manage')
     AND c.modules_stamp=app.module_stamp(p.org)
     AND NOT data.document_module('domainSnapshot')=ANY(i.disabled_modules||o.disabled_modules))
$$;

CREATE FUNCTION jobs.end_market_series() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE jobs.market_series SET state='ended',reason=NULL,next_at=NULL,
    consent=gen_random_uuid(),version=version+1
 WHERE workspace_id=OLD.id AND customer_id=OLD.customer_id AND state NOT IN ('quoted','ended');
 DELETE FROM jobs.market_series WHERE workspace_id=OLD.id AND state='quoted';
 RETURN NEW;
END $$;
CREATE TRIGGER end_market_series AFTER UPDATE OF customer_id,organization_id ON app.workspace
 FOR EACH ROW WHEN ((OLD.customer_id,OLD.organization_id) IS DISTINCT FROM (NEW.customer_id,NEW.organization_id))
 EXECUTE FUNCTION jobs.end_market_series();

-- One fixed ceiling per slot, including missed dates. Each slot can create
-- at most one order. The exact USD total is independent of EUR rounding.
CREATE FUNCTION jobs.series_ceiling(c jobs.market_series) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('totalCents',(c.plan->>'maximumCents')::integer*cardinality(c.slots),
   'totalExternalUsd',trim_scale((c.plan#>>'{pricing,externalUsd}')::numeric*cardinality(c.slots))::text)
$$;

CREATE FUNCTION jobs.series_summary(c jobs.market_series,profile_key text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'id',c.id,'version',c.version,'workspaceId',c.workspace_id,'selection',c.plan->'selection',
   'cadence',c.cadence,'firstAt',c.slots[1],'slots',c.slots,'nextAt',c.next_at,
   'maximumRuns',cardinality(c.slots),'admitted',count(j.id),'state',c.state,'reason',c.reason,
   'canResume',(c.state IN ('paused','blocked') AND c.actor=app.config('actor') AND c.profile=profile_key
     AND c.slots[cardinality(c.slots)]>now_ms AND jobs.series_authorized(c)) IS TRUE,
   'host',c.plan->'host','simulated',c.plan->'simulated','rows',c.plan->'rows',
   'priceVersion',c.plan->'priceVersion','maximumCents',c.plan->'maximumCents',
   'availableCents',jobs.market_available(c.workspace_id,c.organization_id,c.customer_id,app.config('actor'),c.plan,now_ms),
   'validUntil',c.plan->'validUntil','expiresAt',c.expires_at,
   'runs',coalesce(jsonb_agg(jsonb_build_object('scheduledAt',j.scheduled_at,
       'order',jobs.latest_market(c.workspace_id,j.kind,j.purchase_key,j.id))
       ORDER BY j.scheduled_at DESC) FILTER(WHERE j.id IS NOT NULL),'[]'::jsonb))
   || jobs.series_ceiling(c)
   || CASE WHEN c.plan ? 'pricing' THEN jsonb_build_object('pricing',c.plan->'pricing') ELSE '{}'::jsonb END
   || CASE WHEN c.replace_id IS NOT NULL THEN jsonb_build_object('replace',
      jsonb_build_object('id',c.replace_id,'version',c.replace_version)) ELSE '{}'::jsonb END
 FROM (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS now_ms) clock
 LEFT JOIN jobs.market_order j ON j.series_id=c.id AND j.workspace_id=c.workspace_id
   AND j.organization_id=c.organization_id AND j.customer_id=c.customer_id AND j.epoch=c.epoch
   AND j.accepted_at IS NOT NULL
 GROUP BY now_ms
$$;

CREATE FUNCTION jobs.market_series_page(w uuid,p integer,profile_key text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH visible AS MATERIALIZED (
   SELECT c AS item,c.created_at,c.id FROM jobs.market_series c JOIN app.workspace a ON a.id=w
   WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND w=app.module_site(data.document_module('domainSnapshot'),false) AND c.workspace_id=w
     AND c.customer_id=a.customer_id AND c.organization_id=a.organization_id
     AND c.organization_id=app.config('org')::uuid AND c.epoch=app.config('epoch')::uuid
     AND app.preferences(w)->>'canManage'='true' AND c.state<>'quoted'
 )
 SELECT jsonb_build_object('workspaceId',w,'total',(SELECT count(*) FROM visible),
   'items',coalesce((SELECT jsonb_agg(jobs.series_summary(v.item,profile_key)
     ORDER BY v.created_at DESC,v.id) FROM (SELECT * FROM visible ORDER BY created_at DESC,id
      OFFSET 30*(greatest(1,least(p,9999))-1) LIMIT 30) v),'[]'::jsonb))
$$;

CREATE FUNCTION jobs.quote_market_series(w uuid,request jsonb,terms jsonb,profile_key text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c jobs.market_series; team uuid:=app.config('org')::uuid; who text:=app.config('actor');
 n integer:=(request->>'maximumRuns')::integer; cadence_name text:=request->>'cadence';
 client uuid; first_ms bigint; at_ms bigint; dates bigint[]; valid bigint:=(terms->>'validUntil')::bigint;
BEGIN
 PERFORM app.lock_module(w,data.document_module('domainSnapshot'));
 PERFORM app.lock_management(w,false);
 SELECT customer_id INTO STRICT client FROM app.workspace WHERE id=w AND organization_id=team;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 first_ms:=coalesce((request->>'firstAt')::bigint,at_ms);
 IF (n BETWEEN 2 AND 12 AND cadence_name IN ('weekly','monthly') AND first_ms>=at_ms AND first_ms<valid
    AND terms#>>'{selection,kind}'='domainSnapshot' AND terms->'refresh'='true'::jsonb
    AND terms->'selection'=((request->'selection')||'{"page":1}'::jsonb)
    AND (NOT request ? 'rows' OR request->'rows'=terms->'rows')
    AND (terms->>'maximumCents')::int BETWEEN 1 AND 1000000
    AND (terms->'simulated'='false'::jsonb OR (terms->'simulated'='true'::jsonb AND billing.test_profile())))
    IS NOT TRUE THEN RETURN '"invalid_request"'::jsonb; END IF;
 dates:=ARRAY[first_ms];
 FOR ix IN 2..n LOOP
   dates:=array_append(dates,jobs.campaign_after(first_ms,cadence_name,dates[ix-1]));
 END LOOP;
 IF dates[n]>=valid THEN RETURN '"invalid_request"'::jsonb; END IF;
 DELETE FROM jobs.market_series WHERE workspace_id=w AND state='quoted' AND expires_at<=at_ms;
 IF (SELECT count(*) FROM jobs.market_series WHERE workspace_id=w AND actor=who AND state='quoted')>=30
   THEN RETURN '"limit_reached"'::jsonb; END IF;
 SELECT * INTO c FROM jobs.market_series WHERE workspace_id=w AND organization_id=team AND customer_id=client
   AND epoch=app.config('epoch')::uuid AND state IN ('active','paused','blocked') AND plan->>'key'=terms->>'key';
 IF (c.id,c.version) IS DISTINCT FROM ((request#>>'{replace,id}')::uuid,(request#>>'{replace,version}')::integer)
    THEN RETURN '"conflict"'::jsonb; END IF;
 INSERT INTO jobs.market_series(id,workspace_id,organization_id,customer_id,epoch,actor,
   access_stamp,modules_stamp,session_hash,profile,plan,cadence,slots,created_at,expires_at,state,replace_id,replace_version)
 VALUES(gen_random_uuid(),w,team,client,app.config('epoch')::uuid,who,
   app.config('stamp'),app.module_stamp(team),app.session_digest(),profile_key,terms,cadence_name,dates,
   at_ms,least(at_ms+300000,valid),'quoted',c.id,c.version) RETURNING * INTO c;
 RETURN jobs.series_summary(c,profile_key);
END $$;

CREATE FUNCTION jobs.change_market_series(w uuid,cmd jsonb,profile_key text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c jobs.market_series; previous jobs.market_series; op text:=cmd->>'action';
 at_ms bigint; next_ms bigint; status text;
BEGIN
 PERFORM app.lock_module(w,data.document_module('domainSnapshot'));
 PERFORM app.lock_management(w,false);
 SELECT x.* INTO c FROM jobs.market_series x JOIN app.workspace a ON a.id=w
   WHERE x.id=(cmd->>'id')::uuid AND x.version=(cmd->>'version')::int
     AND x.workspace_id=w AND x.organization_id=app.config('org')::uuid AND x.organization_id=a.organization_id
     AND x.customer_id=a.customer_id AND x.epoch=app.config('epoch')::uuid FOR UPDATE OF x;
 IF NOT FOUND THEN RETURN '"conflict"'::jsonb; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF op='pause' AND c.state='active' THEN status:='paused';
 ELSIF op='end' AND c.state NOT IN ('quoted','ended') THEN status:='ended';
 ELSIF op IN ('start','resume') THEN
   IF c.actor IS DISTINCT FROM app.config('actor') OR jobs.series_authorized(c) IS NOT TRUE
     OR c.profile IS DISTINCT FROM profile_key OR at_ms>=(c.plan->>'validUntil')::bigint
     OR cmd IS DISTINCT FROM (jsonb_build_object('id',c.id,'version',c.version,'action',op,'confirmed',true)
         ||jobs.series_ceiling(c)) THEN RETURN '"conflict"'::jsonb; END IF;
   IF jobs.market_available(w,c.organization_id,c.customer_id,c.actor,c.plan,at_ms)<(c.plan->>'maximumCents')::integer
     THEN RETURN '"limit_reached"'::jsonb; END IF;
   IF op='start' THEN
     IF c.state<>'quoted' OR c.expires_at<=at_ms OR c.session_hash IS DISTINCT FROM app.session_digest()
       THEN RETURN '"conflict"'::jsonb; END IF;
     SELECT * INTO previous FROM jobs.market_series x WHERE x.workspace_id=w AND x.customer_id=c.customer_id
       AND x.organization_id=c.organization_id AND x.epoch=c.epoch AND x.plan->>'key'=c.plan->>'key'
       AND x.state IN ('active','paused','blocked') FOR UPDATE;
     IF (previous.id,previous.version) IS DISTINCT FROM (c.replace_id,c.replace_version)
       THEN RETURN '"conflict"'::jsonb; END IF;
     UPDATE jobs.market_series SET state='ended',reason=NULL,next_at=NULL,
       consent=gen_random_uuid(),version=version+1 WHERE id=previous.id;
     next_ms:=c.slots[1];
   ELSE
     IF c.state NOT IN ('paused','blocked') THEN RETURN '"conflict"'::jsonb; END IF;
     SELECT min(slot) INTO next_ms FROM unnest(c.slots) slot WHERE slot>at_ms;
     IF next_ms IS NULL THEN RETURN '"conflict"'::jsonb; END IF;
   END IF;
   status:='active';
 ELSE RETURN '"conflict"'::jsonb; END IF;
 UPDATE jobs.market_series SET state=status,next_at=next_ms,reason=NULL,
    consent=gen_random_uuid(),version=version+1 WHERE id=c.id RETURNING * INTO c;
 PERFORM app.changed(w);
 RETURN jobs.series_summary(c,profile_key);
END $$;

-- The confirmed standard snapshot moves with the UTC slot. All other
-- selection and tariff fields, including quantity and exchange rate, stay fixed.
CREATE FUNCTION jobs.series_plan(c jobs.market_series,slot bigint) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_set(c.plan,'{selection}',(c.plan->'selection')||jsonb_build_object('from',d,'to',d))
 FROM (SELECT to_char(to_timestamp(slot/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD') AS d) dt
$$;

-- An individual order still needs its live session. A scheduled order uses
-- a revocable approval for this exact actor, slot and purchase instead.
CREATE OR REPLACE FUNCTION jobs.market_allowed(j jobs.market_order) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF j.series_id IS NOT NULL THEN
   RETURN EXISTS(SELECT FROM jobs.market_series c WHERE c.id=j.series_id
     AND c.workspace_id=j.workspace_id AND c.organization_id=j.organization_id AND c.customer_id=j.customer_id
     AND c.actor=j.actor AND c.epoch=j.epoch AND c.state IN ('active','complete')
     AND c.consent::text=j.session_hash AND j.scheduled_at=ANY(c.slots)
     AND j.plan=jobs.series_plan(c,j.scheduled_at) AND j.kind='domainSnapshot'
     AND j.price=(c.plan->>'maximumCents')::int AND j.price_version=(c.plan->>'priceVersion')::int
     AND j.purchase_key=c.plan->>'key' AND j.scope_key=c.plan->>'scope' AND jobs.series_authorized(c));
 END IF;
 PERFORM FROM auth.session s JOIN app.membership m ON m.user_id=s."userId" AND m.organization_id=j.organization_id
   WHERE s."userId"=j.actor AND encode(sha256(convert_to(s.id,'UTF8')),'hex')=j.session_hash
     AND s."expiresAt">clock_timestamp() AND m.active AND (m.role IN ('owner','admin') OR m.level='manage')
   FOR SHARE OF s,m;
 IF NOT FOUND THEN RETURN false; END IF;
 RETURN EXISTS(SELECT FROM app.authority(j.actor,j.workspace_id) p JOIN app.organization o ON o.id=p.org
   CROSS JOIN app.installation i WHERE p.site=j.workspace_id AND p.org=j.organization_id
     AND p.customer=j.customer_id AND p.writable AND p.stamp=j.access_stamp AND i.enabled
     AND j.modules_stamp=app.module_stamp(p.org)
     AND NOT data.document_module(j.kind)=ANY(i.disabled_modules||o.disabled_modules));
END $$;

-- Use the same parent locks, market order, admission trigger, hold and
-- pg-boss delivery as an interactive purchase. Missed dates never move.
CREATE FUNCTION jobs.next_market_series(w uuid,team uuid,client uuid,profile_key text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c jobs.market_series; j jobs.market_order; at_ms bigint; slot bigint; next_ms bigint;
 failure text; price_limit integer; result jsonb:='false'::jsonb;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR app.ready() IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtext('cf.market.timer'),hashtext(w::text)) THEN RETURN NULL; END IF;
 SELECT * INTO c FROM jobs.market_series WHERE workspace_id=w AND organization_id=team AND customer_id=client
   AND state='active' AND next_at<=extract(epoch FROM clock_timestamp())*1000 AND epoch=app.config('epoch')::uuid
   ORDER BY next_at,id LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||w,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,client,c.actor);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT x.* INTO c FROM jobs.market_series x WHERE x.id=c.id AND x.state='active'
   AND x.workspace_id=w AND x.organization_id=team AND x.customer_id=client AND x.epoch=app.config('epoch')::uuid
   AND x.next_at<=at_ms FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT max(d) FILTER(WHERE d<=at_ms),min(d) FILTER(WHERE d>at_ms)
   INTO slot,next_ms FROM unnest(c.slots) d WHERE d>=c.next_at;
 price_limit:=(c.plan->>'maximumCents')::integer;
 IF jobs.series_authorized(c) IS NOT TRUE THEN failure:='permission';
 ELSIF c.profile IS DISTINCT FROM profile_key OR (c.plan->>'validUntil')::bigint<=at_ms THEN failure:='rates';
 ELSIF at_ms-slot<300000 AND at_ms/86400000=slot/86400000 THEN
   IF EXISTS(SELECT FROM jobs.market_order o WHERE o.workspace_id=w AND o.customer_id=client AND o.organization_id=team
       AND o.purchase_key=c.plan->>'key' AND (o.state IN ('queued','checking','unresolved')
         OR o.accepted_at>=slot-300000 OR o.settled_at>=slot-300000))
     THEN failure:='overlap';
   ELSIF jobs.market_available(w,team,client,c.actor,c.plan,at_ms)<price_limit THEN failure:='budget';
   ELSE
     INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,
       session_hash,access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,price,price_version,
       created_at,expires_at,series_id,scheduled_at)
     VALUES(gen_random_uuid(),w,team,client,c.epoch,c.actor,c.consent::text,c.access_stamp,c.modules_stamp,
       c.plan->>'scope',c.plan->>'key',jobs.series_plan(c,slot),'domainSnapshot','quoted',price_limit,
       (c.plan->>'priceVersion')::integer,at_ms,
       least(slot+300000,(c.plan->>'validUntil')::bigint,(at_ms/86400000+1)*86400000),c.id,slot)
     RETURNING * INTO j;
     IF billing.market_reserve(j,at_ms) IS NOT TRUE THEN
       DELETE FROM jobs.market_order WHERE id=j.id;
       failure:='budget';
     ELSE
       UPDATE jobs.market_order SET state='queued',accepted_at=at_ms,next_check_at=at_ms WHERE id=j.id;
       result:=jsonb_build_object('id',j.id,'workspaceId',w,'organizationId',team,'v',1);
     END IF;
   END IF;
 END IF;
 UPDATE jobs.market_series SET state=CASE WHEN failure IS NOT NULL THEN 'blocked'
    WHEN next_ms IS NULL THEN 'complete' ELSE 'active' END,reason=failure,
    next_at=CASE WHEN failure IS NULL THEN next_ms END,version=version+1 WHERE id=c.id;
 UPDATE app.workspace SET revision=revision+1 WHERE id=w AND organization_id=team AND customer_id=client;
 PERFORM pg_notify('cf_changes','');
 RETURN result;
END $$;

REVOKE ALL ON FUNCTION jobs.series_authorized(jobs.market_series),jobs.end_market_series(),
 jobs.series_ceiling(jobs.market_series),jobs.series_summary(jobs.market_series,text),
 jobs.series_plan(jobs.market_series,bigint),jobs.market_allowed(jobs.market_order)
 FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.market_series_page(uuid,integer,text),
 jobs.quote_market_series(uuid,jsonb,jsonb,text),jobs.change_market_series(uuid,jsonb,text),
 jobs.next_market_series(uuid,uuid,uuid,text) TO cf_app;
