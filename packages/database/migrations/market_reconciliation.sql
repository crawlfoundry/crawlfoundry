-- Ask only for the existing receipt. Revoked users cannot receive the
-- document, but the operator still needs to reconcile the original cost.
CREATE FUNCTION jobs.market_review(oid uuid,profile text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',o.id,'plan',o.plan,'sentAt',o.sent_at)
 FROM jobs.market_order o JOIN app.workspace w ON w.id=o.workspace_id
   AND w.organization_id=o.organization_id AND w.customer_id=o.customer_id
 WHERE session_user='cf_worker' AND app.ready()
   AND o.id=oid AND o.scope_key=profile AND o.plan->>'scope'=profile
   AND o.state='unresolved' AND o.sent_at IS NOT NULL AND o.settled_at IS NOT NULL
   AND o.receipt IS NULL AND o.charged=0
$$;

CREATE FUNCTION jobs.market_reconcile(oid uuid,profile text,evidence jsonb,doc uuid,
 fingerprint text,payload jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.market_order; h record; difference integer; delivered boolean:=false; at_ms bigint;
BEGIN
 IF jobs.market_review(oid,profile) IS NULL THEN RETURN false; END IF;
 SELECT * INTO STRICT j FROM jobs.market_order WHERE id=oid;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||j.workspace_id,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(j.organization_id::text));
 PERFORM billing.lock_parents(j.workspace_id,j.organization_id,j.customer_id,j.actor);
 SELECT * INTO j FROM jobs.market_order o WHERE o.id=oid AND o.state='unresolved'
   AND o.organization_id=j.organization_id AND o.workspace_id=j.workspace_id
   AND o.customer_id=j.customer_id AND o.actor=j.actor FOR UPDATE;
 IF NOT FOUND OR jobs.market_review(oid,profile) IS NULL THEN RETURN false; END IF;
 IF jobs.market_evidence(j,evidence) IS NOT TRUE OR num_nonnulls(doc,fingerprint,payload) NOT IN (0,3)
   THEN RAISE insufficient_privilege; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 -- A restored order can prove the original expense, but a new epoch can
 -- never inherit consent to publish a payload from the old installation.
 IF payload IS NOT NULL AND j.epoch=app.config('epoch')::uuid THEN
   delivered:=jobs.publish_market(j,doc,fingerprint,payload,at_ms);
 END IF;

 -- Settlement released the wallet and recorded the maximum direct expense.
 -- Correct only the original non-parallel cents counters, including any
 -- organization limit added while the order was still pending.
 IF j.plan->'simulated'='false'::jsonb THEN
   difference:=j.price-(evidence->>'chargedCents')::integer;
   FOR h IN SELECT l.* FROM billing.market_hold l JOIN billing.budget b ON b.id=l.budget
       WHERE l.order_id=oid AND b.unit='cents' AND b.period<>'parallel'
       ORDER BY b.id FOR UPDATE OF l,b LOOP
     IF NOT h.settled OR h.amount<>j.price THEN RAISE check_violation; END IF;
     UPDATE billing.counter SET consumed=consumed-difference
       WHERE budget=h.budget AND "window"=h."window" AND consumed>=h.amount;
     IF NOT FOUND THEN RAISE check_violation; END IF;
   END LOOP;
 END IF;
 -- Keep the original settlement time and the released test wallet charge.
 UPDATE jobs.market_order SET state=CASE WHEN delivered THEN 'complete' ELSE 'failed' END,
   receipt=evidence,next_check_at=NULL,document_id=CASE WHEN delivered THEN doc END,
   charged=CASE WHEN delivered AND j.plan->'simulated'='false'::jsonb
                THEN (evidence->>'chargedCents')::integer ELSE 0 END
 WHERE id=oid AND state='unresolved';
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id
   AND organization_id=j.organization_id AND customer_id=j.customer_id;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION jobs.market_review(uuid,text),
 jobs.market_reconcile(uuid,text,jsonb,uuid,text,jsonb) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION jobs.market_review(uuid,text),
 jobs.market_reconcile(uuid,text,jsonb,uuid,text,jsonb) TO cf_worker;

-- The original check locks the wallet, customer and site. Check the market
-- orders under those locks, before returning any bindings for reassignment.
ALTER FUNCTION app.customer_context(uuid,text,integer,uuid,uuid) RENAME TO customer_context_base;
REVOKE ALL ON FUNCTION app.customer_context_base(uuid,text,integer,uuid,uuid) FROM PUBLIC,cf_app,cf_worker;
CREATE FUNCTION app.customer_context(team uuid,expected text,version integer,w uuid,client uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE details jsonb:=app.customer_context_base(team,expected,version,w,client);
BEGIN
 IF details ? 'customer' AND EXISTS(SELECT FROM jobs.market_order o
   WHERE o.workspace_id=w AND o.organization_id=team AND o.state IN ('queued','checking','unresolved'))
 THEN RETURN jsonb_build_object('error','conflict'); END IF;
 RETURN details;
END $$;
GRANT EXECUTE ON FUNCTION app.customer_context(uuid,text,integer,uuid,uuid) TO cf_app;
