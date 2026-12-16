CREATE TABLE "app"."erasure" (
	"digest" text PRIMARY KEY NOT NULL,
	"erased_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."erasure" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."evidence" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;