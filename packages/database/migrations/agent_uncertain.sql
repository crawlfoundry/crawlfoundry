-- Fence the current generation immediately. Recovery skips this run and
-- both reservations remain open until the provider charge can be verified.
CREATE FUNCTION jobs.hold_agent_run(run uuid,gen integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen);
BEGIN
 IF r.runner<>'platform' OR r.failure IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.agent_run SET failure='acceptance_unknown',generation=generation+1 WHERE id=r.id;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION jobs.hold_agent_run(uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.hold_agent_run(uuid,integer) TO cf_worker;
