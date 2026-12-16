CREATE TABLE "data"."local_import" (
	"workspace_id" uuid NOT NULL,
	"operation_id" uuid PRIMARY KEY NOT NULL,
	"result" jsonb NOT NULL,
	"expires_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "data"."local_import" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."workspace" ADD COLUMN "display_name" text;--> statement-breakpoint
ALTER TABLE "app"."workspace" ADD COLUMN "market" text DEFAULT 'DE' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."workspace" ADD COLUMN "language" text DEFAULT 'de' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."workspace" ADD COLUMN "page_limit" integer DEFAULT 25 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."workspace" ADD COLUMN "preferences_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."workspace" ADD COLUMN "offline" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "data"."local_import" ADD CONSTRAINT "local_import_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."local_import" ADD CONSTRAINT "local_import_operation_id_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "jobs"."operation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."workspace" ADD CONSTRAINT "workspace_defaults" CHECK ("app"."workspace"."market" ~ '^[A-Z]{2}$' and "app"."workspace"."language" in ('de','en') and "app"."workspace"."page_limit" between 1 and 25 and "app"."workspace"."preferences_revision">=0 and ("app"."workspace"."display_name" is null or length("app"."workspace"."display_name") between 1 and 100) and (not "app"."workspace"."offline" or "app"."workspace"."origin" is null));