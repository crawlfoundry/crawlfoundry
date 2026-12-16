CREATE TABLE "data"."document" (
	"workspace_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" jsonb NOT NULL,
	"fingerprint" text NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "document_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "document_bound" CHECK (length("data"."document"."title") between 1 and 200 and "data"."document"."version">=0 and "data"."document"."fingerprint" ~ '^[0-9a-f]{64}$' and jsonb_typeof("data"."document"."body")='object' and "data"."document"."body"->>'kind'="data"."document"."kind" and octet_length("data"."document"."body"::text)<=3145728)
);
--> statement-breakpoint
ALTER TABLE "data"."document" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."document" ADD CONSTRAINT "document_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_by_kind" ON "data"."document" USING btree ("workspace_id","kind","updated_at","id");