-- The owner reads only their own allocation. This view cannot start a pairing,
-- read a wallet, issue a grant or authorize a purchase.
CREATE FUNCTION billing.connect_overview(team uuid,stamp text,gid uuid,version integer,permit jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 g billing.connect_grant; a billing.connect_allocation;
 mode text:=app.service_mode(); local_side boolean:=mode='connect-local';
 member_info jsonb:=app.org_info(team); actor_id text; is_operator boolean;
 at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
 scope_name text; phase text; reason text; steps text[]:='{}';
 deadline bigint; redeem_by bigint; cap integer; remaining bigint;
BEGIN
 IF (mode IN ('connect-local','connect-cloud') AND NOT billing.test_profile()
    AND member_info->>'role'='owner' AND member_info->>'accessRevision'=stamp
    AND version>1 AND permit->>'reference' IS NOT NULL AND permit->>'validUntil' IS NOT NULL)
    IS NOT TRUE THEN RETURN NULL; END IF;
 SELECT p.actor,i.operator_id=p.actor INTO actor_id,is_operator
 FROM app.identity() p CROSS JOIN app.installation i
 WHERE p.granted_site IS NULL AND i.epoch=app.config('epoch')::uuid AND i.enabled;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid AND epoch=app.config('epoch')::uuid;
 IF g.id IS NOT NULL AND (g.side=CASE WHEN local_side THEN 'local' ELSE 'cloud' END
     AND g.price_version=version AND g.agreement_id=(permit->>'reference')::uuid
     AND g.agreement_until=(permit->>'validUntil')::bigint
     AND (local_side OR g.account_hash=permit->>'accountHash')) IS NOT TRUE THEN RETURN NULL; END IF;
 IF NOT local_side THEN
   IF gid IS NOT NULL AND g.organization_id IS DISTINCT FROM team THEN RETURN NULL; END IF;
   scope_name:='cloud';
 ELSE
   SELECT * INTO a FROM billing.connect_allocation WHERE grant_id=g.id AND organization_id=team;
   IF g.id IS NULL OR g.organization_id=team THEN
     IF is_operator IS NOT TRUE THEN RETURN NULL; END IF;
     scope_name:='operator';
   ELSE
     IF a.grant_id IS NULL THEN RETURN NULL; END IF;
     scope_name:='allocation';
   END IF;
 END IF;

 IF g.id IS NOT NULL THEN
   deadline:=least(g.expires_at,g.agreement_until);
   IF g.redeemed_at IS NULL THEN redeem_by:=least(deadline,g.issued_at+300000); END IF;
   IF g.revoked_at IS NULL AND scope_name<>'allocation' THEN steps:=array_append(steps,'revoke'); END IF;
   IF a.grant_id IS NOT NULL AND a.revoked_at IS NULL THEN steps:=array_append(steps,'unassign'); END IF;
 END IF;
 phase:='blocked';
 IF g.revoked_at IS NOT NULL THEN reason:='revoked';
 ELSIF at_ms>=(permit->>'validUntil')::bigint THEN reason:='agreement';
 ELSIF g.id IS NULL THEN
   phase:=CASE WHEN local_side THEN 'unpaired' ELSE 'unselected' END;
   steps:=CASE WHEN local_side THEN ARRAY['begin'] ELSE ARRAY['approve'] END;
 ELSIF g.expires_at<=at_ms THEN reason:='expired';
 ELSIF billing.connect_valid(g) IS NOT TRUE THEN reason:='approval';
 ELSIF g.redeemed_at IS NULL THEN
   IF at_ms>=redeem_by THEN
     reason:='window';
     IF local_side THEN steps:=array_append(steps,'begin'); END IF;
   ELSIF local_side THEN
     phase:='issued';
     steps:=steps||ARRAY['begin','activate'];
   ELSE phase:='approved'; END IF;
 ELSIF local_side THEN
   cap:=billing.connect_ceiling(g,team);
   IF cap IS NULL THEN reason:='allocation';
   ELSE
     phase:='active';
     remaining:=greatest(billing.connect_remaining(g,team,at_ms),0);
     IF remaining=0 THEN reason:='daily_limit'; END IF;
     IF scope_name='operator' THEN
       steps:=array_append(steps,'balance');
       IF a.grant_id IS NULL AND g.approver=actor_id THEN steps:=array_append(steps,'allocate'); END IF;
     END IF;
   END IF;
 ELSIF billing.connect_licensed(g) IS NOT TRUE THEN reason:='license';
 ELSE phase:='active'; END IF;
 RETURN jsonb_build_object('scope',scope_name,'organizationId',team,'id',g.id,
   'installation',CASE WHEN local_side THEN app.config('epoch')::uuid ELSE g.installation END,
   'priceVersion',version,'checkedAt',at_ms,'expiresAt',deadline,'redeemUntil',redeem_by,
   'state',phase,'blockedBy',reason,'steps',steps,
   'localDailyLimitCents',cap,'localRemainingCents',remaining,
   'cloudDailyLimitCents',CASE WHEN NOT local_side OR (scope_name='operator' AND g.redeemed_at IS NOT NULL)
     THEN g.daily_limit END);
END $$;
REVOKE ALL ON FUNCTION billing.connect_overview(uuid,text,uuid,integer,jsonb) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.connect_overview(uuid,text,uuid,integer,jsonb) TO cf_app;

-- The supplier account is private to the relay, so it is absent from the
-- shared signing context. Require the exact mounted account even when the
-- signing keys, contract, installation and payer have not changed.
CREATE FUNCTION billing.connect_balance_status(gid uuid,installation_id uuid,fingerprint text,
 payer uuid,version integer,agreement uuid,account text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; at_ms bigint;
BEGIN
 g:=billing.connect_key(gid,installation_id,fingerprint);
 IF (app.service_mode()='connect-cloud' AND g.price_version>1 AND g.redeemed_at IS NOT NULL
     AND g.organization_id=payer AND g.price_version=version AND g.agreement_id=agreement AND g.account_hash=account
     AND billing.connect_valid(g)) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 RETURN jsonb_build_object('kind','balance-status','checkedAt',at_ms,
   'availableCents',billing.connect_funds(g,at_ms));
END $$;
REVOKE ALL ON FUNCTION billing.connect_balance_status(uuid,uuid,text,uuid,integer,uuid,text) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.connect_balance_status(uuid,uuid,text,uuid,integer,uuid,text) TO cf_app;
