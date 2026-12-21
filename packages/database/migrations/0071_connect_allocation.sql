CREATE TABLE "billing"."connect_allocation" (
	"grant_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"incarnation" uuid NOT NULL,
	"daily_limit" integer NOT NULL,
	"approved_at" bigint NOT NULL,
	"revoked_at" bigint,
	"revoked_by" text,
	CONSTRAINT "connect_allocation_grant_id_organization_id_pk" PRIMARY KEY("grant_id","organization_id"),
	CONSTRAINT "connect_allocation_terms" CHECK ("billing"."connect_allocation"."daily_limit" between 1 and 500 and "billing"."connect_allocation"."approved_at">0 and ("billing"."connect_allocation"."revoked_at" is null)=("billing"."connect_allocation"."revoked_by" is null))
);
--> statement-breakpoint
ALTER TABLE "billing"."connect_allocation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing"."connect_allocation" ADD CONSTRAINT "connect_allocation_grant_id_connect_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "billing"."connect_grant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."connect_allocation" ADD CONSTRAINT "connect_allocation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;