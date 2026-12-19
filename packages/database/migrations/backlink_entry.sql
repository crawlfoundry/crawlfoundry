-- The backlink entry (19 Dec 2026, docs/backlinks.md). The Search Console API
-- delivers no link lists, so a person imports the three files of its link report.
-- Each import is one dated state of the own website, a later import of the same
-- day replaces it. Rows stay as the export delivered them, read in the browser.
CREATE TABLE data.search_link_import (
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 day text NOT NULL,
 body jsonb NOT NULL,
 domains integer NOT NULL,
 created_at bigint NOT NULL,
 created_by text NOT NULL,
 CONSTRAINT search_link_import_pk PRIMARY KEY (workspace_id,day),
 CONSTRAINT search_link_import_bound CHECK (
   day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND jsonb_typeof(body)='object'
   AND octet_length(body::text)<=1500000 AND domains BETWEEN 0 AND 20000
   AND created_at>0 AND length(created_by) BETWEEN 1 AND 200
 )
);
ALTER TABLE data.search_link_import ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.search_link_import FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.search_link_import TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY search_link_read ON data.search_link_import FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('backlinks',false)));
CREATE POLICY search_link_change ON data.search_link_import FOR ALL TO cf_app
 USING (workspace_id=(SELECT app.module_site('backlinks',true)))
 WITH CHECK (workspace_id=(SELECT app.module_site('backlinks',true)));
GRANT SELECT,DELETE ON data.search_link_import TO cf_app;
GRANT INSERT(workspace_id,day,body,domains,created_at,created_by) ON data.search_link_import TO cf_app;
GRANT UPDATE(body,domains,created_at,created_by) ON data.search_link_import TO cf_app;

-- The charged amount of each delivered link purchase of a website, for the list of
-- earlier fetches. Only people who manage the website see amounts, as in the order list.
CREATE FUNCTION data.link_charges(w uuid) RETURNS TABLE(document_id uuid,charged integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT j.document_id,j.charged
 FROM app.workspace a
 JOIN jobs.market_order j ON j.workspace_id=a.id AND j.organization_id=a.organization_id
   AND j.customer_id=a.customer_id
 WHERE a.id=w AND a.organization_id=app.config('org')::uuid
   AND session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND app.module_site('backlinks',false)=w AND app.preferences(w)->>'canManage'='true'
   AND j.kind='marketLinks' AND j.document_id IS NOT NULL AND j.charged IS NOT NULL
$$;
REVOKE ALL ON FUNCTION data.link_charges(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.link_charges(uuid) TO cf_app;
