CREATE TABLE "app"."budget_delegate" (
	"organization_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"incarnation" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"granted_by" text,
	"created_at" bigint NOT NULL,
	CONSTRAINT "budget_delegate_pk" PRIMARY KEY("organization_id","user_id","incarnation","workspace_id")
);
--> statement-breakpoint
ALTER TABLE "app"."budget_delegate" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."budget_ceiling" (
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"target" uuid NOT NULL,
	"ceiling_cents" integer NOT NULL,
	"set_by" text,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "budget_ceiling_organization_id_kind_target_pk" PRIMARY KEY("organization_id","kind","target"),
	CONSTRAINT "ceiling_kind" CHECK ("billing"."budget_ceiling"."kind" in ('customer','workspace')),
	CONSTRAINT "ceiling_amount" CHECK ("billing"."budget_ceiling"."ceiling_cents" between 0 and 2147483646)
);
--> statement-breakpoint
ALTER TABLE "billing"."budget_ceiling" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."customer" ADD COLUMN "markup_bps" integer;--> statement-breakpoint
ALTER TABLE "app"."budget_delegate" ADD CONSTRAINT "budget_delegate_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."budget_ceiling" ADD CONSTRAINT "budget_ceiling_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."customer" ADD CONSTRAINT "customer_markup" CHECK ("app"."customer"."markup_bps">=0);
--> statement-breakpoint
ALTER TABLE "billing"."budget" ADD COLUMN "set_by" text;--> statement-breakpoint
ALTER TABLE "data"."visibility_run" ADD COLUMN "customer_id" uuid;--> statement-breakpoint
ALTER TABLE "billing"."budget" ADD CONSTRAINT "budget_set_by" CHECK ("billing"."budget"."set_by" in ('admin','manager'));
