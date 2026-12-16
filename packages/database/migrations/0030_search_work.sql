CREATE TABLE "data"."search_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"package_id" uuid NOT NULL,
	"baseline" boolean NOT NULL,
	"checked_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"binding" text NOT NULL,
	"snapshot" jsonb,
	CONSTRAINT "search_measurement" UNIQUE("workspace_id","package_id","checked_at"),
	CONSTRAINT "search_proof_bound" CHECK ("data"."search_evidence"."binding" ~ '^[0-9a-f]{64}$' and "data"."search_evidence"."checked_at" < "data"."search_evidence"."expires_at" and (jsonb_typeof("data"."search_evidence"."snapshot")='object' and octet_length("data"."search_evidence"."snapshot"::text)<=16384))
);
--> statement-breakpoint
ALTER TABLE "data"."search_evidence" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."work_package" ADD COLUMN "assignee" uuid;--> statement-breakpoint
ALTER TABLE "data"."work_package" ADD COLUMN "approved_by" uuid;--> statement-breakpoint
ALTER TABLE "data"."work_package" ADD COLUMN "approved_at" bigint;--> statement-breakpoint
ALTER TABLE "data"."search_evidence" ADD CONSTRAINT "search_evidence_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."search_evidence" ADD CONSTRAINT "search_proof_package" FOREIGN KEY ("workspace_id","package_id") REFERENCES "data"."work_package"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "search_evidence_expiry" ON "data"."search_evidence" USING btree ("expires_at") WHERE "data"."search_evidence"."snapshot" is not null;--> statement-breakpoint
ALTER TABLE "data"."work_package" ADD CONSTRAINT "work_approval" CHECK (("data"."work_package"."approved_by" is null)=("data"."work_package"."approved_at" is null) and ("data"."work_package"."approved_at" is null or "data"."work_package"."assignee" is not null));