-- A signed, nonce-bound capability for one local keyword transaction.
-- No query, account name, price or measurement crosses this boundary.
-- The two existing contracts authorize online delivery. Offline display
-- requires its own document for the same payer/account/grant and recipient.
ALTER FUNCTION billing.connect_control(uuid,uuid,text,jsonb) RENAME TO connect_delivery_control;
REVOKE ALL ON FUNCTION billing.connect_delivery_control(uuid,uuid,text,jsonb)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE FUNCTION billing.connect_control(gid uuid,installation_id uuid,fingerprint text,cmd jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; at_ms bigint; live_until bigint; offline_until bigint;
BEGIN
 IF cmd->>'action' IS DISTINCT FROM 'keyword-access' THEN
   RETURN billing.connect_delivery_control(gid,installation_id,fingerprint,cmd);
 END IF;
 g:=billing.connect_key(gid,installation_id,fingerprint);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF g.redeemed_at IS NOT NULL AND billing.connect_valid(g) AND billing.connect_licensed(g) THEN
   SELECT least(g.agreement_until,g.expires_at,min(c.expires_at) FILTER(WHERE c.product='keywordMetrics')),
          min(c.expires_at) FILTER(WHERE c.product='keywordMetrics.app.offline')
   INTO live_until,offline_until
   FROM billing.supplier_contract c
   WHERE c.epoch=g.epoch AND c.organization_id=g.organization_id AND c.workspace_id IS NULL
     AND c.mode='connect-cloud' AND c.supplier='dataforseo' AND c.account_hash=g.account_hash
     AND c.reference=g.agreement_id::text AND c.recipient=g.installation
     AND c.revoked_at IS NULL AND at_ms BETWEEN c.issued_at AND c.expires_at-1
     AND ((c.product='keywordMetrics' AND c.channel IN ('connect','wallet'))
       OR (c.product='keywordMetrics.app.offline' AND c.channel='connect'))
   HAVING count(DISTINCT c.channel) FILTER(WHERE c.product='keywordMetrics')=2;
 END IF;
 RETURN jsonb_build_object('kind','keyword-access','checkedAt',at_ms,'validUntil',live_until,
   'offlineUntil',CASE WHEN live_until IS NOT NULL AND offline_until IS NOT NULL
                       THEN least(live_until,offline_until) END);
END $$;
REVOKE ALL ON FUNCTION billing.connect_control(uuid,uuid,text,jsonb) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.connect_control(uuid,uuid,text,jsonb) TO cf_app;

-- The pinned relay is verified by the server before entering the transaction.
-- Never treat a rate card, pairing UUID or allocation alone as a read right.
CREATE FUNCTION billing.connect_access(gid uuid,online_required boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.test_profile() OR coalesce(
   app.service_mode()='connect-local' AND grant_id=gid::text
   AND (NOT online_required OR online IS TRUE)
   AND deadline>extract(epoch FROM statement_timestamp())*1000,false)
 FROM jsonb_to_record(coalesce(app.config('connect_access')::jsonb,'{}'::jsonb))
    AS proof(grant_id text,deadline bigint,online boolean)
$$;
REVOKE ALL ON FUNCTION billing.connect_access(uuid,boolean) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.connect_access(uuid,boolean) TO cf_app;

CREATE OR REPLACE FUNCTION billing.connect_readable(w uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.config('keyword_channel') IS DISTINCT FROM 'connect' OR NOT EXISTS(
   SELECT FROM jobs.keyword_order j WHERE j.workspace_id=w AND j.organization_id=app.config('org')::uuid
     AND j.epoch=app.config('epoch')::uuid AND j.scope_key=app.config('keyword_scope')
     AND j.plan#>>'{rates,connectTest}'='true' AND j.price_version>1
     AND (billing.connect_enabled(j.organization_id,(j.plan#>>'{rates,accountId}')::uuid) IS NOT TRUE
       OR billing.connect_access((j.plan#>>'{rates,accountId}')::uuid,false) IS NOT TRUE))
$$;

-- Filter before DISTINCT ON, otherwise an inaccessible provider value
-- can mask an older local import. Evaluate access once per workspace.
DO $$
DECLARE f text:=pg_get_functiondef('data.keyword_source_metrics(uuid,uuid[],boolean)'::regprocedure);
 needle text:=$old$AND j.scope_key=app.config('keyword_scope')$old$;
BEGIN
 IF array_length(string_to_array(f,needle),1) IS DISTINCT FROM 2
 THEN RAISE EXCEPTION 'unexpected keyword metrics profile'; END IF;
 EXECUTE replace(f,needle,'AND (SELECT billing.connect_readable(w)) '||needle);
END $$;

-- An offline display right does not authorize reusing a cache hit as a
-- product, including a zero-cost offer. Receipts and local imports are separate.
CREATE OR REPLACE FUNCTION jobs.keyword_measurements(w uuid,ids uuid[],scope text,channel text,metric text,result_depth integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN billing.connect_readable(w) AND (channel<>'connect' OR billing.test_profile()
    OR app.config('connect_access')::jsonb->'online'='true'::jsonb)
   THEN jobs.keyword_source_measurements(w,ids,scope,channel,metric,result_depth) ELSE '[]'::jsonb END
$$;
