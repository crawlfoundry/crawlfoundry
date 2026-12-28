CREATE TABLE "data"."connected_tracking" (
	"source" uuid PRIMARY KEY NOT NULL,
	"grant_id" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"domain" text NOT NULL,
	"origin" text NOT NULL,
	"location" text NOT NULL,
	"website_id" uuid,
	"proof" text,
	"revision" bigint DEFAULT 0 NOT NULL,
	"resume_at" bigint,
	"paused" boolean DEFAULT false NOT NULL,
	"pause_version" bigint DEFAULT 0 NOT NULL,
	"pause_due" bigint,
	CONSTRAINT "connected_tracking_script" CHECK (("data"."connected_tracking"."website_id" is null)=("data"."connected_tracking"."proof" is null) and "data"."connected_tracking"."proof" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "connected_tracking_bounds" CHECK ("data"."connected_tracking"."revision" >= 0 and "data"."connected_tracking"."pause_version" >= 0 and length("data"."connected_tracking"."domain") between 1 and 253
          and length("data"."connected_tracking"."origin") <= 300 and "data"."connected_tracking"."origin" ~ '^https://[a-z0-9.-]+$'
          and length("data"."connected_tracking"."location") between 2 and 80)
);
--> statement-breakpoint
ALTER TABLE "data"."connected_tracking" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."connected_tracking_close" (
	"source" uuid PRIMARY KEY NOT NULL,
	"grant_id" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"retry_at" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "data"."connected_tracking_close" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."relay_tracking_event" (
	"website_id" uuid NOT NULL,
	"day" integer NOT NULL,
	"path" text NOT NULL,
	"event" text NOT NULL,
	"target" text NOT NULL,
	"count" integer NOT NULL,
	"revision" bigint NOT NULL,
	CONSTRAINT "relay_tracking_event_website_id_day_path_event_target_pk" PRIMARY KEY("website_id","day","path","event","target"),
	CONSTRAINT "relay_tracking_bounds" CHECK (octet_length("data"."relay_tracking_event"."path") between 1 and 500 and octet_length("data"."relay_tracking_event"."target")<=500
          and "data"."relay_tracking_event"."event" in ('view','25','50','75','100','click','rage','dead','cell')
          and "data"."relay_tracking_event"."count">0 and "data"."relay_tracking_event"."revision">0)
);
--> statement-breakpoint
ALTER TABLE "data"."relay_tracking_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."relay_tracking_purge" (
	"website_id" uuid PRIMARY KEY NOT NULL,
	"due_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "data"."relay_tracking_purge" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."relay_tracking_site" (
	"website_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"grant_id" uuid NOT NULL,
	"installation" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"peer_epoch" uuid NOT NULL,
	"source" uuid NOT NULL,
	"domain" text,
	"active" boolean DEFAULT false NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"pause_version" bigint DEFAULT 0 NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"received_at" bigint,
	CONSTRAINT "relay_tracking_source" UNIQUE("grant_id","source"),
	CONSTRAINT "relay_tracking_state" CHECK ("data"."relay_tracking_site"."revision" >= 0 and "data"."relay_tracking_site"."pause_version" >= 0 and ("data"."relay_tracking_site"."domain" is not null or not "data"."relay_tracking_site"."active"))
);
--> statement-breakpoint
ALTER TABLE "data"."relay_tracking_site" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."connected_tracking" ADD CONSTRAINT "connected_tracking_source_measurement_source_id_fk" FOREIGN KEY ("source") REFERENCES "data"."measurement_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."connected_tracking" ADD CONSTRAINT "connected_tracking_grant_id_connect_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "billing"."connect_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."relay_tracking_event" ADD CONSTRAINT "relay_tracking_event_website_id_relay_tracking_site_website_id_fk" FOREIGN KEY ("website_id") REFERENCES "data"."relay_tracking_site"("website_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."relay_tracking_site" ADD CONSTRAINT "relay_tracking_site_grant_id_connect_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "billing"."connect_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connected_tracking_grant" ON "data"."connected_tracking" USING btree ("grant_id");--> statement-breakpoint
CREATE INDEX "connected_tracking_pending" ON "data"."connected_tracking" USING btree ("resume_at") WHERE "data"."connected_tracking"."resume_at" is not null;--> statement-breakpoint
CREATE INDEX "connected_tracking_pause" ON "data"."connected_tracking" USING btree ("pause_due") WHERE "data"."connected_tracking"."pause_due" is not null;--> statement-breakpoint
CREATE INDEX "relay_tracking_changes" ON "data"."relay_tracking_event" USING btree ("website_id","revision");--> statement-breakpoint
CREATE INDEX "relay_tracking_expiry" ON "data"."relay_tracking_event" USING btree ("day");--> statement-breakpoint
CREATE INDEX "relay_tracking_purge_due" ON "data"."relay_tracking_purge" USING btree ("due_at","website_id");