CREATE TABLE "billing"."connect_grant" (
	"id" uuid PRIMARY KEY NOT NULL,
	"side" text NOT NULL,
	"organization_id" uuid NOT NULL,
	"approver" text NOT NULL,
	"incarnation" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"installation" uuid NOT NULL,
	"key_hash" text NOT NULL,
	"price_version" integer NOT NULL,
	"daily_limit" integer NOT NULL,
	"issued_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"redeemed_at" bigint,
	"revoked_at" bigint,
	CONSTRAINT "connect_side" CHECK ("billing"."connect_grant"."side" in ('cloud','local')),
	CONSTRAINT "connect_key" CHECK ("billing"."connect_grant"."key_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "connect_limits" CHECK ("billing"."connect_grant"."price_version">0 and "billing"."connect_grant"."daily_limit">0 and "billing"."connect_grant"."issued_at">0 and "billing"."connect_grant"."expires_at">"billing"."connect_grant"."issued_at")
);
--> statement-breakpoint
ALTER TABLE "billing"."connect_grant" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."connect_receipt" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"grant_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"charged" integer NOT NULL,
	"settled_at" bigint NOT NULL,
	CONSTRAINT "connect_receipt_sale_id_unique" UNIQUE("sale_id"),
	CONSTRAINT "connect_proof" CHECK ("billing"."connect_receipt"."fingerprint" ~ '^[0-9a-f]{64}$' and "billing"."connect_receipt"."charged">=0 and "billing"."connect_receipt"."settled_at">0)
);
--> statement-breakpoint
ALTER TABLE "billing"."connect_receipt" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."connect_sale" (
	"id" uuid PRIMARY KEY NOT NULL,
	"grant_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"maximum" integer NOT NULL,
	"exposure" integer NOT NULL,
	"sent_at" bigint NOT NULL,
	"settled_at" bigint,
	"charged" integer,
	"state" text NOT NULL,
	"receipt" jsonb,
	"result" jsonb,
	CONSTRAINT "connect_request" UNIQUE("grant_id","operation_id"),
	CONSTRAINT "connect_fingerprint" CHECK ("billing"."connect_sale"."fingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "connect_amount" CHECK ("billing"."connect_sale"."maximum">0 and "billing"."connect_sale"."exposure">0 and "billing"."connect_sale"."charged" between 0 and "billing"."connect_sale"."maximum"),
	CONSTRAINT "connect_state" CHECK ("billing"."connect_sale"."state" in ('sent','completed','failed','unresolved','denied') and ("billing"."connect_sale"."state"='sent')=("billing"."connect_sale"."settled_at" is null) and ("billing"."connect_sale"."settled_at" is null)=("billing"."connect_sale"."charged" is null) and ("billing"."connect_sale"."settled_at" is null)=("billing"."connect_sale"."receipt" is null) and ("billing"."connect_sale"."state"='completed' or ("billing"."connect_sale"."result" is null and coalesce("billing"."connect_sale"."charged",0)=0)))
);
--> statement-breakpoint
ALTER TABLE "billing"."connect_sale" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing"."connect_grant" ADD CONSTRAINT "connect_grant_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."connect_receipt" ADD CONSTRAINT "connect_receipt_order_id_keyword_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "jobs"."keyword_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."connect_receipt" ADD CONSTRAINT "connect_receipt_grant_id_connect_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "billing"."connect_grant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."connect_sale" ADD CONSTRAINT "connect_sale_grant_id_connect_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "billing"."connect_grant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connect_payer" ON "billing"."connect_grant" USING btree ("organization_id","side","issued_at");--> statement-breakpoint
CREATE INDEX "connect_usage" ON "billing"."connect_sale" USING btree ("grant_id","sent_at");