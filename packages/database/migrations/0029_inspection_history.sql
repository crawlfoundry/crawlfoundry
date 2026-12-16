CREATE TABLE "data"."inspection_history" (
	"source" uuid NOT NULL,
	"url" text NOT NULL,
	"checked_at" bigint NOT NULL,
	"current" jsonb NOT NULL,
	"previous_at" bigint,
	"previous" jsonb,
	"attempted_at" bigint NOT NULL,
	"failure" text,
	CONSTRAINT "inspection_history_source_url_pk" PRIMARY KEY("source","url"),
	CONSTRAINT "inspection_history_limits" CHECK (octet_length("data"."inspection_history"."url") between 8 and 1100 and "data"."inspection_history"."url" ~ '^https?://[^@?# ]+/' and "data"."inspection_history"."url" !~ '[?#@ ]' and "data"."inspection_history"."checked_at">0 and "data"."inspection_history"."attempted_at">="data"."inspection_history"."checked_at" and ("data"."inspection_history"."previous_at" is null)=("data"."inspection_history"."previous" is null) and ("data"."inspection_history"."previous_at" is null or "data"."inspection_history"."previous_at"<"data"."inspection_history"."checked_at") and jsonb_typeof("data"."inspection_history"."current")='object' and octet_length("data"."inspection_history"."current"::text)<=8192 and ("data"."inspection_history"."previous" is null or octet_length("data"."inspection_history"."previous"::text)<=8192))
);
--> statement-breakpoint
ALTER TABLE "data"."inspection_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."inspection_history" ADD CONSTRAINT "inspection_history_source_measurement_source_id_fk" FOREIGN KEY ("source") REFERENCES "data"."measurement_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inspection_recent" ON "data"."inspection_history" USING btree ("source","checked_at");