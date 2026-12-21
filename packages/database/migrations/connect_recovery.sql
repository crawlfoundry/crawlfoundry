ALTER FUNCTION billing.connect_control(uuid,uuid,text,jsonb) RENAME TO connect_control_once;
REVOKE EXECUTE ON FUNCTION billing.connect_control_once(uuid,uuid,text,jsonb) FROM PUBLIC,cf_app;

CREATE FUNCTION billing.connect_control(gid uuid,installation_id uuid,fingerprint text,cmd jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; terms jsonb;
BEGIN
 IF cmd->>'action' IS DISTINCT FROM 'redeem' THEN
   RETURN billing.connect_control_once(gid,installation_id,fingerprint,cmd);
 END IF;
 -- Lock through the original transition or a read-only replay of its approval.
 g:=billing.connect_key(gid,installation_id,fingerprint);
 terms:=jsonb_build_object('id',g.id,'installation',g.installation,'keyHash',g.key_hash,
   'issuedAt',g.issued_at,'expiresAt',g.expires_at,'service','keyword-metrics-test',
   'priceVersion',g.price_version,'dailyLimit',g.daily_limit);
 IF cmd->'terms' IS DISTINCT FROM terms OR NOT billing.connect_valid(g)
    OR floor(extract(epoch FROM clock_timestamp())*1000)>=g.issued_at+300000 THEN
   RAISE insufficient_privilege;
 END IF;
 IF g.redeemed_at IS NOT NULL THEN
   RETURN jsonb_build_object('kind','approved','terms',terms);
 END IF;
 RETURN billing.connect_control_once(gid,installation_id,fingerprint,
   jsonb_build_object('action','redeem','dailyLimit',g.daily_limit));
END $$;
REVOKE EXECUTE ON FUNCTION billing.connect_control(uuid,uuid,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.connect_control(uuid,uuid,text,jsonb) TO cf_app;
