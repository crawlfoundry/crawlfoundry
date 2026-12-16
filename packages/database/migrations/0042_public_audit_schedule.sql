CREATE TABLE "app"."public_https_schedule" (
	"approval_id" uuid PRIMARY KEY NOT NULL,
	"request_id" uuid NOT NULL,
	"created_at" bigint NOT NULL,
	"first_at" bigint NOT NULL,
	"page_limit" smallint NOT NULL,
	"runs" smallint NOT NULL,
	"zone" text NOT NULL,
	CONSTRAINT "public_https_schedule_request_id_unique" UNIQUE("request_id"),
	CONSTRAINT "public_schedule_range" CHECK ("app"."public_https_schedule"."page_limit" between 1 and 25 and "app"."public_https_schedule"."runs" between 2 and 7 and "app"."public_https_schedule"."first_at">"app"."public_https_schedule"."created_at" and "app"."public_https_schedule"."zone"='UTC')
);
--> statement-breakpoint
ALTER TABLE "app"."public_https_schedule" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "jobs"."public_https_slot" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"approval_id" uuid NOT NULL,
	"planned_at" bigint NOT NULL,
	"state" text NOT NULL,
	"lease" uuid,
	"started_at" bigint,
	"finished_at" bigint,
	"operation_id" uuid,
	"reason" text,
	CONSTRAINT "public_https_slot_operation_id_unique" UNIQUE("operation_id"),
	CONSTRAINT "public_https_slot_approval_id_planned_at_unique" UNIQUE("approval_id","planned_at"),
	CONSTRAINT "public_slot_state" CHECK ("jobs"."public_https_slot"."state" in ('scheduled','checking','verifying','verified','queued','missed','blocked','stopped','failed')
        and ("jobs"."public_https_slot"."state" in ('checking','verifying','verified'))=("jobs"."public_https_slot"."lease" is not null)
        and ("jobs"."public_https_slot"."state" in ('queued','missed','blocked','stopped','failed'))=("jobs"."public_https_slot"."finished_at" is not null)
        and ("jobs"."public_https_slot"."state"='queued')=("jobs"."public_https_slot"."operation_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "jobs"."public_https_slot" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."public_https_approval" DROP CONSTRAINT "public_https_scope";--> statement-breakpoint
ALTER TABLE "app"."public_https_approval" ADD COLUMN "cadence" text;--> statement-breakpoint
ALTER TABLE "app"."public_https_schedule" ADD CONSTRAINT "public_https_schedule_approval_id_public_https_approval_id_fk" FOREIGN KEY ("approval_id") REFERENCES "app"."public_https_approval"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."public_https_slot" ADD CONSTRAINT "public_https_slot_approval_id_public_https_schedule_approval_id_fk" FOREIGN KEY ("approval_id") REFERENCES "app"."public_https_schedule"("approval_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."public_https_slot" ADD CONSTRAINT "public_https_slot_operation_id_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "jobs"."operation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "public_slot_due" ON "jobs"."public_https_slot" USING btree ("planned_at") WHERE "jobs"."public_https_slot"."finished_at" is null;--> statement-breakpoint
ALTER TABLE "app"."public_https_approval" ADD CONSTRAINT "public_https_lifetime" CHECK ("app"."public_https_approval"."version">0 and "app"."public_https_approval"."origin" ~ '^https://[a-z0-9.-]+[.][a-z0-9-]+$' and "app"."public_https_approval"."expires_at">"app"."public_https_approval"."approved_at"
          and ("app"."public_https_approval"."cadence" is null or ("app"."public_https_approval"."cadence" in ('hourly','daily','weekly') and "app"."public_https_approval"."lease" is null))
          and "app"."public_https_approval"."expires_at"-"app"."public_https_approval"."approved_at"<=case "app"."public_https_approval"."cadence" when 'weekly' then 2419200000 when 'daily' then 604800000 else 86400000 end);