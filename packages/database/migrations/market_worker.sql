-- Acquire the same parent locks as admission before taking the order lock.
-- A fence is valid for one lease only, including after a worker restarts.
CREATE FUNCTION jobs.lock_market_order(oid uuid,fence integer) RETURNS jobs.market_order
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.market_order;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.market_order WHERE id=oid AND epoch=app.config('epoch')::uuid
   AND accepted_at IS NOT NULL AND settled_at IS NULL;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||j.workspace_id,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(j.organization_id::text));
 PERFORM billing.lock_parents(j.workspace_id,j.organization_id,j.customer_id,j.actor);
 SELECT * INTO j FROM jobs.market_order o WHERE o.id=oid AND o.epoch=j.epoch
   AND o.workspace_id=j.workspace_id AND o.organization_id=j.organization_id
   AND o.customer_id=j.customer_id AND o.actor=j.actor
   AND o.accepted_at IS NOT NULL AND o.settled_at IS NULL FOR UPDATE;
 IF NOT FOUND OR (fence IS NOT NULL AND (j.state<>'checking' OR j.generation<>fence
    OR coalesce(j.lease_until,0)<=extract(epoch FROM clock_timestamp())*1000)) THEN RETURN NULL; END IF;
 RETURN j;
END $$;

CREATE FUNCTION jobs.market_allowed(j jobs.market_order) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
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

CREATE FUNCTION jobs.close_market_order(j jobs.market_order,status text,at_ms bigint,
 capture integer DEFAULT 0,proof jsonb DEFAULT NULL,doc uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 j.state:=status;
 j.receipt:=proof;
 PERFORM billing.market_settle(j,capture,at_ms);
 UPDATE jobs.market_order SET state=j.state,charged=capture,receipt=j.receipt,document_id=doc,
   settled_at=at_ms,lease_until=NULL,next_check_at=NULL WHERE id=j.id AND settled_at IS NULL;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id AND organization_id=j.organization_id;
 PERFORM pg_notify('cf_changes','');
END $$;

CREATE FUNCTION jobs.market_due() RETURNS TABLE(id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY SELECT o.id FROM jobs.market_order o WHERE o.epoch=app.config('epoch')::uuid
   AND o.accepted_at IS NOT NULL AND o.settled_at IS NULL AND o.next_check_at<=at_ms
   AND coalesce(o.lease_until,0)<=at_ms ORDER BY o.next_check_at,o.id LIMIT 16;
END $$;

-- Commit the intent before I/O. Every subsequent generation may only look
-- up the original ID, even when the first worker died before the request.
CREATE FUNCTION jobs.market_claim(oid uuid,profile text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.market_order; at_ms bigint; lookup boolean; deadline bigint; lease bigint;
BEGIN
 j:=jobs.lock_market_order(oid,NULL);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF j.id IS NULL OR j.lease_until>at_ms OR j.next_check_at>at_ms THEN RETURN NULL; END IF;
 lookup:=j.sent_at IS NOT NULL;
 deadline:=coalesce(j.sent_at+86400000,j.expires_at);
 IF deadline<=at_ms OR (NOT lookup AND NOT jobs.market_allowed(j)) THEN
   PERFORM jobs.close_market_order(j,CASE WHEN lookup THEN 'unresolved' ELSE 'failed' END,at_ms);
   RETURN NULL;
 END IF;
 IF profile IS DISTINCT FROM j.scope_key THEN
   UPDATE jobs.market_order SET next_check_at=least(deadline,at_ms+1000) WHERE id=oid;
   RETURN NULL;
 END IF;
 lease:=least(at_ms+90000,j.sent_at+86400000);
 UPDATE jobs.market_order SET state='checking',sent_at=coalesce(sent_at,at_ms),generation=generation+1,
   lease_until=lease,next_check_at=lease
   WHERE id=oid RETURNING * INTO j;
 RETURN jsonb_build_object('id',oid,'generation',j.generation,'plan',j.plan,'lookup',lookup);
END $$;

CREATE FUNCTION jobs.market_permitted(oid uuid,fence integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.market_order;
BEGIN
 IF fence IS DISTINCT FROM 1 THEN RETURN false; END IF;
 j:=jobs.lock_market_order(oid,fence);
 RETURN j.id IS NOT NULL AND jobs.market_allowed(j)
   AND least(j.expires_at,j.lease_until)>extract(epoch FROM clock_timestamp())*1000;
END $$;

CREATE FUNCTION jobs.market_finish(oid uuid,fence integer,outcome text,evidence jsonb,doc uuid,
 fingerprint text,payload jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.market_order; at_ms bigint; selection jsonb; items jsonb; capture integer;
BEGIN
 IF fence IS NULL THEN RETURN false; END IF;
 j:=jobs.lock_market_order(oid,fence);
 IF j.id IS NULL THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF outcome IN ('pending','failed') THEN
   IF evidence IS NOT NULL OR doc IS NOT NULL OR fingerprint IS NOT NULL OR payload IS NOT NULL
     THEN RAISE insufficient_privilege; END IF;
   IF outcome='pending' THEN
     UPDATE jobs.market_order SET lease_until=NULL,next_check_at=least(
       at_ms+least(300000,1000*(1<<least(9,j.generation-1))),j.sent_at+86400000)
       WHERE id=oid;
   ELSE
     PERFORM jobs.close_market_order(j,'failed',at_ms);
   END IF;
   RETURN true;
 END IF;
 IF outcome IS DISTINCT FROM 'complete' OR doc IS NULL OR fingerprint IS NULL
    OR jsonb_typeof(evidence->'chargedCents') IS DISTINCT FROM 'number'
    OR (evidence->>'chargedCents') !~ '^[0-9]{1,10}$'
    OR (evidence->>'chargedCents')::bigint>j.price
    OR evidence<>jsonb_build_object('id',oid,'chargedCents',evidence->'chargedCents')
   THEN RAISE insufficient_privilege; END IF;
 capture:=(evidence->>'chargedCents')::integer;
 selection:=j.plan->'selection';
 items:=CASE j.kind WHEN 'marketLinks' THEN payload->'links' ELSE payload->'rows' END;
 IF (payload->>'delivery'='library' AND payload->>'kind'=j.kind AND selection->>'kind'=j.kind
     AND payload->'domain'=selection->'domain' AND payload->'market'=selection->'market'
     AND payload->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND pg_input_is_valid(payload->>'date','date')
     AND payload->>'date' BETWEEN selection->>'from' AND selection->>'to'
     AND payload->>'date'<=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD')
     AND jsonb_typeof(payload->'source')='string' AND length(btrim(payload->>'source')) BETWEEN 1 AND 64
     AND payload->>'origin' IN ('history','snapshot') AND jsonb_typeof(payload->'partial')='boolean'
     AND jsonb_typeof(items)='array') IS DISTINCT FROM true
   THEN RAISE insufficient_privilege; END IF;
 IF (jsonb_array_length(items)<=(j.plan->>'rows')::integer) IS NOT TRUE
   OR (jsonb_array_length(items)=0 AND payload->'total' IS DISTINCT FROM '0'::jsonb)
   THEN RAISE insufficient_privilege; END IF;
 -- A completed receipt remains auditable after revocation or erasure.
 -- Never restore a removed document or bill for an undeliverable result.
 IF jobs.market_allowed(j) AND NOT EXISTS(SELECT FROM app.erasure
     WHERE digest=encode(sha256(convert_to('document:'||j.workspace_id||':'||doc,'UTF8')),'hex')) THEN
   INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
   VALUES(j.workspace_id,doc,j.kind,(payload->>'source')||' · '||(payload->>'date'),payload,at_ms,at_ms,fingerprint)
   ON CONFLICT (workspace_id,id) DO NOTHING;
   -- A paid refresh may return exactly the last publication. Reuse its immutable copy.
   IF FOUND OR EXISTS(SELECT FROM data.document d WHERE d.workspace_id=j.workspace_id AND d.id=doc
       AND d.kind=j.kind AND d.fingerprint=$6 AND d.body=payload) THEN
     PERFORM jobs.close_market_order(j,'complete',at_ms,capture,evidence,doc);
     RETURN true;
   END IF;
 END IF;
 PERFORM jobs.close_market_order(j,'failed',at_ms,0,evidence);
 RETURN true;
END $$;

REVOKE ALL ON FUNCTION jobs.lock_market_order(uuid,integer),jobs.market_allowed(jobs.market_order),
 jobs.close_market_order(jobs.market_order,text,bigint,integer,jsonb,uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.market_due(),jobs.market_claim(uuid,text),jobs.market_permitted(uuid,integer),
 jobs.market_finish(uuid,integer,text,jsonb,uuid,text,jsonb) TO cf_worker;
