CREATE TABLE "app"."agent_environment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid,
	"kind" text NOT NULL,
	"server_id" uuid,
	"revision" integer DEFAULT 1 NOT NULL,
	"changed_by" text NOT NULL,
	"changed_at" bigint NOT NULL,
	CONSTRAINT "agent_environment_bound" CHECK ("app"."agent_environment"."kind" in ('crawlfoundry','own_computer','own_server') and "app"."agent_environment"."workspace_id" is null and "app"."agent_environment"."revision">0)
);
--> statement-breakpoint
ALTER TABLE "app"."agent_environment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."agent_hold" (
	"run_id" uuid NOT NULL,
	"budget" uuid NOT NULL,
	"window" text NOT NULL,
	"amount" integer NOT NULL,
	"settled" boolean DEFAULT false NOT NULL,
	CONSTRAINT "agent_hold_run_id_budget_pk" PRIMARY KEY("run_id","budget"),
	CONSTRAINT "agent_hold_amount" CHECK ("billing"."agent_hold"."amount">=0)
);
--> statement-breakpoint
ALTER TABLE "billing"."agent_hold" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "jobs"."agent_run_event" (
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"at" bigint NOT NULL,
	"kind" text NOT NULL,
	"detail" jsonb NOT NULL,
	CONSTRAINT "agent_run_event_run_id_seq_pk" PRIMARY KEY("run_id","seq"),
	CONSTRAINT "agent_run_event_bound" CHECK ("jobs"."agent_run_event"."seq" between 1 and 500 and "jobs"."agent_run_event"."kind" in ('model','tool','note','policy') and jsonb_typeof("jobs"."agent_run_event"."detail")='object' and octet_length("jobs"."agent_run_event"."detail"::text)<=4096)
);
--> statement-breakpoint
ALTER TABLE "jobs"."agent_run_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "jobs"."agent_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"package_id" uuid,
	"wake_id" uuid,
	"environment" text NOT NULL,
	"runner" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"chosen_by" text NOT NULL,
	"connection_id" uuid,
	"state" text NOT NULL,
	"actor" text NOT NULL,
	"grant_id" uuid,
	"grant_client" text,
	"grant_kind" text,
	"request" uuid NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"lease_until" bigint,
	"playbook_version" text NOT NULL,
	"knowledge_version" text NOT NULL,
	"brief_version" integer,
	"input_digest" text NOT NULL,
	"maximum_cents" integer NOT NULL,
	"charged_cents" integer,
	"price_version" integer,
	"tokens_in" integer,
	"tokens_out" integer,
	"failure" text,
	"created_at" bigint NOT NULL,
	"started_at" bigint,
	"finished_at" bigint,
	"settled_at" bigint,
	CONSTRAINT "agent_run_request" UNIQUE("workspace_id","request"),
	CONSTRAINT "agent_run_kind" CHECK ("jobs"."agent_run"."environment" in ('crawlfoundry','own_computer','own_server') and "jobs"."agent_run"."runner" in ('platform','external_mcp') and "jobs"."agent_run"."provider" in ('crawlfoundry','anthropic','openai','google') and length("jobs"."agent_run"."model") between 1 and 100 and "jobs"."agent_run"."chosen_by" in ('strategist','user','fixed','fallback') and "jobs"."agent_run"."input_digest" ~ '^[0-9a-f]{64}$' and length("jobs"."agent_run"."playbook_version") between 1 and 80 and length("jobs"."agent_run"."knowledge_version") between 1 and 80 and length("jobs"."agent_run"."failure")<=80),
	CONSTRAINT "agent_run_state" CHECK ("jobs"."agent_run"."state" in ('queued','running','completed','failed','timed_out','budget_exhausted','cancelled','revoked','claimed','released','expired') and "jobs"."agent_run"."generation">=0 and ("jobs"."agent_run"."state"<>'running' or "jobs"."agent_run"."lease_until" is not null) and ("jobs"."agent_run"."settled_at" is null)=("jobs"."agent_run"."charged_cents" is null) and ("jobs"."agent_run"."settled_at" is null or "jobs"."agent_run"."state" not in ('queued','running','claimed'))),
	CONSTRAINT "agent_run_money" CHECK ("jobs"."agent_run"."maximum_cents" between 0 and 1000000 and ("jobs"."agent_run"."charged_cents" is null or "jobs"."agent_run"."charged_cents" between 0 and "jobs"."agent_run"."maximum_cents") and ("jobs"."agent_run"."price_version" is null or "jobs"."agent_run"."price_version">0) and ("jobs"."agent_run"."maximum_cents"=0 or "jobs"."agent_run"."price_version" is not null) and "jobs"."agent_run"."tokens_in">=0 and "jobs"."agent_run"."tokens_out">=0),
	CONSTRAINT "agent_run_grant" CHECK (("jobs"."agent_run"."grant_id" is null and "jobs"."agent_run"."grant_client" is null and "jobs"."agent_run"."grant_kind" is null) or ("jobs"."agent_run"."grant_id" is not null and "jobs"."agent_run"."grant_kind" in ('mcp','api') and "jobs"."agent_run"."grant_client" ~ '^[A-Za-z0-9._-]{1,80}$'))
);
--> statement-breakpoint
ALTER TABLE "jobs"."agent_run" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."agent_site_cap" (
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"monthly_cents" integer NOT NULL,
	"changed_by" text NOT NULL,
	"changed_at" bigint NOT NULL,
	CONSTRAINT "agent_site_cap_bound" CHECK ("app"."agent_site_cap"."monthly_cents" between 0 and 10000000)
);
--> statement-breakpoint
ALTER TABLE "app"."agent_site_cap" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."agent" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid,
	"type" text NOT NULL,
	"role" text NOT NULL,
	"name" text,
	"instructions" text DEFAULT '' NOT NULL,
	"work_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"pace" text NOT NULL,
	"state" text NOT NULL,
	"paused_by" text,
	"budget_cents" integer NOT NULL,
	"model_policy" text DEFAULT 'auto' NOT NULL,
	"fixed_provider" text,
	"fixed_model" text,
	"fixed_connection" uuid,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" bigint NOT NULL,
	"removed_at" bigint,
	CONSTRAINT "agent_kind" CHECK ("app"."agent"."type" ~ '^[a-z][a-z_]{1,40}$' and "app"."agent"."role" in ('strategist','watcher','maker','reviewer') and ("app"."agent"."type"='strategist')=("app"."agent"."role"='strategist') and ("app"."agent"."type"='custom')=("app"."agent"."name" is not null) and ("app"."agent"."name" is null or length("app"."agent"."name") between 20 and 60) and ("app"."agent"."type"='custom' or cardinality("app"."agent"."work_types")=0) and cardinality("app"."agent"."work_types")<=20 and length("app"."agent"."instructions")<=4000),
	CONSTRAINT "agent_state" CHECK ("app"."agent"."pace" in ('twice_daily','daily','every_2_days','weekly') and "app"."agent"."state" in ('active','paused','removed') and ("app"."agent"."state"='paused')=("app"."agent"."paused_by" is not null) and "app"."agent"."paused_by" in ('user','budget') and ("app"."agent"."state"='removed')=("app"."agent"."removed_at" is not null) and "app"."agent"."budget_cents" between 0 and 1000000 and "app"."agent"."revision">0),
	CONSTRAINT "agent_model" CHECK ("app"."agent"."model_policy" in ('auto','fixed') and ("app"."agent"."model_policy"='fixed')=("app"."agent"."fixed_provider" is not null and "app"."agent"."fixed_model" is not null) and ("app"."agent"."fixed_connection" is null or "app"."agent"."model_policy"='fixed') and "app"."agent"."fixed_provider" in ('crawlfoundry','anthropic','openai','google') and length("app"."agent"."fixed_model") between 1 and 100 and ("app"."agent"."role"<>'strategist' or "app"."agent"."model_policy"='fixed'))
);
--> statement-breakpoint
ALTER TABLE "app"."agent" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."change_proposal" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"package_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"source" text NOT NULL,
	"instruction" jsonb NOT NULL,
	"summary" text NOT NULL,
	"state" text NOT NULL,
	"approved_by" text,
	"approved_at" bigint,
	"actor" text NOT NULL,
	"grant_id" uuid,
	"grant_client" text,
	"grant_kind" text,
	"brief_version" integer NOT NULL,
	"created_at" bigint NOT NULL,
	"superseded_by" uuid,
	CONSTRAINT "change_proposal_bound" CHECK ("data"."change_proposal"."source" in ('instruction') and "data"."change_proposal"."state" in ('ready','approved','superseded','withdrawn') and jsonb_typeof("data"."change_proposal"."instruction")='object' and octet_length("data"."change_proposal"."instruction"::text)<=32768 and length("data"."change_proposal"."summary")<=4000 and ("data"."change_proposal"."approved_by" is null)=("data"."change_proposal"."approved_at" is null) and ("data"."change_proposal"."state"<>'approved' or "data"."change_proposal"."approved_at" is not null) and ("data"."change_proposal"."state"='superseded')=("data"."change_proposal"."superseded_by" is not null) and "data"."change_proposal"."brief_version">0 and "data"."change_proposal"."actor" ~ '^(agent:[0-9a-f-]{36}|source:[a-z_]{1,40}|user:[^[:space:]]{1,200}|system)$'),
	CONSTRAINT "change_proposal_grant" CHECK (("data"."change_proposal"."grant_id" is null and "data"."change_proposal"."grant_client" is null and "data"."change_proposal"."grant_kind" is null) or ("data"."change_proposal"."grant_id" is not null and "data"."change_proposal"."grant_kind" in ('mcp','api') and "data"."change_proposal"."grant_client" ~ '^[A-Za-z0-9._-]{1,80}$'))
);
--> statement-breakpoint
ALTER TABLE "data"."change_proposal" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."impact_measurement" (
	"workspace_id" uuid NOT NULL,
	"package_id" uuid NOT NULL,
	"live_at" bigint NOT NULL,
	"pages" text[] NOT NULL,
	"before" jsonb NOT NULL,
	"after" jsonb,
	"due_at" bigint NOT NULL,
	"state" text NOT NULL,
	"terms" jsonb,
	"measured_at" bigint,
	CONSTRAINT "impact_measurement_workspace_id_package_id_pk" PRIMARY KEY("workspace_id","package_id"),
	CONSTRAINT "impact_measurement_bound" CHECK ("data"."impact_measurement"."state" in ('measuring','done','not_measurable') and cardinality("data"."impact_measurement"."pages") between 1 and 50 and "data"."impact_measurement"."due_at"="data"."impact_measurement"."live_at"+2419200000 and jsonb_typeof("data"."impact_measurement"."before")='object' and ("data"."impact_measurement"."state"='done')=("data"."impact_measurement"."after" is not null) and ("data"."impact_measurement"."state"='measuring')=("data"."impact_measurement"."measured_at" is null) and ("data"."impact_measurement"."terms" is null or (jsonb_typeof("data"."impact_measurement"."terms")='array' and jsonb_array_length("data"."impact_measurement"."terms")<=100)))
);
--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."task_step" (
	"workspace_id" uuid NOT NULL,
	"package_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"at" bigint NOT NULL,
	"actor" text NOT NULL,
	"provider" text,
	"model" text,
	"run_id" uuid,
	"kind" text NOT NULL,
	"summary" text NOT NULL,
	"result" text,
	"to_actor" text,
	"brief_version" integer NOT NULL,
	"cost_cents" integer,
	CONSTRAINT "task_step_workspace_id_package_id_seq_pk" PRIMARY KEY("workspace_id","package_id","seq"),
	CONSTRAINT "task_step_bound" CHECK ("data"."task_step"."seq" between 1 and 200 and "data"."task_step"."kind" in ('created','decided','worked','handedBack','checked','waitingForUser','planned','instructed','woken','removed','fallback') and length("data"."task_step"."summary") between 1 and 500 and length("data"."task_step"."result")<=300 and "data"."task_step"."brief_version">=0 and "data"."task_step"."cost_cents">=0 and "data"."task_step"."actor" ~ '^(agent:[0-9a-f-]{36}|source:[a-z_]{1,40}|user:[^[:space:]]{1,200}|system)$' and ("data"."task_step"."to_actor" is null or "data"."task_step"."to_actor" ~ '^(agent:[0-9a-f-]{36}|source:[a-z_]{1,40}|user:[^[:space:]]{1,200}|system)$') and "data"."task_step"."provider" in ('crawlfoundry','anthropic','openai','google') and length("data"."task_step"."model") between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "data"."task_step" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "jobs"."task_wake" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"package_id" uuid,
	"target_agent" uuid NOT NULL,
	"by_actor" text NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"maximum_cents" integer,
	"requested_at" bigint NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"run_id" uuid,
	"taken_at" bigint,
	"finished_at" bigint,
	CONSTRAINT "task_wake_bound" CHECK ("jobs"."task_wake"."reason" in ('user_start_now','agent','schedule','handback') and "jobs"."task_wake"."state" in ('open','taken','done','cancelled') and length("jobs"."task_wake"."note")<=200 and "jobs"."task_wake"."maximum_cents" between 0 and 1000000 and ("jobs"."task_wake"."state"='open' or "jobs"."task_wake"."taken_at" is not null or "jobs"."task_wake"."state"='cancelled') and ("jobs"."task_wake"."state" in ('done','cancelled'))=("jobs"."task_wake"."finished_at" is not null) and "jobs"."task_wake"."by_actor" ~ '^(agent:[0-9a-f-]{36}|source:[a-z_]{1,40}|user:[^[:space:]]{1,200}|system)$')
);
--> statement-breakpoint
ALTER TABLE "jobs"."task_wake" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."work_brief" (
	"workspace_id" uuid NOT NULL,
	"package_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"body" jsonb NOT NULL,
	"reason" text NOT NULL,
	"actor" text NOT NULL,
	"agent_id" uuid,
	"requester" text NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "work_brief_workspace_id_package_id_version_pk" PRIMARY KEY("workspace_id","package_id","version"),
	CONSTRAINT "work_brief_bound" CHECK ("data"."work_brief"."version">0 and "data"."work_brief"."reason" in ('created','assigned','instruction','handed_back','replanned','woken','dismissed') and jsonb_typeof("data"."work_brief"."body")='object' and octet_length("data"."work_brief"."body"::text)<=65536 and "data"."work_brief"."actor" ~ '^(agent:[0-9a-f-]{36}|source:[a-z_]{1,40}|user:[^[:space:]]{1,200}|system)$' and "data"."work_brief"."requester" ~ '^(agent:[0-9a-f-]{36}|source:[a-z_]{1,40}|user:[^[:space:]]{1,200}|system)$')
);
--> statement-breakpoint
ALTER TABLE "data"."work_brief" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."work_dismissal" (
	"workspace_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"package_id" uuid NOT NULL,
	"code" text NOT NULL,
	"note" text,
	"actor" text NOT NULL,
	"at" bigint NOT NULL,
	"until" bigint,
	"source" text NOT NULL,
	"source_notified_at" bigint,
	"revoked_at" bigint,
	CONSTRAINT "work_dismissal_workspace_id_fingerprint_pk" PRIMARY KEY("workspace_id","fingerprint"),
	CONSTRAINT "work_dismissal_bound" CHECK ("data"."work_dismissal"."code" in ('not_relevant','already_done','wrong_finding','not_now') and ("data"."work_dismissal"."code"='not_now')=("data"."work_dismissal"."until" is not null) and ("data"."work_dismissal"."until" is null or "data"."work_dismissal"."until"="data"."work_dismissal"."at"+2592000000) and length("data"."work_dismissal"."note")<=500 and "data"."work_dismissal"."actor" ~ '^(agent:[0-9a-f-]{36}|source:[a-z_]{1,40}|user:[^[:space:]]{1,200}|system)$' and "data"."work_dismissal"."source" ~ '^(agent:[0-9a-f-]{36}|source:[a-z_]{1,40}|user:[^[:space:]]{1,200}|system)$' and ("data"."work_dismissal"."source_notified_at" is null or "data"."work_dismissal"."code"='wrong_finding'))
);
--> statement-breakpoint
ALTER TABLE "data"."work_dismissal" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."work_proposer" (
	"grant_id" uuid PRIMARY KEY NOT NULL,
	"approved_by" text NOT NULL,
	"approved_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."work_proposer" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."agent_environment" ADD CONSTRAINT "agent_environment_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."agent_environment" ADD CONSTRAINT "agent_environment_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."agent_hold" ADD CONSTRAINT "agent_hold_run_id_agent_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "jobs"."agent_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."agent_hold" ADD CONSTRAINT "agent_hold_counter" FOREIGN KEY ("budget","window") REFERENCES "billing"."counter"("budget","window") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."agent_run_event" ADD CONSTRAINT "agent_run_event_run_id_agent_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "jobs"."agent_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."agent_run" ADD CONSTRAINT "agent_run_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."agent_run" ADD CONSTRAINT "agent_run_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."agent_run" ADD CONSTRAINT "agent_run_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "app"."agent"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."agent_site_cap" ADD CONSTRAINT "agent_site_cap_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."agent_site_cap" ADD CONSTRAINT "agent_site_cap_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."agent" ADD CONSTRAINT "agent_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."agent" ADD CONSTRAINT "agent_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."change_proposal" ADD CONSTRAINT "change_proposal_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."change_proposal" ADD CONSTRAINT "change_proposal_run_id_agent_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "jobs"."agent_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."change_proposal" ADD CONSTRAINT "change_proposal_package" FOREIGN KEY ("workspace_id","package_id") REFERENCES "data"."work_package"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD CONSTRAINT "impact_measurement_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."impact_measurement" ADD CONSTRAINT "impact_measurement_package" FOREIGN KEY ("workspace_id","package_id") REFERENCES "data"."work_package"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."task_step" ADD CONSTRAINT "task_step_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."task_step" ADD CONSTRAINT "task_step_package" FOREIGN KEY ("workspace_id","package_id") REFERENCES "data"."work_package"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."task_wake" ADD CONSTRAINT "task_wake_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."task_wake" ADD CONSTRAINT "task_wake_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."task_wake" ADD CONSTRAINT "task_wake_target_agent_agent_id_fk" FOREIGN KEY ("target_agent") REFERENCES "app"."agent"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."task_wake" ADD CONSTRAINT "task_wake_run_id_agent_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "jobs"."agent_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."task_wake" ADD CONSTRAINT "task_wake_package" FOREIGN KEY ("workspace_id","package_id") REFERENCES "data"."work_package"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."work_brief" ADD CONSTRAINT "work_brief_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."work_brief" ADD CONSTRAINT "work_brief_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "app"."agent"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."work_brief" ADD CONSTRAINT "work_brief_package" FOREIGN KEY ("workspace_id","package_id") REFERENCES "data"."work_package"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."work_dismissal" ADD CONSTRAINT "work_dismissal_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."work_proposer" ADD CONSTRAINT "work_proposer_grant_id_access_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "app"."access_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_environment_org" ON "app"."agent_environment" USING btree ("organization_id") WHERE "app"."agent_environment"."workspace_id" is null;--> statement-breakpoint
CREATE INDEX "agent_run_event_age" ON "jobs"."agent_run_event" USING btree ("at");--> statement-breakpoint
CREATE INDEX "agent_run_recent" ON "jobs"."agent_run" USING btree ("workspace_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_run_by_agent" ON "jobs"."agent_run" USING btree ("agent_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_run_by_package" ON "jobs"."agent_run" USING btree ("workspace_id","package_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_run_open" ON "jobs"."agent_run" USING btree ("state","lease_until") WHERE "jobs"."agent_run"."state" in ('queued','running');--> statement-breakpoint
CREATE UNIQUE INDEX "one_strategist" ON "app"."agent" USING btree ("organization_id",coalesce("workspace_id",'00000000-0000-0000-0000-000000000000'::uuid)) WHERE "app"."agent"."role"='strategist' and "app"."agent"."state"<>'removed';--> statement-breakpoint
CREATE INDEX "agent_by_organization" ON "app"."agent" USING btree ("organization_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "one_live_proposal" ON "data"."change_proposal" USING btree ("workspace_id","package_id") WHERE "data"."change_proposal"."state" in ('ready','approved');--> statement-breakpoint
CREATE INDEX "impact_measurement_due" ON "data"."impact_measurement" USING btree ("due_at") WHERE "data"."impact_measurement"."state"='measuring';--> statement-breakpoint
CREATE UNIQUE INDEX "one_open_task_wake" ON "jobs"."task_wake" USING btree ("workspace_id","package_id","target_agent") WHERE "jobs"."task_wake"."state"='open' and "jobs"."task_wake"."package_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "one_open_agent_wake" ON "jobs"."task_wake" USING btree ("target_agent") WHERE "jobs"."task_wake"."state"='open' and "jobs"."task_wake"."package_id" is null;--> statement-breakpoint
CREATE INDEX "task_wake_open" ON "jobs"."task_wake" USING btree ("state","requested_at");--> statement-breakpoint
CREATE INDEX "work_dismissal_due" ON "data"."work_dismissal" USING btree ("until") WHERE "data"."work_dismissal"."code"='not_now' and "data"."work_dismissal"."revoked_at" is null;