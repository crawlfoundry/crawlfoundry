-- The reservation and the exact tenant-scoped delivery must commit together.
CREATE FUNCTION jobs.check_market_admission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (CASE NEW.plan->'simulated'
   WHEN 'true'::jsonb THEN billing.test_profile() AND EXISTS(SELECT FROM billing.ledger_event e
     WHERE e.organization_id=NEW.organization_id AND e.source='market' AND e.source_id=NEW.id
       AND e.kind='reserve' AND e.cents=NEW.price AND e.price_version=NEW.price_version
       AND e.beneficiary=NEW.actor)
   WHEN 'false'::jsonb THEN NEW.price BETWEEN 1 AND (NEW.plan->>'dailyBudgetCents')::integer
     AND NOT EXISTS(SELECT FROM billing.ledger_event e WHERE e.organization_id=NEW.organization_id
       AND e.source='market' AND e.source_id=NEW.id AND e.kind='reserve')
 END) IS NOT TRUE
 OR EXISTS(SELECT FROM billing.applies(NEW.workspace_id,NEW.organization_id,NEW.customer_id,NEW.actor) b
   WHERE b.unit<>'pages' AND NOT EXISTS(SELECT FROM billing.market_hold h
     WHERE h.order_id=NEW.id AND h.budget=b.id AND NOT h.settled
       AND h.amount=CASE b.unit WHEN 'cents' THEN NEW.price ELSE 1 END
       AND h."window"=CASE b.period WHEN 'daily' THEN (NEW.accepted_at/86400000)::text ELSE b.period END))
 OR NOT EXISTS(SELECT FROM pgboss.job q WHERE q.name='market-data-v1' AND q.id=NEW.id AND q.data=
     jsonb_build_object('v',1,'id',NEW.id,'workspaceId',NEW.workspace_id,'organizationId',NEW.organization_id))
 THEN RAISE EXCEPTION 'Unreserved market order' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION jobs.check_market_admission() FROM PUBLIC,cf_app,cf_worker;
CREATE CONSTRAINT TRIGGER market_admission AFTER UPDATE OF accepted_at ON jobs.market_order
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL) EXECUTE FUNCTION jobs.check_market_admission();
