-- Last check before money is reserved: every product an order buys needs an open
-- channel with an agreement for exactly this product and supplier account. The
-- order itself says what it buys, never the caller.
--
-- To let a source sell something new, add its orders at the marker of
-- billing.<source>_needs. A new source needs such a function, a branch in
-- billing.order_needs and its name in the source list of the ledger.
DO $check$
BEGIN
 IF position('WHEN ''visibility'' THEN ARRAY[''visibility''] END;'
   IN pg_get_functiondef('billing.guard_purchase_reservation()'::regprocedure))=0
 THEN RAISE EXCEPTION 'Unexpected purchase guard'; END IF;
END $check$;

-- One row for each product and supplier of the order. account_hash NULL: the account
-- is chosen for each request and checked there, so one open agreement of this supplier
-- is enough. supplier NULL: the supplier is chosen for each request as well. An order
-- whose own account is missing gives an empty text, which no agreement covers.
-- approved: an approval of its own permits the sale.
CREATE FUNCTION billing.market_needs(p_team uuid,p_order uuid)
 RETURNS TABLE(supplier text,product text,account_hash text,approved boolean)
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'dataforseo'::text,o.kind,o.scope_key,false
 FROM jobs.market_order o WHERE o.id=p_order AND o.organization_id=p_team
 -- next order of this source
$$;
-- In the Cloud two single approvals permit a keyword order without an agreement.
CREATE FUNCTION billing.keyword_needs(p_team uuid,p_order uuid)
 RETURNS TABLE(supplier text,product text,account_hash text,approved boolean)
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'dataforseo'::text,billing.keyword_product(o.plan#>>'{quote,kind}'),o.scope_key,
   CASE WHEN (SELECT i.service_mode FROM app.installation i)='cloud' THEN billing.cloud_metrics_locked(o) ELSE false END
 FROM jobs.keyword_order o WHERE o.id=p_order AND o.organization_id=p_team
 -- next order of this source
$$;
CREATE FUNCTION billing.discovery_needs(p_team uuid,p_order uuid)
 RETURNS TABLE(supplier text,product text,account_hash text,approved boolean)
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'dataforseo'::text,'keywordDiscovery'::text,coalesce(t.plan#>>'{binding,accountHash}',''),false
 FROM data.discovery_task t WHERE t.id=p_order AND t.organization_id=p_team
 -- next order of this source
$$;
CREATE FUNCTION billing.area_needs(p_team uuid,p_order uuid)
 RETURNS TABLE(supplier text,product text,account_hash text,approved boolean)
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'dataforseo'::text,'area'::text,
   coalesce(billing.cloud_metrics_profile((s.approved_rates->>'accountId')::uuid),''),false
 FROM jobs.area_run r JOIN jobs.area_schedule s ON s.id=r.schedule_id
 WHERE r.id=p_order AND r.organization_id=p_team AND s.organization_id=p_team
 -- next order of this source
$$;
-- The account that answers for a provider when the balance pays, the same as supplierOf
-- in packages/core. The makers' own accounts are never resold, so a provider keeps its
-- own name here, which no agreement covers. The same happens to an unknown one.
CREATE FUNCTION billing.visibility_supplier(p_provider text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN billing.visibility_market(p_provider) THEN 'dataforseo'
   WHEN p_provider IN ('perplexity','anthropic','openrouter') THEN 'openrouter'
   ELSE coalesce(p_provider,'unknown') END
$$;
-- A run over many questions reserves before its suppliers are known. Before every paid
-- question jobs.visibility_sale_open checks the one that answers. The run reserves a
-- second time under rest_id for answers without a receipt.
CREATE FUNCTION billing.visibility_needs(p_team uuid,p_order uuid)
 RETURNS TABLE(supplier text,product text,account_hash text,approved boolean)
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.visibility_supplier(r.provider),'visibility'::text,NULL::text,false
 FROM data.visibility_run r JOIN app.workspace w ON w.id=r.workspace_id
 WHERE r.id=p_order AND w.organization_id=p_team
 -- The own model of the installation is free and has no supplier.
 UNION ALL SELECT DISTINCT billing.visibility_supplier(p.item->>'provider'),'visibility',NULL,false
 FROM data.visibility_exploration e CROSS JOIN LATERAL jsonb_array_elements(e.providers) p(item)
 WHERE e.id=p_order AND e.organization_id=p_team AND p.item->>'provider' IS DISTINCT FROM 'local'
 UNION ALL SELECT NULL,'visibility',NULL,false
 FROM jobs.visibility_batch b WHERE p_order IN (b.id,b.rest_id) AND b.organization_id=p_team
 -- next order of this source
$$;
-- Closing a channel also stops what a single approval would still allow. Without an
-- entry the approval counts. A closing at the same time waits or is seen here.
CREATE FUNCTION billing.channel_closed(p_channel text,p_supplier text) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM FROM billing.purchase_channel c WHERE c.channel=p_channel AND c.supplier=p_supplier FOR SHARE;
 RETURN EXISTS(SELECT FROM billing.purchase_channel c JOIN app.installation i ON i.epoch=c.epoch
   WHERE c.channel=p_channel AND c.supplier=p_supplier AND NOT c.open);
END $$;
-- The Cloud sells agent work under a seller approval of its own for one website. The
-- models come from OpenRouter only.
CREATE FUNCTION billing.agent_needs(p_team uuid,p_order uuid)
 RETURNS TABLE(supplier text,product text,account_hash text,approved boolean)
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'openrouter'::text,'agent'::text,NULL::text,EXISTS(
   SELECT FROM billing.agent_instruction n JOIN billing.agent_seller c ON c.id=n.seller_id
   JOIN billing.cloud_approval f ON f.id=c.approval_id
   CROSS JOIN LATERAL (SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS now_ms) t
   WHERE n.wake_id=r.wake_id AND c.workspace_id=r.workspace_id AND f.organization_id=r.organization_id
     AND c.revoked_at IS NULL AND t.now_ms>=c.issued_at AND t.now_ms<c.expires_at AND billing.cloud_active(f,t.now_ms))
   AND NOT billing.channel_closed(billing.sales_channel((SELECT i.service_mode FROM app.installation i)),'openrouter')
 FROM jobs.agent_run r WHERE r.id=p_order AND r.organization_id=p_team
 -- next order of this source
$$;

CREATE FUNCTION billing.order_needs(p_source text,p_team uuid,p_order uuid)
 RETURNS TABLE(supplier text,product text,account_hash text,approved boolean)
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 CASE p_source
  WHEN 'market' THEN RETURN QUERY SELECT * FROM billing.market_needs(p_team,p_order);
  WHEN 'keyword' THEN RETURN QUERY SELECT * FROM billing.keyword_needs(p_team,p_order);
  WHEN 'discovery' THEN RETURN QUERY SELECT * FROM billing.discovery_needs(p_team,p_order);
  WHEN 'area' THEN RETURN QUERY SELECT * FROM billing.area_needs(p_team,p_order);
  WHEN 'visibility' THEN RETURN QUERY SELECT * FROM billing.visibility_needs(p_team,p_order);
  WHEN 'agent' THEN RETURN QUERY SELECT * FROM billing.agent_needs(p_team,p_order);
  -- next source
  ELSE RAISE insufficient_privilege;
 END CASE;
END $$;

-- NULL as product means any product to billing.purchase_block, so it is refused here.
-- Without an account any open agreement of the supplier is enough, without a supplier
-- any open agreement for the product.
CREATE FUNCTION billing.product_open(p_channel text,p_supplier text,p_product text,p_account text) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE a record;
BEGIN
 IF p_channel IS NULL OR p_product IS NULL THEN RETURN false; END IF;
 IF p_account IS NOT NULL THEN
   RETURN p_supplier IS NOT NULL AND billing.purchase_lock(p_channel,p_supplier,p_product,p_account) IS NULL;
 END IF;
 FOR a IN SELECT DISTINCT x.supplier,x.account_hash FROM billing.supplier_agreement x
     WHERE x.channel=p_channel AND (p_supplier IS NULL OR x.supplier=p_supplier) AND p_product=ANY(x.products)
     ORDER BY x.supplier,x.account_hash LOOP
   IF billing.purchase_lock(p_channel,a.supplier,p_product,a.account_hash) IS NULL THEN RETURN true; END IF;
 END LOOP;
 RETURN false;
END $$;

CREATE OR REPLACE FUNCTION billing.guard_purchase_reservation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE mode text:=(SELECT i.service_mode FROM app.installation i); need record; known boolean:=false;
BEGIN
 IF billing.test_profile() THEN RETURN NEW; END IF;
 -- A paired sale is checked against its pairing (billing.guard_connect_reservation).
 IF NEW.source='connect' THEN RETURN NEW; END IF;
 -- An audit runs on our own servers. The Connect seller sells supplier data only.
 IF NEW.source='audit' AND mode IS DISTINCT FROM 'connect-cloud' THEN RETURN NEW; END IF;
 FOR need IN SELECT * FROM billing.order_needs(NEW.source,NEW.organization_id,NEW.source_id) LOOP
   known:=true;
   -- A self-hosted installation pays its supplier itself, a paired one asks its hub.
   CONTINUE WHEN need.approved OR mode IN ('selfhost','connect-local');
   IF billing.product_open(billing.sales_channel(mode),need.supplier,need.product,need.account_hash) IS NOT TRUE
     THEN RAISE insufficient_privilege; END IF;
 END LOOP;
 -- An order that does not exist or belongs to another organization buys nothing.
 IF NOT known THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION billing.market_needs(uuid,uuid),billing.keyword_needs(uuid,uuid),billing.discovery_needs(uuid,uuid),
 billing.area_needs(uuid,uuid),billing.visibility_supplier(text),billing.visibility_needs(uuid,uuid),
 billing.channel_closed(text,text),billing.agent_needs(uuid,uuid),
 billing.order_needs(text,uuid,uuid),billing.product_open(text,text,text,text),billing.guard_purchase_reservation()
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
