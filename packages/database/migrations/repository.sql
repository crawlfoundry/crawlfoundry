-- Repository publication is an effect receipt for an existing proposal (ADR 0012).
-- No browser, agent or worker can read the tables or insert an approval directly.
DO $$
DECLARE relation regclass;
BEGIN
 FOREACH relation IN ARRAY ARRAY[
   'app.repository_installation','app.repository_connection','data.repository_publication'
 ]::regclass[] LOOP
   EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',relation);
   EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',relation);
   EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',relation);
 END LOOP;
END $$;

-- Private projection shared by the publication service and the scoped sandbox read.
CREATE FUNCTION app.repository_binding(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('organizationId',r.organization_id,'workspaceId',w,
   'installationId',r.installation_id,'repositoryId',r.repository_id,'owner',r.owner,
   'repo',r.repo,'baseBranch',r.base_branch,'root',r.root,'access',r.access,'revision',r.revision)
 FROM app.repository_connection r JOIN app.workspace s ON s.id=r.workspace_id AND s.organization_id=r.organization_id
 WHERE r.workspace_id=w AND r.enabled
$$;

CREATE FUNCTION app.repository_settings(w uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_module(w,'agents');
 PERFORM app.lock_management(w,false);
 IF NOT EXISTS(SELECT FROM data.work_members(w) m WHERE m.mine AND m.manager)
 THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('workspaceId',w,'connection',app.repository_binding(w),
   'revision',coalesce((SELECT revision FROM app.repository_connection WHERE workspace_id=w),0));
END $$;

CREATE FUNCTION app.set_repository(w uuid,expected integer,settings jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE previous jsonb:=app.repository_settings(w); team uuid:=app.config('org')::uuid;
 installation bigint:=(settings->>'installationId')::bigint;
BEGIN
 IF expected IS DISTINCT FROM (previous->>'revision')::integer THEN RETURN NULL; END IF;
 IF settings IS NULL THEN
   UPDATE app.repository_connection SET enabled=false,revision=revision+1
     WHERE workspace_id=w AND organization_id=team AND enabled;
   IF NOT FOUND THEN RETURN NULL; END IF;
 ELSE
   IF (settings->>'organizationId')::uuid IS DISTINCT FROM team OR (settings->>'workspaceId')::uuid IS DISTINCT FROM w
      OR (settings->>'revision')::integer IS DISTINCT FROM expected+1 THEN RAISE insufficient_privilege; END IF;
   INSERT INTO app.repository_installation(installation_id,organization_id)
     VALUES(installation,team) ON CONFLICT DO NOTHING;
   IF NOT EXISTS(SELECT FROM app.repository_installation WHERE installation_id=installation AND organization_id=team)
   THEN RAISE insufficient_privilege; END IF;
   INSERT INTO app.repository_connection(workspace_id,organization_id,installation_id,repository_id,owner,repo,
     base_branch,root,access,enabled,revision)
   VALUES(w,team,installation,(settings->>'repositoryId')::bigint,settings->>'owner',settings->>'repo',
     settings->>'baseBranch',settings->>'root',settings->>'access',true,expected+1)
   ON CONFLICT(workspace_id) DO UPDATE SET installation_id=excluded.installation_id,repository_id=excluded.repository_id,
     owner=excluded.owner,repo=excluded.repo,base_branch=excluded.base_branch,root=excluded.root,
     access=excluded.access,enabled=true,revision=excluded.revision
   WHERE app.repository_connection.organization_id=team;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 -- Never discard an uncertain receipt. No new effect may use the old revision.
 WITH revoked AS (
   UPDATE data.repository_publication SET state='stale' WHERE workspace_id=w AND state IN ('review','draft')
   RETURNING proposal_id
 ) UPDATE data.change_proposal SET approved_by=NULL,approved_at=NULL
   WHERE workspace_id=w AND state='ready' AND id IN (SELECT proposal_id FROM revoked);
 PERFORM app.changed(w);
 RETURN app.repository_settings(w);
END $$;

CREATE FUNCTION data.repository_context(w uuid,task uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE binding jsonb:=app.repository_settings(w)->'connection'; p data.work_package; c data.change_proposal;
 receipt data.repository_publication; scope_hash text; host text; run_version jsonb; metric data.data_evidence;
BEGIN
 IF binding->>'access' IS NULL OR binding->>'access'='read' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND OR data.withheld_work(w,task)
   OR EXISTS(SELECT FROM data.work_dismissal WHERE workspace_id=w AND fingerprint=p.fingerprint AND revoked_at IS NULL)
 THEN RETURN NULL; END IF;
 -- Preserve the existing assignment and evidence boundaries of data.change_work.
 IF p.assignee IS NOT NULL AND NOT EXISTS(SELECT FROM data.work_context(w,task) m
   WHERE (m.assignment->>'mine')::boolean AND m.assignment->>'approvedAt' IS NOT NULL)
 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO metric FROM data.data_evidence WHERE workspace_id=w AND package_id=task AND baseline;
 IF FOUND THEN
   PERFORM app.lock_module(w,data.data_feature(metric.source));
   IF metric.expires_at<=extract(epoch FROM clock_timestamp())*1000 THEN RETURN NULL; END IF;
 ELSIF EXISTS(SELECT FROM data.search_evidence WHERE workspace_id=w AND package_id=task) THEN
   PERFORM app.lock_module(w,'googleSearch');
   IF NOT EXISTS(SELECT FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=task AND e.baseline
     AND e.snapshot IS NOT NULL AND e.expires_at>extract(epoch FROM clock_timestamp())*1000
     AND e.binding=(SELECT data.search_binding(s) FROM data.measurement_source s
       WHERE s.workspace_id=w AND s.feature='googleSearch' AND s.organization_id=app.config('org')::uuid))
   THEN RETURN NULL; END IF;
 ELSIF EXISTS(SELECT FROM data.evidence WHERE workspace_id=w AND package_id=task AND baseline
   AND (snapshot IS NULL OR expires_at<=extract(epoch FROM clock_timestamp())*1000))
 THEN RETURN NULL; END IF;
 SELECT * INTO c FROM data.change_proposal WHERE workspace_id=w AND package_id=task AND state IN ('ready','approved') FOR UPDATE;
 IF NOT FOUND OR c.brief_version IS DISTINCT FROM
   (SELECT max(version) FROM data.work_brief WHERE workspace_id=w AND package_id=task) THEN RETURN NULL; END IF;
 SELECT s.domain,jsonb_build_array(r.generation,r.input_digest,r.agent_id,r.actor,r.grant_id)
   INTO host,run_version FROM app.workspace s JOIN jobs.agent_run r ON r.workspace_id=s.id
   AND r.organization_id=s.organization_id AND r.customer_id=s.customer_id
   WHERE s.id=w AND r.id=c.run_id AND r.package_id=task;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO receipt FROM data.repository_publication
   WHERE workspace_id=w AND proposal_id=c.id AND state<>'stale' FOR UPDATE;
 IF (c.state='approved' AND receipt.state IS DISTINCT FROM 'verified')
   OR (p.decision IS NOT NULL AND NOT (p.decision='applied' AND coalesce(receipt.state IN ('merged','verified'),false)))
   OR EXISTS(SELECT FROM data.repository_publication r JOIN data.change_proposal old ON old.id=r.proposal_id
     WHERE r.workspace_id=w AND old.package_id=task AND old.id<>c.id AND r.state IN ('draft_pending','merge_pending','merged'))
 THEN RETURN NULL; END IF;
 scope_hash:=encode(sha256(convert_to(jsonb_build_array(binding,task,host,p.fingerprint,p.assignee,p.approved_by,p.approved_at,
   c.id,c.run_id,run_version,c.actor,c.brief_version,c.instruction,c.summary,c.created_at)::text,'UTF8')),'hex');
 RETURN jsonb_build_object('connection',binding,'domain',host,'packageId',task,'proposalId',c.id,'runId',c.run_id,
   'summary',c.summary,'instruction',c.instruction,'digest',scope_hash,
   'publication',CASE WHEN receipt.operation_key IS NOT NULL THEN jsonb_build_object(
     'state',receipt.state,'operationKey',receipt.operation_key,'expiresAt',receipt.expires_at,
     'base',receipt.base_sha,'head',receipt.head_sha,'diffDigest',receipt.diff_digest,'ticketHash',receipt.ticket_hash,
     'pullNumber',receipt.pull_number,'previewId',receipt.preview_id,'mergeCommit',receipt.merge_commit,
     'recoverable',receipt.connection_revision=(binding->>'revision')::integer AND receipt.proposal_digest=scope_hash
       AND receipt.state IN ('draft_pending','merge_pending','merged','verified'),
     'current',receipt.reviewer=app.config('actor') AND receipt.access_stamp=app.config('stamp')
       AND receipt.connection_revision=(binding->>'revision')::integer AND receipt.proposal_digest=scope_hash)
   END);
END $$;

-- A manual instruction approval must not finish an in-flight publication.
CREATE FUNCTION data.guard_publication() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.state='approved' AND EXISTS(SELECT FROM data.repository_publication
   WHERE workspace_id=NEW.workspace_id AND proposal_id=NEW.id AND state NOT IN ('verified','stale'))
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER publication_result BEFORE UPDATE OF state ON data.change_proposal
 FOR EACH ROW EXECUTE FUNCTION data.guard_publication();

-- Compare the operation and its prior phase while holding the same workspace,
-- package and proposal locks as the interactive command. Commit pending BEFORE
-- any network write. A pending phase has only a read-only reconciliation path.
CREATE FUNCTION data.repository_move(w uuid,task uuid,expected text,prior uuid,phase text,event jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ctx jsonb:=data.repository_context(w,task); prev jsonb:=ctx->'publication';
 proposal uuid:=(ctx->>'proposalId')::uuid; run uuid:=(ctx->>'runId')::uuid;
 moment bigint:=floor(extract(epoch FROM clock_timestamp())*1000); actor_ref text:='user:'||app.config('actor');
 target text:=event->>'state'; note text; kind text:='decided'; notified boolean:=false;
BEGIN
 IF ctx IS NULL OR expected IS DISTINCT FROM ctx->>'digest' OR prior IS DISTINCT FROM (prev->>'operationKey')::uuid
   OR phase IS DISTINCT FROM prev->>'state' OR target IS NULL THEN RETURN false; END IF;
 IF target='review' THEN
   IF (phase IS NOT NULL AND phase NOT IN ('review','draft'))
     OR (event->>'expiresAt')::bigint NOT BETWEEN moment+1 AND moment+86400000 THEN RETURN false; END IF;
   UPDATE data.repository_publication SET state='stale' WHERE operation_key=prior AND workspace_id=w;
   UPDATE data.change_proposal SET approved_by=NULL,approved_at=NULL WHERE workspace_id=w AND id=proposal AND state='ready';
   INSERT INTO data.repository_publication(operation_key,workspace_id,proposal_id,proposal_digest,connection_revision,
     reviewer,access_stamp,ticket_hash,expires_at,base_sha,head_sha,diff_digest,state,pull_number)
   VALUES((event->>'operationKey')::uuid,w,proposal,expected,(ctx->'connection'->>'revision')::integer,
     app.config('actor'),app.config('stamp'),event->>'ticketHash',(event->>'expiresAt')::bigint,
     event->>'base',event->>'head',event->>'diffDigest',target,(event->>'pullNumber')::bigint);
 ELSE
   -- A new manager can recover evidence, never use a previous manager's
   -- approval to dispatch a new effect or retry a pending one.
   IF prior IS NULL OR NOT ((prev->>'current')::boolean OR
     ((prev->>'recoverable')::boolean AND (phase,target) IN
       (('draft_pending','draft'),('merge_pending','merged'),('merged','verified'))))
   THEN RETURN false; END IF;
   IF target='stale' AND phase IN ('review','draft','draft_pending','merge_pending') THEN
     UPDATE data.change_proposal SET approved_by=NULL,approved_at=NULL WHERE workspace_id=w AND id=proposal AND state='ready';
     note:='Publication needs review'; kind:='waitingForUser';
   ELSIF phase='review' AND target=(CASE WHEN prev->>'pullNumber' IS NULL THEN 'draft_pending' ELSE 'draft' END) THEN
     IF event->>'ticketHash' IS DISTINCT FROM prev->>'ticketHash' OR moment>=(prev->>'expiresAt')::bigint
     THEN RETURN false; END IF;
     UPDATE data.change_proposal SET approved_by=actor_ref,approved_at=moment
       WHERE workspace_id=w AND id=proposal AND state='ready' AND approved_at IS NULL;
     IF NOT FOUND THEN RETURN false; END IF;
     note:='Publication approved';
   ELSIF phase='draft_pending' AND target='draft' THEN
     IF (event->>'pullNumber')::bigint IS NULL THEN RETURN false; END IF;
     note:='Draft opened'; kind:='worked';
   ELSIF phase='draft' AND target='merge_pending' THEN
     IF ctx->'connection'->>'access'<>'merge' OR moment>=(prev->>'expiresAt')::bigint
       OR (event->>'previewId')::bigint IS NULL OR (event->>'previewId')::bigint<=0 THEN RETURN false; END IF;
   ELSIF phase='merge_pending' AND target='merged' THEN
     IF event->>'mergeCommit' IS NULL OR ctx->'connection'->>'access'<>'merge' THEN RETURN false; END IF;
     IF EXISTS(SELECT FROM data.data_evidence WHERE workspace_id=w AND package_id=task) THEN
       IF data.change_data_work(w,task,'applied',(SELECT revision FROM app.workspace WHERE id=w))
          IS DISTINCT FROM task::text THEN RETURN false; END IF;
       notified:=true;
     ELSIF EXISTS(SELECT FROM data.evidence WHERE workspace_id=w AND package_id=task)
       OR EXISTS(SELECT FROM data.search_evidence WHERE workspace_id=w AND package_id=task) THEN
       IF data.change_work(w,task,'applied',NULL,(SELECT revision FROM app.workspace WHERE id=w))
          IS DISTINCT FROM task::text THEN RETURN false; END IF;
       notified:=true;
     ELSE
       -- Agent-created tasks have no externally owned baseline.
       UPDATE data.work_package SET decision='applied',decided_by=app.config('actor'),decided_at=moment
         WHERE workspace_id=w AND id=task AND decision IS NULL;
       IF NOT FOUND THEN RETURN false; END IF;
     END IF;
     note:='Merged, awaiting deployment'; kind:='worked';
   ELSIF phase='merged' AND target='verified' THEN
     IF (event->>'deploymentId')::bigint IS NULL OR (event->>'deploymentId')::bigint<=0 THEN RETURN false; END IF;
     note:='Live site rechecked'; kind:='checked';
   ELSE RETURN false;
   END IF;
   UPDATE data.repository_publication SET state=target,
     pull_number=CASE WHEN phase='draft_pending' AND target='draft' THEN (event->>'pullNumber')::bigint ELSE pull_number END,
     preview_id=CASE WHEN target='merge_pending' THEN (event->>'previewId')::bigint ELSE preview_id END,
     merge_commit=CASE WHEN target='merged' THEN event->>'mergeCommit' ELSE merge_commit END,
     deployment_id=CASE WHEN target='verified' THEN (event->>'deploymentId')::bigint ELSE deployment_id END,
     checked_at=CASE WHEN target='verified' THEN moment ELSE checked_at END
   WHERE operation_key=prior AND workspace_id=w;
   IF target='verified' THEN
     UPDATE data.change_proposal SET state='approved' WHERE workspace_id=w AND id=proposal;
   END IF;
 END IF;
 IF note IS NOT NULL THEN
   PERFORM data.write_step(w,task,actor_ref,kind,note,NULL,NULL,run,NULL,NULL,NULL,moment);
 END IF;
 IF NOT notified THEN PERFORM app.changed(w); END IF;
 RETURN true;
END $$;

REVOKE ALL ON FUNCTION app.repository_binding(uuid),app.repository_settings(uuid),app.set_repository(uuid,integer,jsonb),
 data.guard_publication(),data.repository_context(uuid,uuid),data.repository_move(uuid,uuid,text,uuid,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.repository_settings(uuid),app.set_repository(uuid,integer,jsonb),
 data.repository_context(uuid,uuid),data.repository_move(uuid,uuid,text,uuid,text,jsonb) TO cf_app;
