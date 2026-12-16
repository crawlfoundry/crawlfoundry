-- A private template does not confer authority and is never read by the scheduler.
ALTER TABLE app.audit_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.audit_preferences TO cf_migrate USING (true) WITH CHECK(true);

CREATE FUNCTION app.clear_audit_preferences() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM app.audit_preferences WHERE workspace_id=OLD.id;
 RETURN NULL;
END $$;
CREATE TRIGGER clear_audit_preferences AFTER UPDATE OF organization_id,customer_id,domain ON app.workspace
 FOR EACH ROW WHEN ((OLD.organization_id,OLD.customer_id,OLD.domain)
   IS DISTINCT FROM (NEW.organization_id,NEW.customer_id,NEW.domain))
 EXECUTE FUNCTION app.clear_audit_preferences();

CREATE FUNCTION app.save_audit_preferences(w uuid,expected int,config jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE rule jsonb;
BEGIN
 PERFORM app.lock_management(w,false);
 IF (config ?& ARRAY['profiles','alerts'] AND config-ARRAY['profiles','alerts','seriesAlerts']='{}'
     AND jsonb_typeof(config->'profiles')='array' AND jsonb_array_length(config->'profiles')<=5
     AND expected BETWEEN 0 AND 2147483646
     AND octet_length(config::text)<=16384) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(config->'profiles') p WHERE
   (jsonb_typeof(p)='object' AND p-ARRAY['name','pageLimit','scope','sitemap','render']='{}'
    AND jsonb_typeof(p->'name')='string' AND length(btrim(p->>'name')) BETWEEN 1 AND 60
    AND jsonb_typeof(p->'pageLimit')='number' AND p->>'pageLimit' ~ '^([1-9]|1[0-9]|2[0-5])$'
    AND (NOT p ? 'render' OR (p->'render'='true' AND (p->>'pageLimit')::int<=3))
    AND (NOT p ? 'sitemap' OR p->'sitemap'='true')
    AND (NOT p ? 'scope' OR (jsonb_typeof(p->'scope')='object' AND p->'scope'<>'{}'
         AND (p->'scope')-ARRAY['include','exclude','maxDepth']='{}'))
    AND (NOT p ?| ARRAY['sitemap','scope'] OR p->'pageLimit'<>'1')) IS NOT TRUE)
 THEN RAISE insufficient_privilege; END IF;
 FOREACH rule IN ARRAY ARRAY[config->'alerts',coalesce(config->'seriesAlerts',config->'alerts')] LOOP
   IF (jsonb_typeof(rule)='object'
       AND rule-ARRAY['enabled','triggers','recipients','severity','threshold']='{}'
       AND jsonb_typeof(rule->'enabled')='boolean' AND rule->>'severity' IN ('error','warning')
       AND rule->>'recipients' IN ('managers','editors','members')
       AND jsonb_typeof(rule->'threshold')='number' AND rule->>'threshold' ~ '^([1-9][0-9]{0,3}|10000)$'
       AND jsonb_typeof(rule->'triggers')='array'
       AND rule->'triggers' <@ '["failed","cancelled","partial","schedule","findings"]'::jsonb
       AND jsonb_array_length(rule->'triggers') BETWEEN (rule->>'enabled')::boolean::int AND 5)
     IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 END LOOP;
 -- lock_management locks the workspace even on the first write.
 IF expected IS DISTINCT FROM coalesce((SELECT revision FROM app.audit_preferences WHERE workspace_id=w),0)
 THEN RETURN false; END IF;
 INSERT INTO app.audit_preferences(workspace_id,revision,options) VALUES(w,expected+1,config)
 ON CONFLICT(workspace_id) DO UPDATE SET revision=excluded.revision,options=excluded.options;
 PERFORM app.changed(w);
 RETURN true;
END $$;

-- Evaluate the current member's rules at read time. No recipients, delivery queue,
-- second copy of the findings, or provider credentials are stored with an alert.
CREATE FUNCTION app.read_audit_preferences(w uuid)
RETURNS TABLE(manager boolean,settings jsonb,notices jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE site record; config jsonb;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.permits(w,false) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT org,customer,writable INTO STRICT site FROM app.sites(w);
 manager:=(app.preferences(w)->>'canManage')::boolean;
 SELECT options||jsonb_build_object('revision',revision) INTO config FROM app.audit_preferences
 WHERE workspace_id=w;
 IF manager THEN settings:=config; END IF;
 notices:='[]';
 IF config IS NULL THEN RETURN NEXT; RETURN; END IF;

 WITH rules AS (
   SELECT * FROM (VALUES (false,config->'alerts'),
     (true,coalesce(config->'seriesAlerts',config->'alerts'))) AS choice(scheduled,rule)
   WHERE rule->'enabled'='true' AND (manager OR rule->>'recipients'='members'
     OR (site.writable AND rule->>'recipients'='editors'))
 ), runs AS (
   SELECT j.id,j.status,j.created_at,s.planned_at,r.rule
   FROM jobs.operation j LEFT JOIN jobs.public_https_slot s ON s.operation_id=j.id
   JOIN rules r ON r.scheduled=(s.id IS NOT NULL)
   WHERE j.workspace_id=w AND j.organization_id=site.org AND j.customer_id=site.customer
     AND j.status IN ('completed','failed','blocked','unresolved','cancelled')
   ORDER BY j.created_at DESC,j.id DESC LIMIT 100
 ), issues AS (
   SELECT j.id,coalesce(a.checked_at,j.created_at) AS instant,j.planned_at,
     CASE WHEN j.status<>'completed' THEN j.status END AS state,j.id AS op,a.id AS audit,
     e.kind,e.amount,CASE WHEN e.kind='findings' THEN j.rule->>'severity' END AS severity
   FROM runs j LEFT JOIN data.audit a ON a.workspace_id=w AND a.operation_id=j.id AND j.status='completed'
   CROSS JOIN LATERAL (VALUES
     ('failed',j.status IN ('failed','blocked','unresolved'),NULL::int),
     ('cancelled',j.status='cancelled',NULL),
     ('partial',a.coverage='partial',NULL),
     ('findings',a.id IS NOT NULL,
       a.finding_count-CASE WHEN j.rule->>'severity'='error' THEN a.warning_count ELSE 0 END)
   ) e(kind,active,amount)
   WHERE e.active AND j.rule->'triggers' ? e.kind
     AND (e.amount IS NULL OR e.amount>=(j.rule->>'threshold')::int)
   UNION ALL
   -- A missed or denied slot has no operation to inspect. Identify the slot itself.
   SELECT s.id,s.finished_at,s.planned_at,s.state,NULL,NULL,'schedule',NULL,NULL
   FROM app.public_https_approval g JOIN jobs.public_https_slot s ON s.approval_id=g.id
   JOIN rules r ON r.scheduled AND r.rule->'triggers' ? 'schedule'
   WHERE g.workspace_id=w AND g.organization_id=site.org AND g.customer_id=site.customer
     AND s.state IN ('missed','failed','blocked')
 ), latest AS (
   SELECT * FROM issues ORDER BY instant DESC,id,kind LIMIT 20
 )
 SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
   'id',kind||':'||id,'kind',kind,'at',instant,'scheduled',planned_at IS NOT NULL,
   'plannedAt',planned_at,'operationId',op,'auditId',audit,'state',state,
   'count',amount,'severity',severity)) ORDER BY instant DESC,id,kind),'[]') INTO notices FROM latest;
 RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION app.clear_audit_preferences(),app.save_audit_preferences(uuid,int,jsonb),
 app.read_audit_preferences(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_audit_preferences(uuid,int,jsonb),
 app.read_audit_preferences(uuid) TO cf_app;
