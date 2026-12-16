CREATE TABLE "app"."market_reader" (
	"grant_id" uuid PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."market_reader" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."market_reader" ADD CONSTRAINT "market_reader_grant_id_access_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "app"."access_grant"("id") ON DELETE cascade ON UPDATE no action;