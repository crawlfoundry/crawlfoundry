CREATE TABLE "jobs"."keyword_adjustment" (
	"order_id" uuid NOT NULL,
	"keyword_id" uuid NOT NULL,
	"cost_usd" numeric NOT NULL,
	"checked_at" bigint NOT NULL,
	CONSTRAINT "keyword_adjustment_order_id_keyword_id_pk" PRIMARY KEY("order_id","keyword_id"),
	CONSTRAINT "keyword_adjustment_cost" CHECK ("jobs"."keyword_adjustment"."cost_usd">0 and "jobs"."keyword_adjustment"."cost_usd"<1e18 and scale("jobs"."keyword_adjustment"."cost_usd")<=18 and "jobs"."keyword_adjustment"."checked_at">0)
);
--> statement-breakpoint
ALTER TABLE "jobs"."keyword_adjustment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs"."keyword_adjustment" ADD CONSTRAINT "keyword_adjustment_order_id_keyword_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "jobs"."keyword_order"("id") ON DELETE cascade ON UPDATE no action;