-- The optional login is provisioned separately. Shared installations and restores
-- must migrate without CREATEROLE or a pre-existing cluster login.
ALTER TABLE pgboss.job_common ENABLE ROW LEVEL SECURITY;
CREATE POLICY delivery_services ON pgboss.job_common TO cf_app,cf_worker USING (true);
CREATE POLICY agent_delivery ON pgboss.job_common
 USING (current_user='cf_agent' AND name='agent-v1')
 WITH CHECK (current_user='cf_agent' AND name='agent-v1');

CREATE OR REPLACE FUNCTION data.worker_only() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_worker','cf_agent') OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
END $$;

-- Keep the existing price, limit and measurement logic. Abort on unexpected predecessors.
DO $$
DECLARE source text;
BEGIN
 source:=pg_get_functiondef('data.measure_search(uuid,text[],bigint,bigint)'::regprocedure);
 IF position('session_user=''cf_worker''' in source)=0 THEN RAISE EXCEPTION 'Unexpected measurement guard'; END IF;
 EXECUTE replace(source,'session_user=''cf_worker''',$guard$(session_user='cf_worker' OR
   (session_user='cf_agent' AND EXISTS (SELECT FROM data.impact_measurement m
     WHERE m.workspace_id=w AND m.state='measuring' AND m.live_at=from_ms AND m.due_at=to_ms
       AND m.due_at<=extract(epoch FROM statement_timestamp())*1000 AND $2 <@ m.pages)))$guard$);
 source:=pg_get_functiondef('jobs.agent_price(uuid)'::regprocedure);
 IF position('WHERE s.id=w' in source)=0 THEN RAISE EXCEPTION 'Unexpected price scope'; END IF;
 EXECUTE replace(source,'WHERE s.id=w',$guard$WHERE s.id=w AND (session_user<>'cf_agent' OR
   (app.agents_enabled(s.organization_id) AND EXISTS (SELECT FROM app.agent a
     WHERE a.organization_id=s.organization_id AND (a.workspace_id IS NULL OR a.workspace_id=w)
       AND a.state='active')))$guard$);
 -- Only jobs.reserve_agent_call has permission to call this on behalf of cf_agent.
 source:=pg_get_functiondef('app.reserve_provider_usage(text,uuid,integer)'::regprocedure);
 IF position('session_user NOT IN (''cf_app'',''cf_worker'')' in source)=0 THEN RAISE EXCEPTION 'Unexpected reservation guard'; END IF;
 EXECUTE replace(source,'session_user NOT IN (''cf_app'',''cf_worker'')',
   '(session_user NOT IN (''cf_app'',''cf_worker'') AND NOT (session_user=''cf_agent'' AND k IS NOT DISTINCT FROM ''openrouter''))');
END $$;

CREATE OR REPLACE FUNCTION app.provider_runtime() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker','cf_agent') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('kind',p.kind,'version',p.version,'settings',
   CASE WHEN session_user='cf_agent' AND p.kind='dataforseo' THEN p.settings || '{"login":"withheld"}'::jsonb ELSE p.settings END,
   -- openProfile needs a presence marker to use the rate card without opening a credential.
   'sealed',CASE WHEN session_user<>'cf_agent' OR p.kind='openrouter' THEN p.sealed ELSE 'withheld' END,
   'grantId',p.grant_id,'priceVersion',p.price_version,'validUntil',p.valid_until) ORDER BY p.kind)
   FROM app.provider_setting p WHERE session_user<>'cf_agent' OR p.kind IN ('openrouter','dataforseo')),'[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION app.settle_provider_usage(ref uuid,cost integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker','cf_agent') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF cost IS NULL OR cost NOT BETWEEN 0 AND 100000000 THEN RETURN false; END IF;
 UPDATE app.provider_usage u SET cost_cents=cost,settled_at=floor(extract(epoch FROM clock_timestamp())*1000)
 WHERE u.id=$1 AND u.cost_cents IS NULL AND (session_user<>'cf_agent' OR
   (u.kind='openrouter' AND cost<=u.maximum_cents AND EXISTS (SELECT FROM billing.agent_dispatch d WHERE d.ref=u.id)));
 RETURN FOUND;
END $$;
