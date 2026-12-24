CREATE TABLE "app"."repository_confirmation" (
	"installation_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"person" text NOT NULL,
	"confirmed_at" bigint NOT NULL,
	CONSTRAINT "repository_confirmation_installation_id_repository_id_person_pk" PRIMARY KEY("installation_id","repository_id","person")
);
--> statement-breakpoint
ALTER TABLE "app"."repository_confirmation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."repository_invite" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"digest" text NOT NULL,
	"epoch" uuid NOT NULL,
	"issuer" text NOT NULL,
	"issuer_stamp" text NOT NULL,
	"expires_at" bigint NOT NULL,
	CONSTRAINT "repository_invite_digest" UNIQUE("digest"),
	CONSTRAINT "repository_invite_sealed" CHECK ("app"."repository_invite"."digest" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "app"."repository_invite" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."repository_project" (
	"installation_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"organization_id" uuid NOT NULL,
	"owner" text NOT NULL,
	"repo" text NOT NULL,
	"base_branch" text NOT NULL,
	CONSTRAINT "repository_project_installation_id_repository_id_pk" PRIMARY KEY("installation_id","repository_id"),
	CONSTRAINT "repository_project_bound" CHECK ("app"."repository_project"."repository_id">0 and length("app"."repository_project"."owner") between 1 and 39
 and length("app"."repository_project"."repo") between 1 and 100 and length("app"."repository_project"."base_branch") between 1 and 255)
);
--> statement-breakpoint
ALTER TABLE "app"."repository_project" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."repository_installation" ADD COLUMN "account" text;--> statement-breakpoint
ALTER TABLE "app"."repository_installation" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "app"."repository_installation" ADD COLUMN "state" text DEFAULT 'ready' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."repository_installation" ADD COLUMN "connected_by" text;--> statement-breakpoint
ALTER TABLE "app"."repository_installation" ADD COLUMN "connected_at" bigint;--> statement-breakpoint
ALTER TABLE "app"."repository_confirmation" ADD CONSTRAINT "repository_confirmation_project" FOREIGN KEY ("installation_id","repository_id") REFERENCES "app"."repository_project"("installation_id","repository_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."repository_invite" ADD CONSTRAINT "repository_invite_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."repository_invite" ADD CONSTRAINT "repository_invite_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."repository_project" ADD CONSTRAINT "repository_project_account" FOREIGN KEY ("installation_id","organization_id") REFERENCES "app"."repository_installation"("installation_id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "repository_project_organization" ON "app"."repository_project" USING btree ("organization_id");--> statement-breakpoint
ALTER TABLE "app"."repository_installation" ADD CONSTRAINT "repository_installation_state" CHECK ("app"."repository_installation"."state" in ('ready','all','ending','gone','ended')
 and ("app"."repository_installation"."kind" is null or "app"."repository_installation"."kind" in ('person','organization')) and ("app"."repository_installation"."account" is null or length("app"."repository_installation"."account") between 1 and 39));