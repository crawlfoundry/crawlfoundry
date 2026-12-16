CREATE TABLE "app"."https_approval" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"actor" text NOT NULL,
	"membership" uuid NOT NULL,
	"member_revision" integer NOT NULL,
	"version" integer NOT NULL,
	"origin" text NOT NULL,
	"slot" smallint NOT NULL,
	"approved_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"revoked_at" bigint,
	"seen" bigint,
	CONSTRAINT "https_approval_workspace_id_version_unique" UNIQUE("workspace_id","version"),
	CONSTRAINT "https_approval_scope" CHECK ("app"."https_approval"."version">0 and "app"."https_approval"."slot" between 0 and 31 and "app"."https_approval"."origin" ~ '^https://[a-z0-9.-]+[.](example|test)$' and "app"."https_approval"."expires_at">"app"."https_approval"."approved_at" and "app"."https_approval"."expires_at"-"app"."https_approval"."approved_at"<=86400000)
);
--> statement-breakpoint
ALTER TABLE "app"."https_approval" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD COLUMN "https_approval_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."https_approval" ADD CONSTRAINT "https_approval_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."https_approval" ADD CONSTRAINT "https_approval_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD CONSTRAINT "operation_https_approval_id_https_approval_id_fk" FOREIGN KEY ("https_approval_id") REFERENCES "app"."https_approval"("id") ON DELETE no action ON UPDATE no action;