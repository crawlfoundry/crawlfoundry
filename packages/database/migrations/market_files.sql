-- A file leaves the website. Whether every purchase of these kinds may go with it: for a program on its
-- own way, for a person to the client (data.lists_released has the same rule for lists of a domain).
CREATE FUNCTION data.purchases_released(kinds text[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT (c.way='app' AND app.service_mode()='selfhost') OR NOT EXISTS(
   SELECT FROM (SELECT DISTINCT d.organization_id AS team,d.account_hash AS account,p.name AS product
     FROM (SELECT * FROM billing.discovery_live UNION ALL SELECT * FROM billing.discovery_archive) d
     CROSS JOIN LATERAL unnest(data.discovery_products(d.kind,NULL)) p(name)
     WHERE d.workspace_id=w.id AND d.kind=ANY(kinds) AND (d.kind<>'target_check'
       OR EXISTS(SELECT FROM data.target_value v WHERE v.order_id=d.id AND (v.figure='search')=(p.name='domainSnapshot')))) b
   CROSS JOIN app.installation i
   WHERE b.account IS NULL OR billing.supplier_permitted(b.team,w.id,i.epoch,b.account,b.product,
     CASE c.way WHEN 'app' THEN 'export' ELSE c.way END,
     CASE c.way WHEN 'app' THEN w.customer_id ELSE app.market_recipient(w.id,c.way) END) IS NOT TRUE)
 FROM app.workspace w CROSS JOIN (SELECT app.channel() AS way) c WHERE w.id=app.module_site('keywords',false)
$$;
REVOKE ALL ON FUNCTION data.purchases_released(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.purchases_released(text[]) TO cf_app;
