CREATE TABLE "app"."report_print" (
  "delivery" uuid PRIMARY KEY NOT NULL,
  "job" uuid NOT NULL,
  "grant_id" uuid,
  "channel" text NOT NULL,
  "hidden" text[] NOT NULL,
  "started" bigint,
  "page" bytea,
  "content" bytea,
  "at" bigint NOT NULL,
  "ready" bigint,
  CONSTRAINT "report_print_job_unique" UNIQUE("job"),
  CONSTRAINT "report_print_page" CHECK (octet_length("app"."report_print"."page") between 1 and 4194304),
  CONSTRAINT "report_print_pdf" CHECK (octet_length("app"."report_print"."content") between 1 and 7000000)
);
--> statement-breakpoint
ALTER TABLE "app"."report_print" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE INDEX "report_print_wait" ON "app"."report_print" USING btree ("at") WHERE "app"."report_print"."ready" is null;
