CREATE TABLE "billing"."supplier_contract" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"epoch" uuid NOT NULL,
	"mode" text NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid,
	"supplier" text NOT NULL,
	"account_hash" text NOT NULL,
	"channel" text NOT NULL,
	"product" text NOT NULL,
	"recipient" uuid NOT NULL,
	"reference" text NOT NULL,
	"evidence_hash" text NOT NULL,
	"issued_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"revoked_at" bigint,
	CONSTRAINT "supplier_contract_source" CHECK ("billing"."supplier_contract"."supplier"='dataforseo' and "billing"."supplier_contract"."mode" in ('selfhost','cloud','connect-local','connect-cloud') and "billing"."supplier_contract"."account_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "supplier_contract_evidence" CHECK ("billing"."supplier_contract"."reference" ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{2,159}$' and "billing"."supplier_contract"."evidence_hash" ~ '^[0-9a-f]{64}$' and "billing"."supplier_contract"."evidence_hash"<>"billing"."supplier_contract"."account_hash"),
	CONSTRAINT "supplier_contract_use" CHECK ("billing"."supplier_contract"."channel" in ('api','mcp','report','export','reuse','wallet','connect','app') and "billing"."supplier_contract"."product" ~ '^[a-zA-Z][a-zA-Z0-9._-]{1,63}$' and ("billing"."supplier_contract"."workspace_id" is not null or ("billing"."supplier_contract"."mode" in ('connect-cloud','connect-local') and "billing"."supplier_contract"."channel" in ('wallet','connect')))),
	CONSTRAINT "supplier_contract_expiry" CHECK ("billing"."supplier_contract"."issued_at">0 and "billing"."supplier_contract"."expires_at">"billing"."supplier_contract"."issued_at" and "billing"."supplier_contract"."expires_at"-"billing"."supplier_contract"."issued_at"<=86400000 and ("billing"."supplier_contract"."revoked_at" is null or "billing"."supplier_contract"."revoked_at">="billing"."supplier_contract"."issued_at"))
);
--> statement-breakpoint
ALTER TABLE "billing"."supplier_contract" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing"."supplier_contract" ADD CONSTRAINT "supplier_contract_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."supplier_contract" ADD CONSTRAINT "supplier_contract_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "supplier_contract_lookup" ON "billing"."supplier_contract" USING btree ("epoch","organization_id","account_hash","channel","product","recipient") WHERE "billing"."supplier_contract"."revoked_at" is null;