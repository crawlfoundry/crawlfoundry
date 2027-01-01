CREATE TABLE "data"."suggestion_review" (
  "workspace_id" uuid NOT NULL,
  "audience" text NOT NULL,
  "ref" text NOT NULL,
  "id" uuid NOT NULL,
  "topic" text NOT NULL,
  "reading" text NOT NULL,
  "source" text NOT NULL,
  "action" text NOT NULL,
  "state" text NOT NULL,
  "at" bigint NOT NULL,
  "actor" text,
  "package_id" uuid,
  "until" bigint,
  "page_key" text,
  "rule" text,
  "context" jsonb,
  CONSTRAINT "suggestion_review_workspace_id_audience_ref_pk" PRIMARY KEY("workspace_id","audience","ref")
);
--> statement-breakpoint
ALTER TABLE "data"."suggestion_review" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "data"."suggestion_review" ADD CONSTRAINT "suggestion_review_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "review_topic" ON "data"."suggestion_review" USING btree ("workspace_id","topic","state");
--> statement-breakpoint
CREATE INDEX "review_package" ON "data"."suggestion_review" USING btree ("workspace_id","package_id");
--> statement-breakpoint
CREATE INDEX "review_archive" ON "data"."suggestion_review" USING btree ("workspace_id","state","at");
