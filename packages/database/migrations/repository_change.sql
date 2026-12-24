-- An agent hands in complete new file contents for its proposal (ADR 0012, phase B).
-- It never receives a credential, a branch name or a way to write to GitHub.
ALTER TABLE data.change_files FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.change_files TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON data.change_files FROM PUBLIC,cf_app,cf_worker;

-- The connected repository for a claim the caller holds right now.
CREATE FUNCTION data.proposer_source(w uuid,run uuid,gen integer,task uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant:=app.proposer_grant(w); r jobs.agent_run; binding jsonb:=app.repository_binding(w);
BEGIN
 r:=jobs.proposer_lease(w,g,run,gen,floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
 IF r.id IS NULL OR r.package_id IS DISTINCT FROM task THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF binding IS NULL OR binding->>'access'<>'merge' OR (binding->>'organizationId')::uuid IS DISTINCT FROM g.organization_id
 THEN RETURN jsonb_build_object('status','not_found'); END IF;
 RETURN jsonb_build_object('status','ready','connection',binding);
END $$;

-- Runs in the transaction that created the proposal. A repeated request may
-- only confirm the same files, never add or replace them after a review.
CREATE FUNCTION data.attach_change(w uuid,run uuid,gen integer,task uuid,proposal uuid,fresh boolean,
 repository bigint,base text,contents jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE source jsonb; hash text:=encode(sha256(convert_to(jsonb_build_array(repository,base,contents)::text,'UTF8')),'hex');
BEGIN
 IF NOT fresh THEN
   PERFORM app.proposer_grant(w);
   RETURN EXISTS(SELECT FROM data.change_files WHERE workspace_id=w AND proposal_id=proposal AND digest=hash);
 END IF;
 source:=data.proposer_source(w,run,gen,task);
 IF source->>'status'<>'ready' OR (source->'connection'->>'repositoryId')::bigint IS DISTINCT FROM repository
   OR NOT EXISTS(SELECT FROM data.change_proposal c WHERE c.id=proposal AND c.workspace_id=w AND c.package_id=task
     AND c.run_id=run AND c.state='ready' AND c.approved_at IS NULL)
 THEN RETURN false; END IF;
 DELETE FROM data.change_files f USING data.change_proposal c
   WHERE c.id=f.proposal_id AND c.workspace_id=w AND c.package_id=task AND c.state='superseded';
 INSERT INTO data.change_files(proposal_id,workspace_id,repository_id,base_sha,files,digest,created_at)
 VALUES(proposal,w,repository,base,contents,hash,floor(extract(epoch FROM clock_timestamp())*1000));
 RETURN true;
END $$;

-- Approved publications whose approver still has the same rights and an open
-- session. The background run passes every check of an interactive request.
CREATE FUNCTION app.open_publications() RETURNS TABLE(workspace uuid,package uuid,subject text,name text,session text,stamp text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.workspace_id,c.package_id,r.reviewer,s.name,s.id,r.access_stamp
 FROM data.repository_publication r
 JOIN data.change_proposal c ON c.id=r.proposal_id
 JOIN app.repository_connection b ON b.workspace_id=r.workspace_id AND b.enabled AND b.revision=r.connection_revision
 CROSS JOIN LATERAL (SELECT s.id,u.name FROM auth.session s JOIN auth."user" u ON u.id=s."userId"
   WHERE u.id=r.reviewer AND s."expiresAt">clock_timestamp() ORDER BY s."expiresAt" DESC,s.id LIMIT 1) s
 WHERE session_user='cf_app' AND app.ready()
   AND r.state IN ('draft_pending','draft','merge_pending','merged') AND b.access<>'read'
   -- A live site that never confirms the change stops the search after two weeks.
   AND r.expires_at>extract(epoch FROM clock_timestamp())*1000-1209600000
   AND EXISTS(SELECT FROM app.authority(r.reviewer,r.workspace_id) a WHERE a.writable AND a.stamp=r.access_stamp)
 ORDER BY r.expires_at DESC,r.operation_key LIMIT 100
$$;

-- The stored progress of every change that can go live, for people who may see
-- the tasks. Never contacts GitHub. The name of the state is decided in the app.
CREATE FUNCTION data.publications(w uuid,task uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(x.item ORDER BY x.settled,x.created_at DESC),'[]'::jsonb) FROM (
   SELECT coalesce(r.state='verified',false) AS settled,c.created_at,jsonb_build_object(
     'packageId',c.package_id,'proposalId',c.id,'state',r.state,'reason',r.reason,'expiresAt',r.expires_at,
     'pullNumber',r.pull_number,'mergedAt',r.merged_at,'checkedAt',r.checked_at,'access',b.access,
     'repository',CASE WHEN r.connection_revision=b.revision THEN b.owner||'/'||b.repo END,
     'manager',EXISTS(SELECT FROM data.work_members(w) m WHERE m.mine AND m.manager)
       AND (p.assignee IS NULL OR coalesce((SELECT (k.assignment->>'mine')::boolean AND k.assignment->>'approvedAt' IS NOT NULL
         FROM data.work_context(w,p.id) k),false))) AS item
   FROM data.change_proposal c
   JOIN data.work_package p ON p.workspace_id=c.workspace_id AND p.id=c.package_id
   LEFT JOIN app.repository_connection b ON b.workspace_id=w AND b.enabled AND b.access<>'read'
   LEFT JOIN LATERAL (SELECT * FROM data.repository_publication x WHERE x.workspace_id=w AND x.proposal_id=c.id
     ORDER BY (x.state='stale'),x.expires_at DESC LIMIT 1) r ON true
   WHERE c.workspace_id=w AND (task IS NULL OR c.package_id=task) AND c.state IN ('ready','approved')
     AND session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false)
     AND NOT data.withheld_work(w,p.id)
     AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL)
     AND (coalesce(r.state IN ('merged','verified'),false) OR (b.workspace_id IS NOT NULL AND p.decision IS NULL
       AND c.brief_version=(SELECT max(v.version) FROM data.work_brief v WHERE v.workspace_id=w AND v.package_id=p.id)
       AND (r.operation_key IS NOT NULL OR EXISTS(SELECT FROM data.change_files f WHERE f.proposal_id=c.id
         AND f.repository_id=b.repository_id))))
   ORDER BY settled,c.created_at DESC LIMIT 500) x
$$;

DO $$
DECLARE
 source text:=pg_get_functiondef('data.repository_context(uuid,uuid)'::regprocedure);
 change text[];
BEGIN
 -- The approval covers the exact files, not only the text of the proposal.
 FOREACH change SLICE 1 IN ARRAY ARRAY[
   ['convert_to(jsonb_build_array(binding,task','convert_to((jsonb_build_array(binding,task'],
   ['c.instruction,c.summary,c.created_at)::text','c.instruction,c.summary,c.created_at)||coalesce((SELECT jsonb_build_array(f.digest) FROM data.change_files f WHERE f.proposal_id=c.id),''[]''::jsonb))::text'],
   -- Both keys exist only with a value, so code from before this step can read the rest.
   ['RETURN jsonb_build_object(''connection'',binding,','RETURN jsonb_strip_nulls(jsonb_build_object(
   ''change'',(SELECT jsonb_build_object(''repositoryId'',f.repository_id,''base'',f.base_sha,''createdAt'',f.created_at,''files'',f.files)
     FROM data.change_files f WHERE f.proposal_id=c.id AND f.files IS NOT NULL),
   ''last'',(SELECT x.reason FROM data.repository_publication x WHERE x.workspace_id=w AND x.proposal_id=c.id AND x.state=''stale''
     ORDER BY x.expires_at DESC LIMIT 1)))||jsonb_build_object(''connection'',binding,']
 ] LOOP
   IF cardinality(string_to_array(source,change[1]))<>2 THEN RAISE EXCEPTION 'Unexpected data.repository_context'; END IF;
   source:=replace(source,change[1],change[2]);
 END LOOP;
 EXECUTE source;

 source:=pg_get_functiondef('data.repository_move(uuid,uuid,text,uuid,text,jsonb)'::regprocedure);
 FOREACH change SLICE 1 IN ARRAY ARRAY[
   ['SET state=target,','SET state=target,reason=CASE WHEN target=''stale'' THEN event->>''reason'' END,
     merged_at=CASE WHEN target=''merged'' THEN moment ELSE merged_at END,'],
   -- Someone merged or closed the pull request on GitHub. Any manager may record
   -- that for the same proposal and connection. It never permits a new effect.
   ['''merged''),(''merged'',''verified''))))','''merged''),(''merged'',''verified'')))
     OR (outside AND (phase,target) IN ((''draft'',''merged''),(''draft'',''stale''),(''merge_pending'',''stale'')) AND EXISTS(
       SELECT FROM data.repository_publication x WHERE x.operation_key=prior AND x.workspace_id=w AND x.proposal_digest=expected
         AND x.connection_revision=(ctx->''connection''->>''revision'')::integer)))'],
   ['phase=''merge_pending'' AND target=''merged'' THEN','target=''merged'' AND (phase=''merge_pending'' OR outside AND phase IN (''review'',''draft'')) THEN'],
   ['event->>''mergeCommit'' IS NULL OR ctx->''connection''->>''access''<>''merge'' THEN',
    'event->>''mergeCommit'' IS NULL OR (ctx->''connection''->>''access''<>''merge'' AND NOT outside) THEN'],
   ['note:=''Merged, awaiting deployment'';','UPDATE data.change_proposal SET approved_by=''github'',approved_at=moment
       WHERE workspace_id=w AND id=proposal AND state=''ready'' AND approved_at IS NULL;
     note:=CASE WHEN outside THEN ''Merged on GitHub, awaiting deployment'' ELSE ''Merged, awaiting deployment'' END;'],
   -- The page itself is the evidence. Not every host reports its build to GitHub.
   ['IF (event->>''deploymentId'')::bigint IS NULL OR (event->>''deploymentId'')::bigint<=0 THEN','IF (event->>''deploymentId'')::bigint<=0 THEN'],
   ['notified boolean:=false;','notified boolean:=false; outside boolean:=coalesce((event->>''external'')::boolean,false);'],
   -- GitHub keeps the published version. Only the digest stays, the approval covers it.
   ['UPDATE data.change_proposal SET state=''approved'' WHERE workspace_id=w AND id=proposal;',
    'UPDATE data.change_proposal SET state=''approved'' WHERE workspace_id=w AND id=proposal;
     UPDATE data.change_files SET files=NULL WHERE workspace_id=w AND proposal_id=proposal;']
 ] LOOP
   IF cardinality(string_to_array(source,change[1]))<>2 THEN RAISE EXCEPTION 'Unexpected data.repository_move'; END IF;
   source:=replace(source,change[1],change[2]);
 END LOOP;
 EXECUTE source;
END $$;

REVOKE ALL ON FUNCTION data.proposer_source(uuid,uuid,integer,uuid),
 data.attach_change(uuid,uuid,integer,uuid,uuid,boolean,bigint,text,jsonb),app.open_publications(),data.publications(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.proposer_source(uuid,uuid,integer,uuid),
 data.attach_change(uuid,uuid,integer,uuid,uuid,boolean,bigint,text,jsonb),app.open_publications(),data.publications(uuid,uuid) TO cf_app;
