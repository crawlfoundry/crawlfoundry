-- A schedule that buys keyword figures again once they are too old. It takes the keywords whose
-- figures the website bought as keyword data before, and nobody chooses them one by one: adding,
-- sorting or marking keywords must never decide what a schedule pays for.
ALTER TABLE jobs.automation_schedule DROP CONSTRAINT automation_schedule_tool_kind_check,
 ADD CONSTRAINT automation_schedule_tool_kind_check CHECK(tool_kind IN
  ('audit','tracking','metrics','visibility','market','links','competitors','reports','index'));

-- With before_ms only those without any newer figures. The oldest come first.
CREATE FUNCTION jobs.metric_keywords(w uuid,market_code text,before_ms bigint) RETURNS TABLE(id uuid,at bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH own AS MATERIALIZED (
  SELECT k.id,k.normalized,k.market,k.language,max(r.observed_at) AS at,bool_or(r.source='provider') AS bought
  FROM data.keyword k JOIN data.keyword_reading r ON r.workspace_id=k.workspace_id AND r.keyword_id=k.id AND r.kind='metrics'
  WHERE k.workspace_id=w AND k.removal IS NULL AND k.location='' AND (market_code IS NULL OR k.market=market_code)
  GROUP BY k.workspace_id,k.id),
 -- Every device of a phrase shares its figures.
 known AS (SELECT o.id,o.bought,max(o.at) OVER (PARTITION BY o.normalized,o.market,o.language) AS at FROM own o)
 SELECT x.id,x.at FROM known x WHERE x.bought AND (before_ms IS NULL OR x.at<before_ms)
$$;
CREATE FUNCTION jobs.metric_schedule_before(scope jsonb,at_ms bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT at_ms-(scope->>'olderThanDays')::bigint*86400000
$$;
CREATE FUNCTION jobs.automation_metric_keywords(w uuid,scope jsonb,due_only boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (CASE session_user WHEN 'cf_worker' THEN app.ready()
   WHEN 'cf_app' THEN app.config('credential')::jsonb->>'kind'='session' AND app.config('action') IN ('read','start') AND app.permits(w,false)
   ELSE false END) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object(
   'id',k.id,'phrase',k.phrase,'market',k.market,'language',k.language,'device',k.device,'engine',k.engine,
   'location',nullif(k.location,''),'topic',k.topic,'targetPage',k.target_page,'priority',k.priority,
   'lists',coalesce(to_jsonb(k.lists),'[]'::jsonb),'source',k.source,'adoptedAt',k.adopted_at,'tracked',k.tracked,
   'createdAt',k.created_at,'updatedAt',k.updated_at,'version',k.version) ORDER BY m.at,k.id)
  FROM jobs.metric_keywords(w,nullif(upper(scope->>'market'),''),CASE WHEN due_only THEN
    jobs.metric_schedule_before(scope,floor(extract(epoch FROM statement_timestamp())*1000)::bigint) END) m
  JOIN data.keyword k ON k.workspace_id=w AND k.id=m.id),'[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION jobs.metric_keywords(uuid,text,bigint),jobs.metric_schedule_before(jsonb,bigint),
 jobs.automation_metric_keywords(uuid,jsonb,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.automation_metric_keywords(uuid,jsonb,boolean) TO cf_app,cf_worker;

-- Every function below keeps its body, only the named line changes.
DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('jobs.valid_automation_scope(text,jsonb)','      WHEN ''visibility'' THEN',
   '      WHEN ''metrics'' THEN coalesce((scope->>''olderThanDays'') ~ ''^[1-9][0-9]{1,2}$''
        AND (scope->>''olderThanDays'')::integer BETWEEN 27 AND 365 AND (scope->>''market'' IS NULL OR scope->>''market'' ~ ''^[A-Z]{2}$'')
        AND scope-''kind''-''olderThanDays''-''market''=''{}''::jsonb,false)
      WHEN ''visibility'' THEN'),
  ('jobs.automation_month_spent(jobs.automation_schedule,bigint,bigint)','IN (''tracking'',''links'',''visibility'')',
   'IN (''tracking'',''metrics'',''links'',''visibility'')'),
  ('jobs.claim_automation_slot(uuid,bigint,jsonb)','ELSIF s.tool_kind=''tracking'' THEN','ELSIF s.tool_kind IN (''tracking'',''metrics'') THEN'),
  ('jobs.guard_cloud_metrics()','<>''tracking'' OR session_user','NOT IN (''tracking'',''metrics'') OR session_user'),
  ('billing.cloud_quote_valid(jobs.keyword_order,bigint)','j.plan#>>''{quote,kind}''=''tracking'')',
   'j.plan#>>''{quote,kind}'' IN (''tracking'',''metrics''))'),
  -- An order belongs to a schedule of its own kind.
  ('jobs.keyword_access_valid(jobs.keyword_order)','AND tool_kind=''tracking'' AND','AND tool_kind=j.plan#>>''{quote,kind}'' AND'),
  ('jobs.admit_automation_tracking(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb)','BEGIN
 -- One run','BEGIN
 -- No figures are old enough. The date is done and cost nothing.
 IF s.tool_kind=''metrics'' AND tracking_plans=''[]''::jsonb AND NOT EXISTS(SELECT FROM jobs.metric_keywords(
    s.workspace_id,s.scope->>''market'',jobs.metric_schedule_before(s.scope,at_ms))) THEN
   UPDATE jobs.automation_run SET status=''completed'',finished_at=at_ms,
    summary=''{"delivered":0,"priceCents":0,"orders":0}'' WHERE id=rid;
   RETURN jobs.automation_decision(s,rid,''completed'')||''{"costCents":0}'';
 END IF;
 -- One run'),
  ('jobs.admit_automation_tracking(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb)','IS DISTINCT FROM ''tracking''',
   'IS DISTINCT FROM s.tool_kind'),
  ('jobs.admit_automation_tracking(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb)','      <>jsonb_array_length(tracking_plans) THEN',
   '      <>jsonb_array_length(tracking_plans)
    -- Only what the schedule itself names is bought.
    OR (s.tool_kind=''metrics'' AND EXISTS(SELECT i->>''id'' FROM jsonb_array_elements(tracking_plans) p(v),
        jsonb_array_elements(p.v#>''{quote,items}'') i EXCEPT SELECT m.id::text FROM jobs.metric_keywords(
        s.workspace_id,s.scope->>''market'',jobs.metric_schedule_before(s.scope,at_ms)) m)) THEN'),
  -- A run takes only what is old by then. The estimate stays the price of all of them.
  ('jobs.admit_automation_tracking(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb)','IF eff_cents<=2147483647 AND',
   'IF eff_cents<=2147483647 AND s.tool_kind=''tracking'' AND')) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',r.routine,left(r.old_text,40); END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;
