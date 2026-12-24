-- Several GitHub accounts per organization. One account serves one organization.
-- all: shares every project, locked until GitHub limits it. ending: removed here,
-- GitHub has not confirmed yet. gone: ended on GitHub, a new installation of the
-- same account took over. ended: nothing left.
DO $$
DECLARE relation regclass;
BEGIN
 FOREACH relation IN ARRAY ARRAY['app.repository_project','app.repository_confirmation','app.repository_invite']::regclass[] LOOP
   EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',relation);
   EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',relation);
   EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',relation);
   EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',relation);
 END LOOP;
END $$;

-- Existing connections keep working. Nobody confirmed their project here, it
-- counts for as long as a website uses it.
INSERT INTO app.repository_project(installation_id,repository_id,organization_id,owner,repo,base_branch)
 SELECT DISTINCT ON (installation_id,repository_id) installation_id,repository_id,organization_id,owner,repo,base_branch
 FROM app.repository_connection WHERE enabled ORDER BY installation_id,repository_id,revision DESC;
UPDATE app.repository_installation i SET account=(SELECT c.owner FROM app.repository_connection c
 WHERE c.installation_id=i.installation_id ORDER BY c.enabled DESC,c.repository_id LIMIT 1);

-- Who may choose which project. A project counts while somebody confirmed it or a
-- website uses it, the GitHub service keeps the same list. Administrators choose
-- from all of them, other managers from what they confirmed themselves. With a
-- website its current project stays available to everybody who manages it.
CREATE FUNCTION app.github_projects(team uuid,w uuid) RETURNS SETOF app.repository_project
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.* FROM app.identity() who JOIN app.membership m ON m.user_id=who.actor AND m.organization_id=team AND m.active
 JOIN app.repository_project p ON p.organization_id=team
 JOIN app.repository_installation i ON i.installation_id=p.installation_id AND i.state='ready'
 WHERE who.granted_site IS NULL AND (m.role IN ('owner','admin') OR m.level='manage') AND (
   EXISTS(SELECT FROM app.repository_confirmation f WHERE f.installation_id=p.installation_id
     AND f.repository_id=p.repository_id AND (m.role IN ('owner','admin') OR f.person=who.actor))
   OR EXISTS(SELECT FROM app.repository_connection c WHERE c.installation_id=p.installation_id
     AND c.repository_id=p.repository_id AND c.organization_id=team AND c.enabled AND (m.role IN ('owner','admin')
       OR (c.workspace_id=w AND EXISTS(SELECT FROM app.sites(w) s WHERE s.site=w AND s.org=team AND s.writable)))))
$$;

CREATE FUNCTION app.github_accounts(team uuid,w uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH mine AS (
   SELECT who.actor,m.role IN ('owner','admin') AS admin FROM app.identity() who
   JOIN app.membership m ON m.user_id=who.actor AND m.organization_id=team AND m.active
   WHERE who.granted_site IS NULL AND session_user='cf_app' AND (m.role IN ('owner','admin') OR m.level='manage')
 ), used AS (
   SELECT c.installation_id,c.repository_id,c.repo,c.access,s.site,s.domain,
     (SELECT count(*) FROM data.repository_publication r WHERE r.workspace_id=s.site AND r.state IN ('review','draft')) AS open
   FROM app.sites(NULL) s JOIN app.repository_connection c ON c.workspace_id=s.site AND c.organization_id=s.org AND c.enabled
   WHERE s.org=team
 )
 SELECT jsonb_build_object('canManage',mine.admin,
  'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('installationId',i.installation_id,'account',i.account,
     'state',i.state,'sites',coalesce((SELECT jsonb_agg(jsonb_build_object('workspaceId',u.site,
       'domain',u.domain,'repositoryId',u.repository_id,'repo',u.repo,'access',u.access,'open',u.open) ORDER BY u.domain,u.site)
       FROM used u WHERE u.installation_id=i.installation_id),'[]'::jsonb)) ORDER BY i.account,i.installation_id)
    FROM app.repository_installation i WHERE i.organization_id=team AND i.state<>'ended' AND (mine.admin
      OR EXISTS(SELECT FROM used u WHERE u.installation_id=i.installation_id)
      OR EXISTS(SELECT FROM app.repository_confirmation f WHERE f.installation_id=i.installation_id AND f.person=mine.actor))),'[]'::jsonb),
  'projects',coalesce((SELECT jsonb_agg(jsonb_build_object('installationId',p.installation_id,'repositoryId',p.repository_id,
     'owner',p.owner,'repo',p.repo,'baseBranch',p.base_branch) ORDER BY p.owner,p.repo,p.repository_id) FROM app.github_projects(team,w) p),'[]'::jsonb),
  'links',coalesce((SELECT jsonb_agg(jsonb_build_object('workspaceId',v.workspace_id,'expiresAt',v.expires_at) ORDER BY v.expires_at)
     FROM app.repository_invite v WHERE mine.admin AND v.organization_id=team AND v.epoch=app.config('epoch')::uuid
     AND v.expires_at>extract(epoch FROM clock_timestamp())*1000),'[]'::jsonb)) FROM mine
$$;

-- Stores what GitHub listed for one person in one account. What others confirmed
-- stays. taken: the account serves another organization. ending: somebody removed
-- it and GitHub has not confirmed yet, a sign-in never brings it back.
CREATE FUNCTION app.store_github(team uuid,installation bigint,login text,sort text,unlimited boolean,who text,projects jsonb)
RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF jsonb_array_length(projects)>5000 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.repository_installation(installation_id,organization_id,account,kind,state,connected_by,connected_at)
 VALUES(installation,team,login,sort,CASE WHEN unlimited THEN 'all' ELSE 'ready' END,who,at_ms)
 ON CONFLICT(installation_id) DO UPDATE SET account=excluded.account,kind=excluded.kind,state=excluded.state,
   connected_by=coalesce(app.repository_installation.connected_by,excluded.connected_by),
   connected_at=coalesce(app.repository_installation.connected_at,excluded.connected_at)
 WHERE app.repository_installation.organization_id=team AND app.repository_installation.state<>'ending';
 IF NOT FOUND THEN
   RETURN CASE WHEN EXISTS(SELECT FROM app.repository_installation WHERE installation_id=installation AND organization_id=team)
     THEN 'ending' ELSE 'taken' END;
 END IF;
 -- GitHub knows one installation per account. An earlier one ended there.
 UPDATE app.repository_installation i SET state=CASE WHEN EXISTS(SELECT FROM app.repository_connection c
     WHERE c.installation_id=i.installation_id AND c.enabled) THEN 'gone' ELSE 'ended' END
   WHERE i.organization_id=team AND i.account=login AND i.installation_id<>installation AND i.state IN ('ready','all');
 DELETE FROM app.repository_project p USING app.repository_installation i
   WHERE p.installation_id=i.installation_id AND i.organization_id=team AND i.state IN ('gone','ended');
 INSERT INTO app.repository_project(installation_id,repository_id,organization_id,owner,repo,base_branch)
 SELECT installation,(x->>'repositoryId')::bigint,team,x->>'owner',x->>'repo',x->>'baseBranch'
 FROM jsonb_array_elements(projects) x
 ON CONFLICT(installation_id,repository_id) DO UPDATE SET owner=excluded.owner,repo=excluded.repo,base_branch=excluded.base_branch;
 -- What this person no longer sees on GitHub ends for this person only.
 DELETE FROM app.repository_confirmation f WHERE f.installation_id=installation AND f.person=who
   AND NOT EXISTS(SELECT FROM jsonb_array_elements(projects) x WHERE (x->>'repositoryId')::bigint=f.repository_id);
 INSERT INTO app.repository_confirmation(installation_id,repository_id,person,confirmed_at)
 SELECT installation,(x->>'repositoryId')::bigint,who,at_ms FROM jsonb_array_elements(projects) x
 ON CONFLICT(installation_id,repository_id,person) DO UPDATE SET confirmed_at=excluded.confirmed_at;
 DELETE FROM app.repository_project p WHERE p.installation_id=installation
   AND NOT EXISTS(SELECT FROM app.repository_confirmation f WHERE f.installation_id=installation AND f.repository_id=p.repository_id)
   AND NOT EXISTS(SELECT FROM app.repository_connection c WHERE c.enabled AND c.installation_id=installation AND c.repository_id=p.repository_id);
 RETURN 'stored';
END $$;

-- After a sign-in at GitHub. The server passes only the list of the GitHub service.
CREATE FUNCTION app.confirm_github(w uuid,installation bigint,login text,sort text,unlimited boolean,projects jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.repository_settings(w);
 RETURN app.store_github(app.config('org')::uuid,installation,login,sort,unlimited,app.config('actor'),projects);
END $$;

CREATE FUNCTION app.invite_github(w uuid,secret text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; until_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000)+604800000;
BEGIN
 PERFORM app.repository_settings(w);
 SELECT * INTO m FROM app.membership WHERE user_id=app.config('actor') AND organization_id=app.config('org')::uuid
   AND active AND role IN ('owner','admin');
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 DELETE FROM app.repository_invite WHERE workspace_id=w;
 IF secret IS NULL THEN RETURN NULL; END IF;
 INSERT INTO app.repository_invite(workspace_id,organization_id,digest,epoch,issuer,issuer_stamp,expires_at)
 VALUES(w,m.organization_id,secret,app.config('epoch')::uuid,m.user_id,app.org_stamp(m),until_ms);
 RETURN until_ms;
END $$;

-- Valid only while the person who sent it still has the same rights and the
-- website still belongs to the same organization.
CREATE FUNCTION app.open_github_invite(secret text) RETURNS app.repository_invite
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT v.* FROM app.repository_invite v JOIN app.workspace s ON s.id=v.workspace_id AND s.organization_id=v.organization_id
 JOIN app.membership m ON m.user_id=v.issuer AND m.organization_id=v.organization_id AND m.active
 WHERE v.digest=secret AND v.epoch=app.config('epoch')::uuid AND app.ready() AND session_user='cf_app'
   AND v.expires_at>extract(epoch FROM clock_timestamp())*1000 AND app.org_stamp(m)=v.issuer_stamp
$$;

-- The customer sees the two names and nothing else.
CREATE FUNCTION app.github_invite(secret text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('organization',o.name,'domain',s.domain,'expiresAt',v.expires_at)
 FROM app.open_github_invite(secret) v JOIN app.organization o ON o.id=v.organization_id JOIN app.workspace s ON s.id=v.workspace_id
$$;

CREATE FUNCTION app.accept_github(secret text,installation bigint,login text,sort text,projects jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v app.repository_invite; site text; result text;
BEGIN
 SELECT * INTO v FROM app.repository_invite WHERE digest=secret FOR UPDATE;
 -- Before the account, like the removal of an account.
 PERFORM FROM app.organization WHERE id=v.organization_id FOR UPDATE;
 SELECT * INTO v FROM app.open_github_invite(secret);
 IF v.workspace_id IS NULL THEN RETURN jsonb_build_object('state','expired'); END IF;
 IF jsonb_array_length(projects)=0 THEN RETURN jsonb_build_object('state','empty'); END IF;
 -- The customer has no account here. The website stands for them, so neither a
 -- colleague nor the sender of the link loses what they confirmed themselves.
 result:=app.store_github(v.organization_id,installation,login,sort,false,v.workspace_id::text,projects);
 IF result<>'stored' THEN RETURN jsonb_build_object('state',result); END IF;
 UPDATE app.repository_installation SET connected_by=v.issuer WHERE installation_id=installation AND connected_by=v.workspace_id::text;
 DELETE FROM app.repository_invite WHERE workspace_id=v.workspace_id;
 SELECT domain INTO site FROM app.workspace WHERE id=v.workspace_id;
 PERFORM app.org_event(v.organization_id,'shareGithub',v.issuer,v.workspace_id::text,site,NULL,login);
 RETURN jsonb_build_object('state','shared','organizationId',v.organization_id,'person',v.workspace_id);
END $$;

-- Ends an account. The caller names the websites it showed, a new one stops the
-- removal. 'ending' stays until GitHub confirmed the uninstallation.
CREATE FUNCTION app.remove_github(team uuid,expected text,version integer,installation bigint,shown uuid[]) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership:=app.lock_org(team,expected,version); held uuid[]; affected uuid[]; login text; phase text;
BEGIN
 IF m.user_id IS NULL THEN RETURN 'conflict'; END IF;
 IF m.role NOT IN ('owner','admin') THEN RAISE insufficient_privilege; END IF;
 -- Websites first, then the account, in the same order as every connection.
 SELECT coalesce(array_agg(x.id ORDER BY x.id),'{}') INTO held FROM (SELECT s.id FROM app.workspace s
   JOIN app.repository_connection c ON c.workspace_id=s.id AND c.enabled
   WHERE c.installation_id=installation AND s.organization_id=team ORDER BY s.id FOR UPDATE) x;
 SELECT account,state INTO login,phase FROM app.repository_installation
   WHERE installation_id=installation AND organization_id=team AND state<>'ended' FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 -- Another attempt to end it on GitHub.
 IF phase='ending' THEN RETURN phase; END IF;
 -- A website that connected while this waited is in neither list.
 SELECT coalesce(array_agg(workspace_id ORDER BY workspace_id),'{}') INTO affected
   FROM app.repository_connection WHERE installation_id=installation AND enabled;
 IF affected IS DISTINCT FROM held OR affected IS DISTINCT FROM (SELECT coalesce(array_agg(x ORDER BY x),'{}') FROM unnest(shown) x) THEN RETURN 'conflict'; END IF;
 UPDATE app.repository_connection SET enabled=false,revision=revision+1 WHERE workspace_id=ANY(affected);
 -- Same rule as for a single website: an uncertain receipt stays.
 WITH revoked AS (
   UPDATE data.repository_publication SET state='stale' WHERE workspace_id=ANY(affected) AND state IN ('review','draft')
   RETURNING proposal_id
 ) UPDATE data.change_proposal SET approved_by=NULL,approved_at=NULL
   WHERE workspace_id=ANY(affected) AND state='ready' AND id IN (SELECT proposal_id FROM revoked);
 UPDATE app.workspace SET revision=revision+1 WHERE id=ANY(affected);
 DELETE FROM app.repository_project WHERE installation_id=installation;
 UPDATE app.repository_installation SET state='ending' WHERE installation_id=installation;
 PERFORM app.org_event(team,'removeGithub',m.user_id,installation::text,coalesce(login,installation::text),NULL,NULL);
 RETURN 'ending';
END $$;

-- The GitHub service confirmed that the installation no longer exists.
CREATE FUNCTION app.end_github(installation bigint) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE app.repository_installation SET state='ended' WHERE installation_id=installation AND state='ending' AND session_user='cf_app'
$$;

-- Accounts GitHub has not confirmed yet. The server ends them there without a
-- person, so the order changes and a failing one never holds up the rest.
CREATE FUNCTION app.ending_github() RETURNS TABLE(organization uuid,installation bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT i.organization_id,i.installation_id FROM app.repository_installation i
 WHERE i.state='ending' AND session_user='cf_app' AND app.ready() ORDER BY random() LIMIT 100
$$;

DO $$
DECLARE source text; change text[];
BEGIN
 source:=pg_get_functiondef('app.set_repository(uuid,integer,jsonb)'::regprocedure);
 FOREACH change SLICE 1 IN ARRAY ARRAY[
   -- The account must still be there once a removal at the same time is through. The
   -- project must be confirmed for this organization. Its names come from GitHub.
   ['INSERT INTO app.repository_installation(installation_id,organization_id)
     VALUES(installation,team) ON CONFLICT DO NOTHING;',
    'PERFORM FROM app.repository_installation WHERE installation_id=installation AND organization_id=team AND state=''ready'' FOR SHARE;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   SELECT settings||jsonb_build_object(''owner'',p.owner,''repo'',p.repo,''baseBranch'',p.base_branch) INTO settings
     FROM app.github_projects(team,w) p WHERE p.installation_id=installation AND p.repository_id=(settings->>''repositoryId'')::bigint;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;'],
   -- After a transfer the row still names the former organization.
   ['DO UPDATE SET installation_id=','DO UPDATE SET organization_id=excluded.organization_id,installation_id='],
   ['
   WHERE app.repository_connection.organization_id=team;',';']
 ] LOOP
   IF cardinality(string_to_array(source,change[1]))<>2 THEN RAISE EXCEPTION 'Unexpected app.set_repository'; END IF;
   source:=replace(source,change[1],change[2]);
 END LOOP;
 EXECUTE source;

 -- A connected project stops a transfer like every other connection.
 source:=pg_get_functiondef('app.transfer_blocks(app.workspace,uuid,text)'::regprocedure);
 change[1]:='OR EXISTS(SELECT FROM app.https_approval WHERE workspace_id=s.id)';
 IF cardinality(string_to_array(source,change[1]))<>2 THEN RAISE EXCEPTION 'Unexpected app.transfer_blocks'; END IF;
 EXECUTE replace(source,change[1],change[1]||'
     OR EXISTS(SELECT FROM app.repository_connection WHERE workspace_id=s.id AND enabled)');

 -- The project a customer shared belongs to one website of the timeline.
 source:=pg_get_functiondef('app.org_timeline(uuid,text,uuid,text,bigint,text,uuid,uuid)'::regprocedure);
 change[1]:='(e.action IN (''addSite'',''assign'') AND e.subject=s.site::text)';
 IF cardinality(string_to_array(source,change[1]))<>2 THEN RAISE EXCEPTION 'Unexpected app.org_timeline'; END IF;
 EXECUTE replace(source,change[1],'(e.action IN (''addSite'',''assign'',''shareGithub'') AND e.subject=s.site::text)');

 source:=pg_get_functiondef('app.activity_entries(uuid,uuid,bigint)'::regprocedure);
 change[1]:='(e.action IN (''addSite'',''assign'') AND e.subject=x.site::text)';
 IF cardinality(string_to_array(source,change[1]))<>2 THEN RAISE EXCEPTION 'Unexpected app.activity_entries'; END IF;
 EXECUTE replace(source,change[1],'(e.action IN (''addSite'',''assign'',''shareGithub'') AND e.subject=x.site::text)');
END $$;

REVOKE ALL ON FUNCTION app.github_projects(uuid,uuid),app.github_accounts(uuid,uuid),app.store_github(uuid,bigint,text,text,boolean,text,jsonb),
 app.confirm_github(uuid,bigint,text,text,boolean,jsonb),app.invite_github(uuid,text),app.open_github_invite(text),
 app.github_invite(text),app.accept_github(text,bigint,text,text,jsonb),app.remove_github(uuid,text,integer,bigint,uuid[]),
 app.end_github(bigint),app.ending_github() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.github_accounts(uuid,uuid),app.confirm_github(uuid,bigint,text,text,boolean,jsonb),
 app.invite_github(uuid,text),app.github_invite(text),app.accept_github(text,bigint,text,text,jsonb),
 app.remove_github(uuid,text,integer,bigint,uuid[]),app.end_github(bigint),app.ending_github() TO cf_app;
