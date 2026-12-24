ALTER TABLE "data"."impact_measurement" DROP CONSTRAINT "impact_measurement_bound";--> statement-breakpoint
DROP INDEX "data"."impact_measurement_due";--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ALTER COLUMN "before" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD COLUMN "source" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD COLUMN "changed_at" bigint;--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD COLUMN "before_days" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD COLUMN "after_days" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD COLUMN "context" jsonb;--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD COLUMN "before_read_at" bigint;--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD COLUMN "read_at" bigint;--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD COLUMN "failure" text;--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD COLUMN "next_at" bigint;--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD COLUMN "lease" uuid;--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD COLUMN "leased_at" bigint;--> statement-breakpoint
-- A row of the former path compared windows of unknown length. Its task, pages and
-- day stay, the values are read again. A task that was reopened has ended.
UPDATE "data"."impact_measurement" m SET "changed_at"=m."live_at",
 "due_at"=(extract(epoch FROM ((to_timestamp(m."live_at"/1000.0) AT TIME ZONE 'America/Los_Angeles')::date+31)::timestamp AT TIME ZONE 'America/Los_Angeles')*1000)::bigint,
 "before"=NULL,"after"=NULL,"terms"=NULL,
 "state"=CASE WHEN p."decision"='applied' THEN 'measuring' ELSE 'ended' END,
 "next_at"=CASE WHEN p."decision"='applied' THEN m."live_at" END,
 "measured_at"=CASE WHEN p."decision"='applied' THEN NULL ELSE coalesce(m."measured_at",m."live_at") END
FROM "data"."work_package" p WHERE p."workspace_id"=m."workspace_id" AND p."id"=m."package_id";--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ALTER COLUMN "changed_at" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "impact_measurement_next" ON "data"."impact_measurement" USING btree ("next_at") WHERE "data"."impact_measurement"."state"='measuring';--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD CONSTRAINT "impact_measurement_state" CHECK ("data"."impact_measurement"."source" in ('github','manual') and "data"."impact_measurement"."changed_at"<="data"."impact_measurement"."live_at" and "data"."impact_measurement"."live_at"<"data"."impact_measurement"."due_at" and cardinality("data"."impact_measurement"."pages")<=50 and "data"."impact_measurement"."state" in ('measuring','done','not_measurable','ended') and ("data"."impact_measurement"."state"='not_measurable')=("data"."impact_measurement"."reason" is not null) and ("data"."impact_measurement"."reason" is null or "data"."impact_measurement"."reason" in ('no_pages','missing_days')) and (cardinality("data"."impact_measurement"."pages")>0 or "data"."impact_measurement"."state" in ('not_measurable','ended')) and ("data"."impact_measurement"."state"='measuring')=("data"."impact_measurement"."measured_at" is null) and ("data"."impact_measurement"."state"='measuring')=("data"."impact_measurement"."next_at" is not null) and ("data"."impact_measurement"."lease" is null)=("data"."impact_measurement"."leased_at" is null));--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD CONSTRAINT "impact_measurement_values" CHECK ("data"."impact_measurement"."before_days" between 0 and 28 and "data"."impact_measurement"."after_days" between 0 and 28 and ("data"."impact_measurement"."before_days">0)=("data"."impact_measurement"."before" is not null) and ("data"."impact_measurement"."after_days">0)=("data"."impact_measurement"."after" is not null) and ("data"."impact_measurement"."state"<>'done' or ("data"."impact_measurement"."before_days"=28 and "data"."impact_measurement"."after_days"=28)) and ("data"."impact_measurement"."terms" is null or (jsonb_typeof("data"."impact_measurement"."terms")='array' and jsonb_array_length("data"."impact_measurement"."terms")<=100)));