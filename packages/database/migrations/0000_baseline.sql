CREATE SCHEMA "app";
--> statement-breakpoint
CREATE SCHEMA "auth";
--> statement-breakpoint
CREATE SCHEMA "billing";
--> statement-breakpoint
CREATE SCHEMA "data";
--> statement-breakpoint
CREATE SCHEMA "jobs";
--> statement-breakpoint
CREATE TABLE "auth"."account" (
	"id" text PRIMARY KEY NOT NULL,
	"accountId" text NOT NULL,
	"providerId" text NOT NULL,
	"userId" text NOT NULL,
	"accessToken" text,
	"refreshToken" text,
	"idToken" text,
	"accessTokenExpiresAt" timestamp with time zone,
	"refreshTokenExpiresAt" timestamp with time zone,
	"scope" text,
	"password" text,
	"createdAt" timestamp with time zone NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL,
	CONSTRAINT "account_providerId_accountId_unique" UNIQUE("providerId","accountId")
);
--> statement-breakpoint
CREATE TABLE "app"."assignment" (
	"user_id" text NOT NULL,
	"organization_id" uuid NOT NULL,
	"target" uuid NOT NULL,
	CONSTRAINT "assignment_user_id_organization_id_target_pk" PRIMARY KEY("user_id","organization_id","target")
);
--> statement-breakpoint
CREATE TABLE "billing"."counter" (
	"budget" uuid NOT NULL,
	"window" text NOT NULL,
	"reserved" integer DEFAULT 0 NOT NULL,
	"consumed" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "counter_budget_window_pk" PRIMARY KEY("budget","window"),
	CONSTRAINT "usage_nonnegative" CHECK ("billing"."counter"."reserved">=0 and "billing"."counter"."consumed">=0)
);
--> statement-breakpoint
ALTER TABLE "billing"."counter" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."customer" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	CONSTRAINT "customer_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "app"."access_grant" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"client" text NOT NULL,
	"resource" text NOT NULL,
	"scope" text NOT NULL,
	"token_hash" text NOT NULL,
	"epoch" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked" boolean DEFAULT false NOT NULL,
	"maximum_cents" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "access_grant_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "credential_kind" CHECK ("app"."access_grant"."kind" in ('mcp','api')),
	CONSTRAINT "read_only" CHECK ("app"."access_grant"."scope"='audit:read' and "app"."access_grant"."maximum_cents"=0)
);
--> statement-breakpoint
CREATE TABLE "billing"."hold" (
	"workspace_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"budget" uuid NOT NULL,
	"window" text NOT NULL,
	"amount" integer NOT NULL,
	"settled" boolean DEFAULT false NOT NULL,
	CONSTRAINT "hold_operation_id_budget_pk" PRIMARY KEY("operation_id","budget")
);
--> statement-breakpoint
ALTER TABLE "billing"."hold" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."installation" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"epoch" uuid NOT NULL,
	"policy" text NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "single_installation" CHECK ("app"."installation"."id")
);
--> statement-breakpoint
CREATE TABLE "jobs"."intent" (
	"workspace_id" uuid NOT NULL,
	"operation_id" uuid PRIMARY KEY NOT NULL,
	"effect_id" uuid NOT NULL,
	"created_at" bigint NOT NULL,
	"next_check_at" bigint NOT NULL,
	"checks" integer DEFAULT 0 NOT NULL,
	"alerted" boolean DEFAULT false NOT NULL,
	"receipt" text,
	"resolved_at" bigint,
	"cost" integer,
	"attempts" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "intent_effect_id_unique" UNIQUE("effect_id")
);
--> statement-breakpoint
ALTER TABLE "jobs"."intent" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."journal" (
	"workspace_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"entry" text NOT NULL,
	"amount" integer NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "journal_operation_id_entry_pk" PRIMARY KEY("operation_id","entry"),
	CONSTRAINT "journal_amount" CHECK ("billing"."journal"."amount">=0),
	CONSTRAINT "journal_entry" CHECK ("billing"."journal"."entry" in ('reserve','capture','release'))
);
--> statement-breakpoint
ALTER TABLE "billing"."journal" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."budget" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"subject" text NOT NULL,
	"unit" text NOT NULL,
	"period" text NOT NULL,
	"maximum" integer NOT NULL,
	CONSTRAINT "budget_kind_subject_unit_period_unique" UNIQUE("kind","subject","unit","period"),
	CONSTRAINT "budget_unit" CHECK ("billing"."budget"."unit" in ('cents','jobs','pages')),
	CONSTRAINT "budget_period" CHECK ("billing"."budget"."period" in ('daily','lifetime','parallel')),
	CONSTRAINT "budget_nonnegative" CHECK ("billing"."budget"."maximum">=0),
	CONSTRAINT "budget_kind" CHECK ("billing"."budget"."kind" in ('installation','person','organization','customer','workspace','host'))
);
--> statement-breakpoint
CREATE TABLE "app"."membership" (
	"user_id" text NOT NULL,
	"organization_id" uuid NOT NULL,
	"role" text NOT NULL,
	"scope" text NOT NULL,
	"level" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "membership_user_id_organization_id_pk" PRIMARY KEY("user_id","organization_id"),
	CONSTRAINT "role_kind" CHECK ("app"."membership"."role" in ('owner','admin','member')),
	CONSTRAINT "scope_kind" CHECK ("app"."membership"."scope" in ('all','customer','site','none')),
	CONSTRAINT "access_level" CHECK ("app"."membership"."level" in ('manage','edit','read','customer'))
);
--> statement-breakpoint
CREATE TABLE "jobs"."operation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"actor" text NOT NULL,
	"input" jsonb NOT NULL,
	"created_at" bigint NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"result_id" uuid NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"lease_until" bigint,
	"started_at" bigint,
	"price" integer DEFAULT 0 NOT NULL,
	"price_version" integer NOT NULL,
	"access_revision" text NOT NULL,
	CONSTRAINT "operation_result_id_unique" UNIQUE("result_id"),
	CONSTRAINT "operation_workspace_id_id_result_id_unique" UNIQUE("workspace_id","id","result_id"),
	CONSTRAINT "op_state" CHECK ("jobs"."operation"."status" in ('queued','running','acceptance_unknown','completed','blocked','unresolved','failed')),
	CONSTRAINT "price_nonnegative" CHECK ("jobs"."operation"."price">=0)
);
--> statement-breakpoint
ALTER TABLE "jobs"."operation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."organization" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jobs"."request" (
	"organization_id" uuid NOT NULL,
	"actor" text NOT NULL,
	"command" text NOT NULL,
	"key" uuid NOT NULL,
	"hash" text NOT NULL,
	"operation_id" uuid,
	"rejected" boolean DEFAULT false NOT NULL,
	CONSTRAINT "request_organization_id_actor_command_key_pk" PRIMARY KEY("organization_id","actor","command","key")
);
--> statement-breakpoint
ALTER TABLE "jobs"."request" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."audit" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"checked_at" bigint NOT NULL,
	"domain" text NOT NULL,
	"revision" integer NOT NULL,
	"page_limit" integer NOT NULL,
	"pages_checked" integer NOT NULL,
	"finding_count" integer NOT NULL,
	"coverage" text NOT NULL,
	"source" text NOT NULL,
	"next_action" text NOT NULL,
	CONSTRAINT "audit_operation_id_unique" UNIQUE("operation_id"),
	CONSTRAINT "audit_workspace_id_revision_unique" UNIQUE("workspace_id","revision")
);
--> statement-breakpoint
ALTER TABLE "data"."audit" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "auth"."session" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"userId" text NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL,
	"ipAddress" text,
	"userAgent" text,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "auth"."user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"emailVerified" boolean DEFAULT false NOT NULL,
	"image" text,
	"createdAt" timestamp with time zone NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "auth"."verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing"."wallet" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"balance" integer DEFAULT 0 NOT NULL,
	"reserved" integer DEFAULT 0 NOT NULL,
	"price" integer DEFAULT 0 NOT NULL,
	"price_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "wallet_available" CHECK ("billing"."wallet"."balance" >= "billing"."wallet"."reserved" and "billing"."wallet"."reserved">=0 and "billing"."wallet"."price">=0)
);
--> statement-breakpoint
ALTER TABLE "billing"."wallet" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."workspace" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"access_revision" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "workspace_organization_id_domain_unique" UNIQUE("organization_id","domain")
);
--> statement-breakpoint
ALTER TABLE "app"."workspace" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "auth"."account" ADD CONSTRAINT "account_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."assignment" ADD CONSTRAINT "assignment_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."assignment" ADD CONSTRAINT "assignment_user_id_organization_id_membership_user_id_organization_id_fk" FOREIGN KEY ("user_id","organization_id") REFERENCES "app"."membership"("user_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."counter" ADD CONSTRAINT "counter_budget_budget_id_fk" FOREIGN KEY ("budget") REFERENCES "billing"."budget"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."customer" ADD CONSTRAINT "customer_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."access_grant" ADD CONSTRAINT "access_grant_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."access_grant" ADD CONSTRAINT "access_grant_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."access_grant" ADD CONSTRAINT "access_grant_user_id_organization_id_membership_user_id_organization_id_fk" FOREIGN KEY ("user_id","organization_id") REFERENCES "app"."membership"("user_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."hold" ADD CONSTRAINT "hold_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."hold" ADD CONSTRAINT "hold_operation_id_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "jobs"."operation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."hold" ADD CONSTRAINT "hold_budget_window_counter_budget_window_fk" FOREIGN KEY ("budget","window") REFERENCES "billing"."counter"("budget","window") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."intent" ADD CONSTRAINT "intent_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."intent" ADD CONSTRAINT "intent_operation_id_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "jobs"."operation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."journal" ADD CONSTRAINT "journal_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."journal" ADD CONSTRAINT "journal_operation_id_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "jobs"."operation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."membership" ADD CONSTRAINT "membership_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."membership" ADD CONSTRAINT "membership_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD CONSTRAINT "operation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD CONSTRAINT "operation_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"."request" ADD CONSTRAINT "request_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."audit" ADD CONSTRAINT "audit_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."audit" ADD CONSTRAINT "audit_operation_id_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "jobs"."operation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."audit" ADD CONSTRAINT "audit_workspace_id_operation_id_id_operation_workspace_id_id_result_id_fk" FOREIGN KEY ("workspace_id","operation_id","id") REFERENCES "jobs"."operation"("workspace_id","id","result_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth"."session" ADD CONSTRAINT "session_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."wallet" ADD CONSTRAINT "wallet_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."workspace" ADD CONSTRAINT "workspace_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."workspace" ADD CONSTRAINT "workspace_organization_id_customer_id_customer_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "app"."customer"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_by_user" ON "auth"."account" USING btree ("userId");--> statement-breakpoint
CREATE INDEX "due_intents" ON "jobs"."intent" USING btree ("next_check_at") WHERE "jobs"."intent"."resolved_at" is null;--> statement-breakpoint
CREATE INDEX "operations_by_workspace" ON "jobs"."operation" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "sessions_by_user" ON "auth"."session" USING btree ("userId");