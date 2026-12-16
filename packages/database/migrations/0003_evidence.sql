ALTER TABLE "data"."audit" ADD CONSTRAINT "audit_workspace_id_id_unique" UNIQUE("workspace_id","id");--> statement-breakpoint
CREATE TABLE "data"."audit_edge" (
	"workspace_id" uuid NOT NULL,
	"audit_id" uuid NOT NULL,
	"src" integer NOT NULL,
	"dst" integer NOT NULL,
	"placement" text NOT NULL,
	"amount" integer NOT NULL,
	CONSTRAINT "audit_edge_audit_id_src_dst_placement_pk" PRIMARY KEY("audit_id","src","dst","placement"),
	CONSTRAINT "edge_amount" CHECK ("data"."audit_edge"."amount" between 1 and 1000),
	CONSTRAINT "edge_position" CHECK ("data"."audit_edge"."placement" in ('content','navigation','footer'))
);
--> statement-breakpoint
ALTER TABLE "data"."audit_edge" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"package_id" uuid NOT NULL,
	"audit_id" uuid,
	"checked_at" bigint,
	"expires_at" bigint NOT NULL,
	"baseline" boolean NOT NULL,
	"outcome" text,
	"snapshot" jsonb,
	CONSTRAINT "evidence_workspace_id_package_id_audit_id_unique" UNIQUE("workspace_id","package_id","audit_id"),
	CONSTRAINT "proof_status" CHECK (("data"."evidence"."audit_id" is null and "data"."evidence"."snapshot" is null and "data"."evidence"."checked_at" is null and "data"."evidence"."outcome" is null) or ("data"."evidence"."audit_id" is not null and "data"."evidence"."checked_at" is not null and "data"."evidence"."outcome" is not null and (("data"."evidence"."baseline" and "data"."evidence"."outcome"='baseline' and "data"."evidence"."snapshot" is not null) or (not "data"."evidence"."baseline" and "data"."evidence"."outcome" in ('fixed','still_present','not_comparable','not_checked')))))
);
--> statement-breakpoint
ALTER TABLE "data"."evidence" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."work_package" (
	"workspace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"created_at" bigint NOT NULL,
	"creator" text NOT NULL,
	"fingerprint" text NOT NULL,
	"decision" text,
	"decided_at" bigint,
	"decided_by" text,
	CONSTRAINT "work_package_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "work_package_workspace_id_fingerprint_unique" UNIQUE("workspace_id","fingerprint"),
	CONSTRAINT "work_decision" CHECK ("data"."work_package"."decision" in ('applied','declined') and "data"."work_package"."decided_at" is not null and "data"."work_package"."decided_by" is not null or "data"."work_package"."decision" is null and "data"."work_package"."decided_at" is null and "data"."work_package"."decided_by" is null)
);
--> statement-breakpoint
ALTER TABLE "data"."work_package" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."audit_page" (
	"workspace_id" uuid NOT NULL,
	"audit_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"url_id" uuid NOT NULL,
	"status" integer NOT NULL,
	"facts" jsonb,
	"issues" text[] NOT NULL,
	"incoming" integer DEFAULT 0 NOT NULL,
	"outgoing" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "audit_page_workspace_id_audit_id_ordinal_pk" PRIMARY KEY("workspace_id","audit_id","ordinal"),
	CONSTRAINT "audit_page_workspace_id_audit_id_url_id_unique" UNIQUE("workspace_id","audit_id","url_id"),
	CONSTRAINT "page_status" CHECK ("data"."audit_page"."status"=200 or "data"."audit_page"."status" between 400 and 599),
	CONSTRAINT "page_ordinal" CHECK ("data"."audit_page"."ordinal">=0)
);
--> statement-breakpoint
ALTER TABLE "data"."audit_page" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "data"."url_ref" (
	"workspace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"normalization" integer NOT NULL,
	"path" text NOT NULL,
	CONSTRAINT "url_ref_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "url_ref_workspace_id_normalization_path_unique" UNIQUE("workspace_id","normalization","path")
);
--> statement-breakpoint
ALTER TABLE "data"."url_ref" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."audit" ADD COLUMN "rule_version" integer;--> statement-breakpoint
ALTER TABLE "data"."audit" ADD COLUMN "normalization" integer;--> statement-breakpoint
ALTER TABLE "app"."workspace" ADD COLUMN "origin" text;--> statement-breakpoint
ALTER TABLE "app"."workspace" ADD COLUMN "sample_title" text;--> statement-breakpoint
ALTER TABLE "app"."workspace" ADD COLUMN "sample_description" text;--> statement-breakpoint
ALTER TABLE "data"."audit_edge" ADD CONSTRAINT "audit_edge_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."audit_edge" ADD CONSTRAINT "edge_source" FOREIGN KEY ("workspace_id","audit_id","src") REFERENCES "data"."audit_page"("workspace_id","audit_id","ordinal") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."audit_edge" ADD CONSTRAINT "edge_target" FOREIGN KEY ("workspace_id","audit_id","dst") REFERENCES "data"."audit_page"("workspace_id","audit_id","ordinal") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."evidence" ADD CONSTRAINT "evidence_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."evidence" ADD CONSTRAINT "proof_package" FOREIGN KEY ("workspace_id","package_id") REFERENCES "data"."work_package"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."evidence" ADD CONSTRAINT "proof_audit" FOREIGN KEY ("workspace_id","audit_id") REFERENCES "data"."audit"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."work_package" ADD CONSTRAINT "work_package_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."audit_page" ADD CONSTRAINT "audit_page_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."audit_page" ADD CONSTRAINT "page_audit" FOREIGN KEY ("workspace_id","audit_id") REFERENCES "data"."audit"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."audit_page" ADD CONSTRAINT "page_url" FOREIGN KEY ("workspace_id","url_id") REFERENCES "data"."url_ref"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."url_ref" ADD CONSTRAINT "url_ref_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "edge_by_target" ON "data"."audit_edge" USING btree ("audit_id","dst");--> statement-breakpoint
CREATE INDEX "work_evidence" ON "data"."evidence" USING btree ("workspace_id","package_id","checked_at");--> statement-breakpoint
CREATE INDEX "evidence_expiry" ON "data"."evidence" USING btree ("expires_at") WHERE "data"."evidence"."audit_id" is not null;--> statement-breakpoint
