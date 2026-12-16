CREATE TABLE "jobs"."suggestion_usage" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jobs"."suggestion_usage" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs"."suggestion_usage" ADD CONSTRAINT "suggestion_usage_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "suggestion_minute" ON "jobs"."suggestion_usage" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "suggestion_minute_expiry" ON "jobs"."suggestion_usage" USING btree ("created_at");