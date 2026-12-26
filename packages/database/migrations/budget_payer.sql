-- Prices of example data come off the balance, there is no invoice of a supplier
-- (billing.market_wallet). While an installation has only examples, a budget names the balance as
-- its payer. The server knows its sources and says so for one transaction. Once a real account is
-- entered, the supplier pays and budgets for the balance cover nothing until somebody agrees again.
CREATE OR REPLACE FUNCTION app.current_payer() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE app.supply_source('data') WHEN 'cloud' THEN 'wallet' WHEN 'connect' THEN 'connect'
   WHEN 'own_key' THEN CASE WHEN app.config('supply')='example' THEN 'wallet' ELSE 'supplier' END END $$;

-- A budget for another payer than the one of now rests, also when only the account changed.
DO $$
DECLARE r record; source text;
 old_text constant text:='WHEN m.supply IS DISTINCT FROM app.supply_source(''data'') THEN ''resting''';
 new_text constant text:='WHEN m.supply IS DISTINCT FROM app.supply_source(''data'') OR m.payer IS DISTINCT FROM app.current_payer() THEN ''resting''';
BEGIN
 FOR r IN SELECT * FROM (VALUES ('app.connection_budget(uuid,uuid)'),('app.connection_spending(uuid)')) x(name) LOOP
   source:=pg_get_functiondef(r.name::regprocedure);
   IF (length(source)-length(replace(source,old_text,'')))/length(old_text)<>1 THEN
     RAISE EXCEPTION 'budget_payer: % changed',r.name;
   END IF;
   EXECUTE replace(source,old_text,new_text);
 END LOOP;
END $$;
