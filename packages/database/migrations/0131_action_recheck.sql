-- Only sites present at upgrade need a pass. Neither default rewrites rows.
ALTER TABLE "app"."workspace" ADD COLUMN "actions_reviewed" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."workspace" ALTER COLUMN "actions_reviewed" SET DEFAULT true;
