-- A paid publication ID is derived from its content. After an erasure the
-- same content would map to the blocked ID forever. An order accepted after
-- that erasure is a new, separately confirmed purchase. It publishes under a
-- deterministic successor ID. The erased ID, its links and its receipt stay
-- untouched. An identical successor that still exists is reused. An order
-- accepted before any erasure in the chain stays blocked, so a late delivery
-- never brings the deleted publication back.
CREATE FUNCTION jobs.market_document_id(token text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT overlay(overlay(left(encode(sha256(convert_to('market-library/v1/'||token,'UTF8')),'hex'),32)
   placing '8' from 13 for 1) placing '8' from 17 for 1)::uuid
$$;

CREATE FUNCTION jobs.market_successor(j jobs.market_order,doc uuid,fingerprint text,
 OUT doc_id uuid,OUT token text)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE erased bigint;
BEGIN
 doc_id:=doc;
 token:=fingerprint;
 IF doc IS NULL OR fingerprint IS NULL OR fingerprint !~ '^[0-9a-f]{64}$'
    OR doc IS DISTINCT FROM jobs.market_document_id(fingerprint) OR j.accepted_at IS NULL THEN RETURN; END IF;
 FOR step IN 1..256 LOOP
   SELECT e.erased_at INTO erased FROM app.erasure e
   WHERE e.digest=encode(sha256(convert_to('document:'||j.workspace_id||':'||doc_id,'UTF8')),'hex');
   IF NOT FOUND THEN RETURN; END IF;
   EXIT WHEN erased>=j.accepted_at;
   token:=encode(sha256(convert_to('market-repurchase/v1/'||token,'UTF8')),'hex');
   doc_id:=jobs.market_document_id(token);
 END LOOP;
 -- Blocked or unbounded: keep the erased ID so the delivery fails without a charge.
 doc_id:=doc;
 token:=fingerprint;
END $$;
REVOKE ALL ON FUNCTION jobs.market_document_id(text),
 jobs.market_successor(jobs.market_order,uuid,text) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION jobs.market_finish(oid uuid,fence integer,outcome text,evidence jsonb,doc uuid,
 fingerprint text,payload jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.market_order; at_ms bigint; capture integer;
BEGIN
 IF fence IS NULL THEN RETURN false; END IF;
 j:=jobs.lock_market_order(oid,fence);
 IF j.id IS NULL THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF j.plan ? 'pricing' AND j.sent_at IS NULL THEN
   IF outcome NOT IN ('failed','pending') OR num_nonnulls(evidence,doc,fingerprint,payload)<>0
     THEN RAISE insufficient_privilege; END IF;
   PERFORM jobs.close_market_order(j,'failed',at_ms);
   RETURN true;
 END IF;
 IF outcome='pending' THEN
   IF num_nonnulls(evidence,doc,fingerprint,payload)<>0 THEN RAISE insufficient_privilege; END IF;
   UPDATE jobs.market_order SET lease_until=NULL,next_check_at=least(
     at_ms+least(300000,1000*(1<<least(9,j.generation-1))),j.sent_at+86400000)
     WHERE id=oid;
   RETURN true;
 END IF;
 IF outcome='failed' THEN
   IF num_nonnulls(doc,fingerprint,payload)<>0 OR (j.plan ? 'pricing' AND evidence IS NULL)
      OR (evidence IS NOT NULL AND jobs.market_evidence(j,evidence) IS NOT TRUE)
   THEN RAISE insufficient_privilege; END IF;
   PERFORM jobs.close_market_order(j,'failed',at_ms,0,evidence);
   RETURN true;
 END IF;
 IF outcome IS DISTINCT FROM 'complete' OR jobs.market_evidence(j,evidence) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
 capture:=(evidence->>'chargedCents')::integer;
 -- The order and workspace rows are locked, which serializes with erasure.
 SELECT r.doc_id,r.token INTO doc,fingerprint FROM jobs.market_successor(j,doc,fingerprint) r;
 IF jobs.publish_market(j,doc,fingerprint,payload,at_ms) THEN
   PERFORM jobs.close_market_order(j,'complete',at_ms,capture,evidence,doc);
 ELSE
   PERFORM jobs.close_market_order(j,'failed',at_ms,0,evidence);
 END IF;
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION jobs.market_reconcile(oid uuid,profile text,evidence jsonb,doc uuid,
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
   SELECT r.doc_id,r.token INTO doc,fingerprint FROM jobs.market_successor(j,doc,fingerprint) r;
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
