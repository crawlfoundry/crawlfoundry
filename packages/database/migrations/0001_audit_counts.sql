ALTER TABLE "data"."audit" ADD COLUMN "warning_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "data"."audit" ADD COLUMN "internal_trace" text;--> statement-breakpoint
ALTER TABLE "data"."audit" ADD CONSTRAINT "valid_warnings" CHECK ("data"."audit"."warning_count" between 0 and "data"."audit"."finding_count");