-- A connection needs the whole organization and every cost in the bill.
-- Keep the session checks and the historical grouping in monthly_usage.
DO $change$
DECLARE edit record; source text:=pg_get_functiondef('billing.monthly_usage(uuid,uuid,text)'::regprocedure);
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ($a$DECLARE label text;$a$,
    $b$DECLARE label text; areas text[]; markup integer;$b$),
   ($a$IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'$a$,
    $b$IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' THEN
   IF app.whole_connection(team,'team','read') IS NOT TRUE THEN RETURN NULL; END IF;
   areas:=ARRAY(SELECT r.area FROM app.identity() i JOIN app.grant_right r ON r.grant_id=app.bound_grant(i.binding)
     WHERE i.granted_org=team AND r.need='buy');
   IF cardinality(areas)=0 THEN RETURN NULL; END IF;
 END IF;
 IF session_user<>'cf_app'$b$),
   ($a$SELECT c.name INTO label FROM app.identity()$a$,
    $b$SELECT c.name,c.markup_bps INTO label,markup FROM app.identity()$b$),
   ($a$WHERE i.granted_site IS NULL AND i.granted_org IS NULL AND m.organization_id=team$a$,
    $b$WHERE ((i.granted_site IS NULL AND i.granted_org IS NULL) OR
     (areas IS NOT NULL AND i.granted_org=team AND NOT EXISTS(
       SELECT FROM app.closure x WHERE x.kind='customer' AND x.target=c.id::text)))
     AND m.organization_id=team$b$),
   ($a$FROM grouped);$a$,
    $b$||CASE WHEN areas IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('markupBps',coalesce(markup,0)) END
 FROM grouped
 -- Market totals combine domain and link orders. Never return a partial bill.
 HAVING areas IS NULL OR count(*) FILTER(WHERE (CASE service
     WHEN 'market' THEN ARRAY[jobs.run_area('domainSnapshot',NULL),jobs.run_area('marketLinks',NULL)] <@ areas
     WHEN 'chat' THEN cardinality(areas)>0
     ELSE jobs.run_area(CASE service
       WHEN 'brief' THEN 'companyBrief' WHEN 'website_analysis' THEN 'websiteAnalysis'
       WHEN 'review_answer' THEN 'reviewAnswer' WHEN 'local_volume' THEN 'localVolume'
       ELSE service END,NULL)=ANY(areas)
     END) IS NOT TRUE)=0);$b$)
 ) edits(marker,replacement) LOOP
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of billing.monthly_usage';
   END IF;
   source:=replace(source,edit.marker,edit.replacement);
 END LOOP;
 EXECUTE source;
END $change$;
