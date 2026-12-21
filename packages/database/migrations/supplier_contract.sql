-- Written supplier evidence belongs to this installation. A credential, a
-- purchase or the agreement UUID of a pairing can never create an approval.
ALTER TABLE billing.supplier_contract FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.supplier_contract TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON billing.supplier_contract FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION billing.guard_supplier_contract() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_migrate' OR TG_OP='DELETE' THEN RAISE insufficient_privilege; END IF;
 IF TG_OP='UPDATE' THEN
   IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
      OR to_jsonb(OLD)-'revoked_at'<>to_jsonb(NEW)-'revoked_at'
   THEN RAISE insufficient_privilege; END IF;
   NEW.revoked_at:=at_ms;
   RETURN NEW;
 END IF;
 IF NEW.revoked_at IS NOT NULL OR NOT EXISTS(
      SELECT FROM app.installation i WHERE i.epoch=NEW.epoch AND i.service_mode=NEW.mode AND i.enabled AND NOT i.paused)
    OR (NEW.workspace_id IS NOT NULL AND NOT EXISTS(SELECT FROM app.workspace w
      WHERE w.id=NEW.workspace_id AND w.organization_id=NEW.organization_id))
 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('supplier-contract:'||NEW.organization_id,0));
 NEW.issued_at:=at_ms;
 IF EXISTS(SELECT FROM billing.supplier_contract c
     WHERE (c.epoch,c.mode,c.organization_id,c.supplier,c.account_hash,c.channel,c.product,c.recipient)
        =(NEW.epoch,NEW.mode,NEW.organization_id,NEW.supplier,NEW.account_hash,NEW.channel,NEW.product,NEW.recipient)
       AND c.workspace_id IS NOT DISTINCT FROM NEW.workspace_id
       AND c.revoked_at IS NULL AND c.expires_at>at_ms)
 THEN RAISE unique_violation; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION billing.guard_supplier_contract() FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE TRIGGER supplier_contract_guard BEFORE INSERT OR UPDATE OR DELETE ON billing.supplier_contract
 FOR EACH ROW EXECUTE FUNCTION billing.guard_supplier_contract();

-- Invoker only. The caller must derive the account, epoch and product from
-- durable evidence, and independently authorize the authenticated audience.
CREATE FUNCTION billing.supplier_permitted(team uuid,w uuid,epoch_id uuid,account_hash text,
 product text,channel text,recipient uuid,agreement uuid DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.ready() AND EXISTS(
   SELECT FROM billing.supplier_contract c JOIN app.installation i ON i.epoch=c.epoch AND i.service_mode=c.mode
   WHERE c.epoch=$3 AND c.mode=app.service_mode() AND i.enabled AND NOT i.paused
     AND c.organization_id=$1 AND c.workspace_id IS NOT DISTINCT FROM $2
     AND ($2 IS NULL OR EXISTS(SELECT FROM app.workspace s WHERE s.id=$2 AND s.organization_id=$1))
     AND c.supplier='dataforseo' AND c.account_hash=$4 AND c.product=$5 AND c.channel=$6 AND c.recipient=$7
     AND ($8 IS NULL OR c.reference=$8::text) AND c.revoked_at IS NULL
     AND floor(extract(epoch FROM clock_timestamp())*1000) BETWEEN c.issued_at AND c.expires_at-1
 )
$$;
REVOKE ALL ON FUNCTION billing.supplier_permitted(uuid,uuid,uuid,text,text,text,uuid,uuid)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Immutable document IDs can be reused by an identical refresh. Require
-- every real purchase of that copy to be covered, never just the newest.
CREATE INDEX market_document_receipts ON jobs.market_order(workspace_id,document_id)
 WHERE document_id IS NOT NULL;
CREATE FUNCTION billing.market_permitted(w uuid,doc uuid,channel text,recipient uuid DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; customer uuid; target uuid:=recipient; mode text; purchased boolean; j jobs.market_order;
BEGIN
 SELECT s.organization_id,s.customer_id,app.service_mode() INTO team,customer,mode
 FROM app.workspace s WHERE s.id=w AND app.ready();
 IF NOT FOUND OR mode IS NULL THEN RETURN false; END IF;
 -- A compacted local observation is still the owner's own analysis. The
 -- authorized session and workspace are checked before this exception.
 IF channel='app' AND mode IN ('selfhost','connect-local') THEN
   RETURN coalesce(session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.permits(w,false),false);
 END IF;
 IF doc IS NULL THEN RETURN false; END IF;
 SELECT d.body->>'delivery'='purchase' INTO purchased FROM data.document d WHERE d.workspace_id=w AND d.id=doc;
 IF NOT FOUND THEN RETURN false; END IF;
 IF purchased IS NOT TRUE THEN
   RETURN NOT EXISTS(SELECT FROM jobs.market_order o WHERE o.workspace_id=w AND o.document_id=doc);
 END IF;
 IF channel='app' THEN
   IF (session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
       AND app.permits(w,false)) IS NOT TRUE THEN RETURN false; END IF;
   target:=w;
 ELSIF channel IN ('api','mcp') THEN
   SELECT g.id INTO target FROM app.identity() a JOIN app.access_grant g ON a.binding='grant:'||g.id::text
    JOIN app.market_reader r ON r.grant_id=g.id
   WHERE a.granted_site=w AND a.granted_org=team AND g.kind=channel;
   IF NOT FOUND OR (recipient IS NOT NULL AND recipient<>target) THEN RETURN false; END IF;
 ELSIF channel NOT IN ('report','export','reuse') OR channel IS NULL THEN RETURN false;
 END IF;
 FOR j IN SELECT * FROM jobs.market_order o WHERE o.workspace_id=w AND o.document_id=doc LOOP
   IF (j.organization_id=team AND j.customer_id=customer AND j.state='complete'
      AND j.plan->>'scope'=j.scope_key AND j.plan#>>'{selection,kind}'=j.kind
      AND j.receipt->>'id'=j.id::text AND j.settled_at IS NOT NULL) IS NOT TRUE THEN RETURN false; END IF;
   IF j.plan->'simulated'='true'::jsonb AND NOT (j.plan ? 'pricing') THEN CONTINUE; END IF;
   IF (j.plan->'simulated'='false'::jsonb AND j.plan ? 'pricing'
      AND j.receipt ?& ARRAY['taskId','externalUsd'] AND j.receipt->>'chargedCents'=j.charged::text
      AND billing.supplier_permitted(team,w,j.epoch,j.scope_key,j.kind,channel,target)) IS NOT TRUE
   THEN RETURN false; END IF;
 END LOOP;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION billing.market_permitted(uuid,uuid,text,uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Cloud Connect meters the supplier purchase against the cloud wallet.
-- Require separate documented coverage for delivery and for metering.
CREATE FUNCTION billing.connect_licensed(g billing.connect_grant) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.side='cloud' AND g.price_version>1 AND g.agreement_id IS NOT NULL AND g.account_hash IS NOT NULL
   AND EXISTS(SELECT FROM app.installation i WHERE i.epoch=g.epoch AND i.service_mode='connect-cloud')
   AND billing.supplier_permitted(g.organization_id,NULL,g.epoch,g.account_hash,
       'keywordMetrics','connect',g.installation,g.agreement_id)
   AND billing.supplier_permitted(g.organization_id,NULL,g.epoch,g.account_hash,
       'keywordMetrics','wallet',g.installation,g.agreement_id)
$$;
REVOKE ALL ON FUNCTION billing.connect_licensed(billing.connect_grant) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- A wallet or budget lock can outlast the approval. Check again at the
-- actual reservation, leaving captures and releases of existing holds alone.
CREATE FUNCTION billing.guard_connect_reservation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT billing.test_profile() AND NOT EXISTS(
   SELECT FROM billing.connect_sale s JOIN billing.connect_grant g ON g.id=s.grant_id
   WHERE s.id=NEW.source_id AND g.organization_id=NEW.organization_id AND s.state='sent'
     AND billing.connect_valid(g) AND billing.connect_licensed(g))
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION billing.guard_connect_reservation() FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE TRIGGER connect_reservation BEFORE INSERT ON billing.ledger_event
 FOR EACH ROW WHEN (NEW.kind='reserve' AND NEW.source='connect')
 EXECUTE FUNCTION billing.guard_connect_reservation();

-- Preserve the existing grant, budget, idempotency and account checks.
ALTER FUNCTION billing.connect_remote(uuid,uuid,text,uuid,text,integer,integer,integer,uuid,integer,text)
 RENAME TO connect_remote_checked;
REVOKE ALL ON FUNCTION billing.connect_remote_checked(uuid,uuid,text,uuid,text,integer,integer,integer,uuid,integer,text)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE FUNCTION billing.connect_remote(gid uuid,installation_id uuid,key_hash text,op uuid,body_hash text,
 price integer,exposure_cents integer,version integer,payer uuid,risk_limit integer,account text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM billing.connect_grant g WHERE g.id=gid AND g.installation=installation_id
       AND g.account_hash=account AND g.organization_id=payer AND billing.connect_licensed(g))
 THEN RAISE insufficient_privilege; END IF;
 RETURN billing.connect_remote_checked(gid,installation_id,key_hash,op,body_hash,price,exposure_cents,
   version,payer,risk_limit,account);
END $$;
REVOKE ALL ON FUNCTION billing.connect_remote(uuid,uuid,text,uuid,text,integer,integer,integer,uuid,integer,text)
 FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.connect_remote(uuid,uuid,text,uuid,text,integer,integer,integer,uuid,integer,text) TO cf_app;

ALTER FUNCTION billing.connect_dispatch(uuid,uuid) RENAME TO connect_dispatch_checked;
REVOKE ALL ON FUNCTION billing.connect_dispatch_checked(uuid,uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE FUNCTION billing.connect_dispatch(sale uuid,gid uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_dispatch_checked(sale,gid) AND EXISTS(
   SELECT FROM billing.connect_grant g WHERE g.id=gid AND billing.connect_licensed(g))
$$;
REVOKE ALL ON FUNCTION billing.connect_dispatch(uuid,uuid) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.connect_dispatch(uuid,uuid) TO cf_app;

-- Never obstruct closing an accepted sale. A revoked license masks the
-- values on every later status request while preserving the original bill.
ALTER FUNCTION billing.connect_control(uuid,uuid,text,jsonb) RENAME TO connect_control_checked;
REVOKE ALL ON FUNCTION billing.connect_control_checked(uuid,uuid,text,jsonb) FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE FUNCTION billing.connect_control(gid uuid,installation_id uuid,fingerprint text,cmd jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE reply jsonb;
BEGIN
 reply:=billing.connect_control_checked(gid,installation_id,fingerprint,cmd);
 IF reply ? 'values' AND NOT billing.test_profile() AND NOT EXISTS(
   SELECT FROM billing.connect_grant g WHERE g.id=gid AND g.installation=installation_id AND billing.connect_licensed(g))
 THEN RETURN jsonb_set(reply,'{values}','null'); END IF;
 RETURN reply;
END $$;
REVOKE ALL ON FUNCTION billing.connect_control(uuid,uuid,text,jsonb) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.connect_control(uuid,uuid,text,jsonb) TO cf_app;
