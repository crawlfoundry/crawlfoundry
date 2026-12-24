CREATE TABLE "app"."update_notice" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"epoch" uuid NOT NULL,
	"value" jsonb NOT NULL,
	CONSTRAINT "single_update_notice" CHECK ("app"."update_notice"."id")
);
--> statement-breakpoint
ALTER TABLE "app"."update_notice" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Keep the existing session and installation-operator check as the only gate.
-- An old backup, a new release or an expired check must not advertise an offer.
CREATE FUNCTION app.operator_status(running_version text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH current_status AS MATERIALIZED (
   SELECT app.operator_status() AS details,
          floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS observed
 )
 SELECT CASE WHEN details IS NOT NULL THEN details || coalesce((
   SELECT jsonb_build_object('update', CASE
     WHEN observed < (n.value->>'checkedAt')::bigint
       OR observed >= (n.value->>'checkedAt')::bigint + 86400000
       OR observed >= (n.value->>'expiresAt')::bigint
     THEN jsonb_build_object('current',running_version,'checkedAt',n.value->'checkedAt',
                             'status','unknown','reason','stale')
     ELSE n.value END)
   FROM app.update_notice n JOIN app.installation i ON i.epoch=n.epoch
   WHERE n.value->>'current'=running_version
 ),'{}'::jsonb) END FROM current_status
$$;
REVOKE ALL ON FUNCTION app.operator_status(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.operator_status(text) TO cf_app;
