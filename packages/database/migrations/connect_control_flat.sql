-- connect_control owns the public grant and the independent keyword-access check.
-- Keep the existing action implementations, their row locks and their ACLs.
-- Only this caller's migration-owner context may reach the private functions.
ALTER FUNCTION billing.connect_control_once(uuid,uuid,text,jsonb) SECURITY INVOKER;
ALTER FUNCTION billing.connect_control_test(uuid,uuid,text,jsonb) SECURITY INVOKER;
ALTER FUNCTION billing.connect_grant_control(uuid,uuid,text,jsonb) SECURITY INVOKER;
ALTER FUNCTION billing.connect_control_checked(uuid,uuid,text,jsonb) SECURITY INVOKER;

CREATE OR REPLACE FUNCTION billing.connect_delivery_control(gid uuid,installation_id uuid,fingerprint text,cmd jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE reply jsonb;
BEGIN
 -- The simulator alone supports rotation and has its own replay and balance rules.
 IF billing.test_profile() THEN
   RETURN billing.connect_control_test(gid,installation_id,fingerprint,cmd);
 END IF;

 CASE cmd->>'action'
   WHEN 'redeem' THEN
     RETURN billing.connect_grant_control(gid,installation_id,fingerprint,cmd);
   WHEN 'balance' THEN
     RETURN billing.connect_control_checked(gid,installation_id,fingerprint,cmd);
   WHEN 'revoke' THEN
     RETURN billing.connect_control_once(gid,installation_id,fingerprint,cmd);
   WHEN 'status' THEN
     -- A revoked license must not prevent settlement or hide the receipt.
     reply:=billing.connect_control_once(gid,installation_id,fingerprint,cmd);
     IF reply ? 'values' AND NOT EXISTS(
       SELECT FROM billing.connect_grant g
       WHERE g.id=gid AND g.installation=installation_id AND billing.connect_licensed(g))
     THEN RETURN jsonb_set(reply,'{values}','null'); END IF;
     RETURN reply;
   ELSE RAISE insufficient_privilege;
 END CASE;
END $$;
