-- Keyword data in the Cloud on the shared wallet. The hosted supplier account is
-- known through a written agreement of the channel, or as before through the
-- seller approval of one customer together with two single approvals.
CREATE FUNCTION billing.keyword_product(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN kind='metrics' THEN 'keywordMetrics' WHEN kind IN ('serp','tracking') THEN 'organic' END
$$;
CREATE FUNCTION billing.cloud_balance(team uuid,installation_epoch uuid,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN billing.cloud_installation(team,installation_epoch) AND billing.book_open(team)
   AND (s->>'matched')::boolean AND (s->>'debtCents')::bigint=0
   AND NOT EXISTS(SELECT FROM billing.funding(team) f WHERE f.blocked<>0) THEN (s->>'availableCents')::bigint END
 FROM (SELECT billing.reconciliation(team,at_ms) AS s) r
$$;
-- Every tranche proves itself (billing.funding_proof). An expired or renewed
-- seller approval no longer locks money that was credited correctly.
CREATE OR REPLACE FUNCTION billing.cloud_funds(a billing.cloud_approval,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.cloud_balance(a.organization_id,a.epoch,at_ms)
$$;
CREATE FUNCTION billing.cloud_terms(team uuid,account uuid,version integer,created_ms bigint,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(EXISTS(SELECT FROM billing.cloud_approval a WHERE a.organization_id=team AND a.account_id=account
     AND a.price_version=version AND a.epoch=(SELECT i.epoch FROM app.installation i) AND a.issued_at<=created_ms
     AND billing.cloud_active(a,at_ms))
   OR (version>=2 AND billing.purchase_block('cloud','dataforseo',NULL,billing.cloud_metrics_profile(account)) IS NULL),false)
$$;
CREATE OR REPLACE FUNCTION billing.cloud_enabled(team uuid,account_id uuid,version integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(session_user='cf_app' AND $1=app.config('org')::uuid AND app.module_site('keywords',false) IS NOT NULL
   AND billing.cloud_terms($1,$2,$3,t.stamp,t.stamp)
   AND billing.cloud_balance($1,app.config('epoch')::uuid,t.stamp) IS NOT NULL,false)
 FROM (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS stamp) t
$$;
CREATE FUNCTION billing.cloud_licensed(w uuid,team uuid,installation_epoch uuid,account uuid,version integer,
 profile text,product text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.service_mode()='cloud' AND NOT billing.test_profile() AND product IS NOT NULL
   AND installation_epoch::text=app.config('epoch') AND version>=2
   AND profile=billing.cloud_metrics_profile(account)
   AND billing.supplier_permitted(team,w,installation_epoch,profile,product,'wallet',team)
   AND billing.supplier_permitted(team,w,installation_epoch,profile,product,'app',w),false)
$$;
CREATE OR REPLACE FUNCTION billing.cloud_metrics_licensed(w uuid,team uuid,installation_epoch uuid,account uuid,
 version integer,profile text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.cloud_licensed(w,team,installation_epoch,account,version,profile,'keywordMetrics')
$$;
-- The signed-in buyer, or the worker while it admits a due schedule whose
-- creator, organization and website it bound to this transaction.
CREATE FUNCTION billing.cloud_keyword_enabled(w uuid,team uuid,account uuid,version integer,profile text,product text)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(team::text=app.config('org') AND CASE session_user
     WHEN 'cf_app' THEN w=app.module_site('keywords',false) AND app.config('keyword_channel')='cloud'
       AND app.config('keyword_scope')=profile AND billing.cloud_enabled(team,account,version)
     WHEN 'cf_worker' THEN app.ready() AND w::text=app.config('site')
       AND billing.cloud_terms(team,account,version,t.stamp,t.stamp)
       AND billing.cloud_balance(team,app.config('epoch')::uuid,t.stamp) IS NOT NULL
     ELSE false END
   AND billing.cloud_licensed(w,team,app.config('epoch')::uuid,account,version,profile,product),false)
 FROM (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS stamp) t
$$;
CREATE OR REPLACE FUNCTION billing.cloud_metrics_enabled(w uuid,team uuid,account uuid,version integer,profile text)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND billing.cloud_keyword_enabled(w,team,account,version,profile,'keywordMetrics')
$$;
CREATE OR REPLACE FUNCTION billing.cloud_metrics_available(w uuid,team uuid,profile text,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN EXISTS(SELECT FROM billing.cloud_approval a WHERE a.organization_id=team
       AND a.epoch::text=app.config('epoch') AND a.revoked_at IS NULL
       AND billing.cloud_metrics_enabled(w,team,a.account_id,a.price_version,profile))
     OR (session_user='cf_app' AND w=app.module_site('keywords',false) AND team::text=app.config('org')
       AND app.config('keyword_channel')='cloud' AND app.config('keyword_scope')=profile
       AND billing.purchase_block('cloud','dataforseo',NULL,profile) IS NULL)
   THEN coalesce(billing.cloud_balance(team,app.config('epoch')::uuid,at_ms),0) ELSE 0 END
$$;
DROP FUNCTION billing.cloud_quote_valid(jobs.keyword_order,billing.cloud_approval,bigint);
CREATE FUNCTION billing.cloud_quote_valid(j jobs.keyword_order,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(j.epoch=(SELECT i.epoch FROM app.installation i) AND j.price>0 AND j.campaign_id IS NULL
   AND (j.automation_schedule_id IS NULL OR j.plan#>>'{quote,kind}'='tracking')
   AND j.plan#>>'{rates,priceVersion}'=j.price_version::text
   AND j.plan#>>'{quote,priceVersion}'=j.price_version::text AND j.plan#>>'{quote,maximumCents}'=j.price::text
   AND j.plan#>>'{quote,kind}' IN ('metrics','serp','tracking')
   AND j.plan#>>'{quote,channel}'='cloud' AND j.plan#>>'{rates,channel}'='cloud'
   AND j.plan#>'{rates,direct}' IS NULL AND j.plan#>'{rates,connectTest}' IS NULL
   AND j.plan#>'{rates,simulated}'='false'::jsonb AND j.plan#>'{quote,simulated}'='false'::jsonb
   AND (j.plan#>>'{rates,validUntil}')::bigint>at_ms
   AND billing.cloud_terms(j.organization_id,(j.plan#>>'{rates,accountId}')::uuid,j.price_version,j.created_at,at_ms),false)
$$;
CREATE OR REPLACE FUNCTION billing.cloud_order_enabled(j jobs.keyword_order) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.ledger_event r,
   LATERAL (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS stamp) t
   WHERE r.organization_id=j.organization_id AND r.kind='reserve' AND r.source='keyword' AND r.source_id=j.id
     AND r.beneficiary=j.actor AND r.price_version=j.price_version AND r.cents=j.price AND r.at=j.accepted_at
     AND j.settled_at IS NULL AND NOT EXISTS(SELECT FROM billing.ledger_event e WHERE e.link=r.id)
     AND billing.cloud_quote_valid(j,t.stamp) AND billing.cloud_balance(j.organization_id,j.epoch,t.stamp) IS NOT NULL)
$$;
-- Right before reserving and sending. Locks whatever permits this sale.
CREATE OR REPLACE FUNCTION billing.cloud_metrics_locked(j jobs.keyword_order) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE account uuid:=(j.plan#>>'{rates,accountId}')::uuid; expires bigint; approvals integer;
 wanted text:=billing.keyword_product(j.plan#>>'{quote,kind}');
BEGIN
 PERFORM FROM billing.purchase_channel c WHERE c.channel='cloud' AND c.supplier='dataforseo' FOR SHARE;
 IF j.campaign_id IS NOT NULL OR (j.session_hash IS NULL)<>(j.automation_schedule_id IS NOT NULL)
    OR j.scope_key IS DISTINCT FROM j.plan->>'scope' OR j.plan#>>'{quote,id}' IS DISTINCT FROM j.id::text
    OR j.plan#>>'{quote,organizationId}' IS DISTINCT FROM j.organization_id::text
    OR j.plan#>>'{quote,workspaceId}' IS DISTINCT FROM j.workspace_id::text
    OR billing.cloud_licensed(j.workspace_id,j.organization_id,j.epoch,account,j.price_version,j.scope_key,wanted) IS NOT TRUE
 THEN RETURN false; END IF;
 SELECT count(DISTINCT proof.channel),min(proof.expires_at) INTO approvals,expires FROM (
   SELECT c.channel,c.expires_at FROM billing.supplier_contract c
   WHERE c.organization_id=j.organization_id AND c.workspace_id=j.workspace_id AND c.epoch=j.epoch
     AND c.mode='cloud' AND c.supplier='dataforseo' AND c.product=wanted AND c.account_hash=j.scope_key
     AND ((c.channel='app' AND c.recipient=j.workspace_id) OR (c.channel='wallet' AND c.recipient=j.organization_id))
     AND c.revoked_at IS NULL AND c.expires_at>extract(epoch FROM statement_timestamp())*1000
   ORDER BY c.id FOR SHARE
 ) proof;
 IF approvals=2 AND expires>extract(epoch FROM clock_timestamp())*1000 THEN RETURN true; END IF;
 RETURN billing.purchase_lock('cloud','dataforseo',wanted,j.scope_key) IS NULL
   AND billing.agreement_covers('cloud','dataforseo',j.scope_key,wanted,'app');
END $$;
CREATE OR REPLACE FUNCTION billing.credit_cloud(gid uuid, b billing.bank_entry)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE a billing.cloud_approval; stamp bigint; before_balance integer; result text; op uuid;
BEGIN
 IF session_user<>'cf_migrate' OR b.channel IS DISTINCT FROM 'cloud' OR b.kind IS DISTINCT FROM 'payment'
    OR b.ledger_id IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT a FROM billing.cloud_approval WHERE id=gid AND organization_id=b.organization_id
   AND epoch=b.epoch AND account_hash=b.account_hash AND approver=b.actor AND tax_version=b.tax_version FOR SHARE;
 PERFORM FROM billing.wallet WHERE organization_id=b.organization_id FOR UPDATE;
 stamp:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF NOT billing.cloud_active(a,stamp) OR b.at<a.issued_at OR EXISTS(SELECT FROM billing.checkout WHERE id=b.id)
   THEN RAISE insufficient_privilege; END IF;
 IF billing.cloud_funds(a,stamp) IS NULL THEN RAISE check_violation; END IF;
 SELECT balance INTO STRICT before_balance FROM billing.wallet WHERE organization_id=b.organization_id;
 result:=billing.record_bank_entry(b,NULL);
 IF result='same' THEN
   IF NOT EXISTS(SELECT FROM billing.cloud_entry WHERE bank_id=b.id AND approval_id=gid)
     THEN RAISE unique_violation; END IF;
   RETURN result;
 END IF;
 op:=gen_random_uuid();
 PERFORM billing.record_event(b.organization_id,op,'paid',b.id,b.net,b.at,NULL,b.actor,NULL,a.price_version,
   b.gross,b.tax,b.fee,b.tax_version,'EUR');
 INSERT INTO billing.cloud_entry(bank_id,organization_id,approval_id,ledger_id) VALUES(b.id,b.organization_id,gid,op);
 PERFORM billing.post(b.organization_id,op,op,'source','available',b.net);
 PERFORM billing.adjust_wallet(b.organization_id,b.net);
 IF billing.cloud_funds(a,stamp) IS NULL OR billing.funding_proof(b.organization_id,op) IS NOT TRUE
   OR (SELECT balance FROM billing.wallet WHERE organization_id=b.organization_id) IS DISTINCT FROM before_balance+b.net
   THEN RAISE check_violation; END IF;
 RETURN 'credited';
END $function$;

CREATE OR REPLACE FUNCTION billing.keyword_reserve_direct(j jobs.keyword_order,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE stamp bigint; prior billing.ledger_event;
BEGIN
 IF j.price=0 THEN RETURN true; END IF;
 IF billing.test_profile() OR j.plan#>>'{quote,channel}' IS DISTINCT FROM 'cloud' THEN
   RETURN billing.wallet_reserve(j.organization_id,'keyword',j.id,j.actor,j.price,j.price,j.price_version,at_ms);
 END IF;
 IF j.actor IS DISTINCT FROM app.config('actor') OR j.organization_id::text IS DISTINCT FROM app.config('org')
   OR j.epoch::text IS DISTINCT FROM app.config('epoch') OR (CASE session_user
     WHEN 'cf_app' THEN j.automation_schedule_id IS NULL AND j.workspace_id=app.module_site('keywords',true)
     WHEN 'cf_worker' THEN j.automation_schedule_id IS NOT NULL AND j.workspace_id::text=app.config('site')
     ELSE false END) IS NOT TRUE THEN RETURN false; END IF;
 PERFORM FROM billing.cloud_approval WHERE organization_id=j.organization_id AND revoked_at IS NULL FOR SHARE;
 PERFORM FROM billing.wallet WHERE organization_id=j.organization_id FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 stamp:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF NOT billing.cloud_quote_valid(j,stamp) OR at_ms<j.created_at OR at_ms>=j.expires_at THEN RETURN false; END IF;
 SELECT * INTO prior FROM billing.ledger_event WHERE organization_id=j.organization_id AND kind='reserve'
   AND source='keyword' AND source_id=j.id;
 IF FOUND THEN
   IF (prior.cents,prior.at,prior.beneficiary,prior.price_version) IS DISTINCT FROM
      (j.price,at_ms,j.actor,j.price_version) THEN RAISE unique_violation; END IF;
   RETURN true;
 END IF;
 IF coalesce(billing.cloud_balance(j.organization_id,j.epoch,stamp),0)<j.price THEN RETURN false; END IF;
 RETURN billing.wallet_reserve(j.organization_id,'keyword',j.id,j.actor,j.price,j.price,j.price_version,at_ms);
END $$;
CREATE OR REPLACE FUNCTION billing.keyword_settle_direct(j jobs.keyword_order,capture integer,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE stamp bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF j.price=0 THEN RETURN capture=0; END IF;
 IF billing.test_profile() OR j.plan#>>'{quote,channel}' IS DISTINCT FROM 'cloud' THEN
   RETURN billing.wallet_settle(j.organization_id,'keyword',j.id,capture,at_ms);
 END IF;
 PERFORM FROM billing.wallet WHERE organization_id=j.organization_id FOR UPDATE;
 IF NOT FOUND OR NOT billing.cloud_installation(j.organization_id,j.epoch)
   OR (billing.reconciliation(j.organization_id,stamp)->>'matched')::boolean IS NOT TRUE THEN RAISE check_violation; END IF;
 -- The hold must be the one of this very order, funded only by gifts and payments.
 IF (SELECT sum(t.cents) FROM billing.ledger_event r
   JOIN billing.ledger_transfer t ON t.event_id=r.id AND t.debit='available' AND t.credit='reserved'
   JOIN billing.ledger_event g ON g.id=t.grant_id AND g.organization_id=r.organization_id AND g.kind IN ('paid','gift')
   WHERE r.organization_id=j.organization_id AND r.kind='reserve' AND r.source='keyword' AND r.source_id=j.id
     AND r.beneficiary=j.actor AND r.price_version=j.price_version AND r.cents=j.price AND r.at=j.accepted_at)
   IS DISTINCT FROM j.price THEN RAISE check_violation; END IF;
 RETURN billing.wallet_settle(j.organization_id,'keyword',j.id,capture,at_ms);
END $$;
CREATE OR REPLACE FUNCTION billing.keyword_permitted(w uuid,order_id uuid,channel text,recipient uuid DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.keyword_channel_permitted(w,order_id,channel,recipient) AND
   CASE WHEN app.service_mode()='cloud' THEN EXISTS(
     SELECT FROM jobs.keyword_order j
     CROSS JOIN LATERAL (SELECT billing.keyword_product(j.plan#>>'{quote,kind}') AS product,
       (j.plan#>>'{rates,accountId}')::uuid AS account,floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS stamp) t
     WHERE j.id=order_id AND j.workspace_id=w AND j.plan#>>'{quote,channel}'='cloud'
       AND j.plan#>'{quote,simulated}'='false'::jsonb AND j.campaign_id IS NULL
       AND ((billing.agreement_covers('cloud','dataforseo',j.scope_key,t.product,'app')
           AND j.scope_key=billing.cloud_metrics_profile(t.account))
         OR (j.plan#>>'{quote,kind}'='metrics' AND j.automation_schedule_id IS NULL AND EXISTS(
           SELECT FROM billing.cloud_approval a WHERE a.organization_id=j.organization_id AND a.epoch=j.epoch
             AND a.account_id=t.account AND a.price_version=j.price_version AND j.accepted_at>=a.issued_at
             AND billing.cloud_active(a,t.stamp)
             AND billing.cloud_metrics_licensed(w,j.organization_id,j.epoch,a.account_id,j.price_version,j.scope_key)))))
   ELSE true END
$$;
CREATE OR REPLACE FUNCTION jobs.keyword_direct_allowed(w uuid, team uuid, customer uuid, terms jsonb)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT CASE WHEN app.service_mode()='cloud' THEN coalesce(
     terms#>>'{quote,workspaceId}'=w::text AND terms#>>'{quote,organizationId}'=team::text
     AND terms#>>'{quote,channel}'='cloud' AND terms#>>'{rates,channel}'='cloud'
     AND terms#>'{quote,simulated}'='false'::jsonb AND terms#>'{rates,simulated}'='false'::jsonb
     AND terms#>'{rates,direct}' IS NULL AND terms#>'{rates,connectTest}' IS NULL
     AND CASE WHEN terms#>>'{quote,kind}'='metrics' THEN terms#>'{quote,depth}'='null'::jsonb
       ELSE terms#>>'{quote,kind}' IN ('serp','tracking') AND terms#>>'{quote,depth}' IN ('10','100') END
     AND terms#>'{quote,externalUsd}'='null'::jsonb
     AND terms#>>'{quote,priceVersion}'=terms#>>'{rates,priceVersion}'
     AND (terms#>>'{rates,validUntil}')::bigint>extract(epoch FROM statement_timestamp())*1000
     AND (terms#>>'{quote,maximumCents}')::integer>0
     AND EXISTS(SELECT FROM app.workspace a WHERE a.id=w AND a.organization_id=team AND a.customer_id=customer)
     AND billing.cloud_keyword_enabled(w,team,(terms#>>'{rates,accountId}')::uuid,
       (terms#>>'{rates,priceVersion}')::integer,terms->>'scope',billing.keyword_product(terms#>>'{quote,kind}')),false)
   ELSE jobs.keyword_other_source(w,team,customer,terms) END
$function$;

CREATE OR REPLACE FUNCTION jobs.guard_cloud_metrics()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF (app.service_mode()='cloud' OR (NEW.plan#>>'{quote,channel}'='cloud' AND NEW.plan#>'{quote,simulated}'='false'::jsonb))
    AND (NEW.state<>'quoted' OR NEW.campaign_id IS NOT NULL
    OR (NEW.automation_schedule_id IS NOT NULL AND (NEW.plan#>>'{quote,kind}'<>'tracking' OR session_user<>'cf_worker')) OR NEW.scope_key IS DISTINCT FROM NEW.plan->>'scope'
    OR jobs.keyword_direct_allowed(NEW.workspace_id,NEW.organization_id,NEW.customer_id,NEW.plan) IS NOT TRUE)
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION jobs.keyword_base_availability(w uuid, selected uuid[])
 RETURNS TABLE(offer_id uuid, availability jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
 team uuid:=app.config('org')::uuid; who text:=app.config('actor'); customer uuid;
 at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
 profile text:=app.config('keyword_scope'); channel text:=app.config('keyword_channel');
 wallet bigint; liquid bigint; spending bigint; org_cap bigint; slots bigint; exposure bigint;
 disclose boolean;
BEGIN
 IF w IS NULL OR w IS DISTINCT FROM app.module_site('keywords',false)
    OR app.preferences(w)->>'canBuy' IS DISTINCT FROM 'true'
    OR cardinality(selected) NOT BETWEEN 1 AND 30 THEN RAISE insufficient_privilege; END IF;
 SELECT customer_id INTO STRICT customer FROM app.workspace WHERE id=w AND organization_id=team;
 -- Billing access is separate from permission to manage keywords. Never expose
 -- shared supplier capacity or the balances of a different payer.
 disclose:=billing.available(team) IS NOT NULL;
 IF channel='cloud' AND app.service_mode()='cloud' THEN
   wallet:=billing.cloud_metrics_available(w,team,profile,at_ms);
   IF disclose AND wallet>0 THEN
     SELECT least(wallet,coalesce(sum(f.available),0)) INTO liquid FROM billing.funding(team) f
       WHERE f.kind='paid' AND f.eligible AND f.granted_at<=at_ms;
   END IF;
 ELSIF channel<>'selfhost' THEN
   wallet:=coalesce((billing.reconciliation(team,at_ms)->>'availableCents')::bigint,0);
   IF disclose AND wallet>0 THEN
     SELECT coalesce(sum(f.available),0) INTO liquid FROM billing.funding(team) f
       WHERE f.kind<>'gift' AND f.eligible AND (f.kind='opening' OR f.granted_at<=at_ms);
   END IF;
 END IF;
 SELECT min(leftover) FILTER (WHERE unit='jobs'),min(leftover) FILTER (WHERE unit='cents'),
        min(leftover) FILTER (WHERE unit='cents')
 INTO slots,spending,org_cap
 FROM (
   SELECT b.kind,b.period,b.unit,greatest(0,b.maximum::bigint-billing.used(b,at_ms)) AS leftover
   FROM billing.applies(w,team,customer,who) b
   WHERE b.unit='cents'
 ) limits;
 -- Match jobs.reserve_keyword_wallet, including unsettled and unresolved work.
 SELECT coalesce(sum(greatest(o.exposure,(o.receipt->>'costCents')::bigint)),0) INTO exposure
 FROM jobs.keyword_order o WHERE o.scope_key=profile AND o.accepted_at IS NOT NULL
   AND (o.settled_at IS NULL OR o.state='unresolved' OR o.sent_at>=at_ms-86400000);
 RETURN QUERY
 WITH targets AS (
   SELECT j.id,j.plan,j.price,j.exposure AS needed,j.created_at
   FROM jobs.keyword_order j WHERE j.workspace_id=w AND j.organization_id=team AND j.customer_id=customer
     AND j.id=ANY(selected) AND j.actor=who AND j.session_hash=app.session_digest()
     AND j.state='quoted' AND j.epoch=app.config('epoch')::uuid AND j.scope_key=profile
     AND j.plan#>>'{quote,channel}'=channel AND j.access_stamp=app.config('stamp')
     AND j.modules_stamp=app.module_stamp(team) AND w=app.module_site('keywords',true)
   UNION ALL
   SELECT r.id,r.plan,(r.plan#>>'{quote,maximumCents}')::integer,(r.plan->>'exposureCents')::integer,at_ms
   FROM jobs.visible_campaigns(w) r WHERE r.id=ANY(selected) AND r.actor=who
     AND r.state IN ('active','paused','blocked') AND r.plan->>'scope'=profile
     AND r.plan#>>'{quote,channel}'=channel AND jobs.campaign_valid(r)
 ), costs AS (
   SELECT t.*,coalesce(t.plan#>>'{rates,connectTest}'='true',false) AS remote,
     CASE WHEN channel='selfhost' AND t.plan#>'{rates,direct}' IS NOT NULL
       THEN billing.direct_remaining(w,team,customer,(t.plan#>>'{rates,riskLimitCents}')::bigint,at_ms)
     END AS shared_remaining
   FROM targets t WHERE jobs.keyword_direct_allowed(w,team,customer,t.plan)
 )
 SELECT t.id,jsonb_build_object('checkedAt',at_ms,
   'availableCents',CASE WHEN disclose AND NOT t.remote THEN
     CASE WHEN channel='selfhost' THEN CASE WHEN least(org_cap,t.shared_remaining) IS NOT NULL
          THEN greatest(0,least(org_cap,t.shared_remaining)) END
          ELSE greatest(0,least(wallet,spending)) END END,
   'giftCents',CASE WHEN disclose AND NOT t.remote AND liquid IS NOT NULL
     THEN least(t.price,greatest(0,wallet-liquid)) END,
   'reason',CASE
     WHEN EXISTS(SELECT FROM jobs.keyword_order o
       WHERE o.workspace_id=w AND o.customer_id=customer AND o.scope_key=profile AND o.id<>t.id
        AND (o.plan#>>'{quote,kind}'='metrics')=(t.plan#>>'{quote,kind}'='metrics')
        AND o.accepted_at IS NOT NULL AND (o.settled_at IS NULL OR o.state='unresolved' OR o.settled_at>=t.created_at)
        AND EXISTS(SELECT FROM jsonb_array_elements_text(t.plan->'purchases') p WHERE jobs.keyword_blocks(o,p.value)))
       THEN 'overlap'
     WHEN slots<1 OR spending<t.price OR (channel='selfhost' AND least(org_cap,t.shared_remaining)<t.needed) THEN 'limit'
     WHEN NOT t.remote AND wallet<t.price THEN 'balance'
     WHEN exposure+t.needed>(t.plan#>>'{rates,riskLimitCents}')::bigint THEN 'capacity'
   END)
   || CASE WHEN t.shared_remaining IS NOT NULL THEN jsonb_build_object('budget',
       jsonb_build_object('maximumCents',t.needed,'eurPerUsd',t.plan#>>'{rates,eurPerUsd}'))
      ELSE '{}'::jsonb END
 FROM costs t;
END $function$;


REVOKE ALL ON FUNCTION billing.keyword_product(text),billing.cloud_balance(uuid,uuid,bigint),
 billing.cloud_terms(uuid,uuid,integer,bigint,bigint),billing.cloud_licensed(uuid,uuid,uuid,uuid,integer,text,text),
 billing.cloud_keyword_enabled(uuid,uuid,uuid,integer,text,text),billing.cloud_quote_valid(jobs.keyword_order,bigint)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.cloud_keyword_enabled(uuid,uuid,uuid,integer,text,text) TO cf_app;
