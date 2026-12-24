CREATE TABLE "data"."change_files" (
	"proposal_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"repository_id" bigint NOT NULL,
	"base_sha" text NOT NULL,
	"files" jsonb,
	"digest" text NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "change_files_bound" CHECK ("data"."change_files"."repository_id">0 and "data"."change_files"."base_sha" ~ '^[0-9a-f]{40}$' and "data"."change_files"."digest" ~ '^[0-9a-f]{64}$'
 and "data"."change_files"."created_at">0 and ("data"."change_files"."files" is null or (jsonb_typeof("data"."change_files"."files")='array'
 and jsonb_array_length("data"."change_files"."files") between 1 and 16 and octet_length("data"."change_files"."files"::text)<=262144)))
);
--> statement-breakpoint
ALTER TABLE "data"."change_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data"."repository_publication" DROP CONSTRAINT "repository_publication_phase";--> statement-breakpoint
ALTER TABLE "data"."repository_publication" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "data"."repository_publication" ADD COLUMN "merged_at" bigint;--> statement-breakpoint
ALTER TABLE "data"."change_files" ADD CONSTRAINT "change_files_proposal_id_change_proposal_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "data"."change_proposal"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data"."change_files" ADD CONSTRAINT "change_files_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "change_files_workspace" ON "data"."change_files" USING btree ("workspace_id");--> statement-breakpoint
ALTER TABLE "data"."repository_publication" ADD CONSTRAINT "repository_publication_phase" CHECK ("data"."repository_publication"."state" in ('review','draft_pending','draft','merge_pending','merged','verified','stale')
 and ("data"."repository_publication"."state" not in ('draft','merge_pending','merged','verified') or "data"."repository_publication"."pull_number" is not null)
 and ("data"."repository_publication"."state"<>'merge_pending' or "data"."repository_publication"."preview_id" is not null)
 and ("data"."repository_publication"."state" not in ('merged','verified') or ("data"."repository_publication"."merge_commit" is not null and "data"."repository_publication"."merge_commit" ~ '^[0-9a-f]{40}$'))
 and ("data"."repository_publication"."state"<>'verified' or "data"."repository_publication"."checked_at" is not null));