CREATE TABLE "app"."report_release" (
	"workspace_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"access_revision" integer NOT NULL,
	"revision" integer NOT NULL,
	"actor" text NOT NULL,
	"at" bigint NOT NULL,
	"epoch" uuid NOT NULL,
	CONSTRAINT "report_release_workspace_id_document_id_pk" PRIMARY KEY("workspace_id","document_id")
);
--> statement-breakpoint
ALTER TABLE "app"."report_release" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."report_release" ADD CONSTRAINT "report_release_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."report_release" ADD CONSTRAINT "report_release_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."report_release" ADD CONSTRAINT "released_document" FOREIGN KEY ("workspace_id","document_id") REFERENCES "data"."document"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "active_reports" ON "app"."report_release" USING btree ("organization_id","at");