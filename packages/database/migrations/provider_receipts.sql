-- Supplier evidence is independent of the EUR risk meter. Legacy rows have
-- neither an original USD amount nor a reversible supplier identifier here.
CREATE FUNCTION billing.valid_provider_receipt(proof jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_typeof(proof)='object' AND proof ?& ARRAY['provider','hash','usd']
   AND proof-ARRAY['provider','hash','usd']='{}'::jsonb
   AND jsonb_typeof(proof->'provider')='string'
   AND proof->>'provider' IN ('dataforseo','openrouter','anthropic','openai','gemini','perplexity')
   AND (proof->'hash'='null' OR (jsonb_typeof(proof->'hash')='string' AND proof->>'hash'~'^[0-9a-f]{64}$'))
   AND (proof->'usd'='null' OR (jsonb_typeof(proof->'usd')='string'
     AND proof->>'usd'~'^(0|[1-9][0-9]{0,17})(\.[0-9]{1,18})?$'))
$$;
REVOKE ALL ON FUNCTION billing.valid_provider_receipt(jsonb) FROM PUBLIC;
ALTER TABLE app.provider_usage ADD COLUMN receipt jsonb CHECK (
 receipt IS NULL OR (kind='openrouter' AND receipt->>'provider'='openrouter' AND billing.valid_provider_receipt(receipt))
);
ALTER TABLE data.discovery_send ADD COLUMN receipt jsonb CHECK (billing.valid_provider_receipt(receipt));

-- Keep an identifiable answer even if it cannot be settled. This does not
-- authorize a payment or a change to an earlier receipt.
CREATE FUNCTION jobs.record_agent_receipt(run uuid,gen integer,reference_id uuid,proof jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_worker','cf_agent') OR NOT app.ready() OR proof IS NULL THEN
   RAISE insufficient_privilege;
 END IF;
 UPDATE app.provider_usage u SET receipt=proof
 FROM billing.agent_dispatch d JOIN jobs.agent_run r ON r.id=d.run_id
 WHERE u.id=reference_id AND u.id=d.ref AND d.run_id=run AND d.generation=gen AND r.generation=gen
   AND r.state='running' AND u.cost_cents IS NULL AND (u.receipt IS NULL OR u.receipt=proof);
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION jobs.record_agent_receipt(uuid,integer,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.record_agent_receipt(uuid,integer,uuid,jsonb) TO cf_worker;
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='cf_agent') THEN
   GRANT EXECUTE ON FUNCTION jobs.record_agent_receipt(uuid,integer,uuid,jsonb) TO cf_agent;
 END IF;
END $$;

-- Only the original sender may attach evidence, also after lease expiry.
-- Missing cost keeps the send open. Never rewrite a completed send.
CREATE FUNCTION data.discovery_receipt(task uuid,held_lease uuid,at_step integer,at_part integer,cost numeric,proof jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR proof IS NULL THEN RAISE insufficient_privilege; END IF;
 UPDATE data.discovery_send SET receipt=proof
 WHERE task_id=task AND step=at_step AND part=at_part AND sender=held_lease AND state='sent'
   AND (receipt IS NULL OR receipt=proof);
 IF NOT FOUND THEN RETURN false; END IF;
 IF cost IS NULL THEN RETURN true; END IF;
 RETURN data.discovery_answer(task,held_lease,at_step,at_part,cost);
END $$;
REVOKE ALL ON FUNCTION data.discovery_receipt(uuid,uuid,integer,integer,numeric,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.discovery_receipt(uuid,uuid,integer,integer,numeric,jsonb) TO cf_worker;
