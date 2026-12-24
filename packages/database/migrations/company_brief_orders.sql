-- The call that writes the text about a company is paid like every other request
-- of the installation. This row says for which website and by whom, so the jobs
-- list and the field itself can show what it cost. The amounts stay in
-- app.provider_usage and are not kept twice.
CREATE TABLE jobs.company_brief (
 id uuid PRIMARY KEY REFERENCES app.provider_usage(id),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 actor text NOT NULL,
 automatic boolean NOT NULL,
 source text NOT NULL,
 result text,
 created_at bigint NOT NULL,
 CONSTRAINT company_brief_bound CHECK (
   source IN ('stored','address','document') AND (NOT automatic OR source='stored')
   AND (result IS NULL OR result IN ('ready','little','failed')))
);
CREATE INDEX company_brief_site ON jobs.company_brief(workspace_id,created_at);
CREATE INDEX company_brief_team ON jobs.company_brief(organization_id);
ALTER TABLE jobs.company_brief ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.company_brief FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.company_brief TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON jobs.company_brief FROM PUBLIC,cf_app,cf_worker;

-- Runs in the transaction of the reservation, under the rule of every purchase.
CREATE FUNCTION jobs.begin_company_brief(w uuid,ref uuid,starts_itself boolean,origin text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_module(w,'knowledge');
 PERFORM app.lock_purchase(w);
 INSERT INTO jobs.company_brief(id,workspace_id,organization_id,actor,automatic,source,created_at)
 SELECT u.id,w,app.config('org')::uuid,app.config('actor'),starts_itself,origin,u.created_at
 FROM app.provider_usage u WHERE u.id=ref AND u.kind='openrouter' AND u.cost_cents IS NULL;
 IF NOT FOUND THEN RAISE check_violation; END IF;
END $$;

-- What became of the call. The person may have lost the right to buy meanwhile.
CREATE FUNCTION jobs.finish_company_brief(w uuid,ref uuid,outcome text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE jobs.company_brief SET result=outcome
 WHERE id=ref AND workspace_id=w AND organization_id=app.config('org')::uuid AND actor=app.config('actor')
   AND result IS NULL AND app.module_site('knowledge',true)=w
$$;

-- What the calls of one website cost so far. One without a reliable amount
-- counts with its highest price. Null without a call.
CREATE FUNCTION jobs.company_brief_paid(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN count(*)>0 THEN jsonb_build_object('cents',sum(coalesce(u.cost_cents,u.maximum_cents)),
   'exact',bool_and(u.cost_cents IS NOT NULL)) END FROM jobs.company_brief b JOIN app.provider_usage u ON u.id=b.id
 WHERE app.module_site('knowledge',false)=w AND app.preferences(w)->>'canBuy'='true'
   AND b.workspace_id=w AND b.organization_id=app.config('org')::uuid
$$;
REVOKE ALL ON FUNCTION jobs.begin_company_brief(uuid,uuid,boolean,text),jobs.finish_company_brief(uuid,uuid,text),
  jobs.company_brief_paid(uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.begin_company_brief(uuid,uuid,boolean,text),jobs.finish_company_brief(uuid,uuid,text),
  jobs.company_brief_paid(uuid) TO cf_app;

-- One more kind of paid job, added to the current list and its rules. A call
-- without a reliable amount keeps its reservation and is shown as unresolved.
DO $$
DECLARE
 source text:=pg_get_functiondef('jobs.purchase_entries(uuid,uuid,boolean)'::regprocedure);
 last constant text:=$a$ OR (s.links AND j.kind='marketLinks'))$a$;
BEGIN
 IF cardinality(string_to_array(source,last))<>2 OR cardinality(string_to_array(source,'canBuy'))<>2
 THEN RAISE EXCEPTION 'Unexpected definition of jobs.purchase_entries'; END IF;
 EXECUTE replace(source,last,last||$b$
 UNION ALL
 SELECT b.id,'companyBrief',
   CASE WHEN u.cost_cents IS NOT NULL THEN CASE WHEN b.result IN ('ready','little') THEN 'completed' ELSE 'failed' END
     WHEN b.created_at>extract(epoch FROM statement_timestamp())*1000-300000 THEN 'running' ELSE 'unresolved' END,
   b.created_at,b.actor=s.actor,CASE WHEN b.automatic THEN 'automatic' ELSE 'manual' END,
   concat_ws(' ','Zusammenfassung der Website Website summary',CASE WHEN b.automatic THEN 'Automatisch Automatic' END),
   jsonb_build_object('channel','brief','source',b.source,'result',b.result,'priceVersion',NULL,
     'maximumCents',u.maximum_cents,'chargedCents',u.cost_cents,'finishedAt',u.settled_at),
   NULL::uuid,NULL::text,NULL::text
 FROM scope s JOIN jobs.company_brief b ON b.workspace_id=s.id AND b.organization_id=s.organization_id
 JOIN app.provider_usage u ON u.id=b.id
 WHERE app.module_site('knowledge',false)=s.id AND (selected IS NULL OR selected=b.id)$b$);
END $$;
