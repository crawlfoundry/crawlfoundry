CREATE TABLE "billing"."checkout_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"mode" text NOT NULL,
	"account" text NOT NULL,
	"event_key" text NOT NULL,
	"checkout_id" uuid NOT NULL,
	"digest" text NOT NULL,
	"receipt" jsonb NOT NULL,
	"received_at" bigint NOT NULL,
	"processed_at" bigint,
	"status" text NOT NULL,
	"conflict_hash" text,
	CONSTRAINT "checkout_delivery" UNIQUE("provider","mode","account","event_key"),
	CONSTRAINT "checkout_status" CHECK ("billing"."checkout_event"."status" in ('waiting','applied','ignored','quarantined') and ("billing"."checkout_event"."status"='waiting')=("billing"."checkout_event"."processed_at" is null))
);
--> statement-breakpoint
ALTER TABLE "billing"."checkout_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."checkout" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"beneficiary" text NOT NULL,
	"epoch" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"mode" text NOT NULL,
	"account" text NOT NULL,
	"currency" text NOT NULL,
	"price_version" integer NOT NULL,
	"tax_version" text NOT NULL,
	"net" integer NOT NULL,
	"tax" integer NOT NULL,
	"gross" integer NOT NULL,
	"created_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"payment_id" text,
	"paid_at" bigint,
	"fee" integer,
	"refunded_gross" integer DEFAULT 0 NOT NULL,
	"refund_hold" uuid,
	"refund_cents" integer DEFAULT 0 NOT NULL,
	"dispute" text DEFAULT 'none' NOT NULL,
	"dispute_hold" uuid,
	"held" integer DEFAULT 0 NOT NULL,
	"loss" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "checkout_request" UNIQUE("organization_id","beneficiary","request_id"),
	CONSTRAINT "checkout_payment" UNIQUE("provider","mode","account","payment_id"),
	CONSTRAINT "checkout_terms" CHECK ("billing"."checkout"."currency"='EUR' and "billing"."checkout"."net">0 and "billing"."checkout"."tax">=0 and "billing"."checkout"."net"+"billing"."checkout"."tax"="billing"."checkout"."gross" and "billing"."checkout"."expires_at">"billing"."checkout"."created_at" and "billing"."checkout"."price_version">0),
	CONSTRAINT "checkout_paid" CHECK (("billing"."checkout"."payment_id" is null)=("billing"."checkout"."paid_at" is null) and ("billing"."checkout"."paid_at" is null)=("billing"."checkout"."fee" is null) and "billing"."checkout"."fee" between 0 and "billing"."checkout"."gross"),
	CONSTRAINT "checkout_refund" CHECK ("billing"."checkout"."refunded_gross" between 0 and "billing"."checkout"."gross" and "billing"."checkout"."refund_cents" between 0 and "billing"."checkout"."net" and ("billing"."checkout"."refund_hold" is null)=("billing"."checkout"."refund_cents"=0)),
	CONSTRAINT "checkout_dispute" CHECK ("billing"."checkout"."dispute" in ('none','open','won','lost') and "billing"."checkout"."held" between 0 and "billing"."checkout"."net" and ("billing"."checkout"."dispute_hold" is null)=("billing"."checkout"."held"=0))
);
--> statement-breakpoint
ALTER TABLE "billing"."checkout" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing"."checkout" ADD CONSTRAINT "checkout_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "checkout_pending" ON "billing"."checkout_event" USING btree ("checkout_id","status","received_at");--> statement-breakpoint
CREATE INDEX "checkout_list" ON "billing"."checkout" USING btree ("organization_id","created_at","id");