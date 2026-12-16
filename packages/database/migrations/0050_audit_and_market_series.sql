CREATE TABLE "app"."audit_preferences" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"options" jsonb NOT NULL,
	CONSTRAINT "audit_preferences_bounds" CHECK ("app"."audit_preferences"."revision">0 and jsonb_typeof("app"."audit_preferences"."options")='object' and octet_length("app"."audit_preferences"."options"::text)<=16384)
);
--> statement-breakpoint
ALTER TABLE "app"."audit_preferences" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "jobs"."market_series" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"actor" text NOT NULL,
	"access_stamp" text NOT NULL,
	"modules_stamp" text NOT NULL,
	"session_hash" text NOT NULL,
	"profile" text NOT NULL,
	"plan" jsonb NOT NULL,
	"cadence" text NOT NULL,
	"slots" bigint[] NOT NULL,
	"next_at" bigint,
	"created_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"version" integer DEFAULT 0 NOT NULL,
	"consent" uuid DEFAULT gen_random_uuid() NOT NULL,
	"replace_id" uuid,
	"replace_version" integer,
	CONSTRAINT "market_series_shape" CHECK ("jobs"."market_series"."cadence" in ('weekly','monthly') and cardinality("jobs"."market_series"."slots") between 2 and 12 and "jobs"."market_series"."slots"[1]>="jobs"."market_series"."created_at" and "jobs"."market_series"."expires_at">"jobs"."market_series"."created_at" and "jobs"."market_series"."version">=0 and ("jobs"."market_series"."replace_id" is null)=("jobs"."market_series"."replace_version" is null) and octet_length("jobs"."market_series"."plan"::text)<=8192 and ("jobs"."market_series"."plan"#>>'{selection,kind}'='domainSnapshot' and "jobs"."market_series"."plan"->'refresh'='true'::jsonb) is true),
	CONSTRAINT "market_series_state" CHECK ("jobs"."market_series"."state" in ('quoted','active','paused','complete','ended','blocked') and ("jobs"."market_series"."state"='active')=("jobs"."market_series"."next_at" is not null) and "jobs"."market_series"."next_at"=any("jobs"."market_series"."slots") and ("jobs"."market_series"."state"='blocked')=("jobs"."market_series"."reason" is not null) and "jobs"."market_series"."reason" in ('permission','rates','budget','overlap'))
);
--> statement-breakpoint
ALTER TABLE "jobs"."market_series" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs"."market_order" ADD COLUMN "series_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs"."market_order" ADD COLUMN "scheduled_at" bigint;--> statement-breakpoint
ALTER TABLE "app"."audit_preferences" ADD CONSTRAINT "audit_preferences_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."market_series" ADD CONSTRAINT "market_series_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."market_series" ADD CONSTRAINT "market_series_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "market_series_due" ON "jobs"."market_series" USING btree ("next_at","id") WHERE "jobs"."market_series"."next_at" is not null;--> statement-breakpoint
CREATE INDEX "market_series_site" ON "jobs"."market_series" USING btree ("workspace_id","created_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE UNIQUE INDEX "market_series_live" ON "jobs"."market_series" USING btree ("workspace_id","customer_id","epoch",("plan"->>'key')) WHERE "jobs"."market_series"."state" in ('active','paused','blocked');--> statement-breakpoint
ALTER TABLE "jobs"."market_order" ADD CONSTRAINT "market_order_series_id_market_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "jobs"."market_series"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "market_series_slot" ON "jobs"."market_order" USING btree ("series_id","scheduled_at");--> statement-breakpoint
ALTER TABLE "jobs"."market_order" ADD CONSTRAINT "market_series_binding" CHECK (("jobs"."market_order"."series_id" is null)=("jobs"."market_order"."scheduled_at" is null));