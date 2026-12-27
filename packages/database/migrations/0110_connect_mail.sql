CREATE TABLE "billing"."connect_mail" (
        "grant_id" uuid NOT NULL,
        "event_id" uuid NOT NULL,
        "approver" text NOT NULL,
        "attempts" integer NOT NULL,
        "template" integer NOT NULL,
        "language" text NOT NULL,
        "state" text NOT NULL,
        "provider_id" text,
        "address_hash" text,
        "unsubscribe_hash" text NOT NULL,
        "created_at" bigint NOT NULL,
        "finished_at" bigint,
        "stopped_at" bigint,
        CONSTRAINT "connect_mail_grant_id_event_id_pk" PRIMARY KEY("grant_id","event_id"),
        CONSTRAINT "connect_mail_template" CHECK ("billing"."connect_mail"."template" between 1 and 5),
        CONSTRAINT "connect_mail_language" CHECK ("billing"."connect_mail"."language" in ('de','en')),
        CONSTRAINT "connect_mail_state" CHECK ("billing"."connect_mail"."state" in ('sending','sent','failed','retry','exhausted'))
);--> statement-breakpoint
ALTER TABLE "billing"."connect_mail" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing"."connect_mail" ADD CONSTRAINT "connect_mail_grant_id_connect_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "billing"."connect_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connect_mail_day" ON "billing"."connect_mail" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "connect_mail_unsubscribe" ON "billing"."connect_mail" USING btree ("unsubscribe_hash");
