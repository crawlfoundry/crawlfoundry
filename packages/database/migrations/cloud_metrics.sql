-- Hosted keyword overviews use one approved rate card and two distinct
-- supplier permissions. The payer is the organization owning the workspace.
-- Bind the database license to the exact rateScope of this non-simulated
-- account, including when a caller invokes the SQL API without the server.
CREATE FUNCTION billing.cloud_metrics_profile(account uuid) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to('["keyword-data/v1","'||account::text||'",false]','UTF8')),'hex')
 WHERE substr(account::text,15,1)='8' AND substr(account::text,20,1) IN ('8','9','a','b')
$$;
REVOKE ALL ON FUNCTION billing.cloud_metrics_profile(uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION billing.cloud_metrics_licensed(w uuid,team uuid,installation_epoch uuid,
 account uuid,version integer,profile text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.service_mode()='cloud' AND NOT billing.test_profile()
   AND installation_epoch::text=app.config('epoch') AND version>=2
   AND profile=billing.cloud_metrics_profile(account)
   AND billing.supplier_permitted(team,w,installation_epoch,profile,'keywordMetrics','wallet',team)
   AND billing.supplier_permitted(team,w,installation_epoch,profile,'keywordMetrics','app',w),false)
$$;
REVOKE ALL ON FUNCTION billing.cloud_metrics_licensed(uuid,uuid,uuid,uuid,integer,text)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION billing.cloud_metrics_enabled(w uuid,team uuid,account uuid,version integer,profile text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(w=app.module_site('keywords',false) AND team=app.config('org')::uuid
   AND app.config('keyword_channel')='cloud' AND app.config('keyword_scope')=profile
   AND billing.cloud_enabled(team,account,version)
   AND billing.cloud_metrics_licensed(w,team,app.config('epoch')::uuid,account,version,profile),false)
$$;
REVOKE ALL ON FUNCTION billing.cloud_metrics_enabled(uuid,uuid,uuid,integer,text) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.cloud_metrics_enabled(uuid,uuid,uuid,integer,text) TO cf_app;

-- This decision is shared by the offer, the free availability preview and
-- locked admission. Preserve the existing self-host, Connect and test paths.
ALTER FUNCTION jobs.keyword_direct_allowed(uuid,uuid,uuid,jsonb) RENAME TO keyword_other_source;
REVOKE ALL ON FUNCTION jobs.keyword_other_source(uuid,uuid,uuid,jsonb) FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE FUNCTION jobs.keyword_direct_allowed(w uuid,team uuid,customer uuid,terms jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.service_mode()='cloud' THEN coalesce(
     terms#>>'{quote,workspaceId}'=w::text AND terms#>>'{quote,organizationId}'=team::text
     AND terms#>>'{quote,channel}'='cloud' AND terms#>>'{rates,channel}'='cloud'
     AND terms#>'{quote,simulated}'='false'::jsonb AND terms#>'{rates,simulated}'='false'::jsonb
     AND terms#>'{rates,direct}' IS NULL AND terms#>'{rates,connectTest}' IS NULL
     AND terms#>>'{quote,kind}'='metrics' AND terms#>'{quote,depth}'='null'::jsonb
     AND terms#>'{quote,externalUsd}'='null'::jsonb
     AND terms#>>'{quote,priceVersion}'=terms#>>'{rates,priceVersion}'
     AND (terms#>>'{rates,validUntil}')::bigint>extract(epoch FROM statement_timestamp())*1000
     AND (terms#>>'{quote,maximumCents}')::integer>0
     AND EXISTS(SELECT FROM app.workspace a WHERE a.id=w AND a.organization_id=team AND a.customer_id=customer)
     AND billing.cloud_metrics_enabled(w,team,(terms#>>'{rates,accountId}')::uuid,
       (terms#>>'{rates,priceVersion}')::integer,terms->>'scope'),false)
   ELSE jobs.keyword_other_source(w,team,customer,terms) END
$$;
REVOKE ALL ON FUNCTION jobs.keyword_direct_allowed(uuid,uuid,uuid,jsonb) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- The general wallet projection intentionally permits test spending only.
-- Compute the provisional Cloud amount only in the licensed keyword flow.
-- The final ledger reservation rechecks the locked wallet and both grants.
CREATE FUNCTION billing.cloud_metrics_available(w uuid,team uuid,profile text,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT billing.cloud_funds(a,at_ms) FROM billing.cloud_approval a
   WHERE a.organization_id=team AND a.epoch::text=app.config('epoch') AND a.revoked_at IS NULL
     AND billing.cloud_metrics_enabled(w,team,a.account_id,a.price_version,profile)),0)
$$;
REVOKE ALL ON FUNCTION billing.cloud_metrics_available(uuid,uuid,text,bigint) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Retain all existing budget, overlap, capacity and disclosure rules. Live
-- Cloud funds contain only verified payments, so the gift component is zero.
DO $$
DECLARE f text:=pg_get_functiondef('jobs.keyword_base_availability(uuid,uuid[])'::regprocedure);
 needle text:=$old$IF channel<>'selfhost' THEN$old$;
BEGIN
 IF strpos(f,needle)=0 THEN RAISE EXCEPTION 'Unexpected keyword balance projection'; END IF;
 EXECUTE replace(f,needle,$new$IF channel='cloud' AND app.service_mode()='cloud' THEN
   wallet:=billing.cloud_metrics_available(w,team,profile,at_ms);
   IF disclose AND wallet>0 THEN liquid:=wallet; END IF;
 ELSIF channel<>'selfhost' THEN$new$);
END $$;

CREATE FUNCTION billing.cloud_metrics_affordable(w uuid,team uuid,oid uuid,maximum integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.keyword_order j,
   LATERAL (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS stamp) t
   WHERE j.id=oid AND j.workspace_id=w AND w=app.module_site('keywords',true)
     AND j.organization_id=team AND j.actor=app.config('actor') AND j.session_hash=app.session_digest()
     AND j.epoch::text=app.config('epoch') AND j.access_stamp=app.config('stamp')
     AND j.state='quoted' AND j.price=maximum AND maximum>0 AND t.stamp<j.expires_at
     AND jobs.keyword_direct_allowed(w,team,j.customer_id,j.plan)
     AND billing.cloud_metrics_available(w,team,j.scope_key,t.stamp)>=maximum)
$$;
REVOKE ALL ON FUNCTION billing.cloud_metrics_affordable(uuid,uuid,uuid,integer) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.cloud_metrics_affordable(uuid,uuid,uuid,integer) TO cf_app;

-- Reject unauthorized offers before they can consume a quote slot. An
-- automation or campaign cannot use an interactive Cloud approval.
CREATE FUNCTION jobs.guard_cloud_metrics() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (app.service_mode()='cloud' OR (NEW.plan#>>'{quote,channel}'='cloud' AND NEW.plan#>'{quote,simulated}'='false'::jsonb))
    AND (NEW.state<>'quoted' OR NEW.campaign_id IS NOT NULL
    OR NEW.automation_schedule_id IS NOT NULL OR NEW.scope_key IS DISTINCT FROM NEW.plan->>'scope'
    OR jobs.keyword_direct_allowed(NEW.workspace_id,NEW.organization_id,NEW.customer_id,NEW.plan) IS NOT TRUE)
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cloud_metrics_only BEFORE INSERT ON jobs.keyword_order
 FOR EACH ROW EXECUTE FUNCTION jobs.guard_cloud_metrics();
REVOKE ALL ON FUNCTION jobs.guard_cloud_metrics() FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- An approval may expire while waiting for the wallet or a supplier slot.
-- Lock the two documents only within the short reservation/dispatch
-- transaction. Never hold a database lock across a network call.
CREATE FUNCTION billing.cloud_metrics_locked(j jobs.keyword_order) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE account uuid:=(j.plan#>>'{rates,accountId}')::uuid; expires bigint; approvals integer;
BEGIN
 IF j.campaign_id IS NOT NULL OR j.automation_schedule_id IS NOT NULL OR j.session_hash IS NULL
    OR j.scope_key IS DISTINCT FROM j.plan->>'scope' OR j.plan#>>'{quote,id}' IS DISTINCT FROM j.id::text
    OR j.plan#>>'{quote,organizationId}' IS DISTINCT FROM j.organization_id::text
    OR j.plan#>>'{quote,workspaceId}' IS DISTINCT FROM j.workspace_id::text
    OR billing.cloud_metrics_licensed(j.workspace_id,j.organization_id,j.epoch,account,j.price_version,j.scope_key) IS NOT TRUE
 THEN RETURN false; END IF;
 SELECT count(DISTINCT proof.channel),min(proof.expires_at) INTO approvals,expires FROM (
   SELECT c.channel,c.expires_at FROM billing.supplier_contract c
   WHERE c.organization_id=j.organization_id AND c.workspace_id=j.workspace_id AND c.epoch=j.epoch
     AND c.mode='cloud' AND c.supplier='dataforseo' AND c.product='keywordMetrics' AND c.account_hash=j.scope_key
     AND ((c.channel='app' AND c.recipient=j.workspace_id) OR (c.channel='wallet' AND c.recipient=j.organization_id))
     AND c.revoked_at IS NULL AND c.expires_at>extract(epoch FROM statement_timestamp())*1000
   ORDER BY c.id FOR SHARE
 ) proof;
 RETURN approvals=2 AND expires>extract(epoch FROM clock_timestamp())*1000;
END $$;
REVOKE ALL ON FUNCTION billing.cloud_metrics_locked(jobs.keyword_order) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- The financial entry is the final reservation boundary. Completing or
-- releasing a pre-existing hold always remains possible after revocation.
CREATE FUNCTION billing.guard_cloud_keyword_reservation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order;
BEGIN
 IF app.service_mode()='cloud' THEN
   SELECT * INTO j FROM jobs.keyword_order WHERE id=NEW.source_id AND organization_id=NEW.organization_id
     AND actor=NEW.beneficiary AND price=NEW.cents AND price_version=NEW.price_version AND state='quoted';
   IF NOT FOUND OR billing.cloud_metrics_locked(j) IS NOT TRUE
      OR jobs.keyword_direct_allowed(j.workspace_id,j.organization_id,j.customer_id,j.plan) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cloud_keyword_reservation BEFORE INSERT ON billing.ledger_event FOR EACH ROW
 WHEN (NEW.kind='reserve' AND NEW.source='keyword') EXECUTE FUNCTION billing.guard_cloud_keyword_reservation();
REVOKE ALL ON FUNCTION billing.guard_cloud_keyword_reservation() FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Used at claim, before dispatch, on the last preflight and again before
-- publication. The existing dispatch fence and order status stay unchanged.
ALTER FUNCTION jobs.keyword_allowed(jobs.keyword_order) RENAME TO keyword_other_allowed;
REVOKE ALL ON FUNCTION jobs.keyword_other_allowed(jobs.keyword_order) FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE FUNCTION jobs.keyword_allowed(j jobs.keyword_order) RETURNS boolean
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.service_mode()='cloud' OR
   (j.plan#>>'{quote,channel}'='cloud' AND j.plan#>'{quote,simulated}'='false'::jsonb)
   THEN jobs.keyword_access_valid(j) AND billing.cloud_order_enabled(j) AND billing.cloud_metrics_locked(j)
   ELSE jobs.keyword_other_allowed(j) END
$$;
REVOKE ALL ON FUNCTION jobs.keyword_allowed(jobs.keyword_order) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- A revoked order can still prove its operator's invoice using the stored
-- supplier tag. No terms are disclosed. Only the original dispatch and
-- outstanding financial hold qualify. The ordinary poll gate stays closed.
CREATE FUNCTION jobs.cloud_metrics_review(oid uuid,w uuid,team uuid,fence integer,profile text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order;
BEGIN
 IF fence IS NULL OR app.service_mode() IS DISTINCT FROM 'cloud' OR billing.test_profile() THEN RETURN false; END IF;
 j:=jobs.lock_keyword_order(oid,w,team,fence);
 RETURN coalesce(j.id=oid AND j.state IN ('acceptance_unknown','waiting') AND j.sent_at IS NOT NULL
   AND j.sent_at+86400000>extract(epoch FROM clock_timestamp())*1000 AND j.receipt->>'costCents' IS NULL
   AND jsonb_array_length(j.tags)>0 AND j.price_version>=2 AND j.campaign_id IS NULL
   AND j.automation_schedule_id IS NULL AND j.session_hash IS NOT NULL AND j.scope_key=profile
   AND j.plan->>'scope'=profile AND profile=billing.cloud_metrics_profile((j.plan#>>'{rates,accountId}')::uuid)
   AND j.plan#>>'{quote,kind}'='metrics' AND j.plan#>>'{quote,channel}'='cloud'
   AND j.plan#>>'{rates,channel}'='cloud' AND j.plan#>'{quote,simulated}'='false'::jsonb
   AND j.plan#>'{rates,simulated}'='false'::jsonb AND j.plan#>'{rates,direct}' IS NULL
   AND j.plan#>'{rates,connectTest}' IS NULL AND EXISTS(
     SELECT FROM billing.ledger_event r WHERE r.organization_id=team AND r.source_id=oid AND r.source='keyword'
       AND r.kind='reserve' AND r.at=j.accepted_at AND r.beneficiary=j.actor AND r.cents=j.price
       AND r.price_version=j.price_version AND NOT EXISTS(SELECT FROM billing.ledger_event e WHERE e.link=r.id)),false);
END $$;
REVOKE ALL ON FUNCTION jobs.cloud_metrics_review(uuid,uuid,uuid,integer,text) FROM PUBLIC,cf_app,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.cloud_metrics_review(uuid,uuid,uuid,integer,text) TO cf_worker;

-- A licensed reader can only consume an order bound to this installation's
-- current account. A fresh mandate cannot revive a previous revoked one.
ALTER FUNCTION billing.keyword_permitted(uuid,uuid,text,uuid) RENAME TO keyword_channel_permitted;
REVOKE ALL ON FUNCTION billing.keyword_channel_permitted(uuid,uuid,text,uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE FUNCTION billing.keyword_permitted(w uuid,order_id uuid,channel text,recipient uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.keyword_channel_permitted(w,order_id,channel,recipient) AND
   CASE WHEN app.service_mode()='cloud' THEN EXISTS(
     SELECT FROM jobs.keyword_order j JOIN billing.cloud_approval a ON a.organization_id=j.organization_id
       AND a.epoch=j.epoch AND a.account_id::text=j.plan#>>'{rates,accountId}' AND a.price_version=j.price_version
     WHERE j.id=order_id AND j.workspace_id=w AND j.accepted_at>=a.issued_at
       AND j.plan#>>'{quote,kind}'='metrics' AND j.plan#>>'{quote,channel}'='cloud'
       AND j.plan#>'{quote,simulated}'='false'::jsonb AND j.campaign_id IS NULL AND j.automation_schedule_id IS NULL
       AND billing.cloud_active(a,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)
       AND billing.cloud_metrics_licensed(w,j.organization_id,j.epoch,a.account_id,j.price_version,j.scope_key))
   ELSE true END
$$;
REVOKE ALL ON FUNCTION billing.keyword_permitted(uuid,uuid,text,uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;
