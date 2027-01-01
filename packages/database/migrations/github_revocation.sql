-- The operator's sealed setting stays out of supplier and worker profiles.
ALTER TABLE app.provider_setting DROP CONSTRAINT provider_setting_bound;
ALTER TABLE app.provider_setting ADD CONSTRAINT provider_setting_bound CHECK (kind IN ('dataforseo','seranking','autocomplete',
   'openai','gemini','anthropic','perplexity','openrouter','crux','bing','google','github_hook') AND jsonb_typeof(settings)='object'
  AND length(settings::text)<=8192 AND length(sealed)<=16384 AND (hint IS NULL OR (sealed IS NOT NULL AND length(hint)<=4))
  AND version>0 AND (price_version IS NULL OR price_version>0)
  AND (kind IN ('dataforseo','seranking'))=(price_version IS NOT NULL) AND (price_version IS NULL)=(valid_until IS NULL)
  AND ((kind='autocomplete' AND settings->>'mode'='direct') OR sealed IS NOT NULL)
  AND (test_outcome IS NULL OR test_outcome IN ('ok','auth','unavailable','invalid')) AND (tested_at IS NULL)=(test_outcome IS NULL));

ALTER TABLE app.repository_connection ADD COLUMN project_hint jsonb, ADD COLUMN bound_at bigint;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.repository_context(uuid,uuid)', $a$'last',(SELECT x.reason$a$,
     $b$'previous',(SELECT jsonb_build_object('base',x.base_sha,'head',x.head_sha,'pullNumber',x.pull_number)
       FROM data.repository_publication x WHERE x.workspace_id=w AND x.proposal_id=c.id AND x.state='stale'
         AND x.connection_revision=(binding->>'revision')::integer AND x.proposal_digest=scope_hash
       ORDER BY x.expires_at DESC LIMIT 1),
   'last',(SELECT x.reason$b$),
   ('app.provider_view_all()', $a$FROM app.provider_setting p CROSS JOIN clock c$a$,
     $b$FROM app.provider_setting p CROSS JOIN clock c WHERE p.kind<>'github_hook'$b$),
   ('app.provider_checks()', $a$USING(kind,grant_id,version)$a$,
     $b$USING(kind,grant_id,version) WHERE p.kind<>'github_hook'$b$),
   ('app.provider_runtime()', $a$FROM app.provider_setting p WHERE$a$,
     $b$FROM app.provider_setting p WHERE p.kind<>'github_hook' AND$b$),
   ('app.repository_settings(uuid)', $a$RETURN jsonb_build_object('workspaceId',w,$a$,
     $b$RETURN coalesce((SELECT jsonb_build_object('projectHint',project_hint)
       FROM app.repository_connection WHERE workspace_id=w AND enabled AND project_hint IS NOT NULL
       AND organization_id=app.config('org')::uuid),'{}')||jsonb_build_object('workspaceId',w,$b$),
   ('app.set_repository(uuid,integer,jsonb)', $a$PERFORM app.changed(w);$a$,
     $b$UPDATE app.repository_connection SET project_hint=settings->'projectHint',
       bound_at=CASE WHEN enabled THEN floor(extract(epoch FROM clock_timestamp())*1000) END
       WHERE workspace_id=w AND organization_id=team AND revision=expected+1;
 PERFORM app.changed(w);$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

CREATE FUNCTION app.github_hook_setting() RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.github_setup();
 RETURN coalesce((SELECT version FROM app.provider_setting WHERE kind='github_hook'),0);
END $$;

CREATE FUNCTION app.set_github_hook(expected integer,secret text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.github_hook'));
 IF expected IS DISTINCT FROM app.github_hook_setting() THEN RETURN false; END IF;
 IF secret IS NULL THEN
   DELETE FROM app.provider_setting WHERE kind='github_hook' AND version=expected;
 ELSE
   INSERT INTO app.provider_setting(kind,settings,sealed,version,updated_at)
   VALUES('github_hook','{}',secret,expected+1,floor(extract(epoch FROM clock_timestamp())*1000))
   ON CONFLICT(kind) DO UPDATE SET sealed=excluded.sealed,version=excluded.version,
     updated_at=excluded.updated_at,grant_id=excluded.grant_id WHERE app.provider_setting.version=expected;
 END IF;
 RETURN FOUND;
END $$;

CREATE FUNCTION app.github_hook_key() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('grant',grant_id,'sealed',sealed) FROM app.provider_setting
 WHERE kind='github_hook' AND session_user='cf_app' AND app.ready() AND app.config('credential') IS NULL
$$;

-- The server verifies the raw bytes. Only this installation can lose access.
CREATE FUNCTION app.revoke_github(access_id uuid,installation bigint,delivery uuid,body_hash text,
 projects bigint[],reported bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; actor_ref text:='github:'||installation; site record;
 sent bigint:=coalesce(floor(extract(epoch FROM uuid_extract_timestamp(delivery))*1000)::bigint,reported);
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.provider_setting WHERE kind='github_hook' AND grant_id=access_id FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF delivery IS NULL OR body_hash IS NULL OR body_hash !~ '^[0-9a-f]{64}$'
    OR sent IS NULL OR sent>extract(epoch FROM clock_timestamp())*1000+300000 THEN RETURN; END IF;
 IF uuid_extract_timestamp(delivery) IS NULL AND sent%1000=0 THEN sent:=sent+999; END IF;
 SELECT organization_id INTO team FROM app.repository_installation WHERE installation_id=installation;
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM FROM app.organization WHERE id=team FOR UPDATE;
 PERFORM FROM app.workspace s JOIN app.repository_connection c ON c.workspace_id=s.id AND c.organization_id=team
   WHERE s.organization_id=team AND c.enabled AND c.installation_id=installation ORDER BY s.id FOR UPDATE;
 PERFORM FROM app.repository_installation WHERE installation_id=installation AND organization_id=team
   AND state IN ('ready','all') AND coalesce(connected_at,0)<=sent FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 -- The delivery header is not signed. Remember the signed body as well.
 IF EXISTS(SELECT FROM jobs.request r WHERE r.organization_id=team AND r.actor=actor_ref
   AND r.command='github.revoke' AND (r.key=delivery OR r.hash=body_hash)) THEN RETURN; END IF;
 INSERT INTO jobs.request(organization_id,actor,command,key,hash)
 VALUES(team,actor_ref,'github.revoke',delivery,body_hash);
 FOR site IN SELECT workspace_id,revision FROM app.repository_connection
   WHERE organization_id=team AND enabled AND installation_id=installation
     AND (projects IS NULL OR repository_id=ANY(projects)) AND coalesce(bound_at,0)<=sent
   ORDER BY workspace_id FOR UPDATE LOOP
   UPDATE app.repository_connection SET enabled=false,revision=revision+1,project_hint=NULL
    WHERE workspace_id=site.workspace_id AND organization_id=team AND installation_id=installation
      AND revision=site.revision AND enabled;
   -- Keep uncertain receipts for reconciliation. The revision fences every further send.
   WITH stopped AS (
     UPDATE data.repository_publication SET state=CASE WHEN state IN ('review','draft') THEN 'stale' ELSE state END,
       reason=CASE WHEN state IN ('review','draft') THEN 'revision' ELSE reason END
     WHERE workspace_id=site.workspace_id AND connection_revision=site.revision
       AND state IN ('review','draft','draft_pending','merge_pending') RETURNING proposal_id
   ) UPDATE data.change_proposal SET approved_by=NULL,approved_at=NULL
     WHERE workspace_id=site.workspace_id AND state='ready' AND id IN (SELECT proposal_id FROM stopped);
   PERFORM data.agent_touch(site.workspace_id);
 END LOOP;
 DELETE FROM app.repository_project p WHERE p.organization_id=team AND p.installation_id=installation
   AND (projects IS NULL OR p.repository_id=ANY(projects))
   AND NOT EXISTS(SELECT FROM app.repository_connection c WHERE c.enabled AND c.installation_id=installation
     AND c.repository_id=p.repository_id AND c.organization_id=team)
   AND NOT EXISTS(SELECT FROM app.repository_confirmation f WHERE f.installation_id=installation
     AND f.repository_id=p.repository_id AND f.confirmed_at>sent);
 IF projects IS NULL AND NOT EXISTS(SELECT FROM app.repository_project WHERE installation_id=installation)
   AND NOT EXISTS(SELECT FROM app.repository_connection WHERE installation_id=installation AND enabled) THEN
   UPDATE app.repository_installation SET state='gone'
    WHERE installation_id=installation AND organization_id=team AND state IN ('ready','all');
 END IF;
END $$;

REVOKE ALL ON FUNCTION app.github_hook_setting(),app.set_github_hook(integer,text),app.github_hook_key(),
 app.revoke_github(uuid,bigint,uuid,text,bigint[],bigint) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.github_hook_setting(),app.set_github_hook(integer,text),app.github_hook_key(),
 app.revoke_github(uuid,bigint,uuid,text,bigint[],bigint) TO cf_app;
