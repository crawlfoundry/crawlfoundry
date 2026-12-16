CREATE TABLE "app"."appearance" (
	"user_id" text PRIMARY KEY NOT NULL,
	"locale" text,
	"theme" text,
	"version" uuid DEFAULT gen_random_uuid() NOT NULL,
	CONSTRAINT "appearance_values" CHECK (("app"."appearance"."locale" is null and "app"."appearance"."theme" is null) or ("app"."appearance"."locale" is not null and "app"."appearance"."theme" is not null and "app"."appearance"."locale" in ('de','en') and "app"."appearance"."theme" in ('light','dark')))
);
--> statement-breakpoint
ALTER TABLE "app"."appearance" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."appearance" ADD CONSTRAINT "appearance_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;