CREATE TABLE "data"."dashboard_period" (
	"source" uuid NOT NULL,
	"span" integer NOT NULL,
	"selection" jsonb NOT NULL,
	"binding" text NOT NULL,
	"attempted_at" bigint NOT NULL,
	"fetched_at" bigint,
	"lease" uuid,
	"failure" text,
	"series" jsonb,
	CONSTRAINT "dashboard_period_source_span_selection_pk" PRIMARY KEY("source","span","selection"),
	CONSTRAINT "dashboard_period_bound" CHECK ("data"."dashboard_period"."span" in (7,28,30,60,90,180,365,480) and jsonb_typeof("data"."dashboard_period"."selection")='object' and octet_length("data"."dashboard_period"."selection"::text)<=128 and "data"."dashboard_period"."binding" ~ '^[0-9a-f]{64}$' and "data"."dashboard_period"."attempted_at">0 and
    (("data"."dashboard_period"."fetched_at" is null and "data"."dashboard_period"."series" is null) or ("data"."dashboard_period"."fetched_at" is not null and "data"."dashboard_period"."series" is not null and
       jsonb_typeof("data"."dashboard_period"."series")='object' and octet_length("data"."dashboard_period"."series"::text)<=524288)))
);
--> statement-breakpoint
ALTER TABLE "data"."dashboard_period" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."dashboard_period" ADD CONSTRAINT "dashboard_period_source_measurement_source_id_fk" FOREIGN KEY ("source") REFERENCES "data"."measurement_source"("id") ON DELETE cascade ON UPDATE no action;