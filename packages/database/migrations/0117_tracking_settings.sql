CREATE TABLE "data"."tracking_settings" (
  "workspace_id" uuid PRIMARY KEY NOT NULL,
  "organization_id" uuid NOT NULL,
  "device" text NOT NULL,
  "place" text,
  "depth" integer NOT NULL,
  "exclude_terms" text[] NOT NULL,
  "revision" integer NOT NULL,
  CONSTRAINT "tracking_device" CHECK ("data"."tracking_settings"."device" in ('desktop','mobile','both')),
  CONSTRAINT "tracking_place" CHECK ("data"."tracking_settings"."place" is null or (length("data"."tracking_settings"."place") between 1 and 64 and "data"."tracking_settings"."place"=btrim("data"."tracking_settings"."place") and "data"."tracking_settings"."place" !~ '[[:cntrl:]]')),
  CONSTRAINT "tracking_depth" CHECK ("data"."tracking_settings"."depth" between 10 and 100 and "data"."tracking_settings"."depth"%10=0),
  CONSTRAINT "tracking_terms" CHECK (cardinality("data"."tracking_settings"."exclude_terms")<=100),
  CONSTRAINT "tracking_revision" CHECK ("data"."tracking_settings"."revision">0)
);
--> statement-breakpoint
ALTER TABLE "data"."tracking_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "data"."tracking_settings" ADD CONSTRAINT "tracking_settings_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "data"."tracking_settings" ADD CONSTRAINT "tracking_settings_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;
