CREATE TABLE "app"."service_check" (
	"name" text PRIMARY KEY NOT NULL,
	"seen" bigint NOT NULL,
	"ready" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."system_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" bigint NOT NULL,
	"event" text NOT NULL,
	"actor" text,
	"target" uuid
);
--> statement-breakpoint
ALTER TABLE "app"."installation" ADD COLUMN "operator_id" text;--> statement-breakpoint
ALTER TABLE "app"."installation" ADD COLUMN "setup_hash" text;--> statement-breakpoint
ALTER TABLE "app"."installation" ADD COLUMN "setup_until" bigint;--> statement-breakpoint
ALTER TABLE "app"."installation" ADD COLUMN "backup_at" bigint;--> statement-breakpoint
ALTER TABLE "app"."installation" ADD COLUMN "verified_at" bigint;--> statement-breakpoint
CREATE INDEX "system_event_time" ON "app"."system_event" USING btree ("at");--> statement-breakpoint
ALTER TABLE "app"."installation" ADD CONSTRAINT "installation_operator_id_user_id_fk" FOREIGN KEY ("operator_id") REFERENCES "auth"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."installation" ADD CONSTRAINT "setup_pair" CHECK (("app"."installation"."setup_hash" is null)=("app"."installation"."setup_until" is null) and ("app"."installation"."operator_id" is null or "app"."installation"."setup_hash" is null));