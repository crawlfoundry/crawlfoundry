ALTER TABLE "app"."installation" ADD COLUMN "registration_mode" text;--> statement-breakpoint
ALTER TABLE "app"."installation" ADD COLUMN "imprint_url" text;--> statement-breakpoint
ALTER TABLE "app"."installation" ADD COLUMN "setup_progress" jsonb;--> statement-breakpoint
ALTER TABLE "app"."installation" ADD COLUMN "defaults_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."installation" ADD COLUMN "module_defaults" text[];--> statement-breakpoint
ALTER TABLE "app"."workspace" ADD COLUMN "setup_hidden" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."installation" ADD CONSTRAINT "registration_mode_valid" CHECK ("app"."installation"."registration_mode" in ('approval','code'));--> statement-breakpoint
ALTER TABLE "app"."installation" ADD CONSTRAINT "imprint_url_valid" CHECK ("app"."installation"."imprint_url" ~ '^https://[^[:space:]<>"]{3,}$' and length("app"."installation"."imprint_url")<=508);
