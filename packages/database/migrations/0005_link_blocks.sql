CREATE TABLE "data"."edge_template" (
	"workspace_id" uuid NOT NULL,
	"audit_id" uuid NOT NULL,
	"src" integer NOT NULL,
	"exemplar" integer NOT NULL,
	"placement" text NOT NULL,
	CONSTRAINT "edge_template_audit_id_src_placement_pk" PRIMARY KEY("audit_id","src","placement"),
	CONSTRAINT "template_earlier" CHECK ("data"."edge_template"."exemplar"<"data"."edge_template"."src"),
	CONSTRAINT "template_position" CHECK ("data"."edge_template"."placement" in ('navigation','footer'))
);
--> statement-breakpoint
ALTER TABLE "data"."edge_template" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."audit_edge" ADD COLUMN "flags" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "data"."audit_edge" ADD COLUMN "anchor" text;--> statement-breakpoint
ALTER TABLE "data"."audit_edge" ADD COLUMN "requested" text;--> statement-breakpoint
ALTER TABLE "data"."audit_edge" ADD COLUMN "extra" jsonb;--> statement-breakpoint
ALTER TABLE "data"."edge_template" ADD CONSTRAINT "edge_template_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."edge_template" ADD CONSTRAINT "template_source" FOREIGN KEY ("workspace_id","audit_id","src") REFERENCES "data"."audit_page"("workspace_id","audit_id","ordinal") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."edge_template" ADD CONSTRAINT "template_reference" FOREIGN KEY ("workspace_id","audit_id","exemplar") REFERENCES "data"."audit_page"("workspace_id","audit_id","ordinal") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "template_by_source" ON "data"."edge_template" USING btree ("audit_id","exemplar","placement");--> statement-breakpoint
ALTER TABLE "data"."audit_edge" ADD CONSTRAINT "edge_attributes" CHECK ("data"."audit_edge"."flags" between 0 and 7 and ("data"."audit_edge"."extra" is null or (jsonb_typeof("data"."audit_edge"."extra")='array' and jsonb_array_length("data"."audit_edge"."extra")+1="data"."audit_edge"."amount")));