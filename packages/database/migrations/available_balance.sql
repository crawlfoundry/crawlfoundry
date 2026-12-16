-- The shell only needs the amount that is still available. Keep ledger rows,
-- site names, balances and pending holds out of the dashboard and SSE.
CREATE FUNCTION billing.available(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('organizationId',w.organization_id,
   'availableCents',CASE WHEN w.price>0 OR w.balance>0 OR w.reserved>0 THEN w.balance-w.reserved END)
 FROM app.identity() i JOIN app.membership m ON m.user_id=i.actor
 JOIN billing.wallet w ON w.organization_id=m.organization_id
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND i.granted_site IS NULL AND i.granted_org IS NULL
   AND m.organization_id=team AND m.active AND m.level<>'customer'
   AND (m.role IN ('owner','admin') OR (m.role='member' AND m.billing))
   AND EXISTS(SELECT FROM app.installation WHERE enabled)
$$;
REVOKE ALL ON FUNCTION billing.available(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.available(uuid) TO cf_app;
