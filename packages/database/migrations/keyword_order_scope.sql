-- Provider observations must flow through an authorized worker settlement.
ALTER POLICY reading_change ON data.keyword_reading TO cf_app
 USING(workspace_id=(SELECT app.module_site('keywords',true)))
 WITH CHECK(workspace_id=(SELECT app.module_site('keywords',true)) AND source IN ('manual','file') AND order_id IS NULL);

ALTER TABLE jobs.keyword_order FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.keyword_journal FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.keyword_hold FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.keyword_order TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON billing.keyword_journal TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON billing.keyword_hold TO cf_migrate USING (true) WITH CHECK(true);
