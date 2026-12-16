CREATE TABLE "app"."invitation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"epoch" uuid NOT NULL,
	"issuer" text NOT NULL,
	"issuer_stamp" text NOT NULL,
	"token_hash" text NOT NULL,
	"email" text NOT NULL,
	"permission" jsonb NOT NULL,
	"created_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	CONSTRAINT "invitation_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "one_invite" UNIQUE("organization_id","email"),
	CONSTRAINT "invitation_shape" CHECK ("app"."invitation"."email"=lower("app"."invitation"."email") and length("app"."invitation"."email") between 3 and 254 and "app"."invitation"."token_hash" ~ '^[0-9a-f]{64}$' and "app"."invitation"."expires_at">"app"."invitation"."created_at" and octet_length("app"."invitation"."permission"::text)<=8192)
);
--> statement-breakpoint
ALTER TABLE "app"."invitation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."organization_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"at" bigint NOT NULL,
	"action" text NOT NULL,
	"actor" text NOT NULL,
	"subject" text,
	"target" text,
	"before" text,
	"after" text
);
--> statement-breakpoint
ALTER TABLE "app"."organization_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."customer" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "app"."installation" ADD COLUMN "allow_organizations" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."membership" ADD COLUMN "billing" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."organization" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."invitation" ADD CONSTRAINT "invitation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."invitation" ADD CONSTRAINT "invitation_issuer_user_id_fk" FOREIGN KEY ("issuer") REFERENCES "auth"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."organization_event" ADD CONSTRAINT "organization_event_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invitation_expiry" ON "app"."invitation" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "organization_history" ON "app"."organization_event" USING btree ("organization_id","at" DESC NULLS LAST,"id");--> statement-breakpoint
ALTER TABLE "app"."membership" ADD CONSTRAINT "customer_without_billing" CHECK ("app"."membership"."level"<>'customer' or not "app"."membership"."billing");