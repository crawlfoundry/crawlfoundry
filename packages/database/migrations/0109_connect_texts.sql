ALTER TABLE "billing"."connect_order" ADD COLUMN "text_intent" jsonb;--> statement-breakpoint
ALTER TABLE "billing"."connect_order" ADD COLUMN "usd" numeric;--> statement-breakpoint
ALTER TABLE "billing"."connect_order" ADD COLUMN "price_version" integer;--> statement-breakpoint
ALTER TABLE "billing"."connect_order" DROP CONSTRAINT "connect_order_source_check";--> statement-breakpoint
ALTER TABLE "billing"."connect_order" ADD CONSTRAINT "connect_order_source_check" CHECK ("connect_order"."source" in ('keyword','market','discovery','visibility','area','agent','text'));--> statement-breakpoint
ALTER TABLE "billing"."connect_order" ADD CONSTRAINT "connect_order_tariff" CHECK (("connect_order"."usd" is null)=("connect_order"."price_version" is null) and "connect_order"."usd">0 and "connect_order"."price_version">0);
