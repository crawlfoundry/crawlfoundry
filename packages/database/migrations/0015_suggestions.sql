CREATE TABLE "jobs"."suggestion" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"actor" text NOT NULL,
	"session_hash" text NOT NULL,
	"access_stamp" text NOT NULL,
	"modules_stamp" text NOT NULL,
	"digest" text NOT NULL,
	"input" jsonb,
	"output" jsonb,
	"state" text NOT NULL,
	"created_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	CONSTRAINT "suggestion_request" UNIQUE("workspace_id","digest"),
	CONSTRAINT "suggestion_bound" CHECK ("jobs"."suggestion"."state" in ('queued','running','done','failed') and "jobs"."suggestion"."digest" ~ '^[0-9a-f]{64}$' and "jobs"."suggestion"."session_hash" ~ '^[0-9a-f]{64}$' and "jobs"."suggestion"."expires_at">"jobs"."suggestion"."created_at" and ("jobs"."suggestion"."input" is null or octet_length("jobs"."suggestion"."input"::text)<=2048) and ("jobs"."suggestion"."output" is null or octet_length("jobs"."suggestion"."output"::text)<=131072))
);
--> statement-breakpoint
ALTER TABLE "jobs"."suggestion" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs"."suggestion" ADD CONSTRAINT "suggestion_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."suggestion" ADD CONSTRAINT "suggestion_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."suggestion" ADD CONSTRAINT "suggestion_actor_user_id_fk" FOREIGN KEY ("actor") REFERENCES "auth"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "suggestion_expiry" ON "jobs"."suggestion" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "suggestion_rate" ON "jobs"."suggestion" USING btree ("organization_id","created_at");