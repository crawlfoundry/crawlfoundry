ALTER TABLE "app"."appearance" DROP CONSTRAINT "appearance_values";
--> statement-breakpoint
ALTER TABLE "app"."appearance" ADD CONSTRAINT "appearance_values" CHECK (
  ("locale" IS NULL AND "theme" IS NULL) OR
  ("locale" IS NOT NULL AND "theme" IS NOT NULL AND "locale" IN ('de','en') AND "theme" IN ('light','dark','system'))
);
--> statement-breakpoint
CREATE TABLE "data"."domain_visit" (
  "workspace_id" uuid NOT NULL,
  "organization_id" uuid NOT NULL,
  "user_id" text NOT NULL,
  "domain" text NOT NULL,
  "last_at" bigint NOT NULL,
  CONSTRAINT "domain_visit_workspace_id_organization_id_user_id_domain_pk" PRIMARY KEY ("workspace_id","organization_id","user_id","domain")
);
--> statement-breakpoint
ALTER TABLE "data"."domain_visit" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "data"."domain_visit" ADD CONSTRAINT "domain_visit_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "data"."domain_visit" ADD CONSTRAINT "domain_visit_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "data"."domain_visit" ADD CONSTRAINT "domain_visit_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "domain_visit_recent" ON "data"."domain_visit" USING btree ("workspace_id","organization_id","user_id","last_at" DESC NULLS LAST);
