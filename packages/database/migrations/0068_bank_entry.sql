CREATE TABLE "billing"."bank_entry" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"channel" text NOT NULL,
	"account_hash" text NOT NULL,
	"payment_id" uuid NOT NULL,
	"linked" uuid,
	"kind" text NOT NULL,
	"basis" text NOT NULL,
	"ledger_id" uuid,
	"bank_reference" text NOT NULL,
	"evidence_hash" text NOT NULL,
	"gross" integer NOT NULL,
	"net" integer NOT NULL,
	"tax" integer NOT NULL,
	"fee" integer NOT NULL,
	"tax_version" text NOT NULL,
	"at" bigint NOT NULL,
	"actor" text NOT NULL,
	CONSTRAINT "bank_entry_ledger_id_unique" UNIQUE("ledger_id"),
	CONSTRAINT "bank_entry_bank_reference_unique" UNIQUE("bank_reference"),
	CONSTRAINT "bank_entry_evidence_hash_unique" UNIQUE("evidence_hash"),
	CONSTRAINT "bank_entry_scope" CHECK ("billing"."bank_entry"."channel" in ('cloud','connect') and ("billing"."bank_entry"."channel"='connect')=("billing"."bank_entry"."ledger_id" is not null) and "billing"."bank_entry"."at">0),
	CONSTRAINT "bank_entry_kind" CHECK ("billing"."bank_entry"."kind" in ('payment','hold','release','refund','chargeback','reinstate') and ("billing"."bank_entry"."kind"='payment')=("billing"."bank_entry"."payment_id"="billing"."bank_entry"."id") and "billing"."bank_entry"."basis" in ('payment','voluntary','mandatory','dispute')),
	CONSTRAINT "bank_entry_amount" CHECK ("billing"."bank_entry"."net">0 and "billing"."bank_entry"."gross"::bigint="billing"."bank_entry"."net"::bigint+"billing"."bank_entry"."tax" and "billing"."bank_entry"."tax">=0 and "billing"."bank_entry"."fee">=0 and length(trim("billing"."bank_entry"."tax_version")) between 1 and 100),
	CONSTRAINT "bank_entry_hashes" CHECK ("billing"."bank_entry"."account_hash" ~ '^[0-9a-f]{64}$' and "billing"."bank_entry"."bank_reference" ~ '^[0-9a-f]{64}$' and "billing"."bank_entry"."evidence_hash" ~ '^[0-9a-f]{64}$' and "billing"."bank_entry"."bank_reference"<>"billing"."bank_entry"."evidence_hash")
);
--> statement-breakpoint
ALTER TABLE "billing"."bank_entry" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing"."bank_entry" ADD CONSTRAINT "bank_entry_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."bank_entry" ADD CONSTRAINT "bank_entry_original" FOREIGN KEY ("payment_id") REFERENCES "billing"."bank_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."bank_entry" ADD CONSTRAINT "bank_entry_link" FOREIGN KEY ("linked") REFERENCES "billing"."bank_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."bank_entry" ADD CONSTRAINT "bank_entry_ledger" FOREIGN KEY ("organization_id","ledger_id") REFERENCES "billing"."ledger_event"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bank_entry_statement" ON "billing"."bank_entry" USING btree ("organization_id","channel","account_hash","at");--> statement-breakpoint
CREATE INDEX "bank_entry_payment" ON "billing"."bank_entry" USING btree ("payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_entry_linked_once" ON "billing"."bank_entry" USING btree ("linked") WHERE "billing"."bank_entry"."linked" is not null;