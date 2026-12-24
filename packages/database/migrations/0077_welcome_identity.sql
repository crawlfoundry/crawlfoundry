CREATE TABLE "billing"."welcome_identity" (
	"beneficiary" text PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"relay_owner" text NOT NULL,
	"local_owner" text NOT NULL,
	CONSTRAINT "welcome_identity_relay_owner_unique" UNIQUE("relay_owner"),
	CONSTRAINT "welcome_identity_local_owner_unique" UNIQUE("local_owner"),
	CONSTRAINT "welcome_owners" CHECK ("billing"."welcome_identity"."relay_owner" ~ '^[0-9a-f]{64}$' and "billing"."welcome_identity"."local_owner" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "billing"."welcome_identity" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing"."welcome_proof" (
	"binding" text PRIMARY KEY NOT NULL,
	"evidence_hash" text NOT NULL,
	"beneficiary" text NOT NULL,
	"epoch" uuid NOT NULL,
	"grant_id" uuid NOT NULL,
	"at" bigint NOT NULL,
	CONSTRAINT "welcome_proof_evidence_hash_unique" UNIQUE("evidence_hash"),
	CONSTRAINT "welcome_proof_epoch_grant_id_unique" UNIQUE("epoch","grant_id"),
	CONSTRAINT "welcome_evidence" CHECK ("billing"."welcome_proof"."at" > 0 and "billing"."welcome_proof"."binding" ~ '^[0-9a-f]{64}$' and "billing"."welcome_proof"."evidence_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "billing"."welcome_proof" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing"."welcome_identity" ADD CONSTRAINT "welcome_identity_beneficiary_user_id_fk" FOREIGN KEY ("beneficiary") REFERENCES "auth"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."welcome_identity" ADD CONSTRAINT "welcome_identity_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing"."welcome_proof" ADD CONSTRAINT "welcome_proof_beneficiary_welcome_identity_beneficiary_fk" FOREIGN KEY ("beneficiary") REFERENCES "billing"."welcome_identity"("beneficiary") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "welcome_proofs_by_owner" ON "billing"."welcome_proof" USING btree ("beneficiary");

-- Only the operator can record a link. No access for the app, workers or login service.
ALTER TABLE billing.welcome_identity FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.welcome_proof FORCE ROW LEVEL SECURITY;
REVOKE ALL ON billing.welcome_identity,billing.welcome_proof FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE POLICY maintenance ON billing.welcome_identity TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON billing.welcome_proof TO cf_migrate USING (true) WITH CHECK(true);
CREATE TRIGGER immutable_welcome_identity BEFORE UPDATE OR DELETE ON billing.welcome_identity
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();
CREATE TRIGGER immutable_welcome_proof BEFORE UPDATE OR DELETE ON billing.welcome_proof
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();
