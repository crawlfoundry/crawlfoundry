CREATE TABLE "data"."vital_page" (
	"source" uuid NOT NULL,
	"path" text NOT NULL,
	"fetched_at" bigint NOT NULL,
	"attempted_at" bigint NOT NULL,
	"lease" uuid,
	"result" jsonb,
	CONSTRAINT "vital_page_source_path_pk" PRIMARY KEY("source","path"),
	CONSTRAINT "vital_page_bound" CHECK (length("data"."vital_page"."path") between 1 and 500 and "data"."vital_page"."fetched_at">0 and "data"."vital_page"."attempted_at">0
        and (("data"."vital_page"."lease" is not null and "data"."vital_page"."result" is null) or ("data"."vital_page"."lease" is null and "data"."vital_page"."result" is not null
        and jsonb_typeof("data"."vital_page"."result")='object' and octet_length("data"."vital_page"."result"::text)<=131072)))
);
--> statement-breakpoint
ALTER TABLE "data"."vital_page" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."vital_page" ADD CONSTRAINT "vital_page_source_measurement_source_id_fk" FOREIGN KEY ("source") REFERENCES "data"."measurement_source"("id") ON DELETE cascade ON UPDATE no action;