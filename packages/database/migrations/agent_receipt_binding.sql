-- The model envelope stores only a hash. Operator reconciliation stores the
-- original supplier ID. Both identify the same OpenRouter call.
CREATE FUNCTION billing.agent_receipt_hash(external_id text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(external_id,'UTF8')),'hex')
$$;
REVOKE ALL ON FUNCTION billing.agent_receipt_hash(text) FROM PUBLIC;
CREATE INDEX agent_operator_receipt_hash ON billing.agent_receipt (billing.agent_receipt_hash(external_id));
CREATE INDEX agent_model_receipt_hash ON app.provider_usage ((receipt->>'hash'))
 WHERE kind='openrouter' AND receipt->>'hash' IS NOT NULL;

-- Serialize the two writers by supplier ID, including across simultaneous
-- runs. Existing receipts participate without rewriting settled history.
CREATE FUNCTION billing.bind_agent_receipt() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE reference_id uuid; fingerprint text;
BEGIN
 IF TG_TABLE_NAME='agent_receipt' THEN
   reference_id:=NEW.ref;
   fingerprint:=billing.agent_receipt_hash(NEW.external_id);
 ELSE
   reference_id:=NEW.id;
   fingerprint:=NEW.receipt->>'hash';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('agent-receipt:'||fingerprint,0));
 IF EXISTS(SELECT FROM app.provider_usage u WHERE u.kind='openrouter'
           AND u.receipt->>'hash'=fingerprint AND u.id<>reference_id)
    OR EXISTS(SELECT FROM billing.agent_receipt a WHERE billing.agent_receipt_hash(a.external_id)=fingerprint
              AND a.ref<>reference_id)
 THEN RAISE unique_violation; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION billing.bind_agent_receipt() FROM PUBLIC;
CREATE TRIGGER bind_agent_invoice BEFORE INSERT ON billing.agent_receipt
 FOR EACH ROW EXECUTE FUNCTION billing.bind_agent_receipt();
CREATE TRIGGER bind_agent_envelope AFTER UPDATE OF receipt ON app.provider_usage
 FOR EACH ROW WHEN (NEW.kind='openrouter' AND NEW.receipt->>'hash' IS NOT NULL)
 EXECUTE FUNCTION billing.bind_agent_receipt();

-- Recovery can fence the sender before its reply arrives. Bind evidence
-- only to the original dispatch, never authorize settlement on a lost lease.
CREATE OR REPLACE FUNCTION jobs.record_agent_receipt(run uuid,gen integer,reference_id uuid,proof jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE active boolean;
BEGIN
 IF session_user NOT IN ('cf_worker','cf_agent') OR NOT app.ready() OR proof IS NULL THEN
   RAISE insufficient_privilege;
 END IF;
 SELECT r.generation=gen INTO active
 FROM jobs.agent_run r JOIN billing.agent_dispatch d ON d.run_id=r.id
 WHERE r.id=run AND d.ref=reference_id AND d.generation=gen
   AND r.runner='platform' AND r.state='running' AND r.settled_at IS NULL
   AND ((r.generation=gen AND r.failure IS NULL) OR
        (r.generation=gen+1 AND r.failure='acceptance_unknown' AND proof->>'hash' IS NOT NULL
         AND NOT EXISTS(SELECT FROM billing.agent_dispatch n WHERE n.run_id=r.id AND n.round>d.round)))
 FOR UPDATE OF r;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE app.provider_usage u SET receipt=proof
 WHERE u.id=reference_id AND u.cost_cents IS NULL AND (u.receipt IS NULL OR u.receipt=proof);
 RETURN FOUND AND active;
END $$;
