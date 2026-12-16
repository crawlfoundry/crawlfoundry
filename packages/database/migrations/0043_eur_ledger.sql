CREATE TABLE "billing"."ledger_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"tranche" uuid,
	"link" uuid,
	"source" text,
	"source_id" uuid,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"cents" integer NOT NULL,
	"at" bigint NOT NULL,
	"beneficiary" text,
	"expires_at" bigint,
	"gross" integer,
	"tax" integer,
	"fee" integer,
	"price_version" integer,
	"tax_version" text,
	"fx_version" text,
	"forced" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ledger_event_payer" UNIQUE("organization_id","id"),
	CONSTRAINT "ledger_event_amount" CHECK ("billing"."ledger_event"."currency"='EUR' and "billing"."ledger_event"."cents">0 and "billing"."ledger_event"."at">0),
	CONSTRAINT "ledger_event_kind" CHECK ("billing"."ledger_event"."kind" in ('opening','paid','gift','hold','release','reverse','reinstate','reserve','capture','return','expire')),
	CONSTRAINT "ledger_event_source" CHECK (("billing"."ledger_event"."source" is null)=("billing"."ledger_event"."source_id" is null) and "billing"."ledger_event"."source" in ('audit','keyword','connect') and ("billing"."ledger_event"."kind" in ('reserve','capture','return'))=("billing"."ledger_event"."source" is not null)),
	CONSTRAINT "ledger_event_grant" CHECK ("billing"."ledger_event"."kind" not in ('opening','paid','gift') or ("billing"."ledger_event"."tranche" is not null and "billing"."ledger_event"."price_version" is not null and "billing"."ledger_event"."price_version">0)),
	CONSTRAINT "ledger_event_expiry" CHECK (("billing"."ledger_event"."expires_at" is null or ("billing"."ledger_event"."kind"='gift' and "billing"."ledger_event"."expires_at">"billing"."ledger_event"."at")) and ("billing"."ledger_event"."kind" not in ('paid','gift') or ("billing"."ledger_event"."beneficiary" is not null and length(trim("billing"."ledger_event"."beneficiary")) between 1 and 200))),
	CONSTRAINT "ledger_event_receipt" CHECK ("billing"."ledger_event"."kind"<>'paid' or (num_nonnulls("billing"."ledger_event"."gross","billing"."ledger_event"."tax","billing"."ledger_event"."fee","billing"."ledger_event"."tax_version","billing"."ledger_event"."fx_version")=5 and "billing"."ledger_event"."gross"::bigint="billing"."ledger_event"."cents"::bigint+"billing"."ledger_event"."tax" and "billing"."ledger_event"."tax">=0 and "billing"."ledger_event"."fee">=0 and length(trim("billing"."ledger_event"."tax_version")) between 1 and 100 and length(trim("billing"."ledger_event"."fx_version")) between 1 and 100))
);
--> statement-breakpoint
ALTER TABLE "billing"."ledger_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."ledger_transfer" (
	"organization_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"grant_id" uuid NOT NULL,
	"debit" text NOT NULL,
	"credit" text NOT NULL,
	"cents" integer NOT NULL,
	CONSTRAINT "ledger_transfer_key" PRIMARY KEY("event_id","grant_id","debit","credit"),
	CONSTRAINT "ledger_transfer_amount" CHECK ("billing"."ledger_transfer"."cents">0 and "billing"."ledger_transfer"."debit"<>"billing"."ledger_transfer"."credit"),
	CONSTRAINT "ledger_transfer_debit" CHECK ("billing"."ledger_transfer"."debit" in ('source','available','reserved','blocked','reversed','debt')),
	CONSTRAINT "ledger_transfer_credit" CHECK ("billing"."ledger_transfer"."credit" in ('available','reserved','blocked','consumed','reversed','expired','debt'))
);
--> statement-breakpoint
ALTER TABLE "billing"."ledger_transfer" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing"."ledger_event" ADD CONSTRAINT "ledger_event_organization_id_wallet_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "billing"."wallet"("organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."ledger_event" ADD CONSTRAINT "ledger_parent" FOREIGN KEY ("organization_id","link") REFERENCES "billing"."ledger_event"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."ledger_transfer" ADD CONSTRAINT "ledger_posting" FOREIGN KEY ("organization_id","event_id") REFERENCES "billing"."ledger_event"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."ledger_transfer" ADD CONSTRAINT "ledger_funding" FOREIGN KEY ("organization_id","grant_id") REFERENCES "billing"."ledger_event"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_tranche" ON "billing"."ledger_event" USING btree ("tranche") WHERE "billing"."ledger_event"."kind" in ('paid','gift','opening');--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_job" ON "billing"."ledger_event" USING btree ("organization_id","source","source_id","kind") WHERE "billing"."ledger_event"."source" is not null;--> statement-breakpoint
CREATE INDEX "ledger_by_person" ON "billing"."ledger_event" USING btree ("beneficiary","kind","at");--> statement-breakpoint
CREATE INDEX "ledger_by_link" ON "billing"."ledger_event" USING btree ("organization_id","link");--> statement-breakpoint
CREATE INDEX "ledger_by_grant" ON "billing"."ledger_transfer" USING btree ("organization_id","grant_id");