CREATE TABLE "app"."measurement_reader" (
	"grant_id" uuid NOT NULL,
	"feature" text NOT NULL,
	"source" uuid,
	CONSTRAINT "measurement_reader_grant_id_feature_pk" PRIMARY KEY("grant_id","feature"),
	CONSTRAINT "approved_measurement" CHECK (("app"."measurement_reader"."feature" in ('googleSearch','monitoring') and "app"."measurement_reader"."source" is not null) or ("app"."measurement_reader"."feature" in ('visibility','content') and "app"."measurement_reader"."source" is null))
);
--> statement-breakpoint
ALTER TABLE "app"."measurement_reader" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."measurement_reader" ADD CONSTRAINT "measurement_reader_grant_id_access_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "app"."access_grant"("id") ON DELETE cascade ON UPDATE no action;