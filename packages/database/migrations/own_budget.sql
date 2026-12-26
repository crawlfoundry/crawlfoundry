-- What a connection may still spend without asking, asked by itself (docs/adr/0020-agent-access.md).
-- It needs no website and no right to buy at hand. Null: no budget is in force, every purchase asks.
CREATE FUNCTION app.own_budget() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.mandate_left(m,n.at) FROM (SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS at) n
 CROSS JOIN app.identity() i CROSS JOIN LATERAL app.newest_mandate(CASE WHEN i.binding LIKE 'grant:%' THEN substr(i.binding,7)::uuid END) m
 WHERE m.id IS NOT NULL AND m.ended_at IS NULL AND m.ends_at>n.at $$;
REVOKE ALL ON FUNCTION app.own_budget() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.own_budget() TO cf_app;
