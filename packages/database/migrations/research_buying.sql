-- Programs buy data for a research (docs/adr/0020-agent-access.md, agent_buying.sql).
-- serp_lookups.sql sells result pages in the same area and may have opened it already.
INSERT INTO app.grant_opening(area,need,feature) VALUES
 ('research','buy',''),('research','buy','keywords'),('research','buy','competition')
 ON CONFLICT DO NOTHING;
-- Whose data an order buys. On an account of the installation the plan names its fingerprint, and
-- AI models answer with the own access of the installation, so nobody's agreement is needed.
DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('coalesce(t.plan#>>''{binding,accountHash}'','''')','coalesce(billing.discovery_account(t.plan),'''')'),
  ('t.id=p_order AND t.organization_id=p_team','t.id=p_order AND t.organization_id=p_team AND t.kind<>''fanout'''))
  v(old_text,new_text) LOOP
   source:=pg_get_functiondef('billing.discovery_needs(uuid,uuid)'::regprocedure);
   CONTINUE WHEN position(r.new_text IN source)>0;
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of billing.discovery_needs: %',left(r.old_text,40); END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;
