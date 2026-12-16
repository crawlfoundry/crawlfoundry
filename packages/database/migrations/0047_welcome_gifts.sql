CREATE TABLE "billing"."welcome_attempt" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"beneficiary" text NOT NULL,
	"organization_id" uuid NOT NULL,
	"at" bigint NOT NULL,
	"outcome" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "billing"."welcome_attempt" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."welcome_campaign" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"total" integer NOT NULL,
	"daily" integer NOT NULL,
	"monthly" integer NOT NULL,
	CONSTRAINT "welcome_budget" CHECK ("billing"."welcome_campaign"."singleton" and "billing"."welcome_campaign"."total">0 and "billing"."welcome_campaign"."daily">0 and "billing"."welcome_campaign"."monthly">0)
);
--> statement-breakpoint
ALTER TABLE "billing"."welcome_campaign" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."welcome_claim" (
	"beneficiary" text PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"at" bigint NOT NULL,
	"qualify_until" bigint NOT NULL,
	"first_grant" uuid NOT NULL,
	"second_grant" uuid,
	"checkout_id" uuid,
	"bonus_hold" uuid,
	CONSTRAINT "welcome_claim_first_grant_unique" UNIQUE("first_grant"),
	CONSTRAINT "welcome_claim_second_grant_unique" UNIQUE("second_grant"),
	CONSTRAINT "welcome_claim_checkout_id_unique" UNIQUE("checkout_id"),
	CONSTRAINT "welcome_stages" CHECK ("billing"."welcome_claim"."at">0 and "billing"."welcome_claim"."qualify_until">"billing"."welcome_claim"."at" and ("billing"."welcome_claim"."checkout_id" is null)=("billing"."welcome_claim"."second_grant" is null) and ("billing"."welcome_claim"."second_grant" is not null or "billing"."welcome_claim"."bonus_hold" is null) and "billing"."welcome_claim"."first_grant"<>"billing"."welcome_claim"."second_grant")
);
--> statement-breakpoint
ALTER TABLE "billing"."welcome_claim" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."welcome_cost" (
	"reservation" uuid PRIMARY KEY NOT NULL,
	"receipt" uuid NOT NULL,
	"cents" integer NOT NULL,
	"at" bigint NOT NULL,
	CONSTRAINT "welcome_cost_receipt_unique" UNIQUE("receipt"),
	CONSTRAINT "welcome_purchase" CHECK ("billing"."welcome_cost"."cents">=0 and "billing"."welcome_cost"."at">0)
);
--> statement-breakpoint
ALTER TABLE "billing"."welcome_cost" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."welcome_review" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"beneficiary" text NOT NULL,
	"organization_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"at" bigint NOT NULL,
	CONSTRAINT "welcome_review_beneficiary_unique" UNIQUE("beneficiary"),
	CONSTRAINT "welcome_decision" CHECK ("billing"."welcome_review"."decision" in ('allow','review','deny') and "billing"."welcome_review"."at">0)
);
--> statement-breakpoint
ALTER TABLE "billing"."welcome_review" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing"."welcome_attempt" ADD CONSTRAINT "welcome_attempt_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."welcome_claim" ADD CONSTRAINT "welcome_claim_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."welcome_claim" ADD CONSTRAINT "welcome_claim_first_grant_ledger_event_id_fk" FOREIGN KEY ("first_grant") REFERENCES "billing"."ledger_event"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."welcome_claim" ADD CONSTRAINT "welcome_claim_second_grant_ledger_event_id_fk" FOREIGN KEY ("second_grant") REFERENCES "billing"."ledger_event"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."welcome_claim" ADD CONSTRAINT "welcome_claim_checkout_id_checkout_id_fk" FOREIGN KEY ("checkout_id") REFERENCES "billing"."checkout"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."welcome_claim" ADD CONSTRAINT "welcome_claim_bonus_hold_ledger_event_id_fk" FOREIGN KEY ("bonus_hold") REFERENCES "billing"."ledger_event"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."welcome_cost" ADD CONSTRAINT "welcome_cost_reservation_ledger_event_id_fk" FOREIGN KEY ("reservation") REFERENCES "billing"."ledger_event"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."welcome_review" ADD CONSTRAINT "welcome_review_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "welcome_by_person" ON "billing"."welcome_attempt" USING btree ("beneficiary","at");