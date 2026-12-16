-- Expose compact archived SERP positions with the same module, tenant,
-- customer, epoch and supplier profile guards as reading_profile.
CREATE FUNCTION data.keyword_positions(
 w uuid,
 ids uuid[] DEFAULT NULL,
 since_ms bigint DEFAULT NULL,
 exact_depth integer DEFAULT NULL,
 row_limit integer DEFAULT NULL
)
RETURNS TABLE(
 keyword_id uuid,
 observed_at bigint,
 source text,
 "position" integer,
 absolute integer,
 landing text,
 depth integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 org_id uuid;
 cust_id uuid;
 active_profile text;
BEGIN
 IF w IS NULL OR w IS DISTINCT FROM app.module_site('keywords',false)
    OR (row_limit IS NOT NULL AND row_limit<1)
    OR (exact_depth IS NOT NULL AND exact_depth NOT BETWEEN 1 AND 100) THEN
   RETURN;
 END IF;
 SELECT a.organization_id,a.customer_id INTO org_id,cust_id
 FROM app.workspace a WHERE a.id=w AND a.organization_id=app.config('org')::uuid;
 IF NOT FOUND THEN RETURN; END IF;
 IF app.config('keyword_scope') ~ '^[0-9a-f]{64}$'
    AND app.config('keyword_channel') IN ('cloud','connect','selfhost') THEN
   active_profile:=encode(sha256(convert_to(jsonb_build_array(
     org_id,cust_id,app.config('epoch')::uuid,
     app.config('keyword_scope'),app.config('keyword_channel')
   )::text,'UTF8')),'hex');
 END IF;
 IF ids IS NULL THEN
   RETURN QUERY
   SELECT p.keyword_id,p.observed_at,p.source,p.position,p.absolute,p.landing,p.depth
   FROM data.keyword_position p
   WHERE p.workspace_id=w
     AND (since_ms IS NULL OR p.observed_at>=since_ms)
     AND (exact_depth IS NULL OR p.depth=exact_depth)
     AND ((p.source IN ('file','manual') AND p.profile='')
       OR (p.source='provider' AND active_profile IS NOT NULL AND p.profile=active_profile))
     AND NOT EXISTS(SELECT FROM data.keyword_reading kr
       WHERE kr.workspace_id=p.workspace_id AND kr.keyword_id=p.keyword_id
         AND kr.kind='serp' AND kr.observed_at=p.observed_at AND kr.profile=p.profile)
   ORDER BY p.observed_at DESC,(p.source='provider') DESC
   LIMIT row_limit;
 ELSE
   RETURN QUERY
   SELECT p.keyword_id,p.observed_at,p.source,p.position,p.absolute,p.landing,p.depth
   FROM data.keyword_position p
   WHERE p.workspace_id=w AND p.keyword_id=ANY(ids)
     AND (since_ms IS NULL OR p.observed_at>=since_ms)
     AND (exact_depth IS NULL OR p.depth=exact_depth)
     AND ((p.source IN ('file','manual') AND p.profile='')
       OR (p.source='provider' AND active_profile IS NOT NULL AND p.profile=active_profile))
     AND NOT EXISTS(SELECT FROM data.keyword_reading kr
       WHERE kr.workspace_id=p.workspace_id AND kr.keyword_id=p.keyword_id
         AND kr.kind='serp' AND kr.observed_at=p.observed_at AND kr.profile=p.profile)
   ORDER BY p.observed_at DESC,(p.source='provider') DESC
   LIMIT row_limit;
 END IF;
END $$;
REVOKE ALL ON FUNCTION data.keyword_positions(uuid,uuid[],bigint,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.keyword_positions(uuid,uuid[],bigint,integer,integer) TO cf_app;
