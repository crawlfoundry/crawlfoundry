ALTER TABLE "app"."google_account" ADD COLUMN "incarnation" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."google_request" ADD COLUMN "claimed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."google_request" ADD COLUMN "modules_stamp" text DEFAULT '' NOT NULL;