CREATE TABLE "app"."public_https_approval" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"actor" text NOT NULL,
	"version" integer NOT NULL,
	"origin" text NOT NULL,
	"source_id" uuid NOT NULL,
	"authority" text NOT NULL,
	"approved_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"revoked_at" bigint,
	"seen" bigint,
	"lease" uuid,
	"lease_until" bigint,
	"request" uuid,
	CONSTRAINT "public_https_approval_workspace_id_version_unique" UNIQUE("workspace_id","version"),
	CONSTRAINT "public_https_scope" CHECK ("app"."public_https_approval"."version">0 and "app"."public_https_approval"."origin" ~ '^https://[a-z0-9.-]+[.][a-z0-9-]+$' and "app"."public_https_approval"."expires_at">"app"."public_https_approval"."approved_at" and "app"."public_https_approval"."expires_at"-"app"."public_https_approval"."approved_at"<=86400000),
	CONSTRAINT "public_https_lease" CHECK (num_nonnulls("app"."public_https_approval"."lease","app"."public_https_approval"."lease_until","app"."public_https_approval"."request") in (0,3))
);
--> statement-breakpoint
ALTER TABLE "app"."public_https_approval" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD COLUMN "public_https_approval_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD COLUMN "owner_verified_at" bigint;--> statement-breakpoint
ALTER TABLE "app"."public_https_approval" ADD CONSTRAINT "public_https_approval_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."public_https_approval" ADD CONSTRAINT "public_https_approval_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "public_https_one_origin" ON "app"."public_https_approval" USING btree ("origin") WHERE "app"."public_https_approval"."revoked_at" is null;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD CONSTRAINT "operation_public_https_approval_id_public_https_approval_id_fk" FOREIGN KEY ("public_https_approval_id") REFERENCES "app"."public_https_approval"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD CONSTRAINT "public_https_proof" CHECK (("jobs"."operation"."public_https_approval_id" is null)=("jobs"."operation"."owner_verified_at" is null) and ("jobs"."operation"."public_https_approval_id" is null or "jobs"."operation"."https_approval_id" is null));