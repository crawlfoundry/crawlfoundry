-- Durable reader keys (ADR 0007) did not make proposal rights permanent.
-- Keep an existing reader's own end date. Proposal rights last at most one
-- hour from consent, including on an older open-ended reader.
CREATE FUNCTION app.proposer_expiry(approved_ms bigint,key_end timestamptz) RETURNS timestamptz
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT least(key_end,to_timestamp((approved_ms+3600000)/1000.0))
$$;
REVOKE ALL ON FUNCTION app.proposer_expiry(bigint,timestamptz) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.issue_work_proposer(subject text,w uuid,channel text,label text,endpoint text,
 fingerprint text,request_key uuid,confirmed_domain text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE issued jsonb; approved_ms bigint; expires_ms bigint;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR NOT app.agents_enabled(app.config('org')::uuid) THEN RAISE insufficient_privilege; END IF;
 issued:=app.issue_reader(subject,w,channel,label,endpoint,fingerprint,request_key);
 IF NOT (issued ? 'id') THEN RETURN issued; END IF;
 IF NOT EXISTS(SELECT FROM app.workspace WHERE id=w AND domain=confirmed_domain) THEN RAISE insufficient_privilege; END IF;
 -- Only the fresh credential issued by this request has a one-hour lifetime.
 approved_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 UPDATE app.access_grant SET expires_at=app.proposer_expiry(approved_ms,expires_at)
 WHERE id=(issued->>'id')::uuid AND workspace_id=w AND user_id=subject AND request_id=request_key
 RETURNING floor(extract(epoch FROM expires_at)*1000)::bigint INTO STRICT expires_ms;
 INSERT INTO app.work_proposer(grant_id,approved_by,approved_at) VALUES((issued->>'id')::uuid,subject,approved_ms);
 RETURN issued||jsonb_build_object('expires',expires_ms);
END $$;

CREATE OR REPLACE FUNCTION app.proposer_grants(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('grantId',g.id,'kind',g.kind,'client',g.client,'userId',g.user_id,
     'expiresAt',floor(extract(epoch FROM e.until_at)*1000)::bigint,'active',NOT g.revoked AND e.until_at>statement_timestamp(),
     'approvedBy',p.approved_by,'approvedAt',p.approved_at) ORDER BY p.approved_at DESC,g.id),'[]'::jsonb)
 FROM app.work_proposer p JOIN app.access_grant g ON g.id=p.grant_id
 CROSS JOIN LATERAL app.proposer_expiry(p.approved_at,g.expires_at) e(until_at)
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false)
   AND app.preferences(w)->>'canManage'='true' AND g.workspace_id=w AND g.organization_id=app.config('org')::uuid
$$;

-- Serialize writes with grant management and recheck after waiting. This
-- also serializes the three-claim limit across different tasks of a key.
CREATE OR REPLACE FUNCTION app.proposer_grant(w uuid) RETURNS app.access_grant
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant; key_id uuid:=app.proposer_site(w);
BEGIN
 IF key_id IS NULL THEN RAISE insufficient_privilege; END IF;
 IF NOT current_setting('transaction_read_only')::boolean THEN
   PERFORM FROM app.workspace WHERE id=w FOR UPDATE;
   IF app.proposer_site(w) IS DISTINCT FROM key_id THEN RAISE insufficient_privilege; END IF;
 END IF;
 SELECT * INTO g FROM app.access_grant WHERE id=key_id AND workspace_id=w;
 SELECT app.proposer_expiry(p.approved_at,g.expires_at) INTO g.expires_at
 FROM app.work_proposer p WHERE p.grant_id=g.id;
 IF g.expires_at IS NULL OR g.expires_at<=clock_timestamp() THEN RAISE insufficient_privilege; END IF;
 RETURN g;
END $$;

-- Keep the existing submission, event and replay checks. Both the stored
-- lease and the returned deadline must respect the effective grant expiry.
DO $$
DECLARE fn regprocedure; replacements integer; source text;
 environment_query text:=$query$SELECT coalesce((SELECT e.kind FROM app.agent_environment e WHERE e.organization_id=s.organization_id AND e.workspace_id IS NULL),
   'crawlfoundry') INTO env;$query$;
 replay_query text:='SELECT * INTO held FROM jobs.agent_run WHERE id=(prior->>''operation'')::uuid;';
BEGIN
 FOR fn,replacements IN VALUES
   ('data.proposer_claim(uuid,uuid,text,text,uuid)'::regprocedure,2),
   ('data.proposer_submit(uuid,uuid,integer,uuid,uuid,text,jsonb,uuid)'::regprocedure,1),
   ('jobs.proposer_report(uuid,uuid,integer,text,jsonb)'::regprocedure,2)
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,'at_ms+1800000'))<>replacements+1 THEN
     RAISE EXCEPTION 'Unexpected proposal lease in %',fn;
   END IF;
   IF fn='data.proposer_claim(uuid,uuid,text,text,uuid)'::regprocedure THEN
     IF cardinality(string_to_array(source,environment_query))<>2 OR cardinality(string_to_array(source,replay_query))<>2 THEN
       RAISE EXCEPTION 'Unexpected proposal claim';
     END IF;
     source:=replace(source,environment_query,'env:=''own_computer'';');
     -- Reusing a claim ID can recover a live lease but never resurrect a closed one.
     source:=replace(source,replay_query,replay_query||$guard$
   IF NOT FOUND OR held.state<>'claimed' OR held.lease_until<=at_ms THEN
     RETURN jsonb_build_object('status','conflict');
   END IF;$guard$);
   END IF;
   EXECUTE replace(source,'at_ms+1800000','least(at_ms+1800000,floor(extract(epoch FROM g.expires_at)*1000)::bigint)');
 END LOOP;
END $$;

-- A reader can be revoked explicitly or through a membership, workspace or
-- installation change. The proposal-only revoke already closes its claims.
CREATE FUNCTION jobs.sync_proposer_claims(g app.access_grant) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run; expires_ms bigint; at_ms bigint;
BEGIN
 SELECT floor(extract(epoch FROM app.proposer_expiry(p.approved_at,g.expires_at))*1000)::bigint INTO expires_ms
 FROM app.work_proposer p WHERE p.grant_id=g.id;
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM FROM app.workspace WHERE id=g.workspace_id AND organization_id=g.organization_id FOR UPDATE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 FOR r IN SELECT * FROM jobs.agent_run WHERE grant_id=g.id AND workspace_id=g.workspace_id
   AND organization_id=g.organization_id AND runner='external_mcp' AND state='claimed' ORDER BY id FOR UPDATE LOOP
   IF g.revoked THEN
     PERFORM jobs.close_proposer_run(r,'revoked','Permission revoked',at_ms);
   ELSIF expires_ms<=at_ms OR r.lease_until<=at_ms THEN
     PERFORM jobs.close_proposer_run(r,'expired',NULL,at_ms);
   ELSIF r.lease_until>expires_ms THEN
     UPDATE jobs.agent_run SET lease_until=expires_ms WHERE id=r.id AND grant_id=g.id AND workspace_id=g.workspace_id;
   END IF;
 END LOOP;
END $$;
CREATE FUNCTION app.apply_proposer_expiry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM jobs.sync_proposer_claims(NEW);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION jobs.sync_proposer_claims(app.access_grant),app.apply_proposer_expiry() FROM PUBLIC;
CREATE TRIGGER proposer_grant_changed AFTER UPDATE OF revoked,expires_at ON app.access_grant
 FOR EACH ROW WHEN ((OLD.revoked,OLD.expires_at) IS DISTINCT FROM (NEW.revoked,NEW.expires_at))
 EXECUTE FUNCTION app.apply_proposer_expiry();

SELECT jobs.sync_proposer_claims(g) FROM app.access_grant g
 WHERE g.id IN (SELECT grant_id FROM jobs.agent_run WHERE runner='external_mcp' AND state='claimed');
