CREATE TABLE "billing"."lab_charge" (
	"workspace_id" uuid NOT NULL,
	"audit_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor" text NOT NULL,
	"price_version" integer NOT NULL,
	"maximum_cents" integer NOT NULL,
	"created_at" bigint NOT NULL,
	"started_at" bigint,
	"reused" integer,
	"charged_cents" integer,
	"measured" integer,
	"settled_at" bigint,
	CONSTRAINT "lab_charge_workspace_id_audit_id_pk" PRIMARY KEY("workspace_id","audit_id"),
	CONSTRAINT "lab_charge_amounts" CHECK ("billing"."lab_charge"."maximum_cents">0 and "billing"."lab_charge"."created_at">0
        and ("billing"."lab_charge"."settled_at" is null)=("billing"."lab_charge"."charged_cents" is null)
        and ("billing"."lab_charge"."charged_cents" is null)=("billing"."lab_charge"."measured" is null)
        and ("billing"."lab_charge"."charged_cents" is null or ("billing"."lab_charge"."charged_cents" between 0 and "billing"."lab_charge"."maximum_cents" and "billing"."lab_charge"."measured">=0))
        and ("billing"."lab_charge"."started_at" is null)=("billing"."lab_charge"."reused" is null) and ("billing"."lab_charge"."reused" is null or "billing"."lab_charge"."reused">=0))
);
--> statement-breakpoint
ALTER TABLE "billing"."lab_charge" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD COLUMN "compute_lab" integer;--> statement-breakpoint
ALTER TABLE "billing"."lab_charge" ADD CONSTRAINT "lab_charge_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."lab_charge" ADD CONSTRAINT "lab_charge_operation_id_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "jobs"."operation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."lab_charge" ADD CONSTRAINT "lab_charge_price_version_compute_price_version_fk" FOREIGN KEY ("price_version") REFERENCES "billing"."compute_price"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lab_charge_operation" ON "billing"."lab_charge" USING btree ("operation_id");--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD CONSTRAINT "op_compute_lab" CHECK ("jobs"."operation"."compute_lab" is null or ("jobs"."operation"."compute_version" is not null and "jobs"."operation"."compute_lab">=0));