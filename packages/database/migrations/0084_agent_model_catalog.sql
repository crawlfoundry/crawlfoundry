CREATE TABLE "app"."agent_model_catalog" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"fetched_at" bigint NOT NULL,
	"value" jsonb NOT NULL,
	CONSTRAINT "single_agent_model_catalog" CHECK ("app"."agent_model_catalog"."id"),
	CONSTRAINT "agent_model_catalog_bound" CHECK ("app"."agent_model_catalog"."fetched_at">0 and jsonb_typeof("app"."agent_model_catalog"."value")='object' and octet_length("app"."agent_model_catalog"."value"::text)<=2000000)
);
--> statement-breakpoint
ALTER TABLE "app"."agent_model_catalog" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."agent_model_probe" (
	"release" text PRIMARY KEY NOT NULL,
	"tested_at" bigint NOT NULL,
	"value" jsonb NOT NULL,
	CONSTRAINT "agent_model_probe_bound" CHECK (length("app"."agent_model_probe"."release") between 1 and 100 and "app"."agent_model_probe"."tested_at">0 and jsonb_typeof("app"."agent_model_probe"."value")='object' and octet_length("app"."agent_model_probe"."value"::text)<=1000)
);
--> statement-breakpoint
ALTER TABLE "app"."agent_model_probe" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."agent_model_rules" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"blocked" text[] DEFAULT '{}'::text[] NOT NULL,
	"maximum_run_cents" integer,
	"allow_storage" boolean DEFAULT true NOT NULL,
	"revision" integer NOT NULL,
	"changed_by" text NOT NULL,
	"changed_at" bigint NOT NULL,
	CONSTRAINT "single_agent_model_rules" CHECK ("app"."agent_model_rules"."id"),
	CONSTRAINT "agent_model_rules_bound" CHECK (cardinality("app"."agent_model_rules"."blocked")<=200 and "app"."agent_model_rules"."maximum_run_cents" between 1 and 100000 and "app"."agent_model_rules"."revision">0)
);
--> statement-breakpoint
ALTER TABLE "app"."agent_model_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."agent_model_selection" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"models" text[],
	"stored" text[] DEFAULT '{}'::text[] NOT NULL,
	"revision" integer NOT NULL,
	"changed_by" text NOT NULL,
	"changed_at" bigint NOT NULL,
	CONSTRAINT "agent_model_selection_bound" CHECK (cardinality("app"."agent_model_selection"."models") between 1 and 20 and "app"."agent_model_selection"."stored"<@coalesce("app"."agent_model_selection"."models",'{}'::text[]) and cardinality("app"."agent_model_selection"."stored")<=20 and "app"."agent_model_selection"."revision">0)
);
--> statement-breakpoint
ALTER TABLE "app"."agent_model_selection" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "jobs"."agent_run_price" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"proof" jsonb NOT NULL,
	CONSTRAINT "agent_run_price_bound" CHECK (jsonb_typeof("jobs"."agent_run_price"."proof"->'price')='object' and "jobs"."agent_run_price"."proof"->>'hash' ~ '^[0-9a-f]{64}$' and octet_length("jobs"."agent_run_price"."proof"::text)<=4096)
);
--> statement-breakpoint
ALTER TABLE "jobs"."agent_run_price" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."agent" DROP CONSTRAINT "agent_model";--> statement-breakpoint
ALTER TABLE "app"."agent_model_selection" ADD CONSTRAINT "agent_model_selection_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."agent_run_price" ADD CONSTRAINT "agent_run_price_run_id_agent_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "jobs"."agent_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."agent" ADD CONSTRAINT "agent_model" CHECK ("app"."agent"."model_policy" in ('auto','fixed') and ("app"."agent"."model_policy"='fixed')=("app"."agent"."fixed_provider" is not null and "app"."agent"."fixed_model" is not null) and ("app"."agent"."fixed_connection" is null or "app"."agent"."model_policy"='fixed') and "app"."agent"."fixed_provider" in ('crawlfoundry','anthropic','openai','google') and length("app"."agent"."fixed_model") between 1 and 100);