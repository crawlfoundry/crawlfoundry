CREATE TABLE "billing"."connect_mail_control" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"epoch" uuid NOT NULL,
	"grant_id" uuid,
	"payer_id" uuid,
	"enabled" boolean NOT NULL,
	"daily" integer,
	"changed_at" bigint NOT NULL,
	"changed_by" text NOT NULL,
	CONSTRAINT "connect_mail_daily" CHECK (num_nonnulls("billing"."connect_mail_control"."grant_id","billing"."connect_mail_control"."payer_id","billing"."connect_mail_control"."daily") = 1 and "billing"."connect_mail_control"."daily" > 0)
);--> statement-breakpoint
ALTER TABLE "billing"."connect_mail_control" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."connect_mail_hook" (
	"fingerprint" text PRIMARY KEY NOT NULL,
	"dispatch" text,
	"issue" text,
	"created_at" bigint NOT NULL
);--> statement-breakpoint
ALTER TABLE "billing"."connect_mail_hook" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."connect_mail_replay" (
	"fingerprint" text PRIMARY KEY NOT NULL,
	"grant_id" uuid NOT NULL,
	"reason" text
);--> statement-breakpoint
ALTER TABLE "billing"."connect_mail_replay" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."connect_send" (
	"grant_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"template" text NOT NULL,
	"address_mac" text NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"created_at" bigint NOT NULL,
	"finished_at" bigint,
	"confirmed_at" bigint,
	"retry_mac" text,
	CONSTRAINT "connect_send_grant_id_event_id_pk" PRIMARY KEY("grant_id","event_id"),
	CONSTRAINT "connect_send_mac" CHECK ("billing"."connect_send"."address_mac" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "connect_send_template" CHECK ("billing"."connect_send"."template" in ('code','reset','address','known','taken','changed','resetAsked','test')),
	CONSTRAINT "connect_send_state" CHECK ("billing"."connect_send"."state" in ('sending','sent','refused') and ("billing"."connect_send"."state" = 'sending') = ("billing"."connect_send"."finished_at" is null) and ("billing"."connect_send"."state" = 'refused') = ("billing"."connect_send"."reason" is not null)),
	CONSTRAINT "connect_send_reason" CHECK ("billing"."connect_send"."reason" in ('blocked','limit','recipient_limit','paused','unavailable'))
);--> statement-breakpoint
ALTER TABLE "billing"."connect_send" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."mail_block" (
	"address_mac" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "mail_block_mac" CHECK ("billing"."mail_block"."address_mac" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "mail_block_reason" CHECK ("billing"."mail_block"."reason" in ('recipient','bounced','complained','suppressed'))
);--> statement-breakpoint
ALTER TABLE "billing"."mail_block" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing"."connect_mail_control" ADD CONSTRAINT "connect_mail_control_grant_id_connect_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "billing"."connect_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."connect_mail_replay" ADD CONSTRAINT "connect_mail_replay_grant_id_connect_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "billing"."connect_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."connect_send" ADD CONSTRAINT "connect_send_grant_id_connect_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "billing"."connect_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connect_mail_decision" ON "billing"."connect_mail_control" USING btree ("epoch","grant_id","id");--> statement-breakpoint
CREATE INDEX "connect_send_day" ON "billing"."connect_send" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "connect_send_recipient" ON "billing"."connect_send" USING btree ("address_mac","created_at");
