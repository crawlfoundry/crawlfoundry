-- These columns, keys and checks were installed by earlier SQL migrations.
-- Align the Drizzle snapshot without rebuilding indexes or changing data.
-- The installation test compares the full CHECK expressions on both paths.
DO $$
BEGIN
 IF EXISTS (
   VALUES ('data.url_ref'::regclass,'host','smallint'::regtype,true,true),
          ('data.visibility_plan'::regclass,'provider','text'::regtype,true,true),
          ('data.visibility_plan'::regclass,'maximum_cents','integer'::regtype,true,true),
          ('data.visibility_plan'::regclass,'price_version','integer'::regtype,false,false),
          ('data.visibility_run'::regclass,'provider','text'::regtype,true,true),
          ('data.visibility_run'::regclass,'maximum_cents','integer'::regtype,true,true),
          ('data.visibility_run'::regclass,'charged_cents','integer'::regtype,false,false),
          ('data.visibility_run'::regclass,'price_version','integer'::regtype,false,false),
          ('jobs.keyword_order'::regclass,'automation_schedule_id','uuid'::regtype,false,false)
   EXCEPT
   SELECT attrelid::regclass,attname::text,atttypid::regtype,attnotnull,atthasdef
   FROM pg_attribute
   WHERE attrelid IN ('data.url_ref'::regclass,'data.visibility_plan'::regclass,
                      'data.visibility_run'::regclass,'jobs.keyword_order'::regclass) AND NOT attisdropped
 ) THEN RAISE EXCEPTION 'Unexpected URL, visibility or keyword columns'; END IF;

 IF EXISTS (
   VALUES ('data.url_ref'::regclass,'data.url_ref_host_identity'::regclass,false,
             ARRAY['workspace_id','normalization','path','host']),
          ('data.visibility_plan'::regclass,'data.visibility_plan_pk'::regclass,true,
             ARRAY['workspace_id','prompt','provider'])
   EXCEPT
   SELECT indrelid::regclass,indexrelid::regclass,indisprimary,
     ARRAY(SELECT pg_get_indexdef(indexrelid,n,false) FROM generate_series(1,indnkeyatts) n ORDER BY n)
   FROM pg_index
   WHERE indrelid IN ('data.url_ref'::regclass,'data.visibility_plan'::regclass)
     AND indisunique AND indisvalid AND indpred IS NULL AND indexprs IS NULL
 ) THEN RAISE EXCEPTION 'Unexpected URL or visibility plan keys'; END IF;

 IF EXISTS (
   VALUES ('data.url_ref'::regclass,'url_ref_host_check'),
          ('data.visibility_plan'::regclass,'visibility_plan_bound'),
          ('data.visibility_run'::regclass,'visibility_run_bound'),
          ('jobs.keyword_order'::regclass,'keyword_consent'),
          ('jobs.audit_progress'::regclass,'audit_progress_bounds'),
          ('billing.ledger_event'::regclass,'ledger_event_source'),
          ('app.public_https_approval'::regclass,'public_https_method'),
          ('app.workspace'::regclass,'workspace_defaults')
   EXCEPT
   SELECT conrelid::regclass,conname::text FROM pg_constraint WHERE contype='c' AND convalidated
 ) THEN RAISE EXCEPTION 'Missing or unvalidated schema checks'; END IF;
END $$;
