ALTER TABLE "app"."public_https_approval" ADD COLUMN "max_pages" integer DEFAULT 5000 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."public_https_approval" ADD CONSTRAINT "public_https_pages" CHECK ("app"."public_https_approval"."max_pages"=5000 or ("app"."public_https_approval"."max_pages"=10000 and "app"."public_https_approval"."file_digest" is not null
          and "app"."public_https_approval"."source_id" is null and "app"."public_https_approval"."cadence" is null));

-- Extended authorizations are explicit, immutable operator grants. Existing
-- grants, the site crawl without proof, OAuth grants and schedules stay at
-- their prior limits. Only security-definer callers may inspect this row.
CREATE FUNCTION jobs.extended_crawl(g app.public_https_approval) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.max_pages=10000 AND g.file_digest IS NOT NULL AND g.source_id IS NULL
   AND g.cadence IS NULL AND app.service_mode()='selfhost' AND billing.compute_rates() IS NULL
$$;
REVOKE ALL ON FUNCTION jobs.extended_crawl(app.public_https_approval) FROM PUBLIC,cf_app,cf_worker;

-- One journal row for each of at most two attempts per page, plus two
-- markers. jobs.save_crawl still enforces the lower per-operation limit.
ALTER TABLE jobs.audit_crawl DROP CONSTRAINT audit_crawl_bound,
 ADD CONSTRAINT audit_crawl_bound CHECK (seq BETWEEN 0 AND 20001 AND generation>0
   AND jsonb_typeof(entry)='object' AND octet_length(entry::text)<=4194304);

-- Preserve the existing grants and every unrelated admission, publication
-- and recovery check. Refuse migration if any expected definition has drifted.
DO $$
DECLARE fn regprocedure; marker text; replacement text; occurrences int; source text;
BEGIN
 FOR fn,marker,replacement,occurrences IN VALUES
 ('app.claim_public_https(uuid,uuid,integer,text,uuid)'::regprocedure,
  $a$jsonb_build_object('lease',lease,'sourceId',source_id)$a$,
  $b$jsonb_build_object('lease',lease,'sourceId',source_id) ||
      CASE WHEN jobs.extended_crawl(g) THEN '{"extended":true}'::jsonb ELSE '{}'::jsonb END$b$,1),
 -- The one-use file check is verified by app.pending_public_https before
 -- this UPDATE consumes its lease. Bind the limit to that very approval.
 ('jobs.pin_public_https()'::regprocedure,
  'BETWEEN 1 AND 5000','BETWEEN 1 AND 10000',1),
 ('jobs.pin_public_https()'::regprocedure,
  'AND jobs.public_capacity(g.origin)',
  $b$AND jobs.public_capacity(g.origin)
   AND ((NEW.input->>'pageLimit')::integer<=5000 OR
        (jobs.extended_crawl(g) AND NEW.compute_version IS NULL
         AND NEW.input->>'rendering' IN ('off','all')
         AND NOT NEW.input ?| ARRAY['render','packageId','urls','assets']))$b$,1),
 ('data.guard_target()'::regprocedure,
  'WHEN NEW.public_https_approval_id IS NOT NULL THEN 5000',
  'WHEN NEW.public_https_approval_id IS NOT NULL THEN 10000',1),
 ('jobs.check_interactive_render()'::regprocedure,
  '^([1-9][0-9]{0,2}|[1-4][0-9]{3}|5000)$','^([1-9][0-9]{0,3}|10000)$',1),
 ('jobs.target_authorized(uuid)'::regprocedure,
  'BETWEEN 1 AND 5000','BETWEEN 1 AND 10000',1),
 ('jobs.target_authorized(uuid)'::regprocedure,
  'AND g.approved_at<=j.owner_verified_at',
  $b$AND ((j.input->>'pageLimit')::integer<=5000 OR
          (jobs.extended_crawl(g) AND j.compute_version IS NULL
           AND j.input->>'rendering' IN ('off','all')
           AND NOT j.input ?| ARRAY['render','packageId','urls','assets']))
       AND g.approved_at<=j.owner_verified_at$b$,1),
 -- Five digits are valid only for the new maximum. Keep the independent
 -- render:true, list, workspace preference and scheduled limits unchanged.
 ('jobs.run_budget(jsonb)'::regprocedure,'^[0-9]{1,4}$','^([0-9]{1,4}|10000)$',1),
 ('jobs.crawl_progress(uuid,uuid)'::regprocedure,'^[0-9]{1,4}$','^([0-9]{1,4}|10000)$',2),
 ('jobs.crawl_live(uuid,uuid)'::regprocedure,'^[0-9]{1,4}$','^([0-9]{1,4}|10000)$',3),
 ('data.insight_repeated(uuid,uuid)'::regprocedure,'^[0-9]{1,4}$','^([0-9]{1,4}|10000)$',1),
 ('data.store_render(uuid,jsonb)'::regprocedure,'^[0-9]{1,4}$','^([0-9]{1,4}|10000)$',1),
 ('data.store_device(uuid,jsonb)'::regprocedure,'^[0-9]{1,4}$','^([0-9]{1,4}|10000)$',1),
 ('data.store_device(uuid,jsonb)'::regprocedure,
  $a$'^-?[0-9]{1,4}$' OR abs((doc->'desktop'->>k)::int)>5000$a$,
  $b$'^-?([0-9]{1,4}|10000)$'$b$,1)
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>occurrences+1 THEN
     RAISE EXCEPTION 'Unexpected page limit in %',fn;
   END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
END $$;
