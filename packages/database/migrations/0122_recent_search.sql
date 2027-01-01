CREATE TABLE "app"."recent_search" (
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"target" uuid NOT NULL,
	"opened_at" bigint NOT NULL,
	CONSTRAINT "recent_search_workspace_id_user_id_kind_target_pk" PRIMARY KEY ("workspace_id","user_id","kind","target"),
	CONSTRAINT "recent_search_kind" CHECK ("app"."recent_search"."kind" in ('keyword','page','task','report'))
);
--> statement-breakpoint
ALTER TABLE "app"."recent_search" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "app"."recent_search" ADD CONSTRAINT "recent_search_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."recent_search" ADD CONSTRAINT "recent_search_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."recent_search" ADD CONSTRAINT "recent_search_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "recent_search_expiry" ON "app"."recent_search" USING btree ("opened_at");
