CREATE TABLE "app"."google_account" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"label" text NOT NULL,
	"shared" boolean NOT NULL,
	"sealed" text NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "google_account_bound" CHECK ("app"."google_account"."provider" in ('gsc','ga4') and length("app"."google_account"."label") between 1 and 100 and length("app"."google_account"."sealed") between 48 and 32768)
);
--> statement-breakpoint
ALTER TABLE "app"."google_account" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."google_binding" (
	"source" uuid PRIMARY KEY NOT NULL,
	"account" uuid NOT NULL
);
--> statement-breakpoint
ALTER TABLE "data"."google_binding" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."google_request" (
	"digest" text PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"user_id" text NOT NULL,
	"session_hash" text NOT NULL,
	"access_stamp" text NOT NULL,
	"provider" text NOT NULL,
	"label" text NOT NULL,
	"shared" boolean NOT NULL,
	"expires_at" bigint NOT NULL,
	CONSTRAINT "google_request_bound" CHECK ("app"."google_request"."provider" in ('gsc','ga4') and length("app"."google_request"."label") between 1 and 100 and "app"."google_request"."digest" ~ '^[0-9a-f]{64}$' and "app"."google_request"."session_hash" ~ '^[0-9a-f]{64}$' and "app"."google_request"."access_stamp" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "app"."google_request" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."google_account" ADD CONSTRAINT "google_account_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."google_account" ADD CONSTRAINT "google_account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."google_binding" ADD CONSTRAINT "google_binding_source_measurement_source_id_fk" FOREIGN KEY ("source") REFERENCES "data"."measurement_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."google_binding" ADD CONSTRAINT "google_binding_account_google_account_id_fk" FOREIGN KEY ("account") REFERENCES "app"."google_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."google_request" ADD CONSTRAINT "google_request_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."google_request" ADD CONSTRAINT "google_request_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."google_request" ADD CONSTRAINT "google_request_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "google_account_list" ON "app"."google_account" USING btree ("organization_id","provider","epoch","user_id");--> statement-breakpoint
CREATE INDEX "google_bound_sources" ON "data"."google_binding" USING btree ("account");--> statement-breakpoint
CREATE INDEX "google_request_expiry" ON "app"."google_request" USING btree ("expires_at");