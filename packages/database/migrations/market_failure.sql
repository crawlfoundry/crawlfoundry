-- Why a market order failed (19 Dec 2026, docs/backlinks.md). A short code, never a
-- supplier answer or a key. The page names each failed part with its retry.
ALTER TABLE jobs.market_order ADD COLUMN failure text
  CONSTRAINT market_failure CHECK (failure IS NULL OR (state='failed' AND failure IN
    ('unfunded','rejected','unreadable','oversized','late','tariff')));

-- The worker records the reason once, right after it closed the order as failed.
CREATE FUNCTION jobs.market_failure(oid uuid,reason text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.market_order SET failure=reason WHERE id=oid AND state='failed' AND failure IS NULL;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION jobs.market_failure(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.market_failure(uuid,text) TO cf_worker;

-- Link parts of one domain whose newest order failed after the last saved day, for the
-- situation page of the organization's workspace. Orders of other organizations stay hidden.
CREATE FUNCTION jobs.market_link_failures(w uuid,target text) RETURNS TABLE(module text,failure text,at bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT x.module,x.failure,x.created_at FROM (
   SELECT DISTINCT ON (coalesce(o.plan#>>'{report,type}','links'))
     coalesce(o.plan#>>'{report,type}','links') AS module,o.state,o.failure,o.created_at
   FROM jobs.market_order o
   WHERE o.workspace_id=w AND o.organization_id=app.config('org')::uuid AND o.kind='marketLinks'
     AND o.accepted_at IS NOT NULL AND o.plan#>>'{selection,domain}'=target
     AND o.created_at>extract(epoch FROM statement_timestamp())*1000-30::bigint*86400000
   ORDER BY coalesce(o.plan#>>'{report,type}','links'),o.created_at DESC) x
 WHERE x.state='failed'
$$;
REVOKE ALL ON FUNCTION jobs.market_link_failures(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.market_link_failures(uuid,text) TO cf_app;
