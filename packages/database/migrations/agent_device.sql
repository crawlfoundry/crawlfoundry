-- A computer managed by the customer may stay connected for up to 30 days. A
-- person confirms the duration once. The key keeps its identity, so a task
-- assigned to this computer stays assigned. Revocation still ends it at once.
CREATE TABLE app.agent_device (
 grant_id uuid PRIMARY KEY REFERENCES app.work_proposer(grant_id) ON DELETE CASCADE,
 hours integer NOT NULL DEFAULT 1 CHECK (hours BETWEEN 1 AND 720),
 last_seen_at bigint CHECK (last_seen_at>0)
);
ALTER TABLE app.agent_device ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.agent_device FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.agent_device TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.agent_device FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION app.device_expiry(device uuid,approved_ms bigint,key_end timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT least(key_end,to_timestamp((approved_ms+3600000::bigint*coalesce((SELECT hours FROM app.agent_device WHERE grant_id=device),1))/1000.0))
$$;
CREATE FUNCTION app.issue_agent_device(subject text,w uuid,channel text,label text,endpoint text,fingerprint text,
 request_key uuid,confirmed_domain text,duration integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE issued jsonb; approved_ms bigint; expires_ms bigint;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR NOT app.agents_enabled(app.config('org')::uuid) OR (duration BETWEEN 1 AND 720) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 issued:=app.issue_reader(subject,w,channel,label,endpoint,fingerprint,request_key);
 IF NOT (issued ? 'id') THEN RETURN issued; END IF;
 IF NOT EXISTS(SELECT FROM app.workspace WHERE id=w AND domain=confirmed_domain) THEN RAISE insufficient_privilege; END IF;
 -- The end is set once, here. A grant can later only become shorter.
 approved_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 UPDATE app.access_grant SET expires_at=least(expires_at,to_timestamp((approved_ms+3600000::bigint*duration)/1000.0))
 WHERE id=(issued->>'id')::uuid AND workspace_id=w AND user_id=subject AND request_id=request_key
 RETURNING floor(extract(epoch FROM expires_at)*1000)::bigint INTO STRICT expires_ms;
 INSERT INTO app.work_proposer(grant_id,approved_by,approved_at) VALUES((issued->>'id')::uuid,subject,approved_ms);
 INSERT INTO app.agent_device(grant_id,hours) VALUES((issued->>'id')::uuid,duration);
 RETURN issued||jsonb_build_object('expires',expires_ms);
END $$;
CREATE OR REPLACE FUNCTION app.agent_device_seen(team uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT max(d.last_seen_at) FROM app.agent_device d JOIN app.work_proposer p ON p.grant_id=d.grant_id
 JOIN app.access_grant g ON g.id=d.grant_id JOIN app.agent_environment e ON e.organization_id=team AND e.workspace_id IS NULL
 WHERE g.organization_id=team AND g.kind='mcp' AND NOT g.revoked AND p.approved_at>=e.changed_at
   AND app.device_expiry(p.grant_id,p.approved_at,g.expires_at)>statement_timestamp()
$$;

DO $$
DECLARE fn regprocedure; marker text; replacement text; source text;
BEGIN
 FOR fn,marker,replacement IN VALUES
 ('app.proposer_grant(uuid)'::regprocedure,'app.proposer_expiry(p.approved_at,','app.device_expiry(p.grant_id,p.approved_at,'),
 ('app.proposer_grant(uuid)'::regprocedure,'RETURN g;',
  $b$-- At most two writes a minute. A refused call rolls its mark back.
 IF NOT current_setting('transaction_read_only')::boolean THEN
   INSERT INTO app.agent_device AS d(grant_id,last_seen_at) VALUES(g.id,floor(extract(epoch FROM clock_timestamp())*1000))
   ON CONFLICT(grant_id) DO UPDATE SET last_seen_at=excluded.last_seen_at
     WHERE d.last_seen_at IS NULL OR d.last_seen_at<excluded.last_seen_at-30000;
 END IF;
 RETURN g;$b$),
 ('app.proposer_grants(uuid)'::regprocedure,'app.proposer_expiry(p.approved_at,','app.device_expiry(p.grant_id,p.approved_at,'),
 ('app.proposer_grants(uuid)'::regprocedure,$a$'approvedBy',p.approved_by$a$,
  $b$'lastSeenAt',(SELECT d.last_seen_at FROM app.agent_device d WHERE d.grant_id=g.id),'approvedBy',p.approved_by$b$),
 ('jobs.sync_proposer_claims(app.access_grant)'::regprocedure,'app.proposer_expiry(p.approved_at,','app.device_expiry(p.grant_id,p.approved_at,'),
 ('data.external_assignment(uuid,uuid,integer,integer,integer,uuid,uuid,integer,text,uuid,text)'::regprocedure,
  'app.proposer_expiry(wp.approved_at,','app.device_expiry(wp.grant_id,wp.approved_at,')
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected device guard in %: %',fn,marker; END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION app.device_expiry(uuid,bigint,timestamptz),
 app.issue_agent_device(text,uuid,text,text,text,text,uuid,text,integer) FROM PUBLIC,cf_app,cf_worker;
REVOKE EXECUTE ON FUNCTION app.issue_work_proposer(text,uuid,text,text,text,text,uuid,text) FROM cf_app;
GRANT EXECUTE ON FUNCTION app.issue_agent_device(text,uuid,text,text,text,text,uuid,text,integer) TO cf_app;
