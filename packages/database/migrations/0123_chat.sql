CREATE TABLE "app"."chat" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  CONSTRAINT "chat_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action,
  "workspace_id" uuid NOT NULL,
  CONSTRAINT "chat_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "app"."workspace"("id") ON DELETE no action,
  "user_id" text NOT NULL,
  CONSTRAINT "chat_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE cascade,
  "title" text NOT NULL,
  "area" text NOT NULL,
  "tier" text NOT NULL,
  "limit_cents" integer DEFAULT 100 NOT NULL,
  "retention_days" integer DEFAULT 90 NOT NULL,
  "last_at" bigint NOT NULL,
  "expires_at" bigint NOT NULL,
  CONSTRAINT "chat_bounds" CHECK (length(title) between 1 and 200 and length(area) between 1 and 80
        and tier in ('fast','deep') and limit_cents between 1 and 100 and retention_days in (30,90,365)
        and last_at>0 and expires_at=last_at+retention_days*86400000::bigint)
);
--> statement-breakpoint
ALTER TABLE "app"."chat" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE INDEX "chat_history" ON "app"."chat" USING btree (user_id,workspace_id,last_at);
--> statement-breakpoint
CREATE INDEX "chat_expiry" ON "app"."chat" USING btree (expires_at);
--> statement-breakpoint
CREATE TABLE "app"."chat_turn" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "chat_id" uuid NOT NULL,
  CONSTRAINT "chat_turn_chat_id_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "app"."chat"("id") ON DELETE cascade,
  "number" integer NOT NULL,
  "question" text NOT NULL,
  "view_context" jsonb,
  "state" text NOT NULL,
  "reason" text,
  "generation" integer DEFAULT 1 NOT NULL,
  "access_stamp" text NOT NULL,
  "proof_hash" text,
  "created_at" bigint NOT NULL,
  "deadline" bigint NOT NULL,
  "finished_at" bigint,
  "model" text NOT NULL,
  "price_receipt" uuid,
  "instruction_version" integer NOT NULL,
  "feedback" text,
  "feedback_reason" text,
  CONSTRAINT "chat_turn_number" UNIQUE ("chat_id","number"),
  CONSTRAINT "chat_turn_reason" CHECK (reason in ('interrupted','unavailable','forbidden','limit_reached','not_shared','invalid_response')),
  CONSTRAINT "chat_turn_bounds" CHECK (number>0 and generation>0 and created_at>0 and deadline=created_at+90000
        and length(question) between 1 and 16000 and length(model) between 1 and 200 and instruction_version>0
        and jsonb_typeof(view_context)='object' and octet_length(view_context::text)<=65536
        and state in ('queued','running','done','stopped','failed')
        and (state='failed')=(reason is not null) and (state in ('queued','running'))=(finished_at is null)
        and (state='running')=(proof_hash is not null) and proof_hash ~ '^[0-9a-f]{64}$'
        and feedback in ('up','down') and length(feedback_reason) between 1 and 200
        and (feedback_reason is null or feedback is not null))
);
--> statement-breakpoint
ALTER TABLE "app"."chat_turn" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE UNIQUE INDEX "chat_active" ON "app"."chat_turn" USING btree (chat_id) WHERE state in ('queued','running');
--> statement-breakpoint
CREATE INDEX "chat_deadline" ON "app"."chat_turn" USING btree (deadline) WHERE state in ('queued','running');
--> statement-breakpoint
CREATE TABLE "app"."chat_part" (
  "turn_id" uuid NOT NULL,
  CONSTRAINT "chat_part_turn_id_chat_turn_id_fk" FOREIGN KEY ("turn_id") REFERENCES "app"."chat_turn"("id") ON DELETE cascade,
  "number" integer NOT NULL,
  "payload" jsonb NOT NULL,
  CONSTRAINT "chat_part_turn_id_number_pk" PRIMARY KEY ("turn_id","number"),
  CONSTRAINT "chat_part_bounds" CHECK (number>0 and octet_length(payload::text)<=65536
        and jsonb_typeof(payload)='object' and payload ? 'kind' and payload->>'kind' is not null
        and payload->>'kind' in ('text','call','display','offer','task')
        and (payload->>'kind'<>'text' or coalesce(jsonb_typeof(payload->'text')='string' and length(payload->>'text')>0,false)))
);
--> statement-breakpoint
ALTER TABLE "app"."chat_part" ENABLE ROW LEVEL SECURITY;
