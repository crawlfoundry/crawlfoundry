ALTER TABLE "app"."public_https_approval" ALTER COLUMN "source_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."public_https_approval" ADD COLUMN "file_digest" text;--> statement-breakpoint
ALTER TABLE "app"."public_https_approval" ADD COLUMN "file_session" text;--> statement-breakpoint
ALTER TABLE "app"."public_https_approval" ADD COLUMN "file_state" text;--> statement-breakpoint
ALTER TABLE "app"."public_https_approval" ADD COLUMN "file_attempted_at" bigint;--> statement-breakpoint
ALTER TABLE "app"."public_https_approval" ADD CONSTRAINT "public_https_method" CHECK (num_nonnulls("app"."public_https_approval"."source_id","app"."public_https_approval"."file_digest")=1 and "app"."public_https_approval"."file_digest" ~ '^[0-9a-f]{64}$' and
          ("app"."public_https_approval"."file_state" is null or ("app"."public_https_approval"."file_digest" is not null and "app"."public_https_approval"."file_session" is not null and
            "app"."public_https_approval"."lease" is not null and "app"."public_https_approval"."file_state" in ('pending','checking','verified','denied','unavailable'))));