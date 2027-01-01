ALTER TABLE "app"."installation" ADD COLUMN "mail_origin" text;
--> statement-breakpoint
CREATE TABLE "app"."alert_opt_out" (
  "user_id" text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."alert_opt_out" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "app"."alert_opt_out" ADD CONSTRAINT "alert_opt_out_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "billing"."connect_send" DROP CONSTRAINT "connect_send_template";
--> statement-breakpoint
ALTER TABLE "billing"."connect_send" ADD CONSTRAINT "connect_send_template" CHECK ("billing"."connect_send"."template" in ('code','reset','address','known','taken','changed','resetAsked','test','invite','handover','received','alert','digest'));
