-- Commands on one website must not wait for each other in a circle.
--
-- 1. A purchase locks its payer before the website. Everybody else stores rows
--    under the website lock, and each new row checks its customer, user or
--    membership with FOR KEY SHARE. FOR UPDATE refuses that check, FOR NO KEY
--    UPDATE does not. Purchases still exclude each other, a changed membership
--    and a deleted parent as before.
CREATE OR REPLACE FUNCTION billing.lock_parents(w uuid, payer uuid, client uuid, subject text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM FROM billing.budget WHERE kind='installation' AND billing.budget.subject='local' ORDER BY id FOR UPDATE;
 PERFORM FROM auth."user" WHERE id=subject FOR NO KEY UPDATE;
 PERFORM FROM billing.wallet WHERE organization_id=payer FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing account'; END IF;
 PERFORM FROM app.membership WHERE organization_id=payer AND user_id=subject FOR NO KEY UPDATE;
 PERFORM FROM app.customer WHERE id=client AND organization_id=payer FOR NO KEY UPDATE;
 PERFORM FROM app.workspace WHERE id=w AND organization_id=payer
   AND (session_user='cf_worker' OR customer_id=client) FOR UPDATE;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
END $$;

-- 2. The purchase then locks the same wallet again. With the same strength it never
--    has to wait for its own payer. The difference is only the foreign key of
--    billing.ledger_event, and every writer of that table locks the wallet first.
DO $$
DECLARE
 target regprocedure:='billing.lock_wallet(uuid,text)';
 source text:=pg_get_functiondef(target);
 strong text:='PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;';
BEGIN
 IF cardinality(string_to_array(source,strong)) IS DISTINCT FROM 2 THEN
  RAISE EXCEPTION 'Unexpected definition of %',target;
 END IF;
 EXECUTE replace(source,strong,'PERFORM FROM billing.wallet WHERE organization_id=team FOR NO KEY UPDATE;');
END $$;

-- 3. "Run now" locked the website and the membership of the person first and the
--    payer of the schedule afterwards. It now takes the module locks, then the payer,
--    then the website, like jobs.lock_market_request and jobs.accept_market. The
--    scheduler starts with the payer too, but takes no module locks before it.
--    Whoever may not start the run locks nobody. jobs.claim_automation_slot still
--    decides about the run and gives the answer.
CREATE FUNCTION jobs.lock_automation_payer(w uuid, sid uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s record;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR app.config('action') IS DISTINCT FROM 'start' OR app.permits(w,true) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 SELECT a.organization_id,a.customer_id,x.created_by,x.tool_kind INTO s
  FROM jobs.automation_schedule x JOIN app.workspace a ON a.id=x.workspace_id
  WHERE x.id=sid AND a.id=w AND a.organization_id=app.config('org')::uuid;
 IF NOT FOUND THEN RETURN; END IF;
 -- The condition of jobs.claim_automation_slot (edit_level.sql).
 IF s.tool_kind<>'audit' AND jobs.automation_buyer(app.config('actor'),w) IS NOT TRUE THEN RETURN; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(s.organization_id::text));
 PERFORM billing.lock_parents(w,s.organization_id,s.customer_id,s.created_by);
 -- A save may have named another payer while this one was waiting.
 IF (SELECT x.created_by FROM jobs.automation_schedule x WHERE x.id=sid) IS DISTINCT FROM s.created_by
 THEN RAISE serialization_failure; END IF;
END $$;
REVOKE ALL ON FUNCTION jobs.lock_automation_payer(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.lock_automation_payer(uuid,uuid) TO cf_app;
