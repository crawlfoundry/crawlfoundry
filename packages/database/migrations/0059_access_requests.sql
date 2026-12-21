CREATE TABLE "app"."access_request" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"requester_id" text NOT NULL,
	"approver_id" text NOT NULL,
	"kind" text NOT NULL,
	"target_id" uuid,
	"level" text NOT NULL,
	"reason" text,
	"state" text DEFAULT 'open' NOT NULL,
	"created_at" bigint NOT NULL,
	"last_asked_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	"decided_by" text,
	"decided_at" bigint,
	"decision_reason" text,
	"granted" jsonb,
	"approver_seen_at" bigint,
	"requester_seen_at" bigint,
	CONSTRAINT "access_request_values" CHECK ("app"."access_request"."kind" in ('site','customer','all') and "app"."access_request"."level" in ('customer','read','edit','manage') and "app"."access_request"."state" in ('open','approved','declined','expired','withdrawn') and ("app"."access_request"."reason" is null or (length("app"."access_request"."reason") between 1 and 280 and "app"."access_request"."reason" !~ '[[:cntrl:]]')) and ("app"."access_request"."decision_reason" is null or (length("app"."access_request"."decision_reason") between 1 and 280 and "app"."access_request"."decision_reason" !~ '[[:cntrl:]]'))),
	CONSTRAINT "access_request_target" CHECK (("app"."access_request"."kind"='all') = ("app"."access_request"."target_id" is null)),
	CONSTRAINT "access_request_decided" CHECK (("app"."access_request"."state" in ('approved','declined')) = ("app"."access_request"."decided_by" is not null and "app"."access_request"."decided_at" is not null)),
	CONSTRAINT "access_request_decline" CHECK ("app"."access_request"."decision_reason" is null or "app"."access_request"."state"='declined'),
	CONSTRAINT "access_request_granted" CHECK ("app"."access_request"."granted" is null or "app"."access_request"."state"='approved'),
	CONSTRAINT "access_request_times" CHECK ("app"."access_request"."last_asked_at">="app"."access_request"."created_at" and "app"."access_request"."expires_at">"app"."access_request"."last_asked_at" and "app"."access_request"."updated_at">="app"."access_request"."created_at")
);
--> statement-breakpoint
ALTER TABLE "app"."access_request" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."access_request" ADD CONSTRAINT "access_request_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."access_request" ADD CONSTRAINT "access_request_approver_id_user_id_fk" FOREIGN KEY ("approver_id") REFERENCES "auth"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."access_request" ADD CONSTRAINT "access_request_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "auth"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."access_request" ADD CONSTRAINT "access_request_requester" FOREIGN KEY ("requester_id","organization_id") REFERENCES "app"."membership"("user_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "access_request_open" ON "app"."access_request" USING btree ("organization_id","requester_id","kind",coalesce("target_id",'00000000-0000-0000-0000-000000000000'::uuid)) WHERE "app"."access_request"."state"='open';--> statement-breakpoint
CREATE INDEX "access_request_approver" ON "app"."access_request" USING btree ("approver_id") WHERE "app"."access_request"."state"='open';--> statement-breakpoint
CREATE INDEX "access_request_result" ON "app"."access_request" USING btree ("requester_id","decided_at") WHERE "app"."access_request"."state" in ('approved','declined');--> statement-breakpoint
CREATE INDEX "access_request_org" ON "app"."access_request" USING btree ("organization_id","created_at");