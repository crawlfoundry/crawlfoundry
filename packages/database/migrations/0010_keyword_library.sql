CREATE TABLE "data"."keyword" (
	"workspace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"phrase" text NOT NULL,
	"normalized" text NOT NULL,
	"topic" text,
	"source" text NOT NULL,
	"market" text NOT NULL,
	"language" text NOT NULL,
	"device" text NOT NULL,
	"location" text NOT NULL,
	"engine" text NOT NULL,
	"lists" text[] NOT NULL,
	"tracked" boolean NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "keyword_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "keyword_identity" UNIQUE("workspace_id","normalized","market","language","device","location","engine"),
	CONSTRAINT "keyword_values" CHECK (length("data"."keyword"."phrase") between 1 and 180 and length("data"."keyword"."normalized") between 1 and 512 and "data"."keyword"."source" in ('csv','manual') and "data"."keyword"."market" ~ '^[A-Z]{2}$' and "data"."keyword"."language" in ('de','en') and "data"."keyword"."device" in ('mobile','desktop') and "data"."keyword"."engine"='google' and length("data"."keyword"."location")<=64 and cardinality("data"."keyword"."lists")<=20)
);
--> statement-breakpoint
ALTER TABLE "data"."keyword" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."keyword_reading" (
	"workspace_id" uuid NOT NULL,
	"keyword_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"observed_at" bigint NOT NULL,
	"source" text NOT NULL,
	"value" jsonb NOT NULL,
	"position" integer,
	"absolute" integer,
	"landing" text,
	"depth" integer,
	CONSTRAINT "keyword_reading_workspace_id_keyword_id_kind_observed_at_pk" PRIMARY KEY("workspace_id","keyword_id","kind","observed_at"),
	CONSTRAINT "reading_values" CHECK ("data"."keyword_reading"."kind" in ('serp','metrics') and "data"."keyword_reading"."source" in ('file','manual') and jsonb_typeof("data"."keyword_reading"."value")='object' and octet_length("data"."keyword_reading"."value"::text)<=524288 and (("data"."keyword_reading"."kind"='serp')=("data"."keyword_reading"."depth" is not null)) and "data"."keyword_reading"."depth" between 1 and 100 and "data"."keyword_reading"."position" between 1 and "data"."keyword_reading"."depth" and "data"."keyword_reading"."absolute" between "data"."keyword_reading"."position" and 250)
);
--> statement-breakpoint
ALTER TABLE "data"."keyword_reading" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."installation" ADD COLUMN "disabled_modules" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."installation" ADD COLUMN "modules_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."organization" ADD COLUMN "disabled_modules" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."organization" ADD COLUMN "modules_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "data"."keyword" ADD CONSTRAINT "keyword_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."keyword_reading" ADD CONSTRAINT "keyword_reading_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."keyword_reading" ADD CONSTRAINT "reading_keyword_fk" FOREIGN KEY ("workspace_id","keyword_id") REFERENCES "data"."keyword"("workspace_id","id") ON DELETE cascade ON UPDATE no action;