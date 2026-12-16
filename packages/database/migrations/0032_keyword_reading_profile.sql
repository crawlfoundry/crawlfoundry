ALTER TABLE "data"."keyword_reading" ADD COLUMN "profile" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "data"."keyword_reading" DROP CONSTRAINT "keyword_reading_workspace_id_keyword_id_kind_observed_at_pk";--> statement-breakpoint
ALTER TABLE "data"."keyword_reading" ADD CONSTRAINT "keyword_reading_profile_pk" PRIMARY KEY("workspace_id","keyword_id","kind","observed_at","profile");--> statement-breakpoint
ALTER TABLE "data"."keyword_reading" ADD CONSTRAINT "reading_profile_format" CHECK ("data"."keyword_reading"."profile"='' or ("data"."keyword_reading"."source"='provider' and "data"."keyword_reading"."profile" ~ '^[0-9a-f]{64}$'));
