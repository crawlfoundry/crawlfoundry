CREATE TABLE "data"."company_proposal" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"package_id" uuid,
	"base_stamp" text,
	"body" jsonb NOT NULL,
	"state" text NOT NULL,
	"created_at" bigint NOT NULL,
	"decided_by" text,
	"decided_at" bigint,
	"profile_version" integer,
	"note" text,
	CONSTRAINT "company_proposal_bound" CHECK ("data"."company_proposal"."state" in ('open','accepted','rejected','superseded') and jsonb_typeof("data"."company_proposal"."body")='object' and octet_length("data"."company_proposal"."body"::text)<=32768 and ("data"."company_proposal"."state"='open')=("data"."company_proposal"."decided_at" is null) and ("data"."company_proposal"."state" in ('accepted','rejected'))=("data"."company_proposal"."decided_by" is not null) and ("data"."company_proposal"."state"='accepted')=("data"."company_proposal"."profile_version" is not null) and length("data"."company_proposal"."note")<=1000)
);
--> statement-breakpoint
ALTER TABLE "data"."company_proposal" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs"."agent_run" ADD COLUMN "company_version" integer;--> statement-breakpoint
ALTER TABLE "jobs"."agent_run" ADD COLUMN "company_stamp" text;--> statement-breakpoint
ALTER TABLE "data"."company_proposal" ADD CONSTRAINT "company_proposal_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."company_proposal" ADD CONSTRAINT "company_proposal_run_id_agent_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "jobs"."agent_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."company_proposal" ADD CONSTRAINT "company_proposal_package" FOREIGN KEY ("workspace_id","package_id") REFERENCES "data"."work_package"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "one_open_company_proposal" ON "data"."company_proposal" USING btree ("workspace_id") WHERE "data"."company_proposal"."state"='open';--> statement-breakpoint
CREATE INDEX "company_proposal_recent" ON "data"."company_proposal" USING btree ("workspace_id","decided_at" DESC NULLS LAST);