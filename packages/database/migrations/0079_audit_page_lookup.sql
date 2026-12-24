-- Keep ordinal lookups on the primary key, including foreign key checks
-- for new links before the first ANALYZE. The URL key also covers the
-- workspace and URL prefix used by page_url_reference.
ALTER TABLE "data"."audit_page" DROP CONSTRAINT "audit_page_workspace_id_audit_id_url_id_unique";--> statement-breakpoint
ALTER TABLE "data"."audit_page" ADD CONSTRAINT "audit_page_workspace_id_url_id_audit_id_unique" UNIQUE("workspace_id","url_id","audit_id");--> statement-breakpoint
DROP INDEX "data"."page_url_reference";
