CREATE TABLE "app"."repository_connection" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"installation_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"owner" text NOT NULL,
	"repo" text NOT NULL,
	"base_branch" text NOT NULL,
	"root" text NOT NULL,
	"access" text NOT NULL,
	"enabled" boolean NOT NULL,
	"revision" integer NOT NULL,
	CONSTRAINT "repository_connection_bound" CHECK ("app"."repository_connection"."repository_id">0 and "app"."repository_connection"."revision">0 and "app"."repository_connection"."access" in ('read','pull_request','merge')
 and length("app"."repository_connection"."owner") between 1 and 39 and length("app"."repository_connection"."repo") between 1 and 100
 and length("app"."repository_connection"."base_branch") between 1 and 255 and length("app"."repository_connection"."root")<=512)
);
--> statement-breakpoint
ALTER TABLE "app"."repository_connection" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."repository_installation" (
	"installation_id" bigint PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	CONSTRAINT "repository_installation_owner" UNIQUE("installation_id","organization_id"),
	CONSTRAINT "repository_installation_id" CHECK ("app"."repository_installation"."installation_id" > 0)
);
--> statement-breakpoint
ALTER TABLE "app"."repository_installation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."repository_publication" (
	"operation_key" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"proposal_id" uuid NOT NULL,
	"proposal_digest" text NOT NULL,
	"connection_revision" integer NOT NULL,
	"reviewer" text NOT NULL,
	"access_stamp" text NOT NULL,
	"ticket_hash" text NOT NULL,
	"expires_at" bigint NOT NULL,
	"base_sha" text NOT NULL,
	"head_sha" text NOT NULL,
	"diff_digest" text NOT NULL,
	"state" text NOT NULL,
	"pull_number" bigint,
	"merge_commit" text,
	"preview_id" bigint,
	"deployment_id" bigint,
	"checked_at" bigint,
	CONSTRAINT "repository_publication_version" CHECK ("data"."repository_publication"."base_sha" ~ '^[0-9a-f]{40}$' and "data"."repository_publication"."head_sha" ~ '^[0-9a-f]{40}$' and "data"."repository_publication"."head_sha"<>"data"."repository_publication"."base_sha"
 and "data"."repository_publication"."diff_digest" ~ '^[0-9a-f]{64}$' and "data"."repository_publication"."ticket_hash" ~ '^[0-9a-f]{64}$' and "data"."repository_publication"."proposal_digest" ~ '^[0-9a-f]{64}$'
 and "data"."repository_publication"."connection_revision">0 and "data"."repository_publication"."expires_at">0 and ("data"."repository_publication"."pull_number" is null or "data"."repository_publication"."pull_number">0)),
	CONSTRAINT "repository_publication_phase" CHECK ("data"."repository_publication"."state" in ('review','draft_pending','draft','merge_pending','merged','verified','stale')
 and ("data"."repository_publication"."state" not in ('draft','merge_pending','merged','verified') or "data"."repository_publication"."pull_number" is not null)
 and ("data"."repository_publication"."state" not in ('merge_pending','merged','verified') or "data"."repository_publication"."preview_id" is not null)
 and ("data"."repository_publication"."state" not in ('merged','verified') or ("data"."repository_publication"."merge_commit" is not null and "data"."repository_publication"."merge_commit" ~ '^[0-9a-f]{40}$'))
 and ("data"."repository_publication"."state"<>'verified' or ("data"."repository_publication"."deployment_id" is not null and "data"."repository_publication"."checked_at" is not null)))
);
--> statement-breakpoint
ALTER TABLE "data"."repository_publication" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."repository_connection" ADD CONSTRAINT "repository_connection_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."repository_connection" ADD CONSTRAINT "repository_connection_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."repository_connection" ADD CONSTRAINT "repository_installation_binding" FOREIGN KEY ("installation_id","organization_id") REFERENCES "app"."repository_installation"("installation_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."repository_installation" ADD CONSTRAINT "repository_installation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."repository_publication" ADD CONSTRAINT "repository_publication_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."repository_publication" ADD CONSTRAINT "repository_publication_proposal_id_change_proposal_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "data"."change_proposal"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "repository_live_publication" ON "data"."repository_publication" USING btree ("proposal_id") WHERE "data"."repository_publication"."state"<>'stale';