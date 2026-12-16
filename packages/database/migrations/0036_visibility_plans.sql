CREATE TABLE "data"."visibility_plan" (
	"workspace_id" uuid NOT NULL,
	"prompt" uuid NOT NULL,
	"version" uuid DEFAULT gen_random_uuid() NOT NULL,
	"actor" text NOT NULL,
	"authority" text NOT NULL,
	"profile" text NOT NULL,
	"model" text NOT NULL,
	"interval_days" integer NOT NULL,
	"remaining" integer NOT NULL,
	"next_at" bigint,
	CONSTRAINT "visibility_plan_workspace_id_prompt_pk" PRIMARY KEY("workspace_id","prompt"),
	CONSTRAINT "visibility_plan_bound" CHECK ("data"."visibility_plan"."interval_days" in (1,7) and "data"."visibility_plan"."remaining" between 0 and 30 and ("data"."visibility_plan"."remaining"=0)=("data"."visibility_plan"."next_at" is null) and length("data"."visibility_plan"."model") between 1 and 100 and "data"."visibility_plan"."authority" ~ '^[0-9a-f]{64}$' and "data"."visibility_plan"."profile" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "data"."visibility_plan" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."visibility_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"prompt" uuid NOT NULL,
	"request" uuid,
	"plan" uuid,
	"actor" text NOT NULL,
	"authority" text NOT NULL,
	"profile" text NOT NULL,
	"model" text NOT NULL,
	"started_at" bigint NOT NULL,
	"finished_at" bigint,
	"failure" text,
	CONSTRAINT "visibility_request" UNIQUE("workspace_id","request"),
	CONSTRAINT "visibility_run_bound" CHECK (("data"."visibility_run"."request" is null)<>("data"."visibility_run"."plan" is null) and length("data"."visibility_run"."model") between 1 and 100 and "data"."visibility_run"."authority" ~ '^[0-9a-f]{64}$' and "data"."visibility_run"."profile" ~ '^[0-9a-f]{64}$' and ("data"."visibility_run"."failure" is null or ("data"."visibility_run"."finished_at" is not null and "data"."visibility_run"."failure" in ('unavailable','invalid','interrupted','revoked'))))
);
--> statement-breakpoint
ALTER TABLE "data"."visibility_run" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."visibility_plan" ADD CONSTRAINT "visibility_plan_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."visibility_plan" ADD CONSTRAINT "visibility_plan_actor_user_id_fk" FOREIGN KEY ("actor") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."visibility_plan" ADD CONSTRAINT "visibility_prompt" FOREIGN KEY ("workspace_id","prompt") REFERENCES "data"."document"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."visibility_run" ADD CONSTRAINT "visibility_run_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "visibility_due" ON "data"."visibility_plan" USING btree ("next_at");--> statement-breakpoint
CREATE INDEX "visibility_usage" ON "data"."visibility_run" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "visibility_history" ON "data"."visibility_run" USING btree ("workspace_id","prompt","started_at");