CREATE TABLE "data"."daily_report" (
	"source" uuid PRIMARY KEY NOT NULL,
	"version" uuid DEFAULT gen_random_uuid() NOT NULL,
	"actor" text,
	"authority" text,
	"zone" text DEFAULT 'UTC' NOT NULL,
	"next_at" bigint,
	"delivery" uuid,
	"queued_at" bigint,
	"ready" boolean DEFAULT false NOT NULL,
	"started_at" bigint,
	"scheduled_at" bigint,
	"lease" uuid,
	"finished_at" bigint,
	"failure" text,
	CONSTRAINT "daily_report_delivery_unique" UNIQUE("delivery"),
	CONSTRAINT "daily_bound" CHECK ("data"."daily_report"."zone"='UTC' and ("data"."daily_report"."actor" is null)=("data"."daily_report"."next_at" is null) and ("data"."daily_report"."authority" is null)=("data"."daily_report"."actor" is null) and ("data"."daily_report"."authority" is null or "data"."daily_report"."authority" ~ '^[0-9a-f]{64}$') and ("data"."daily_report"."delivery" is null)=("data"."daily_report"."queued_at" is null) and (not "data"."daily_report"."ready" or "data"."daily_report"."delivery" is not null) and ("data"."daily_report"."lease" is null or ("data"."daily_report"."started_at" is not null and "data"."daily_report"."finished_at" is null)))
);
--> statement-breakpoint
ALTER TABLE "data"."daily_report" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."daily_report" ADD CONSTRAINT "daily_report_source_measurement_source_id_fk" FOREIGN KEY ("source") REFERENCES "data"."measurement_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."daily_report" ADD CONSTRAINT "daily_report_actor_user_id_fk" FOREIGN KEY ("actor") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "daily_due" ON "data"."daily_report" USING btree ("next_at");--> statement-breakpoint
CREATE INDEX "daily_started" ON "data"."daily_report" USING btree ("started_at");