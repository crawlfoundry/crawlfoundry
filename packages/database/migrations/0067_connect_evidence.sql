ALTER TABLE "billing"."connect_receipt" ADD COLUMN "supplier_task" uuid;--> statement-breakpoint
ALTER TABLE "billing"."connect_receipt" ADD COLUMN "cost_usd" text;--> statement-breakpoint
ALTER TABLE "billing"."connect_receipt" ADD COLUMN "delivered" integer;--> statement-breakpoint
ALTER TABLE "billing"."connect_sale" ADD COLUMN "supplier_tag" text;--> statement-breakpoint
ALTER TABLE "billing"."connect_sale" ADD COLUMN "supplier_request" text;--> statement-breakpoint
ALTER TABLE "billing"."connect_sale" ADD COLUMN "next_review_at" bigint;--> statement-breakpoint
ALTER TABLE "billing"."connect_sale" ADD COLUMN "charges" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "connect_task_tag" ON "billing"."connect_sale" USING btree ("supplier_tag") WHERE "billing"."connect_sale"."supplier_tag" is not null;--> statement-breakpoint
ALTER TABLE "billing"."connect_sale" ADD CONSTRAINT "connect_dispatch_evidence" CHECK (("billing"."connect_sale"."supplier_tag" is null and "billing"."connect_sale"."supplier_request" is null) or ("billing"."connect_sale"."supplier_tag" is not null and "billing"."connect_sale"."supplier_request" is not null and "billing"."connect_sale"."supplier_tag" ~ '^[0-9a-f]{64}$' and "billing"."connect_sale"."supplier_request" ~ '^[0-9a-f]{64}$'));