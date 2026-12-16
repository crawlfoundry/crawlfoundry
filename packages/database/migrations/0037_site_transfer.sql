CREATE TABLE "app"."site_transfer" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"epoch" uuid NOT NULL,
	"target" uuid NOT NULL,
	"recipient" text NOT NULL,
	"target_stamp" text NOT NULL,
	"token_hash" text,
	"created_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"source" uuid,
	"sender" text,
	"source_stamp" text,
	"workspace_id" uuid,
	"site_revision" integer,
	"offered_at" bigint,
	"target_name" text,
	"source_name" text,
	CONSTRAINT "site_transfer_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "site_transfer_workspace_id_unique" UNIQUE("workspace_id"),
	CONSTRAINT "transfer_time" CHECK ("app"."site_transfer"."expires_at">"app"."site_transfer"."created_at" and ("app"."site_transfer"."offered_at" is null or "app"."site_transfer"."offered_at"<"app"."site_transfer"."expires_at")),
	CONSTRAINT "transfer_pair" CHECK ("app"."site_transfer"."source"<>"app"."site_transfer"."target" and ("app"."site_transfer"."token_hash" is null or "app"."site_transfer"."token_hash" ~ '^[0-9a-f]{64}$') and num_nonnulls("app"."site_transfer"."source","app"."site_transfer"."sender","app"."site_transfer"."source_stamp","app"."site_transfer"."workspace_id","app"."site_transfer"."site_revision","app"."site_transfer"."offered_at","app"."site_transfer"."target_name","app"."site_transfer"."source_name")=case when "app"."site_transfer"."token_hash" is null then 8 else 0 end)
);
--> statement-breakpoint
ALTER TABLE "app"."site_transfer" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."site_transfer" ADD CONSTRAINT "site_transfer_target_organization_id_fk" FOREIGN KEY ("target") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."site_transfer" ADD CONSTRAINT "site_transfer_source_organization_id_fk" FOREIGN KEY ("source") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."site_transfer" ADD CONSTRAINT "site_transfer_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "transfer_code" ON "app"."site_transfer" USING btree ("target") WHERE "app"."site_transfer"."token_hash" is not null;--> statement-breakpoint
CREATE INDEX "incoming_transfers" ON "app"."site_transfer" USING btree ("target","expires_at");--> statement-breakpoint
CREATE INDEX "outgoing_transfers" ON "app"."site_transfer" USING btree ("source","expires_at");