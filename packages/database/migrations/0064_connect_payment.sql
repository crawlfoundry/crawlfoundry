CREATE TABLE "billing"."connect_payment" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"agreement_id" uuid NOT NULL,
	"account_hash" text NOT NULL,
	"bank_reference" text NOT NULL,
	"evidence_hash" text NOT NULL,
	CONSTRAINT "connect_payment_bank_reference_unique" UNIQUE("bank_reference"),
	CONSTRAINT "connect_payment_evidence_hash_unique" UNIQUE("evidence_hash"),
	CONSTRAINT "connect_payment_evidence" CHECK ("billing"."connect_payment"."bank_reference" ~ '^[0-9a-f]{64}$' and "billing"."connect_payment"."evidence_hash" ~ '^[0-9a-f]{64}$' and "billing"."connect_payment"."account_hash" ~ '^[0-9a-f]{64}$' and "billing"."connect_payment"."bank_reference"<>"billing"."connect_payment"."evidence_hash")
);
--> statement-breakpoint
ALTER TABLE "billing"."connect_payment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing"."connect_grant" ADD COLUMN "agreement_id" uuid;--> statement-breakpoint
ALTER TABLE "billing"."connect_grant" ADD COLUMN "account_hash" text;--> statement-breakpoint
ALTER TABLE "billing"."connect_grant" ADD COLUMN "agreement_until" bigint;--> statement-breakpoint
ALTER TABLE "billing"."connect_payment" ADD CONSTRAINT "connect_payment_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."connect_payment" ADD CONSTRAINT "connect_payment_event" FOREIGN KEY ("organization_id","event_id") REFERENCES "billing"."ledger_event"("organization_id","id") ON DELETE no action ON UPDATE no action;