-- Operator notices (19 Dec 2026, docs/adr/0013-errors.md). A market order that failed for
-- a reason only the operator of the installation can fix (the family operator in
-- packages/contracts/src/reasons.ts) leaves one entry in the activity of its organization
-- per reason and UTC day, attributed to the person who placed the order. The worker
-- decides the family, names the reason it recorded and then mails the operator. The
-- mail key holds that mail to one per reason and day. The entry names only the reason
-- code, never a supplier answer.
CREATE FUNCTION jobs.market_notice(oid uuid,reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.market_order; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 day_start bigint:=at_ms-at_ms%86400000;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO o FROM jobs.market_order WHERE id=oid AND state='failed' AND failure=reason;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('operator_notice:'||o.organization_id::text||':'||o.failure));
 IF NOT EXISTS(SELECT FROM app.organization_event e WHERE e.organization_id=o.organization_id
     AND e.action='operatorIssue' AND e.target=o.failure AND e.at>=day_start) THEN
   INSERT INTO app.organization_event(organization_id,at,action,actor,subject,target,before,after)
   VALUES(o.organization_id,at_ms,'operatorIssue',o.actor,o.workspace_id::text,o.failure,NULL,'market');
 END IF;
 RETURN jsonb_build_object('reason',o.failure,
   'day',to_char(to_timestamp(day_start/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD'),
   'operator',(SELECT u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id));
END $$;
REVOKE ALL ON FUNCTION jobs.market_notice(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.market_notice(uuid,text) TO cf_worker;
