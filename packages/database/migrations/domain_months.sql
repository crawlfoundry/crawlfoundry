-- Monthly histories from observations, one lock against double purchases
-- (19 Dec 2026, docs/adr/0011-domain-profile.md). A monthly history that went
-- stale only buys the months after its newest stored month. Readers get the
-- series composed from every observation of the customer, the newest fetch of a
-- month wins. Confirming a purchase checks open and same-day orders of the whole
-- customer, also for a refresh, and a scheduled snapshot reuses a copy of the day.

-- The rows of a monthly history up to the month before `upto`, composed from the
-- figures of every observation of the profile. The newest observation that
-- measured a month gives all its values. Simulated and real data never mix.
CREATE FUNCTION data.domain_history_rows(pid uuid,mod text,mk text,sim boolean,upto text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH points AS (
   SELECT DISTINCT ON (m.day) m.day,m.observation_id
   FROM data.domain_observation o
   JOIN data.domain_profile p ON p.id=o.profile_id
   JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
   JOIN data.domain_metric m ON m.observation_id=o.id
   WHERE o.profile_id=pid AND o.module=mod AND mod IN ('history','linkHistory') AND o.market_key=mk
     AND o.erased_at IS NULL AND coalesce(o.simulated,false)=sim AND left(m.day,7)<left(upto,7)
   ORDER BY m.day,o.observed_day DESC,o.fetched_at DESC,o.id
 ), recent AS (SELECT * FROM points ORDER BY day DESC LIMIT 120)
 SELECT jsonb_agg(x.row ORDER BY x.day) FROM (
   SELECT r.day,CASE WHEN mod='history' THEN jsonb_build_object('month',r.day)||(
       SELECT jsonb_object_agg(g.segment,g.fields) FROM (
         SELECT split_part(m.metric,'.',2) AS segment,jsonb_object_agg(split_part(m.metric,'.',3),m.value) AS fields
         FROM data.domain_metric m WHERE m.observation_id=r.observation_id AND m.day=r.day
           AND m.metric ~ '^history\.(organic|paid)\.[A-Za-z0-9_]+$' GROUP BY 1) g)
     ELSE jsonb_build_object('date',r.day)||(
       SELECT jsonb_object_agg(split_part(m.metric,'.',2),m.value)
       FROM data.domain_metric m WHERE m.observation_id=r.observation_id AND m.day=r.day
         AND m.metric ~ '^linkHistory\.[A-Za-z0-9_]+$') END AS row
   FROM recent r
 ) x WHERE x.row IS NOT NULL
$$;

-- A saved history as readers see it: its own rows replaced by the composed series.
CREATE FUNCTION data.domain_history_body(pid uuid,mod text,mk text,sim boolean,body jsonb) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN mod IN ('history','linkHistory') AND jsonb_typeof(rows)='array'
     AND jsonb_array_length(rows)>=jsonb_array_length(coalesce(body#>'{report,rows}','[]'::jsonb)) THEN
   jsonb_set(body,'{report,rows}',rows)
   ||CASE WHEN jsonb_typeof(body->'total')='number'
     THEN jsonb_build_object('total',greatest((body->>'total')::integer,jsonb_array_length(rows))) ELSE '{}'::jsonb END
   ELSE body END
 FROM (SELECT data.domain_history_rows(pid,mod,mk,sim,body->>'date') AS rows) x
$$;

-- Same as domain_profile.sql, with monthly histories composed from the profile.
CREATE OR REPLACE FUNCTION data.domain_documents(w uuid,targets text[],kinds text[],upto text,per integer)
RETURNS TABLE(workspace_id uuid,id uuid,kind text,body jsonb,updated_at bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH v AS MATERIALIZED (SELECT * FROM data.domain_visible(w)),
 ranked AS (
   SELECT d.workspace_id,d.id,d.kind,d.body,d.updated_at,o.profile_id,o.module,o.market_key,o.simulated,
     row_number() OVER (
     PARTITION BY p.domain,o.kind,o.module,o.rival,o.domains,o.market_key
     ORDER BY o.observed_day DESC,d.updated_at DESC,(o.workspace_id=w) DESC,d.id) AS n
   FROM v JOIN data.domain_profile p ON p.organization_id=v.organization_id AND p.customer_id=v.customer_id
     AND p.domain=ANY(targets)
   JOIN data.domain_observation o ON o.profile_id=p.id AND o.kind=ANY(kinds) AND o.erased_at IS NULL
     AND o.compacted_at IS NULL AND o.observed_day<=upto
   JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
   JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id AND d.kind=o.kind
   WHERE CASE WHEN data.domain_feature(o.module)='backlinks' THEN v.links ELSE v.words END
     AND cardinality(targets) BETWEEN 1 AND 20 AND per BETWEEN 1 AND 200
 )
 SELECT r.workspace_id,r.id,r.kind,
   CASE WHEN r.module IN ('history','linkHistory')
     THEN data.domain_history_body(r.profile_id,r.module,r.market_key,coalesce(r.simulated,false),r.body)
     ELSE r.body END,
   r.updated_at FROM ranked r WHERE r.n<=per
 ORDER BY r.body->>'date' DESC,r.updated_at DESC,r.id
$$;

-- The first and last stored month of a monthly history the website may see.
-- A purchase then only asks for the months after the last one.
CREATE FUNCTION data.domain_months(w uuid,target text,mod text,market text,sim boolean)
RETURNS TABLE(first_month text,last_month text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT min(left(m.day,7)),max(left(m.day,7))
 FROM data.domain_seen(w,target) o JOIN data.domain_metric m ON m.observation_id=o.id
 WHERE mod IN ('history','linkHistory') AND o.module=mod AND o.market_key=market
   AND o.erased_at IS NULL AND coalesce(o.simulated,false)=sim
$$;

-- Same as market_dataforseo.sql. An open order or one settled since the quote
-- blocks the purchase on every website of the customer, and a refresh still
-- reuses a copy bought today. So no purchase path pays twice.
CREATE OR REPLACE FUNCTION jobs.accept_market(w uuid,confirmed jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; who text:=app.config('actor'); oid uuid:=(confirmed->>'id')::uuid;
 j jobs.market_order; at_ms bigint;
BEGIN
 IF app.config('market_request') IS DISTINCT FROM oid::text OR oid IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM jobs.request r WHERE r.organization_id=team AND r.actor='user:'||who AND r.command='market.order'
   AND r.key=oid AND NOT r.rejected AND r.operation_id IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.market_order WHERE id=oid AND workspace_id=w AND organization_id=team AND actor=who;
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 PERFORM billing.lock_parents(w,team,j.customer_id,who);
 PERFORM app.lock_module(w,data.document_module(j.kind));
 PERFORM app.lock_management(w,false);
 SELECT * INTO j FROM jobs.market_order WHERE id=oid FOR UPDATE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF NOT FOUND OR j.state<>'quoted' OR j.epoch<>app.config('epoch')::uuid OR j.expires_at<=at_ms
   OR (j.plan ? 'pricing' AND j.created_at/86400000<>at_ms/86400000)
   OR j.access_stamp IS DISTINCT FROM app.config('stamp') OR j.modules_stamp IS DISTINCT FROM app.module_stamp(team)
   OR j.session_hash IS DISTINCT FROM app.session_digest()
   OR confirmed IS DISTINCT FROM (jsonb_build_object('id',j.id,'confirmed',true,
      'priceVersion',j.price_version,'maximumCents',j.price) ||
      CASE WHEN j.plan ? 'pricing' THEN jsonb_build_object(
        'externalUsd',j.plan#>>'{pricing,externalUsd}') ELSE '{}'::jsonb END)
   OR EXISTS(SELECT FROM jobs.market_order o WHERE o.organization_id=team AND o.customer_id=j.customer_id
       AND o.purchase_key=j.purchase_key AND o.id<>j.id
       AND (o.state IN ('queued','checking','unresolved') OR o.settled_at>=j.created_at))
   OR jobs.reusable_market(w,CASE WHEN (j.plan->>'refresh')::boolean
       THEN j.plan||'{"sameDay":true}'::jsonb ELSE j.plan END) IS NOT NULL
   THEN RETURN 'conflict'; END IF;
 IF jobs.market_available(w,team,j.customer_id,who,j.plan,at_ms)<j.price OR NOT billing.market_reserve(j,at_ms) THEN
   UPDATE jobs.request SET rejected=true WHERE organization_id=team AND actor='user:'||who AND command='market.order' AND key=oid;
   RETURN 'denied';
 END IF;
 UPDATE jobs.market_order SET state='queued',accepted_at=at_ms,next_check_at=at_ms WHERE id=oid;
 UPDATE jobs.request SET operation_id=oid WHERE organization_id=team AND actor='user:'||who AND command='market.order' AND key=oid;
 RETURN 'accepted';
END $$;

-- Same as market_series.sql. A scheduled snapshot checks open and recent orders of the
-- whole customer and takes a copy another website of the customer bought that day.
CREATE OR REPLACE FUNCTION jobs.next_market_series(w uuid,team uuid,client uuid,profile_key text) RETURNS jsonb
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
   -- Another website of the customer already buys or bought this module today:
   -- its copy serves this date through the profile, nothing is charged twice.
   ELSIF EXISTS(SELECT FROM jobs.market_order o WHERE o.organization_id=team AND o.customer_id=client
       AND o.workspace_id<>w AND o.purchase_key=c.plan->>'key' AND o.state IN ('queued','checking','unresolved'))
     OR jobs.reusable_market(w,jobs.series_plan(c,slot)||'{"sameDay":true}'::jsonb) IS NOT NULL THEN
     NULL;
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

REVOKE ALL ON FUNCTION data.domain_history_rows(uuid,text,text,boolean,text),
 data.domain_history_body(uuid,text,text,boolean,jsonb),data.domain_months(uuid,text,text,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.domain_months(uuid,text,text,text,boolean) TO cf_app;
