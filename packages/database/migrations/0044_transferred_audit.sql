CREATE TABLE "data"."transferred_audit" (
	"workspace_id" uuid NOT NULL,
	"audit_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"access_revision" integer NOT NULL,
	"accepted_at" bigint NOT NULL,
	"fingerprint" text NOT NULL,
	CONSTRAINT "transferred_audit_workspace_id_audit_id_pk" PRIMARY KEY("workspace_id","audit_id"),
	CONSTRAINT "transfer_receipt" CHECK ("data"."transferred_audit"."access_revision">0 and "data"."transferred_audit"."accepted_at">0 and "data"."transferred_audit"."fingerprint" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "data"."transferred_audit" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."transferred_audit" ADD CONSTRAINT "transferred_audit_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."transferred_audit" ADD CONSTRAINT "transferred_audit_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."transferred_audit" ADD CONSTRAINT "transferred_result" FOREIGN KEY ("workspace_id","audit_id") REFERENCES "data"."audit"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."transferred_audit" ADD CONSTRAINT "receiving_customer" FOREIGN KEY ("organization_id","customer_id") REFERENCES "app"."customer"("organization_id","id") ON DELETE no action ON UPDATE no action;