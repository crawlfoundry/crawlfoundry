ALTER TABLE "app"."invitation" ADD COLUMN "requires_code" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "billing"."connect_send" DROP CONSTRAINT "connect_send_template";--> statement-breakpoint
ALTER TABLE "billing"."connect_grant" ADD COLUMN "mail_origin" text;--> statement-breakpoint
ALTER TABLE "billing"."connect_grant" ADD COLUMN "mail_checked_at" bigint;--> statement-breakpoint
ALTER TABLE "billing"."connect_grant" ADD COLUMN "mail_verified_at" bigint;--> statement-breakpoint
ALTER TABLE "billing"."connect_grant" ADD COLUMN "mail_proof" text;--> statement-breakpoint
ALTER TABLE "billing"."connect_grant" ADD COLUMN "mail_probe" text;--> statement-breakpoint
ALTER TABLE "billing"."connect_send" ADD COLUMN "answered_at" bigint;--> statement-breakpoint
ALTER TABLE "billing"."connect_send" ADD CONSTRAINT "connect_send_template" CHECK ("billing"."connect_send"."template" in ('code','reset','address','known','taken','changed','resetAsked','test','invite','handover','received'));
