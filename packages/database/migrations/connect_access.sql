-- Synthetic Connect profile only. No private key, login or supplier credential
-- is stored in either database. A new epoch invalidates every old approval.
ALTER TABLE billing.connect_grant FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.connect_sale FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.connect_receipt FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.connect_grant TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON billing.connect_sale TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON billing.connect_receipt TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON billing.connect_grant,billing.connect_sale,billing.connect_receipt FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER immutable_connect_receipt BEFORE UPDATE OR DELETE ON billing.connect_receipt
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();

CREATE FUNCTION billing.connect_valid(g billing.connect_grant) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.test_profile() AND g.id IS NOT NULL AND g.epoch=app.config('epoch')::uuid AND g.revoked_at IS NULL
   AND g.expires_at>floor(extract(epoch FROM statement_timestamp())*1000)
   AND g.price_version=1 AND app.ready() AND EXISTS(
     SELECT FROM app.membership m JOIN app.installation i ON i.epoch=g.epoch
     WHERE m.organization_id=g.organization_id AND m.user_id=g.approver AND m.incarnation=g.incarnation
       AND m.active AND m.role='owner' AND (g.side='cloud' OR i.operator_id=m.user_id))
$$;

CREATE FUNCTION billing.connect_enabled(team uuid,gid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT (team IS NULL OR team=app.config('org')::uuid) AND EXISTS(SELECT FROM billing.connect_grant g
    WHERE g.id=gid AND (team IS NULL OR g.organization_id=team) AND g.side='local'
      AND g.redeemed_at IS NOT NULL AND billing.connect_valid(g))
$$;
GRANT EXECUTE ON FUNCTION billing.connect_enabled(uuid,uuid) TO cf_app;

CREATE FUNCTION billing.connect_manage(team uuid,stamp text,revision integer,role_name text,action text,terms jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 gid uuid:=(terms->>'id')::uuid; local_side boolean:=role_name='local';
BEGIN
 m:=app.lock_org(team,stamp,revision);
 IF NOT billing.test_profile() OR m.user_id IS NULL OR m.role<>'owner' OR role_name NOT IN ('local','cloud') OR gid IS NULL
   OR (local_side AND NOT EXISTS(SELECT FROM app.installation WHERE operator_id=m.user_id))
   THEN RAISE insufficient_privilege; END IF;
 IF action='begin' THEN RETURN local_side; END IF;
 IF action IN ('approve','activate') THEN
   IF (action='activate')<>local_side OR terms->>'service' IS DISTINCT FROM 'keyword-metrics-test'
     OR (terms->>'priceVersion')::int IS DISTINCT FROM 1 OR (terms->>'dailyLimit')::int NOT BETWEEN 1 AND 500
     OR (terms->>'issuedAt')::bigint NOT BETWEEN now_ms-300000 AND now_ms+5000
     OR (terms->>'expiresAt')::bigint<>(terms->>'issuedAt')::bigint+86400000
     THEN RETURN false; END IF;
   INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,key_hash,
     price_version,daily_limit,issued_at,expires_at,redeemed_at)
   VALUES(gid,role_name,team,m.user_id,m.incarnation,app.config('epoch')::uuid,(terms->>'installation')::uuid,
     terms->>'keyHash',1,(terms->>'dailyLimit')::int,(terms->>'issuedAt')::bigint,(terms->>'expiresAt')::bigint,
     CASE WHEN local_side THEN now_ms END) ON CONFLICT(id) DO NOTHING;
   RETURN FOUND;
 END IF;
 IF action='revoke' THEN
   UPDATE billing.connect_grant SET revoked_at=coalesce(revoked_at,now_ms)
     WHERE id=gid AND organization_id=team AND side=role_name;
   IF NOT FOUND THEN RETURN false; END IF;
   UPDATE billing.connect_sale SET result=NULL WHERE grant_id=gid AND result IS NOT NULL;
   RETURN true;
 END IF;
 IF local_side AND action IN ('rotate','balance','check') THEN
   UPDATE billing.connect_grant g SET key_hash=CASE WHEN action='rotate' THEN terms->>'keyHash' ELSE key_hash END
    WHERE g.id=gid AND g.organization_id=team AND g.side='local' AND g.redeemed_at IS NOT NULL AND billing.connect_valid(g);
   RETURN FOUND;
 END IF;
 RETURN false;
END $$;
GRANT EXECUTE ON FUNCTION billing.connect_manage(uuid,text,integer,text,text,jsonb) TO cf_app;

-- This lock serializes redemption, rotation, revocation and each admission.
CREATE FUNCTION billing.connect_key(gid uuid,installation_id uuid,fingerprint text) RETURNS billing.connect_grant
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant;
BEGIN
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid AND installation=installation_id AND side='cloud'
   AND key_hash=fingerprint AND epoch=app.config('epoch')::uuid FOR UPDATE;
 IF NOT FOUND OR NOT billing.test_profile() THEN RAISE insufficient_privilege; END IF;
 RETURN g;
END $$;
