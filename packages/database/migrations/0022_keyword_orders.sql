CREATE TABLE "billing"."keyword_hold" (
	"order_id" uuid NOT NULL,
	"budget" uuid NOT NULL,
	"window" text NOT NULL,
	"amount" integer NOT NULL,
	"settled" boolean DEFAULT false NOT NULL,
	CONSTRAINT "keyword_hold_order_id_budget_pk" PRIMARY KEY("order_id","budget"),
	CONSTRAINT "keyword_hold_sum" CHECK ("billing"."keyword_hold"."amount">=0)
);
--> statement-breakpoint
ALTER TABLE "billing"."keyword_hold" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."keyword_journal" (
	"order_id" uuid NOT NULL,
	"entry" text NOT NULL,
	"amount" integer NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "keyword_journal_order_id_entry_pk" PRIMARY KEY("order_id","entry"),
	CONSTRAINT "keyword_booking" CHECK ("billing"."keyword_journal"."entry" in ('reserve','capture','release') and "billing"."keyword_journal"."amount">=0)
);
--> statement-breakpoint
ALTER TABLE "billing"."keyword_journal" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "jobs"."keyword_order" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"actor" text NOT NULL,
	"session_hash" text NOT NULL,
	"access_stamp" text NOT NULL,
	"modules_stamp" text NOT NULL,
	"scope_key" text NOT NULL,
	"plan" jsonb NOT NULL,
	"state" text NOT NULL,
	"price" integer DEFAULT 0 NOT NULL,
	"price_version" integer NOT NULL,
	"exposure" integer DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"accepted_at" bigint,
	"generation" integer DEFAULT 0 NOT NULL,
	"lease_until" bigint,
	"sent_at" bigint,
	"tags" jsonb,
	"result" jsonb,
	"receipt" jsonb,
	"next_check_at" bigint,
	"checks" integer DEFAULT 0 NOT NULL,
	"alerted" boolean DEFAULT false NOT NULL,
	"settled_at" bigint,
	"charged" integer,
	"delivered" integer DEFAULT 0 NOT NULL,
	"reduced_urls" boolean DEFAULT false NOT NULL,
	CONSTRAINT "keyword_order_state" CHECK ("jobs"."keyword_order"."state" in ('quoted','queued','running','waiting','acceptance_unknown','completed','partial','blocked','failed','unresolved')),
	CONSTRAINT "keyword_order_ranges" CHECK ("jobs"."keyword_order"."price">=0 and "jobs"."keyword_order"."exposure">0 and "jobs"."keyword_order"."price_version">0 and "jobs"."keyword_order"."charged" between 0 and "jobs"."keyword_order"."price" and "jobs"."keyword_order"."delivered" between 0 and 100 and "jobs"."keyword_order"."generation">=0 and "jobs"."keyword_order"."checks">=0 and "jobs"."keyword_order"."expires_at">"jobs"."keyword_order"."created_at"),
	CONSTRAINT "keyword_order_bound" CHECK ("jobs"."keyword_order"."scope_key" ~ '^[0-9a-f]{64}$' and jsonb_typeof("jobs"."keyword_order"."plan")='object' and octet_length("jobs"."keyword_order"."plan"::text)<=65536 and octet_length("jobs"."keyword_order"."receipt"::text)<=262144 and octet_length("jobs"."keyword_order"."result"::text)<=52428800),
	CONSTRAINT "keyword_order_final" CHECK (("jobs"."keyword_order"."settled_at" is null)=("jobs"."keyword_order"."charged" is null) and ("jobs"."keyword_order"."settled_at" is not null)=("jobs"."keyword_order"."state" in ('completed','partial','blocked','failed','unresolved')) and ("jobs"."keyword_order"."sent_at" is null)=("jobs"."keyword_order"."tags" is null))
);
--> statement-breakpoint
ALTER TABLE "jobs"."keyword_order" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."keyword_reading" DROP CONSTRAINT "reading_values";--> statement-breakpoint
ALTER TABLE "data"."keyword_reading" ADD COLUMN "order_id" uuid;--> statement-breakpoint
ALTER TABLE "billing"."keyword_hold" ADD CONSTRAINT "keyword_hold_order_id_keyword_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "jobs"."keyword_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."keyword_hold" ADD CONSTRAINT "keyword_hold_budget_window_counter_budget_window_fk" FOREIGN KEY ("budget","window") REFERENCES "billing"."counter"("budget","window") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."keyword_journal" ADD CONSTRAINT "keyword_journal_order_id_keyword_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "jobs"."keyword_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."keyword_order" ADD CONSTRAINT "keyword_order_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."keyword_order" ADD CONSTRAINT "keyword_order_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "keyword_booking_time" ON "billing"."keyword_journal" USING btree ("created_at" DESC NULLS LAST,"order_id");--> statement-breakpoint
CREATE INDEX "keyword_order_history" ON "jobs"."keyword_order" USING btree ("workspace_id","created_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX "keyword_order_due" ON "jobs"."keyword_order" USING btree ("next_check_at") WHERE "jobs"."keyword_order"."settled_at" is null;--> statement-breakpoint
CREATE INDEX "keyword_order_expiry" ON "jobs"."keyword_order" USING btree ("expires_at") WHERE "jobs"."keyword_order"."state"='quoted';--> statement-breakpoint
CREATE INDEX "keyword_order_risk" ON "jobs"."keyword_order" USING btree ("scope_key","accepted_at");--> statement-breakpoint
ALTER TABLE "data"."keyword_reading" ADD CONSTRAINT "keyword_reading_order_id_keyword_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "jobs"."keyword_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."keyword_reading" ADD CONSTRAINT "reading_values" CHECK ("data"."keyword_reading"."kind" in ('serp','metrics') and (("data"."keyword_reading"."source" in ('file','manual') and "data"."keyword_reading"."order_id" is null) or ("data"."keyword_reading"."source"='provider' and "data"."keyword_reading"."order_id" is not null)) and jsonb_typeof("data"."keyword_reading"."value")='object' and octet_length("data"."keyword_reading"."value"::text)<=524288 and (("data"."keyword_reading"."kind"='serp')=("data"."keyword_reading"."depth" is not null)) and "data"."keyword_reading"."depth" between 1 and 100 and "data"."keyword_reading"."position" between 1 and "data"."keyword_reading"."depth" and "data"."keyword_reading"."absolute" between "data"."keyword_reading"."position" and 250);