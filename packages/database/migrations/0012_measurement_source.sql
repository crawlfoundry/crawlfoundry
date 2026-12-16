CREATE TABLE "data"."page_behavior" (
	"source" uuid NOT NULL,
	"day" integer NOT NULL,
	"path" text NOT NULL,
	"event" text NOT NULL,
	"target" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "page_behavior_source_day_path_event_target_pk" PRIMARY KEY("source","day","path","event","target"),
	CONSTRAINT "behavior_bound" CHECK (length("data"."page_behavior"."path") between 1 and 500 and length("data"."page_behavior"."target")<=500 and "data"."page_behavior"."count">0 and "data"."page_behavior"."event" in ('view','25','50','75','100','click','rage','dead','cell'))
);
--> statement-breakpoint
ALTER TABLE "data"."page_behavior" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."measurement_source" (
	"workspace_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"feature" text NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"epoch" uuid NOT NULL,
	"provider" text NOT NULL,
	"target" text NOT NULL,
	"label" text NOT NULL,
	"sealed" text,
	"fingerprint" text NOT NULL,
	"created_at" bigint NOT NULL,
	"attempted_at" bigint,
	"fetched_at" bigint,
	"received_at" bigint,
	"lease" uuid,
	"failure" text,
	"snapshot" jsonb,
	CONSTRAINT "measurement_source_workspace_id_feature_pk" PRIMARY KEY("workspace_id","feature"),
	CONSTRAINT "measurement_source_id_unique" UNIQUE("id"),
	CONSTRAINT "source_type" CHECK (("data"."measurement_source"."feature"='monitoring' and "data"."measurement_source"."provider" in ('tracking','umami','matomo','plausible','cloudflare','ga4')) or ("data"."measurement_source"."feature"='googleSearch' and "data"."measurement_source"."provider"='gsc')),
	CONSTRAINT "source_bound" CHECK (length("data"."measurement_source"."target") between 1 and 500 and length("data"."measurement_source"."label") between 1 and 500 and "data"."measurement_source"."fingerprint" ~ '^[0-9a-f]{64}$' and (("data"."measurement_source"."provider"='tracking' and "data"."measurement_source"."sealed" is null) or ("data"."measurement_source"."provider"<>'tracking' and "data"."measurement_source"."sealed" is not null and length("data"."measurement_source"."sealed") between 48 and 32768))),
	CONSTRAINT "source_snapshot" CHECK (("data"."measurement_source"."snapshot" is null and "data"."measurement_source"."fetched_at" is null) or ("data"."measurement_source"."snapshot" is not null and "data"."measurement_source"."fetched_at" is not null and jsonb_typeof("data"."measurement_source"."snapshot")='object' and octet_length("data"."measurement_source"."snapshot"::text)<=12582912 and "data"."measurement_source"."snapshot"->>'kind'=case when "data"."measurement_source"."feature"='googleSearch' then 'search' else 'traffic' end))
);
--> statement-breakpoint
ALTER TABLE "data"."measurement_source" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."page_behavior" ADD CONSTRAINT "page_behavior_source_measurement_source_id_fk" FOREIGN KEY ("source") REFERENCES "data"."measurement_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."measurement_source" ADD CONSTRAINT "measurement_source_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."measurement_source" ADD CONSTRAINT "measurement_source_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;