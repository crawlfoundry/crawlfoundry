CREATE TABLE "billing"."cloud_approval" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"account_hash" text NOT NULL,
	"price_version" integer NOT NULL,
	"tax_version" text NOT NULL,
	"approver" text NOT NULL,
	"incarnation" uuid NOT NULL,
	"agreement_hash" text NOT NULL,
	"legal_hash" text NOT NULL,
	"tax_hash" text NOT NULL,
	"evidence_hash" text NOT NULL,
	"issued_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"revoked_at" bigint,
	CONSTRAINT "cloud_approval_evidence_hash_unique" UNIQUE("evidence_hash"),
	CONSTRAINT "cloud_approval_terms" CHECK ("billing"."cloud_approval"."price_version">0 and length(trim("billing"."cloud_approval"."tax_version")) between 1 and 100 and "billing"."cloud_approval"."issued_at">0 and "billing"."cloud_approval"."expires_at">"billing"."cloud_approval"."issued_at" and ("billing"."cloud_approval"."revoked_at" is null or "billing"."cloud_approval"."revoked_at">="billing"."cloud_approval"."issued_at")),
	CONSTRAINT "cloud_approval_evidence" CHECK ("billing"."cloud_approval"."account_hash" ~ '^[0-9a-f]{64}$' and "billing"."cloud_approval"."agreement_hash" ~ '^[0-9a-f]{64}$' and "billing"."cloud_approval"."legal_hash" ~ '^[0-9a-f]{64}$' and "billing"."cloud_approval"."tax_hash" ~ '^[0-9a-f]{64}$' and "billing"."cloud_approval"."evidence_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "billing"."cloud_approval" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."cloud_entry" (
	"bank_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"approval_id" uuid NOT NULL,
	"ledger_id" uuid NOT NULL,
	CONSTRAINT "cloud_entry_ledger_id_unique" UNIQUE("ledger_id")
);
--> statement-breakpoint
ALTER TABLE "billing"."cloud_entry" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing"."cloud_approval" ADD CONSTRAINT "cloud_approval_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."cloud_entry" ADD CONSTRAINT "cloud_entry_bank_id_bank_entry_id_fk" FOREIGN KEY ("bank_id") REFERENCES "billing"."bank_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."cloud_entry" ADD CONSTRAINT "cloud_entry_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."cloud_entry" ADD CONSTRAINT "cloud_entry_approval_id_cloud_approval_id_fk" FOREIGN KEY ("approval_id") REFERENCES "billing"."cloud_approval"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."cloud_entry" ADD CONSTRAINT "cloud_entry_posting" FOREIGN KEY ("organization_id","ledger_id") REFERENCES "billing"."ledger_event"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cloud_approval_active" ON "billing"."cloud_approval" USING btree ("organization_id") WHERE "billing"."cloud_approval"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "cloud_entry_approval" ON "billing"."cloud_entry" USING btree ("approval_id");