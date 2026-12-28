-- Historical rights can cover earlier purchases. A new sale needs one current
-- agreement on the selling account. The same guard runs under purchase_lock
-- before reservation and again before a supplier request.
DO $$
DECLARE
 source text:=pg_get_functiondef('billing.purchase_block(text,text,text,text)'::regprocedure);
 marker text:=$a$IF billing.agreement_covers(p_channel,p_supplier,p_account_hash,p_product,'wallet') THEN RETURN NULL; END IF;$a$;
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of billing.purchase_block'; END IF;
 EXECUTE replace(source,marker,$b$IF billing.agreement_covers(p_channel,p_supplier,p_account_hash,p_product,'wallet') THEN
   IF p_channel='connect' AND NOT EXISTS(
     SELECT FROM billing.supplier_agreement a WHERE a.epoch=i.epoch AND a.channel=p_channel
       AND a.supplier=p_supplier AND a.account_hash=p_account_hash
       AND (p_product IS NULL OR p_product=ANY(a.products))
       AND a.confirmed_by IS NULL AND a.uses @> ARRAY['wallet','connect','app','export']
       AND a.revoked_at IS NULL AND a.starts_at<=billing.now_ms()
       AND (a.ends_at IS NULL OR a.ends_at>billing.now_ms())
   ) THEN RETURN 'agreement'; END IF;
   RETURN NULL;
 END IF;$b$);
END $$;
