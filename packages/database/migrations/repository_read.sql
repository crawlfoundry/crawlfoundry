-- One five-minute, non-renewable approval per manual start. Only the worker
-- receives the random grant id. The interactive caller only gets the expiry.
ALTER TABLE jobs.repository_read FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.repository_read TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON jobs.repository_read FROM PUBLIC,cf_worker,cf_app;

CREATE FUNCTION app.grant_repository_read(w uuid,task uuid,wake uuid,repo_id bigint,rev integer,sha text,requested jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 team uuid:=app.config('org')::uuid; root_path text; files text[]; brief integer; gen integer;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.repository_settings(w);
 IF NOT jobs.lock_platform(team) OR sha IS NULL OR sha !~ '^[0-9a-f]{40}$' OR sha=repeat('0',40)
    OR jsonb_typeof(requested) IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
 IF jsonb_array_length(requested) NOT BETWEEN 1 AND 16
    OR EXISTS(SELECT FROM jsonb_array_elements(requested) v WHERE jsonb_typeof(v)<>'string')
    THEN RETURN NULL; END IF;
 SELECT c.root INTO root_path FROM app.repository_connection c
   WHERE c.workspace_id=w AND c.organization_id=team AND c.enabled
     AND c.repository_id=repo_id AND c.revision=rev FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 files:=ARRAY(SELECT jsonb_array_elements_text(requested));
 IF cardinality(files)<>(SELECT count(DISTINCT lower(path)) FROM unnest(files) path)
    OR EXISTS(SELECT FROM unnest(files) path WHERE
      length(path)>240 OR strpos(path,'..')>0 OR (root_path<>'' AND NOT starts_with(path,root_path||'/'))
      OR path COLLATE "C" !~ '^(?:[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}/){0,7}[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}\.(?:html?|css|m?js|jsx|tsx?|mdx?|vue|svelte|astro|txt)$'
      OR path COLLATE "C" ~* '(^|[/._-])(env|secrets?|credentials?|tokens?|private|passwords?|keys?|config|auth|id_rsa)([/._-]|$)')
    THEN RETURN NULL; END IF;

 -- Queued runs first claim generation 1. An approval for a live run must
 -- never carry over to another delivery, task or assignment.
 SELECT b.version,greatest(1,r.generation) INTO brief,gen FROM jobs.task_wake k
 JOIN app.agent a ON a.id=k.target_agent AND a.organization_id=team AND (a.workspace_id IS NULL OR a.workspace_id=w)
 JOIN data.work_package p ON p.workspace_id=w AND p.id=task
 JOIN LATERAL (SELECT version,agent_id FROM data.work_brief WHERE workspace_id=w AND package_id=task
   ORDER BY version DESC LIMIT 1) b ON b.agent_id=a.id
 LEFT JOIN jobs.agent_run r ON r.id=k.run_id
 WHERE k.id=wake AND k.organization_id=team AND k.workspace_id=w AND k.package_id=task
   AND k.by_actor='user:'||app.config('actor') AND k.reason='user_start_now' AND k.maximum_cents>0
   AND (k.state='open' OR (k.state='taken' AND r.runner='platform' AND r.failure IS NULL
     AND r.wake_id=k.id AND r.organization_id=team AND r.workspace_id=w AND r.package_id=task
     AND r.agent_id=a.id AND r.brief_version=b.version AND r.maximum_cents>0
     AND (r.state='queued' OR (r.state='running' AND r.lease_until>at_ms))))
   AND a.role='maker' AND a.state='active' AND p.decision IS NULL
   AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w
     AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL)
 FOR SHARE OF k;
 IF NOT FOUND THEN RETURN NULL; END IF;
 INSERT INTO jobs.repository_read(wake_id,access_stamp,brief_version,repository_id,revision,commit_sha,paths,
   granted_at,expires_at,generation)
 VALUES (wake,app.config('stamp'),brief,repo_id,rev,sha,files,at_ms,at_ms+300000,gen)
 ON CONFLICT(wake_id) DO NOTHING;
 RETURN (SELECT expires_at FROM jobs.repository_read WHERE wake_id=wake AND generation=gen
    AND access_stamp=app.config('stamp') AND brief_version=brief AND repository_id=repo_id
    AND revision=rev AND commit_sha=sha AND paths=files AND revoked_at IS NULL AND expires_at>at_ms);
END $$;

CREATE FUNCTION app.revoke_repository_read(w uuid,task uuid,wake uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.repository_settings(w);
 UPDATE jobs.repository_read g SET revoked_at=coalesce(g.revoked_at,floor(extract(epoch FROM clock_timestamp())*1000))
 FROM jobs.task_wake k WHERE k.id=wake AND k.id=g.wake_id AND k.workspace_id=w AND k.package_id=task
   AND k.organization_id=app.config('org')::uuid;
 RETURN FOUND;
END $$;

-- Private. The caller locks the run and verifies the current delivery.
-- The agent and local file broker must agree on every field of the permit.
CREATE FUNCTION jobs.repository_permit(r jobs.agent_run) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g jobs.repository_read; binding app.repository_connection;
BEGIN
 IF NOT jobs.sandbox_allowed(r) THEN RETURN NULL; END IF;
 SELECT * INTO binding FROM app.repository_connection c WHERE c.workspace_id=r.workspace_id
   AND c.organization_id=r.organization_id AND c.enabled FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT grant_row.* INTO g FROM jobs.repository_read grant_row
 JOIN jobs.task_wake k ON k.id=grant_row.wake_id
 JOIN LATERAL app.authority(substr(k.by_actor,6),k.workspace_id) s ON s.stamp=grant_row.access_stamp
 WHERE grant_row.wake_id=r.wake_id AND grant_row.generation=r.generation
   AND grant_row.brief_version=r.brief_version AND grant_row.repository_id=binding.repository_id
   AND grant_row.revision=binding.revision AND grant_row.revoked_at IS NULL
   AND (grant_row.run_id IS NULL OR grant_row.run_id=r.id)
 FOR UPDATE OF grant_row;
 IF NOT FOUND OR least(g.expires_at,r.lease_until)<=extract(epoch FROM clock_timestamp())*1000 THEN RETURN NULL; END IF;
 IF g.run_id IS NULL THEN UPDATE jobs.repository_read SET run_id=r.id WHERE wake_id=r.wake_id; END IF;
 RETURN jsonb_build_object('runId',r.id,'generation',r.generation,'grantId',g.grant_id,'expiresAt',g.expires_at,
   'organizationId',r.organization_id,'workspaceId',r.workspace_id,'packageId',r.package_id,
   'repositoryId',g.repository_id,'revision',g.revision,'commit',g.commit_sha,'paths',g.paths);
END $$;

CREATE FUNCTION jobs.authorize_repository_read(run uuid,gen integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_agent' THEN RAISE insufficient_privilege; END IF;
 RETURN jobs.repository_permit(jobs.agent_lease(run,gen));
END $$;

-- Local broker only. A matching, worker-issued capability permits one fetch.
-- Revalidate after the fetch without retaining a database lock during I/O.
CREATE FUNCTION app.repository_read_files(permit jsonb,claim boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR app.config('actor') IS NOT NULL
    OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT a.* INTO r FROM jobs.agent_run a JOIN jobs.repository_read g ON g.run_id=a.id AND g.wake_id=a.wake_id
 WHERE g.grant_id=(permit->>'grantId')::uuid AND a.id=(permit->>'runId')::uuid
   AND a.state='running' AND a.generation=(permit->>'generation')::integer AND a.generation=g.generation
   AND (g.claimed_at IS NULL)=claim FOR SHARE OF a;
 IF NOT FOUND OR jobs.repository_permit(r) IS DISTINCT FROM permit THEN RETURN NULL; END IF;
 IF claim THEN
   UPDATE jobs.repository_read SET claimed_at=floor(extract(epoch FROM clock_timestamp())*1000)
    WHERE wake_id=r.wake_id AND claimed_at IS NULL;
   IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 RETURN app.repository_binding(r.workspace_id);
END $$;

REVOKE ALL ON FUNCTION jobs.repository_permit(jobs.agent_run),jobs.authorize_repository_read(uuid,integer),
 app.grant_repository_read(uuid,uuid,uuid,bigint,integer,text,jsonb),app.revoke_repository_read(uuid,uuid,uuid),
 app.repository_read_files(jsonb,boolean) FROM PUBLIC,cf_worker,cf_app;
GRANT EXECUTE ON FUNCTION app.grant_repository_read(uuid,uuid,uuid,bigint,integer,text,jsonb),
 app.revoke_repository_read(uuid,uuid,uuid),app.repository_read_files(jsonb,boolean) TO cf_app;
