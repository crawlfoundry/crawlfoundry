-- A teammate can use a shared Google account after locking the website.
-- Keep its owner's membership stable without blocking that read. The wallet
-- still serializes purchases and role changes still wait for the payer.
CREATE OR REPLACE FUNCTION billing.lock_parents(w uuid, payer uuid, client uuid, subject text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM FROM billing.budget WHERE kind='installation' AND billing.budget.subject='local' ORDER BY id FOR UPDATE;
 PERFORM FROM auth."user" WHERE id=subject FOR NO KEY UPDATE;
 PERFORM FROM billing.wallet WHERE organization_id=payer FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing account'; END IF;
 PERFORM FROM app.membership WHERE organization_id=payer AND user_id=subject FOR SHARE;
 PERFORM FROM app.customer WHERE id=client AND organization_id=payer FOR NO KEY UPDATE;
 PERFORM FROM app.workspace WHERE id=w AND organization_id=payer
   AND (session_user='cf_worker' OR customer_id=client) FOR UPDATE;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
END $$;

-- Website commands hold the member or website while inserting rows with an
-- organization foreign key. Let key checks finish while a team change waits.
DO $$
DECLARE target regprocedure; source text;
 place text:='FROM app.organization WHERE id=team FOR UPDATE;';
BEGIN
 FOREACH target IN ARRAY ARRAY['app.lock_team(uuid,text,integer)'::regprocedure,
                               'app.add_offline_site(uuid,uuid,text)'::regprocedure] LOOP
   source:=pg_get_functiondef(target);
   IF cardinality(string_to_array(source,place)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',target;
   END IF;
   EXECUTE replace(source,place,'FROM app.organization WHERE id=team FOR NO KEY UPDATE;');
 END LOOP;
END $$;

-- Edits, including approval of an OAuth request, follow the order of closure:
-- session, organization, member. Don't let a stranger lock the organization.
CREATE OR REPLACE FUNCTION app.connection_owner(team uuid,writing boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text;
BEGIN
 SELECT i.actor INTO who FROM app.identity() i WHERE i.granted_site IS NULL AND app.channel()='app';
 IF session_user<>'cf_app' OR who IS NULL OR team IS NULL THEN RAISE insufficient_privilege; END IF;
 IF writing THEN
   PERFORM FROM auth.session s WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."userId"=who
     AND s."expiresAt">clock_timestamp() FOR SHARE;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   PERFORM FROM app.organization o JOIN app.membership m ON m.organization_id=o.id
     WHERE o.id=team AND m.user_id=who AND m.active AND m.role='owner' FOR NO KEY UPDATE OF o;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   PERFORM FROM app.membership m WHERE m.user_id=who AND m.organization_id=team AND m.active AND m.role='owner' FOR SHARE;
   IF NOT FOUND OR NOT EXISTS(SELECT FROM auth.session s WHERE s.id=app.config('credential')::jsonb->>'sessionId'
     AND s."userId"=who AND s."expiresAt">clock_timestamp()) THEN RAISE insufficient_privilege; END IF;
 ELSE
   PERFORM FROM app.membership m WHERE m.user_id=who AND m.organization_id=team AND m.active AND m.role='owner';
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 RETURN who;
END $$;

-- Agent settings need the stronger lock because a worker reads the current
-- environment under FOR KEY SHARE. Recheck access after either lock waited.
CREATE FUNCTION app.agent_management_actor(team uuid,w uuid) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE card jsonb; who text; person boolean:=app.channel()='app';
BEGIN
 IF session_user<>'cf_app' OR team IS NULL OR person IS NULL THEN RAISE insufficient_privilege; END IF;
 IF person THEN
   card:=app.org_info(team);
   SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL;
 ELSE
   SELECT s.actor INTO who FROM app.sites(w) s WHERE w IS NOT NULL AND s.org=team AND s.writable AND app.grant_opens(w,'agents');
 END IF;
 IF who IS NULL OR app.agents_enabled(team,w) IS NOT TRUE
    OR (person AND (card IS NULL
      OR NOT (card->>'role' IN ('owner','admin') OR (card->>'level'='manage' AND (w IS NOT NULL OR card->>'scope'='all')))
      OR (w IS NOT NULL AND NOT EXISTS(SELECT FROM app.authority(who,w) a WHERE a.org=team))))
 THEN RAISE insufficient_privilege; END IF;
 RETURN who;
END $$;
REVOKE ALL ON FUNCTION app.agent_management_actor(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.agent_manager(team uuid,w uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.agent_management_actor(team,w);
BEGIN
 PERFORM FROM app.organization WHERE id=team FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=who AND m.organization_id=team AND m.active FOR SHARE;
 IF NOT FOUND OR app.agent_management_actor(team,w) IS DISTINCT FROM who THEN RAISE insufficient_privilege; END IF;
 RETURN who;
END $$;

-- The team can invalidate all pairing codes at once. Lock the same team
-- before consuming a code, and recheck the issuer after any wait.
DO $$
DECLARE
 target regprocedure:='app.computer_pair(text,text,text,text,bigint)';
 source text:=pg_get_functiondef(target);
 take_code text:='DELETE FROM app.agent_computer_code WHERE code_hash=hash RETURNING * INTO k;';
 team_lock text:='PERFORM FROM app.organization WHERE id=k.organization_id FOR UPDATE;';
BEGIN
 IF cardinality(string_to_array(source,take_code)) IS DISTINCT FROM 2 OR
    cardinality(string_to_array(source,team_lock)) IS DISTINCT FROM 2 THEN
   RAISE EXCEPTION 'Unexpected definition of %',target;
 END IF;
 EXECUTE replace(replace(source,team_lock,''),take_code,
   'SELECT x.* INTO k FROM app.agent_computer_code x JOIN app.organization o ON o.id=x.organization_id
      WHERE x.code_hash=hash FOR UPDATE OF o;
    IF NOT FOUND THEN RETURN NULL; END IF;
    DELETE FROM app.agent_computer_code WHERE code_hash=hash AND organization_id=k.organization_id RETURNING * INTO k;');
END $$;
