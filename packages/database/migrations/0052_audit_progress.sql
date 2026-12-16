CREATE TABLE "jobs"."audit_progress" (
	"operation_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"effect_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"saved_at" bigint NOT NULL,
	"details" jsonb NOT NULL,
	CONSTRAINT "audit_progress_bounds" CHECK ("jobs"."audit_progress"."generation">0 and "jobs"."audit_progress"."saved_at">0 and jsonb_typeof("jobs"."audit_progress"."details")='object' and octet_length("jobs"."audit_progress"."details"::text)<=4194304)
);
--> statement-breakpoint
ALTER TABLE "jobs"."audit_progress" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."audit" ADD COLUMN "interrupted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs"."audit_progress" ADD CONSTRAINT "audit_progress_operation_id_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "jobs"."operation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."audit_progress" ADD CONSTRAINT "audit_progress_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."audit_progress" ADD CONSTRAINT "audit_progress_effect_id_intent_effect_id_fk" FOREIGN KEY ("effect_id") REFERENCES "jobs"."intent"("effect_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."audit" ADD CONSTRAINT "interrupted_partial" CHECK (not "data"."audit"."interrupted" or "data"."audit"."coverage"='partial');