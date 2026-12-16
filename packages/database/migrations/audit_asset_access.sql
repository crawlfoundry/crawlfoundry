-- Resource status is an explicit opt-in for one free, owner-confirmed public
-- HTML run. A series slot, rendering, a recheck package or any other path
-- cannot store it. Earlier inputs keep their previous admission rules.
CREATE OR REPLACE FUNCTION jobs.check_interactive_render() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE options boolean;
BEGIN
 IF NEW.input ? 'scope' AND jobs.valid_scope(NEW.input->'scope') IS NOT TRUE THEN
   RAISE insufficient_privilege;
 END IF;
 options:=NEW.input-ARRAY['mode','pageLimit','render','packageId','sitemap','scope','assets']='{}'::jsonb
   AND NEW.input->>'mode'='http' AND jsonb_typeof(NEW.input->'pageLimit')='number'
   AND NEW.input->>'pageLimit' ~ '^([1-9]|1[0-9]|2[0-5])$'
   AND (NOT NEW.input ? 'render' OR (NEW.input->'render'='true'::jsonb
        AND NEW.input->'pageLimit' IN ('1'::jsonb,'2'::jsonb,'3'::jsonb)))
   AND (NOT NEW.input ? 'sitemap' OR NEW.input->'sitemap'='true'::jsonb)
   AND (NOT NEW.input ?| ARRAY['sitemap','scope'] OR
        (NOT NEW.input ? 'packageId' AND NEW.input->'pageLimit'<>'1'::jsonb))
   AND (NOT NEW.input ? 'assets' OR (NEW.input->'assets'='true'::jsonb
        AND NOT NEW.input ?| ARRAY['render','packageId']));
 IF app.config('scheduled_lease') IS NOT NULL THEN
   IF NEW.input ?| ARRAY['render','packageId','assets'] OR (session_user='cf_app' AND app.config('credential') IS NULL
       AND NEW.public_https_approval_id IS NOT NULL AND NEW.owner_verified_at IS NOT NULL
       AND NEW.https_approval_id IS NULL AND NEW.price=0 AND options) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
   IF NOT EXISTS(SELECT FROM jobs.public_https_slot s JOIN app.public_https_schedule p ON p.approval_id=s.approval_id
     WHERE s.id=NEW.id AND s.approval_id=NEW.public_https_approval_id
       AND s.lease=app.config('scheduled_lease')::uuid AND NEW.input=jobs.slot_input(p))
   THEN RAISE insufficient_privilege; END IF;
   RETURN NULL;
 END IF;
 IF NEW.input ?| ARRAY['render','sitemap','scope','assets'] AND (
     session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.config('public_lease') IS NOT NULL
     AND NEW.public_https_approval_id IS NOT NULL AND NEW.owner_verified_at IS NOT NULL
     AND NEW.https_approval_id IS NULL AND NEW.price=0 AND options
   ) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF NEW.input ? 'packageId' AND NOT data.public_recheck_matches(
   NEW.workspace_id,(NEW.input->>'packageId')::uuid,NEW.input ? 'render')
 THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;

-- The check must also run when only the resource opt-in is present.
CREATE OR REPLACE TRIGGER interactive_render AFTER INSERT ON jobs.operation
 FOR EACH ROW WHEN (NEW.input ?| ARRAY['render','sitemap','scope','assets'] OR
   (NEW.public_https_approval_id IS NOT NULL AND NEW.input ? 'packageId'))
 EXECUTE FUNCTION jobs.check_interactive_render();

-- The relation proofs also carry the optional resource status of each asset.
-- A stored null (enabled but unknown) stays an explicit null, an absent field
-- stays absent. Only a plain integer 200..599 is copied. Any other value or
-- extra field is dropped without a cast. The remaining projection is unchanged.
CREATE OR REPLACE FUNCTION data.relation_proofs(stored jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object(
     'content',(stored->>'content')::int,'invalidTargets',(stored->>'invalidTargets')::int,
     'openTargets',(stored->>'openTargets')::int,'chains',(stored->>'chains')::int,
     'unverified',CASE WHEN stored->'unverified'='true'::jsonb THEN true END))
   || coalesce((SELECT jsonb_build_object('peers',jsonb_agg(jsonb_build_object('path',x->'path','fields',x->'fields') ORDER BY n))
     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(stored->'peers')='array' THEN stored->'peers' END) WITH ORDINALITY e(x,n)
     WHERE n<=4 AND jsonb_typeof(x)='object' HAVING count(*)>0),'{}'::jsonb)
   || coalesce((SELECT jsonb_build_object('alternates',jsonb_agg(jsonb_build_object('path',x->'path','lang',x->'lang','state',x->'state')
       || CASE WHEN x->'missingReturn'='true'::jsonb THEN '{"missingReturn":true}'::jsonb ELSE '{}'::jsonb END ORDER BY n))
     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(stored->'alternates')='array' THEN stored->'alternates' END) WITH ORDINALITY e(x,n)
     WHERE n<=4 AND jsonb_typeof(x)='object' HAVING count(*)>0),'{}'::jsonb)
   || coalesce((SELECT jsonb_build_object('assets',jsonb_agg((CASE WHEN x->>'kind'='image'
       THEN jsonb_build_object('kind','image','path',x->'path','alt',x->'alt','width',x->'width','height',x->'height','lazy',x->'lazy')
       ELSE jsonb_build_object('kind',x->'kind','path',x->'path') END)
       || CASE WHEN x->'httpStatus'='null'::jsonb THEN '{"httpStatus":null}'::jsonb
          WHEN jsonb_typeof(x->'httpStatus')='number' AND x->>'httpStatus' ~ '^[2-5][0-9][0-9]$'
          THEN jsonb_build_object('httpStatus',(x->>'httpStatus')::int) ELSE '{}'::jsonb END ORDER BY n))
     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(stored->'assets')='array' THEN stored->'assets' END) WITH ORDINALITY e(x,n)
     WHERE n<=4 AND jsonb_typeof(x)='object' AND x->>'kind' IN ('image','script','style') HAVING count(*)>0),'{}'::jsonb)
   || coalesce((SELECT jsonb_build_object('redirects',jsonb_agg(jsonb_build_object('path',x->'path','hops',x->'hops') ORDER BY n))
     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(stored->'redirects')='array' THEN stored->'redirects' END) WITH ORDINALITY e(x,n)
     WHERE n<=4 AND jsonb_typeof(x)='object' HAVING count(*)>0),'{}'::jsonb)
$$;
REVOKE ALL ON FUNCTION data.relation_proofs(jsonb) FROM PUBLIC;
