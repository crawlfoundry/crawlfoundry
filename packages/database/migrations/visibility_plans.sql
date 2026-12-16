ALTER TABLE data.visibility_plan FORCE ROW LEVEL SECURITY;
ALTER TABLE data.visibility_run FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.visibility_plan TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON data.visibility_run TO cf_migrate USING (true) WITH CHECK(true);

-- Consent covers one exact private prompt and its authority. A different
-- membership, workspace binding, module policy or restore requires new consent.
CREATE FUNCTION data.visibility_authority(w uuid,p uuid,subject text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(a.stamp,subject,p,d.version,i.modules_version,o.modules_version)::text,'UTF8')),'hex')
 FROM app.authority(subject,w) a
 JOIN app.membership m ON m.organization_id=a.org AND m.user_id=subject
 JOIN app.organization o ON o.id=a.org
 JOIN data.document d ON d.workspace_id=a.site AND d.id=p AND d.kind='prompt'
 CROSS JOIN app.installation i
 WHERE a.writable AND (m.role IN ('owner','admin') OR m.level='manage')
   AND 'visibility'=ANY(app.features()) AND NOT 'visibility'=ANY(i.disabled_modules||o.disabled_modules)
   AND i.epoch=app.config('epoch')::uuid
$$;

-- The caller of an interactive request must still be authorized. Scheduled
-- work never impersonates a session and may only claim an existing consent.
CREATE FUNCTION data.lock_visibility(w uuid,subject text,scheduled boolean) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR scheduled IS DISTINCT FROM (app.config('credential') IS NULL)
   THEN RAISE insufficient_privilege; END IF;
 IF NOT scheduled THEN
   PERFORM app.lock_module(w,'visibility');
   IF subject IS DISTINCT FROM app.config('actor') OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
     THEN RAISE insufficient_privilege; END IF;
   RETURN true;
 END IF;
 SELECT organization_id INTO team FROM app.workspace WHERE id=w;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM FROM app.membership WHERE organization_id=team AND user_id=subject FOR SHARE;
 PERFORM FROM app.workspace WHERE id=w AND organization_id=team FOR UPDATE;
 RETURN FOUND;
END $$;

CREATE FUNCTION data.visibility_origin(w uuid,doc uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN plan IS NULL THEN 'once' ELSE 'scheduled' END
 FROM data.visibility_run WHERE id=doc AND workspace_id=w AND w=app.module_site('visibility',false)
 AND finished_at IS NOT NULL AND failure IS NULL
$$;

CREATE FUNCTION data.visibility_status(w uuid,p uuid,configured text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('workspaceId',w,'prompt',p,'version',d.version,
   'canManage',app.preferences(w)->>'canManage'='true',
   'remainingToday',greatest(0,10-(SELECT count(*) FROM data.visibility_run
     WHERE workspace_id=w AND started_at>extract(epoch FROM statement_timestamp())*1000-86400000)),
   'plan',CASE WHEN v.version IS NOT NULL THEN jsonb_build_object(
     'version',v.version,'model',v.model,'days',v.interval_days,'remaining',v.remaining,'nextAt',v.next_at,
     'active',coalesce(v.next_at IS NOT NULL AND v.profile=configured AND v.authority=data.visibility_authority(w,p,v.actor),false)) END,
   'runs',coalesce((SELECT jsonb_agg(row_data ORDER BY started_at DESC) FROM (
     SELECT r.started_at,jsonb_build_object(
       'model',r.model,'at',r.started_at,'scheduled',r.plan IS NOT NULL,
       'state',CASE WHEN r.failure IS NOT NULL THEN r.failure
         WHEN r.finished_at IS NOT NULL THEN CASE WHEN a.id IS NULL THEN 'removed' ELSE 'completed' END
         WHEN r.started_at<=extract(epoch FROM statement_timestamp())*1000-60000 THEN 'interrupted'
         ELSE 'running' END,
       'answer',CASE WHEN r.finished_at IS NOT NULL AND r.failure IS NULL THEN a.id END) AS row_data
     FROM data.visibility_run r LEFT JOIN data.document a ON a.workspace_id=w AND a.id=r.id AND a.kind='answer'
     WHERE r.workspace_id=w AND r.prompt=p ORDER BY r.started_at DESC LIMIT 10
   ) recent),'[]'::jsonb))
 FROM data.document d LEFT JOIN data.visibility_plan v ON v.workspace_id=w AND v.prompt=p
 WHERE w=app.module_site('visibility',false) AND d.workspace_id=w AND d.id=p AND d.kind='prompt'
$$;

CREATE FUNCTION data.set_visibility_plan(w uuid,p uuid,revision integer,expected uuid,configured text,
 model_name text,days integer,runs integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.config('actor'); previous uuid; current_authority text;
BEGIN
 PERFORM data.lock_visibility(w,subject,false);
 SELECT version INTO previous FROM data.visibility_plan WHERE workspace_id=w AND prompt=p FOR UPDATE;
 IF previous IS DISTINCT FROM expected OR NOT EXISTS(
   SELECT FROM data.document WHERE workspace_id=w AND id=p AND kind='prompt' AND version=revision
     AND (runs=0 OR body->>'tracked'='true')) THEN RETURN false; END IF;
 IF runs=0 THEN
   UPDATE data.visibility_plan SET version=gen_random_uuid(),remaining=0,next_at=NULL
     WHERE workspace_id=w AND prompt=p AND version=expected;
   IF NOT FOUND THEN RETURN false; END IF;
 ELSE
   current_authority:=data.visibility_authority(w,p,subject);
   IF current_authority IS NULL OR configured IS NULL OR model_name IS NULL OR
      days NOT IN (1,7) OR runs NOT BETWEEN 1 AND 30 THEN RAISE insufficient_privilege; END IF;
   INSERT INTO data.visibility_plan(workspace_id,prompt,actor,authority,profile,model,interval_days,remaining,next_at)
   VALUES(w,p,subject,current_authority,configured,model_name,days,runs,
     floor(extract(epoch FROM clock_timestamp())*1000)::bigint+days*86400000)
   ON CONFLICT(workspace_id,prompt) DO UPDATE SET version=excluded.version,actor=excluded.actor,
     authority=excluded.authority,profile=excluded.profile,model=excluded.model,interval_days=excluded.interval_days,
     remaining=excluded.remaining,next_at=excluded.next_at;
 END IF;
 PERFORM app.changed(w);
 RETURN true;
END $$;

GRANT EXECUTE ON FUNCTION data.visibility_origin(uuid,uuid),data.visibility_status(uuid,uuid,text),
 data.set_visibility_plan(uuid,uuid,integer,uuid,text,text,integer,integer) TO cf_app;
