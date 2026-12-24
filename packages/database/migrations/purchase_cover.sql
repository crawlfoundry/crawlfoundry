-- Whoever may buy for a website learns whether the balance covers a price. The
-- balance itself stays with the people who see the billing. Where it does not
-- cover the price they get a round amount below it, never the exact rest.
CREATE FUNCTION billing.purchase_cover(w uuid,needed bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; opened boolean; have bigint; shown boolean;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR w IS NULL OR w IS DISTINCT FROM app.config('site')::uuid OR needed IS NULL OR needed<0
    OR app.preferences(w)->>'canBuy' IS DISTINCT FROM 'true' THEN RAISE insufficient_privilege; END IF;
 shown:=billing.available(team) IS NOT NULL;
 SELECT x.price>0 OR x.balance>0 OR x.reserved>0 INTO opened FROM billing.wallet x WHERE x.organization_id=team;
 opened:=coalesce(opened,false);
 have:=CASE WHEN opened THEN greatest(0,coalesce((billing.reconciliation(team,
   floor(extract(epoch FROM statement_timestamp())*1000)::bigint)->>'availableCents')::bigint,0)) ELSE 0 END;
 RETURN jsonb_build_object('opened',opened,'availableCents',CASE WHEN shown AND opened THEN have END,
   'coveredCents',CASE WHEN have>=needed THEN needed WHEN shown THEN have ELSE coalesce((
     SELECT max(step) FROM unnest(ARRAY[10,20,50,100,200,500,1000,2000,5000,10000,20000,50000,100000,200000,500000]::bigint[]) step
     WHERE step<=have AND step<needed),0) END);
END $$;
REVOKE ALL ON FUNCTION billing.purchase_cover(uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.purchase_cover(uuid,bigint) TO cf_app;
