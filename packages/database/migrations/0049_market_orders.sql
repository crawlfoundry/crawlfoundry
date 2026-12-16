CREATE TABLE "billing"."market_hold" (
	"order_id" uuid NOT NULL,
	"budget" uuid NOT NULL,
	"window" text NOT NULL,
	"amount" integer NOT NULL,
	"settled" boolean DEFAULT false NOT NULL,
	CONSTRAINT "market_hold_order_id_budget_pk" PRIMARY KEY("order_id","budget"),
	CONSTRAINT "market_hold_sum" CHECK ("billing"."market_hold"."amount">=0)
);
--> statement-breakpoint
ALTER TABLE "billing"."market_hold" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "jobs"."market_order" (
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
	"purchase_key" text NOT NULL,
	"plan" jsonb NOT NULL,
	"kind" text NOT NULL,
	"state" text NOT NULL,
	"price" integer DEFAULT 0 NOT NULL,
	"price_version" integer NOT NULL,
	"created_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"accepted_at" bigint,
	"sent_at" bigint,
	"settled_at" bigint,
	"next_check_at" bigint,
	"generation" integer DEFAULT 0 NOT NULL,
	"lease_until" bigint,
	"charged" integer,
	"document_id" uuid,
	"receipt" jsonb,
	CONSTRAINT "market_phase" CHECK ("jobs"."market_order"."kind" in ('domainSnapshot','marketLinks') and "jobs"."market_order"."state" in ('quoted','queued','checking','complete','failed','unresolved') and ("jobs"."market_order"."accepted_at" is null)=("jobs"."market_order"."state"='quoted')),
	CONSTRAINT "market_range" CHECK ("jobs"."market_order"."price" between 1 and 1000000 and "jobs"."market_order"."price_version">0 and "jobs"."market_order"."expires_at">"jobs"."market_order"."created_at" and "jobs"."market_order"."charged" between 0 and "jobs"."market_order"."price" and "jobs"."market_order"."generation">=0),
	CONSTRAINT "market_final" CHECK (("jobs"."market_order"."settled_at" is null)=("jobs"."market_order"."charged" is null) and ("jobs"."market_order"."settled_at" is not null)=("jobs"."market_order"."state" in ('complete','failed','unresolved')) and ("jobs"."market_order"."document_id" is not null)=("jobs"."market_order"."state"='complete')),
	CONSTRAINT "market_plan" CHECK ("jobs"."market_order"."scope_key" ~ '^[0-9a-f]{64}$' and "jobs"."market_order"."purchase_key" ~ '^[0-9a-f]{64}$' and jsonb_typeof("jobs"."market_order"."plan")='object' and octet_length("jobs"."market_order"."plan"::text)<=8192 and octet_length("jobs"."market_order"."receipt"::text)<=4096)
);
--> statement-breakpoint
ALTER TABLE "jobs"."market_order" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing"."ledger_event" DROP CONSTRAINT "ledger_event_source";--> statement-breakpoint
ALTER TABLE "billing"."market_hold" ADD CONSTRAINT "market_hold_order_id_market_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "jobs"."market_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."market_hold" ADD CONSTRAINT "market_hold_budget_window_counter_budget_window_fk" FOREIGN KEY ("budget","window") REFERENCES "billing"."counter"("budget","window") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."market_order" ADD CONSTRAINT "market_order_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."market_order" ADD CONSTRAINT "market_order_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "market_history" ON "jobs"."market_order" USING btree ("workspace_id","purchase_key","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "market_due" ON "jobs"."market_order" USING btree ("next_check_at") WHERE "jobs"."market_order"."settled_at" is null and "jobs"."market_order"."accepted_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "market_active" ON "jobs"."market_order" USING btree ("workspace_id","customer_id","purchase_key") WHERE "jobs"."market_order"."state" in ('queued','checking','unresolved');--> statement-breakpoint
ALTER TABLE "billing"."ledger_event" ADD CONSTRAINT "ledger_event_source" CHECK (("billing"."ledger_event"."source" is null)=("billing"."ledger_event"."source_id" is null) and "billing"."ledger_event"."source" in ('audit','keyword','connect','market') and ("billing"."ledger_event"."kind" in ('reserve','capture','return'))=("billing"."ledger_event"."source" is not null));