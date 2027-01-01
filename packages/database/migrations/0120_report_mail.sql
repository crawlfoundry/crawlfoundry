ALTER TABLE "billing"."connect_send" DROP CONSTRAINT "connect_send_template";
--> statement-breakpoint
ALTER TABLE "billing"."connect_send" ADD CONSTRAINT "connect_send_template" CHECK ("billing"."connect_send"."template" in ('code','reset','address','known','taken','changed','resetAsked','test','invite','handover','received','alert','digest','alertAsk','confirm','report'));
--> statement-breakpoint
ALTER TABLE "billing"."connect_send" ADD COLUMN "stop_scope" text, ADD COLUMN "payer_id" uuid, ADD COLUMN "rejected" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE "billing"."mail_removal" (
  "scope" text PRIMARY KEY NOT NULL,
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "address_mac" text NOT NULL,
  "report_link" uuid,
  "payer_id" uuid,
  "recipient_mac" text,
  "domain" text,
  "origin" text,
  CONSTRAINT "mail_removal_id_unique" UNIQUE("id")
);
--> statement-breakpoint
ALTER TABLE "billing"."mail_removal" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TABLE "billing"."report_consent" (
  "scope" text PRIMARY KEY NOT NULL,
  "grant_id" uuid CONSTRAINT "report_consent_grant_id_connect_grant_id_fk" REFERENCES "billing"."connect_grant"("id") ON DELETE cascade,
  "report_link" uuid,
  "payer_id" uuid,
  "team_mac" text NOT NULL,
  "recipient_mac" text NOT NULL,
  "address_mac" text NOT NULL,
  "question" uuid NOT NULL,
  "asked_at" bigint NOT NULL,
  "accepted" boolean
);
--> statement-breakpoint
ALTER TABLE "billing"."report_consent" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE INDEX "report_team" ON "billing"."report_consent" USING btree ("team_mac","asked_at");
--> statement-breakpoint
CREATE INDEX "report_question" ON "billing"."report_consent" USING btree ("address_mac","asked_at");
