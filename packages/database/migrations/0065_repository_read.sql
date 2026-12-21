CREATE TABLE "jobs"."repository_read" (
	"wake_id" uuid PRIMARY KEY NOT NULL,
	"grant_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"access_stamp" text NOT NULL,
	"brief_version" integer NOT NULL,
	"repository_id" bigint NOT NULL,
	"revision" integer NOT NULL,
	"commit_sha" text NOT NULL,
	"paths" text[] NOT NULL,
	"granted_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"revoked_at" bigint,
	"generation" integer NOT NULL,
	"run_id" uuid,
	"claimed_at" bigint,
	CONSTRAINT "repository_read_grant_id_unique" UNIQUE("grant_id"),
	CONSTRAINT "repository_read_bound" CHECK ("jobs"."repository_read"."repository_id">0 and "jobs"."repository_read"."revision">0 and "jobs"."repository_read"."generation">0
        and "jobs"."repository_read"."brief_version">0 and "jobs"."repository_read"."commit_sha" ~ '^[0-9a-f]{40}$' and "jobs"."repository_read"."commit_sha"<>repeat('0',40)
        and cardinality("jobs"."repository_read"."paths") between 1 and 16 and array_position("jobs"."repository_read"."paths",null) is null
        and "jobs"."repository_read"."expires_at"="jobs"."repository_read"."granted_at"+300000 and ("jobs"."repository_read"."claimed_at" is null or "jobs"."repository_read"."run_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "jobs"."repository_read" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs"."repository_read" ADD CONSTRAINT "repository_read_wake_id_task_wake_id_fk" FOREIGN KEY ("wake_id") REFERENCES "jobs"."task_wake"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."repository_read" ADD CONSTRAINT "repository_read_run_id_agent_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "jobs"."agent_run"("id") ON DELETE cascade ON UPDATE no action;