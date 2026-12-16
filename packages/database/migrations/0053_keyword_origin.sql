ALTER TABLE "data"."keyword" DROP CONSTRAINT "keyword_values";--> statement-breakpoint
ALTER TABLE "data"."keyword" ADD COLUMN "adopted_at" bigint;--> statement-breakpoint
ALTER TABLE "data"."keyword" ADD CONSTRAINT "keyword_values" CHECK (length("data"."keyword"."phrase") between 1 and 180 and length("data"."keyword"."normalized") between 1 and 512 and "data"."keyword"."source" in ('csv','manual','autocomplete','search_console','audit','domains','ideas') and ("data"."keyword"."adopted_at" is not null or "data"."keyword"."source" in ('csv','manual')) and "data"."keyword"."market" ~ '^[A-Z]{2}$' and "data"."keyword"."language" in ('de','en') and "data"."keyword"."device" in ('mobile','desktop') and "data"."keyword"."engine"='google' and length("data"."keyword"."location")<=64 and cardinality("data"."keyword"."lists")<=20);--> statement-breakpoint
-- Only an import dates a new origin. Updates keep the first adoption.
GRANT INSERT(adopted_at) ON data.keyword TO cf_app;
