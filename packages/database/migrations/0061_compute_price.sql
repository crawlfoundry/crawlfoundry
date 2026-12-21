CREATE TABLE "billing"."compute_price" (
	"version" integer PRIMARY KEY NOT NULL,
	"pages_per_1000" integer NOT NULL,
	"rendered_per_1000" integer NOT NULL,
	"lighthouse_per_100" integer NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "compute_price_rates" CHECK ("billing"."compute_price"."version">0 and "billing"."compute_price"."pages_per_1000">0 and "billing"."compute_price"."rendered_per_1000">="billing"."compute_price"."pages_per_1000"
        and "billing"."compute_price"."lighthouse_per_100">=0 and "billing"."compute_price"."created_at">0)
);
--> statement-breakpoint
ALTER TABLE "billing"."compute_price" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD COLUMN "compute_version" integer;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD COLUMN "compute_maximum" integer;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD COLUMN "compute_charged" integer;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD COLUMN "compute_pages" integer;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD COLUMN "compute_rendered" integer;--> statement-breakpoint
CREATE UNIQUE INDEX "compute_price_active" ON "billing"."compute_price" USING btree ("active") WHERE "billing"."compute_price"."active";--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD CONSTRAINT "operation_compute_version_compute_price_version_fk" FOREIGN KEY ("compute_version") REFERENCES "billing"."compute_price"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD CONSTRAINT "op_compute" CHECK (("jobs"."operation"."compute_version" is null)=("jobs"."operation"."compute_maximum" is null)
        and ("jobs"."operation"."compute_version" is null or ("jobs"."operation"."compute_maximum">0 and "jobs"."operation"."price"=0 and "jobs"."operation"."input"->>'mode'='http'))
        and ("jobs"."operation"."compute_charged" is null)=("jobs"."operation"."compute_pages" is null)
        and ("jobs"."operation"."compute_charged" is null)=("jobs"."operation"."compute_rendered" is null)
        and ("jobs"."operation"."compute_charged" is null or ("jobs"."operation"."compute_version" is not null
          and "jobs"."operation"."compute_charged" between 0 and "jobs"."operation"."compute_maximum"
          and "jobs"."operation"."compute_pages">=0 and "jobs"."operation"."compute_rendered" between 0 and "jobs"."operation"."compute_pages")));