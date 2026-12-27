ALTER TABLE "app"."installation" ADD COLUMN "backup_state" jsonb;--> statement-breakpoint
ALTER TABLE "app"."installation" ADD COLUMN "backup_reason" text;--> statement-breakpoint
ALTER TABLE "app"."installation" ADD CONSTRAINT "backup_reason_bound" CHECK ("app"."installation"."backup_reason" in ('space','key','export','restore','check_start','copy','interrupted','pending','connect','connect_sent','too_large','operation','archive','future','overdue'));
