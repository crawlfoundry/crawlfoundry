CREATE TABLE "jobs"."rank_campaign" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"actor" text NOT NULL,
	"access_stamp" text NOT NULL,
	"modules_stamp" text NOT NULL,
	"title" text NOT NULL,
	"plan" jsonb NOT NULL,
	"approval_hash" text NOT NULL,
	"cadence" text NOT NULL,
	"first_at" bigint NOT NULL,
	"next_at" bigint,
	"created_at" bigint NOT NULL,
	"maximum_runs" integer NOT NULL,
	"admitted" integer DEFAULT 0 NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"reason" text,
	"version" integer DEFAULT 0 NOT NULL,
	"consent" uuid DEFAULT gen_random_uuid() NOT NULL,
	CONSTRAINT "campaign_shape" CHECK (length(btrim("jobs"."rank_campaign"."title")) between 1 and 64 and "jobs"."rank_campaign"."cadence" in ('daily','weekly','monthly') and "jobs"."rank_campaign"."approval_hash" ~ '^[0-9a-f]{64}$' and jsonb_typeof("jobs"."rank_campaign"."plan")='object' and octet_length("jobs"."rank_campaign"."plan"::text)<=65536 and "jobs"."rank_campaign"."plan"#>>'{quote,kind}'='tracking'),
	CONSTRAINT "campaign_bounds" CHECK ("jobs"."rank_campaign"."maximum_runs" between 1 and 366 and "jobs"."rank_campaign"."admitted" between 0 and "jobs"."rank_campaign"."maximum_runs" and "jobs"."rank_campaign"."version">=0 and "jobs"."rank_campaign"."first_at">0 and "jobs"."rank_campaign"."next_at">="jobs"."rank_campaign"."first_at"),
	CONSTRAINT "campaign_state" CHECK ("jobs"."rank_campaign"."state" in ('active','paused','complete','ended','blocked') and ("jobs"."rank_campaign"."state"='active')=("jobs"."rank_campaign"."next_at" is not null) and ("jobs"."rank_campaign"."state"='blocked')=("jobs"."rank_campaign"."reason" is not null) and "jobs"."rank_campaign"."reason" in ('permission','selection','rates','budget','overlap'))
);
--> statement-breakpoint
ALTER TABLE "jobs"."rank_campaign" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs"."keyword_order" ALTER COLUMN "session_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs"."keyword_order" ADD COLUMN "campaign_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs"."keyword_order" ADD COLUMN "campaign_consent" uuid;--> statement-breakpoint
ALTER TABLE "jobs"."keyword_order" ADD COLUMN "scheduled_at" bigint;--> statement-breakpoint
ALTER TABLE "jobs"."rank_campaign" ADD CONSTRAINT "rank_campaign_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."rank_campaign" ADD CONSTRAINT "rank_campaign_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rank_campaign_due" ON "jobs"."rank_campaign" USING btree ("next_at","id") WHERE "jobs"."rank_campaign"."next_at" is not null;--> statement-breakpoint
CREATE INDEX "rank_campaign_site" ON "jobs"."rank_campaign" USING btree ("workspace_id","created_at" DESC NULLS LAST,"id");--> statement-breakpoint
ALTER TABLE "jobs"."keyword_order" ADD CONSTRAINT "keyword_order_campaign_id_rank_campaign_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "jobs"."rank_campaign"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."keyword_order" ADD CONSTRAINT "campaign_slot" UNIQUE("campaign_id","scheduled_at");--> statement-breakpoint
ALTER TABLE "jobs"."keyword_order" ADD CONSTRAINT "keyword_consent" CHECK (("jobs"."keyword_order"."session_hash" is null)=("jobs"."keyword_order"."campaign_id" is not null) and ("jobs"."keyword_order"."campaign_id" is null)=("jobs"."keyword_order"."campaign_consent" is null) and ("jobs"."keyword_order"."campaign_id" is null)=("jobs"."keyword_order"."scheduled_at" is null));