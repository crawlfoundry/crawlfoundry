-- Local ceilings partition authorization, never Cloud credit. The account,
-- tariff and signing key remain those of the one paired installation.
ALTER TABLE billing.connect_allocation FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.connect_allocation TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON billing.connect_allocation FROM PUBLIC,cf_app,cf_worker;

-- Only the operator who paired this installation can add another organization.
-- An owner can stop spending in their own organization without controlling
-- the other tenants. A stale allocation command cannot undo that revocation.
CREATE FUNCTION billing.connect_allocate(team uuid,stamp text,revision integer,gid uuid,cap integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; g billing.connect_grant; at_ms bigint;
BEGIN
 m:=app.lock_org(team,stamp,revision);
 IF billing.test_profile() OR m.role IS DISTINCT FROM 'owner' OR NOT EXISTS(
    SELECT FROM app.installation WHERE enabled AND service_mode='connect-local') THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid AND side='local' AND epoch=app.config('epoch')::uuid
   AND price_version>1 AND redeemed_at IS NOT NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF cap IS NULL THEN
   UPDATE billing.connect_allocation SET revoked_at=coalesce(revoked_at,at_ms),revoked_by=coalesce(revoked_by,m.user_id)
     WHERE grant_id=gid AND organization_id=team;
   RETURN FOUND;
 END IF;
 IF g.approver IS DISTINCT FROM m.user_id OR billing.connect_valid(g) IS NOT TRUE
    OR cap NOT BETWEEN 1 AND g.daily_limit THEN RETURN false; END IF;
 INSERT INTO billing.connect_allocation(grant_id,organization_id,incarnation,daily_limit,approved_at)
 VALUES(gid,team,m.incarnation,cap,at_ms) ON CONFLICT DO NOTHING;
 RETURN EXISTS(SELECT FROM billing.connect_allocation a WHERE a.grant_id=gid AND a.organization_id=team
   AND a.incarnation=m.incarnation AND a.daily_limit=cap AND a.revoked_at IS NULL);
END $$;
REVOKE ALL ON FUNCTION billing.connect_allocate(uuid,text,integer,uuid,integer) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_allocate(uuid,text,integer,uuid,integer) TO cf_app;

-- The original pairing already authorizes its own organization. A local
-- ceiling may narrow it. Other organizations require a matching active grant.
CREATE FUNCTION billing.connect_ceiling(g billing.connect_grant,team uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN a.grant_id IS NULL AND g.organization_id=team THEN g.daily_limit
   WHEN a.revoked_at IS NULL AND m.user_id IS NOT NULL THEN least(a.daily_limit,g.daily_limit) END
 FROM app.installation i LEFT JOIN billing.connect_allocation a ON a.grant_id=g.id AND a.organization_id=team
 LEFT JOIN app.membership m ON m.organization_id=a.organization_id AND m.user_id=g.approver
   AND m.incarnation=a.incarnation AND m.active AND m.role='owner'
 WHERE i.epoch=g.epoch AND (g.price_version=1 OR i.service_mode='connect-local')
   AND g.side='local' AND g.redeemed_at IS NOT NULL AND billing.connect_valid(g)
$$;
REVOKE ALL ON FUNCTION billing.connect_ceiling(billing.connect_grant,uuid) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION billing.connect_enabled(team uuid,gid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT (team IS NULL OR team=app.config('org')::uuid) AND EXISTS(SELECT FROM billing.connect_grant g
    WHERE g.id=gid AND g.side='local' AND g.redeemed_at IS NOT NULL AND billing.connect_valid(g)
      AND (team IS NULL OR billing.connect_ceiling(g,team) IS NOT NULL))
$$;

-- Include open reservations and unproven dispatches at the confirmed maximum.
-- Count each local order once across all workspaces and grant rotations.
CREATE FUNCTION billing.connect_remaining(g billing.connect_grant,team uuid,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_ceiling(g,team)-coalesce(sum(CASE WHEN j.state='unresolved' THEN j.price
   ELSE coalesce(j.charged,j.price) END),0)
 FROM jobs.keyword_order j WHERE j.organization_id=team AND j.epoch=g.epoch AND j.price_version>1
   AND j.plan#>>'{rates,connectTest}'='true' AND j.accepted_at IS NOT NULL
   AND (j.accepted_at>=at_ms/86400000*86400000 OR j.settled_at IS NULL OR j.state='unresolved')
$$;
REVOKE ALL ON FUNCTION billing.connect_remaining(billing.connect_grant,uuid,bigint) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION billing.connect_local(j jobs.keyword_order) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant;
BEGIN
 SELECT * INTO g FROM billing.connect_grant WHERE id=(j.plan#>>'{rates,accountId}')::uuid AND side='local'
  AND epoch=j.epoch AND price_version=j.price_version AND redeemed_at IS NOT NULL FOR SHARE;
 IF NOT FOUND OR billing.connect_ceiling(g,j.organization_id) IS NULL THEN RETURN false; END IF;
 RETURN j.plan#>>'{quote,channel}'='connect' AND j.plan#>>'{rates,channel}'='connect'
   AND j.plan#>>'{quote,kind}'='metrics' AND j.campaign_id IS NULL AND (CASE WHEN g.price_version=1 THEN
     j.plan#>>'{rates,simulated}'='true' AND j.price=14 AND j.exposure=10
   ELSE j.plan#>>'{rates,simulated}'='false' AND j.plan#>>'{quote,simulated}'='false'
     AND j.plan#>'{rates,direct}' IS NULL AND j.price BETWEEN 1 AND g.daily_limit
     AND j.exposure BETWEEN 1 AND j.price END);
END $$;

-- Existing keyword admission owns the local order, budget counters and
-- request replay. Serialize each organization's ceiling even during rotation.
CREATE OR REPLACE FUNCTION billing.keyword_reserve(j jobs.keyword_order,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF j.plan#>>'{rates,connectTest}' IS DISTINCT FROM 'true' THEN
   RETURN billing.keyword_reserve_direct(j,at_ms);
 END IF;
 IF billing.connect_local(j) IS NOT TRUE THEN RETURN false; END IF;
 IF j.price_version=1 THEN RETURN true; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.connect.allocation'),hashtext(j.organization_id::text));
 RETURN EXISTS(SELECT FROM billing.connect_grant g WHERE g.id=(j.plan#>>'{rates,accountId}')::uuid
   AND billing.connect_remaining(g,j.organization_id,at_ms)>=j.price);
END $$;

-- An offer is advisory. Admission repeats the check under lock. Never expose
-- a remote payer's balance or another tenant's use of the shared grant.
ALTER FUNCTION jobs.keyword_availability(uuid,uuid[]) RENAME TO keyword_base_availability;
REVOKE ALL ON FUNCTION jobs.keyword_base_availability(uuid,uuid[]) FROM PUBLIC,cf_app,cf_worker;
CREATE FUNCTION jobs.keyword_availability(w uuid,selected uuid[])
RETURNS TABLE(offer_id uuid,availability jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.offer_id,CASE WHEN g.id IS NOT NULL AND p.availability->>'reason' IS NULL
   AND (billing.connect_remaining(g,j.organization_id,(p.availability->>'checkedAt')::bigint)>=j.price) IS NOT TRUE
   THEN p.availability||'{"reason":"limit"}'::jsonb ELSE p.availability END
 FROM jobs.keyword_base_availability(w,selected) p
 LEFT JOIN jobs.keyword_order j ON j.id=p.offer_id AND j.workspace_id=w AND j.organization_id=app.config('org')::uuid
   AND j.price_version>1 AND j.plan#>>'{rates,connectTest}'='true'
 LEFT JOIN billing.connect_grant g ON g.id=(j.plan#>>'{rates,accountId}')::uuid
$$;
REVOKE ALL ON FUNCTION jobs.keyword_availability(uuid,uuid[]) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.keyword_availability(uuid,uuid[]) TO cf_app;

-- A profile is initially bound before workspace resolution. Check the actual
-- organization again for reads and reuse, including after local revocation.
CREATE FUNCTION billing.connect_readable(w uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.config('keyword_channel') IS DISTINCT FROM 'connect' OR NOT EXISTS(
   SELECT FROM jobs.keyword_order j WHERE j.workspace_id=w AND j.organization_id=app.config('org')::uuid
     AND j.epoch=app.config('epoch')::uuid AND j.scope_key=app.config('keyword_scope')
     AND j.plan#>>'{rates,connectTest}'='true' AND j.price_version>1
     AND billing.connect_enabled(j.organization_id,(j.plan#>>'{rates,accountId}')::uuid) IS NOT TRUE)
$$;
REVOKE ALL ON FUNCTION billing.connect_readable(uuid) FROM PUBLIC,cf_app,cf_worker;
ALTER FUNCTION jobs.keyword_readable(uuid,uuid) RENAME TO keyword_source_readable;
ALTER FUNCTION jobs.keyword_measurements(uuid,uuid[],text,text,text,integer) RENAME TO keyword_source_measurements;
ALTER FUNCTION data.keyword_metrics(uuid,uuid[],boolean) RENAME TO keyword_source_metrics;
REVOKE ALL ON FUNCTION jobs.keyword_source_readable(uuid,uuid),
 jobs.keyword_source_measurements(uuid,uuid[],text,text,text,integer),
 data.keyword_source_metrics(uuid,uuid[],boolean) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION jobs.keyword_readable(w uuid,oid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.keyword_source_readable(w,oid) AND billing.connect_readable(w)
$$;
CREATE FUNCTION jobs.keyword_measurements(w uuid,ids uuid[],scope text,channel text,metric text,result_depth integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN billing.connect_readable(w)
   THEN jobs.keyword_source_measurements(w,ids,scope,channel,metric,result_depth) ELSE '[]'::jsonb END
$$;
CREATE FUNCTION data.keyword_metrics(w uuid,ids uuid[] DEFAULT NULL,history boolean DEFAULT false)
RETURNS TABLE(keyword_id uuid,kind text,observed_at bigint,source text,value jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.* FROM data.keyword_source_metrics(w,ids,history) r
 WHERE r.source<>'provider' OR (SELECT billing.connect_readable(w))
$$;
-- RLS expressions bind functions by OID. Bind this one to the guarded reader.
ALTER POLICY reading_profile ON data.keyword_reading
 USING (source<>'provider' OR jobs.keyword_readable(workspace_id,order_id));
REVOKE ALL ON FUNCTION jobs.keyword_readable(uuid,uuid),jobs.keyword_measurements(uuid,uuid[],text,text,text,integer),
 data.keyword_metrics(uuid,uuid[],boolean) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.keyword_readable(uuid,uuid),jobs.keyword_measurements(uuid,uuid[],text,text,text,integer),
 data.keyword_metrics(uuid,uuid[],boolean) TO cf_app;

-- A dispatched order retains its historical authority for financial evidence.
-- Current authority is checked separately before publication of measurements.
CREATE OR REPLACE FUNCTION billing.connect_record(oid uuid,w uuid,team uuid,fence integer,proof jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order;
BEGIN
 IF fence IS NULL THEN RAISE insufficient_privilege; END IF;
 j:=jobs.lock_keyword_order(oid,w,team,fence);
 IF j.id IS NULL THEN RETURN false; END IF;
 IF j.sent_at IS NULL OR j.plan#>>'{rates,connectTest}' IS DISTINCT FROM 'true'
    OR j.plan#>>'{rates,accountId}' IS DISTINCT FROM proof->>'grantId'
    OR EXISTS(SELECT FROM jsonb_array_elements(j.tags) WHERE value->>'tag' IS DISTINCT FROM proof->>'fingerprint')
    OR (proof->>'operation')::uuid IS DISTINCT FROM oid OR
      (CASE WHEN j.price_version=1 THEN (proof->>'chargedCents')::integer IN (0,j.price)
       ELSE (proof->>'delivered')::integer BETWEEN 0 AND jsonb_array_length(j.plan->'charges')-1
        AND (proof->>'chargedCents')::integer=(j.plan->'charges'->>((proof->>'delivered')::integer))::integer
        AND proof->>'costUsd'~'^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$'
        AND CASE WHEN proof->>'state'='completed' THEN (proof->>'delivered')::integer>0
          AND pg_input_is_valid(proof->>'supplierTask','uuid')
        ELSE proof->>'state' IN ('denied','failed') AND proof->>'delivered'='0' END END) IS NOT TRUE
    OR NOT EXISTS(SELECT FROM billing.connect_grant WHERE id=(proof->>'grantId')::uuid
      AND side='local' AND epoch=j.epoch AND price_version=j.price_version
      AND (organization_id=team OR EXISTS(SELECT FROM billing.connect_allocation a
        WHERE a.grant_id=(proof->>'grantId')::uuid AND a.organization_id=team
          AND a.approved_at<=j.accepted_at AND (a.revoked_at IS NULL OR j.sent_at<=a.revoked_at))))
 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO billing.connect_receipt(order_id,grant_id,sale_id,fingerprint,charged,settled_at,supplier_task,cost_usd,delivered)
 VALUES(oid,(proof->>'grantId')::uuid,(proof->>'saleId')::uuid,proof->>'fingerprint',
   (proof->>'chargedCents')::integer,(proof->>'settledAt')::bigint,(proof->>'supplierTask')::uuid,
   proof->>'costUsd',(proof->>'delivered')::int)
 ON CONFLICT(order_id) DO NOTHING;
 IF NOT FOUND AND NOT EXISTS(SELECT FROM billing.connect_receipt r WHERE r.order_id=oid
    AND r.grant_id=(proof->>'grantId')::uuid AND r.sale_id=(proof->>'saleId')::uuid
    AND r.fingerprint=proof->>'fingerprint' AND r.charged=(proof->>'chargedCents')::integer
    AND r.supplier_task IS NOT DISTINCT FROM (proof->>'supplierTask')::uuid
    AND r.cost_usd IS NOT DISTINCT FROM proof->>'costUsd' AND r.delivered IS NOT DISTINCT FROM (proof->>'delivered')::int
    AND r.settled_at=(proof->>'settledAt')::bigint) THEN RAISE insufficient_privilege; END IF;
 RETURN true;
END $$;
