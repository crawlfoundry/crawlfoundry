-- The origin call signs a separate capability. Old mail-ready responses stay unchanged.
CREATE FUNCTION billing.mail_origin_key(proof text,peer uuid,location text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(proof||peer::text||location,'UTF8')),'hex')
$$;

CREATE FUNCTION billing.mail_origin_probe(gid uuid,installation_id uuid,proof text,peer uuid,location text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; at_ms bigint:=billing.now_ms();
 binding text:=billing.mail_origin_key(proof,peer,location);
BEGIN
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid AND side='cloud' AND installation=installation_id FOR UPDATE;
 IF NOT FOUND OR binding IS NULL OR NOT billing.connect_mail_enabled(gid)
   OR billing.connect_mail_owner(gid,installation_id,proof,peer,false) IS NULL THEN RETURN NULL; END IF;
 IF g.mail_checked_at>at_ms-60000 THEN
   IF g.mail_probe IS NOT NULL AND g.mail_checked_at<=at_ms-10000 THEN RETURN NULL; END IF;
   RETURN jsonb_build_object('valid',coalesce(g.mail_verified_at>at_ms-900000 AND g.mail_proof=binding AND g.mail_origin=location,false));
 END IF;
 UPDATE billing.connect_grant SET mail_checked_at=at_ms,mail_probe=binding,
   mail_verified_at=CASE WHEN mail_probe IS NULL THEN mail_verified_at END
  WHERE id=gid AND side='cloud' AND installation=installation_id AND peer_epoch=peer;
 RETURN jsonb_build_object('valid',false,'at',at_ms);
END $$;

CREATE FUNCTION billing.mail_origin_verify(gid uuid,installation_id uuid,proof text,peer uuid,location text,started bigint,verified boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM FROM billing.connect_grant WHERE id=gid AND side='cloud' AND installation=installation_id FOR UPDATE;
 IF NOT FOUND OR NOT billing.connect_mail_enabled(gid)
    OR billing.connect_mail_owner(gid,installation_id,proof,peer,false) IS NULL THEN RETURN false; END IF;
 IF verified IS NOT TRUE OR started<=billing.now_ms()-10000 THEN
   UPDATE billing.connect_grant SET mail_verified_at=NULL,mail_origin=NULL,mail_proof=NULL,mail_probe=NULL
    WHERE id=gid AND side='cloud' AND installation=installation_id AND peer_epoch=peer
     AND mail_checked_at=started AND mail_probe=billing.mail_origin_key(proof,peer,location);
   RETURN false;
 END IF;
 UPDATE billing.connect_grant SET mail_verified_at=billing.now_ms(),mail_origin=location,origin=location,
   mail_proof=mail_probe,mail_probe=NULL
  WHERE id=gid AND side='cloud' AND installation=installation_id AND peer_epoch=peer
   AND location ~ '^https://[a-z0-9.-]{1,253}$' AND mail_probe=billing.mail_origin_key(proof,peer,location)
   AND mail_checked_at=started AND started>billing.now_ms()-10000;
 RETURN FOUND;
END $$;

-- Only the recipient's signed action can release an unanswered slot.
CREATE FUNCTION billing.mail_link_answer(mac text,gid uuid,event uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.service_mode() NOT IN ('cloud','connect-cloud')
    OR app.config('credential') IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.connect_send SET answered_at=coalesce(answered_at,billing.now_ms())
  WHERE grant_id=gid AND event_id=event AND address_mac=mac AND template IN ('invite','handover')
    AND (reason IS NULL OR reason='unavailable');
 RETURN FOUND;
END $$;

CREATE FUNCTION billing.mail_invite_accepted(gid uuid,installation_id uuid,proof text,peer uuid,event uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.mail_link_answer(s.address_mac,gid,event)
 FROM billing.connect_send s WHERE s.grant_id=gid AND s.event_id=event AND s.template IN ('invite','handover')
   AND billing.connect_mail_owner(gid,installation_id,proof,peer,false) IS NOT NULL
$$;
REVOKE ALL ON FUNCTION billing.mail_invite_accepted(uuid,uuid,text,uuid,uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.mail_invite_accepted(uuid,uuid,text,uuid,uuid) TO cf_app;

REVOKE ALL ON FUNCTION billing.mail_origin_key(text,uuid,text),
 billing.mail_origin_probe(uuid,uuid,text,uuid,text),billing.mail_origin_verify(uuid,uuid,text,uuid,text,bigint,boolean),
 billing.mail_link_answer(text,uuid,uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.mail_origin_probe(uuid,uuid,text,uuid,text),
 billing.mail_origin_verify(uuid,uuid,text,uuid,text,bigint,boolean),billing.mail_link_answer(text,uuid,uuid) TO cf_app;

CREATE OR REPLACE FUNCTION billing.connect_send_limit(gid uuid,mac text,kind text,at_ms bigint) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE midnight bigint:=at_ms-at_ms%86400000; payer billing.connect_grant;
 links boolean:=kind IN ('invite','handover','received');
 member boolean:=kind IN ('alert','digest','alertAsk');
BEGIN
 SELECT * INTO STRICT payer FROM billing.connect_grant WHERE id=gid;
 IF links AND EXISTS(SELECT FROM billing.connect_send s JOIN billing.connect_grant g ON g.id=s.grant_id
     WHERE g.organization_id=payer.organization_id AND s.created_at>=midnight AND (s.reason IS NULL OR s.reason='unavailable')
       AND s.template IN ('invite','handover','received')
     HAVING count(*)>=CASE WHEN billing.new_mail_payer(payer.organization_id,at_ms) THEN 5 ELSE 20 END)
 THEN RETURN 'limit'; END IF;
 IF EXISTS(SELECT FROM billing.connect_send s JOIN billing.connect_grant g ON g.id=s.grant_id
     WHERE g.installation=payer.installation AND s.created_at>=midnight AND (s.reason IS NULL OR s.reason='unavailable')
     HAVING (payer.issued_at>at_ms-604800000 AND kind NOT IN ('reset','address','taken')
         AND count(*) FILTER(WHERE s.template NOT IN ('reset','address','taken'))>=17)
       OR count(*)>=(CASE WHEN payer.issued_at>at_ms-604800000 THEN 20 ELSE 100 END)
       OR (payer.issued_at>at_ms-604800000 AND kind NOT IN ('code','reset','address','taken','invite','handover')
         AND count(*) FILTER(WHERE s.template NOT IN ('code','reset','address','taken','invite','handover'))>=12))
   OR billing.connect_mail_full(gid,midnight,kind IN ('code','reset','address','taken','invite','handover'),
        kind IN ('reset','address','taken'))
 THEN RETURN 'limit'; END IF;
 IF mac IS NULL THEN RETURN NULL; END IF;
 IF billing.connect_mail_blocked(mac) THEN RETURN 'blocked'; END IF;
 IF kind IN ('invite','handover','alertAsk','confirm') AND EXISTS(
    SELECT FROM billing.connect_send s JOIN billing.connect_grant g ON g.id=s.grant_id
    WHERE s.address_mac=mac AND s.template IN ('invite','handover','alertAsk','confirm') AND s.answered_at IS NULL
      AND s.created_at>at_ms-2592000000 AND (s.reason IS NULL OR s.reason='unavailable')
    HAVING count(*)>=12 OR count(*) FILTER(WHERE g.organization_id=payer.organization_id)>=3)
 THEN RETURN 'recipient_limit'; END IF;
 IF EXISTS(SELECT FROM billing.connect_send s JOIN billing.connect_grant g ON g.id=s.grant_id
     WHERE s.address_mac=mac AND s.created_at>at_ms-86400000 AND (s.reason IS NULL OR s.reason='unavailable')
       AND (s.template IN ('invite','handover','received','confirm','report'))=(links OR kind IN ('confirm','report'))
       AND (s.template IN ('alert','digest','alertAsk'))=member
       AND (s.template IN ('code','address','reset'))=(kind IN ('code','address','reset'))
     HAVING count(*)>=CASE WHEN kind IN ('code','address','reset') THEN 50 ELSE 20 END
       OR count(*) FILTER(WHERE g.organization_id=payer.organization_id)>=20
       OR count(*) FILTER(WHERE g.installation=payer.installation)>=
         CASE WHEN kind IN ('code','address','reset') THEN 10 ELSE 5 END
       OR max(s.created_at) FILTER(WHERE g.installation=payer.installation)>at_ms-45000)
 THEN RETURN 'recipient_limit'; END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION billing.mail_pair_available(team uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_pair_decide'),hashtext(team::text));
 RETURN (SELECT count(*) FROM billing.connect_grant WHERE organization_id=team AND side='cloud'
   AND term=2 AND revoked_at IS NULL)<10;
END $$;
REVOKE ALL ON FUNCTION billing.mail_pair_available(uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Keep the code requirement on outstanding invitations after a disconnect.

CREATE FUNCTION app.link_copy() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.mail_route('code')='connect' AND app.mail_route('known')='connect'
  AND EXISTS(SELECT FROM app.person_mail_link('code') c JOIN billing.connect_local l ON l.grant_id=c.link
    WHERE l.status->'mailLinks'='true'::jsonb),false)
$$;

CREATE FUNCTION app.link_route(kind text,origin_hash text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.mail_route(kind)='smtp' THEN 'smtp'
   WHEN app.mail_route(kind)='connect' AND EXISTS(
     SELECT FROM app.person_mail_link(kind) c JOIN billing.connect_local l ON l.grant_id=c.link
      WHERE l.status->>'mailOrigin'=origin_hash) THEN 'connect'
   WHEN app.link_copy() THEN 'copy' END
 WHERE kind IN ('invite','handover','received')
$$;
REVOKE ALL ON FUNCTION app.link_route(text,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.link_route(text,text) TO cf_app;

CREATE OR REPLACE FUNCTION app.invitation_way() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN (EXISTS(SELECT FROM app.installation WHERE service_mode<>'selfhost')
   AND EXISTS(SELECT FROM app.mail_setting)) OR app.link_copy()
   THEN 'code' ELSE 'direct' END
$$;

CREATE FUNCTION app.protect_invitation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 NEW.requires_code:=app.link_copy();
 RETURN NEW;
END $$;
CREATE TRIGGER protect_invitation BEFORE INSERT OR UPDATE OF token_hash ON app.invitation
 FOR EACH ROW EXECUTE FUNCTION app.protect_invitation();

-- Keep the full membership checks in one private implementation.
DO $change$
DECLARE source text:=pg_get_functiondef('app.join_organization(text,text,text)'::regprocedure);
 marker text:='FUNCTION app.join_organization(';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected invitation function'; END IF;
 EXECUTE replace(source,marker,'FUNCTION app.join_proven(');
END $change$;
REVOKE ALL ON FUNCTION app.join_proven(text,text,text),app.protect_invitation(),app.link_copy()
 FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE OR REPLACE FUNCTION app.join_organization(ticket text,display_name text,credential_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF credential_hash IS NOT NULL AND (app.invitation_way()='code' OR
    EXISTS(SELECT FROM app.invitation WHERE token_hash=ticket AND requires_code)) THEN RETURN NULL; END IF;
 RETURN app.join_proven(ticket,display_name,credential_hash);
END $$;

ALTER TABLE app.mail_outbox
 DROP CONSTRAINT mail_outbox_person_template_check,
 DROP CONSTRAINT mail_code_deadline,
 ADD CONSTRAINT mail_outbox_person_template_check CHECK(person_template IN
   ('code','reset','address','known','taken','changed','resetAsked','test','invite','handover','received')) NOT VALID,
 ADD CONSTRAINT mail_code_deadline CHECK((code_until IS NOT NULL)=coalesce(person_template IN
   ('code','reset','address','invite','handover','received'),false)) NOT VALID;
-- @online
ALTER TABLE app.mail_outbox VALIDATE CONSTRAINT mail_code_deadline;

-- Only project the state for the current token in the authorized list.
CREATE FUNCTION app.link_delivery(kind text,ticket text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT jsonb_build_object('delivery',state) FROM app.mail_outbox
   WHERE person_template IN ('invite','handover') AND person_template=kind AND split_part(idempotency,':',-1)=ticket
   ORDER BY created_at DESC LIMIT 1),'{}'::jsonb)
$$;
REVOKE ALL ON FUNCTION app.link_delivery(text,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;
-- @online
CREATE INDEX mail_link_delivery ON app.mail_outbox(person_template,split_part(idempotency,':',-1))
 WHERE person_template IN ('invite','handover');

-- The outbox holds the digest of the invitation or the ID of the new workspace.
CREATE FUNCTION app.link_deadline(kind text,idem text,address text,at_ms bigint,admit boolean)
RETURNS bigint LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; deadline bigint;
BEGIN
 IF admit THEN
   IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' THEN RETURN NULL; END IF;
   IF kind='invite' AND EXISTS(SELECT FROM app.invitation WHERE token_hash=split_part(idem,':',3) AND operator)
   THEN who:=app.mail_operator(); ELSE who:=app.personal_actor(); END IF;
   IF who IS NULL THEN RETURN NULL; END IF;
 END IF;
 IF kind='invite' THEN
   SELECT v.expires_at INTO deadline FROM app.invitation v
    LEFT JOIN app.membership m ON m.organization_id=v.organization_id AND m.user_id=v.issuer AND m.active
    WHERE v.token_hash=split_part(idem,':',3) AND v.requires_code AND v.email=lower(address)
     AND v.epoch::text=app.config('epoch') AND (NOT admit OR v.issuer=who)
     AND CASE WHEN v.operator THEN app.operator_invitation(v)
       ELSE m.active AND app.account_open(v.issuer) AND v.issuer_stamp=app.org_stamp(m) AND app.delegable(m,v.permission) END;
 ELSIF kind='handover' THEN
   SELECT h.expires_at INTO deadline FROM app.site_handover h
    JOIN app.workspace w ON w.id=h.workspace_id AND w.organization_id=h.source
    JOIN app.membership m ON m.organization_id=h.source AND m.user_id=h.sender AND m.active AND m.role='owner'
    WHERE h.token_hash=split_part(idem,':',2) AND h.epoch::text=app.config('epoch')
     AND h.source_stamp=app.org_stamp(m) AND (NOT admit OR h.sender=who)
     AND EXISTS(SELECT FROM app.authority(h.sender,w.id) a WHERE a.org=h.source AND a.site=w.id AND a.writable)
     AND h.scope=app.handover_scope(w,h.sender) AND app.closure_state(w.id) IS NULL;
 ELSIF kind='received' THEN
   SELECT r.at+86400000 INTO deadline FROM app.organization_event r
    JOIN app.workspace w ON w.id::text=r.subject AND w.organization_id=r.organization_id
    JOIN auth."user" u ON u.id=r.actor AND lower(u.email)=lower(address)
    JOIN app.membership m ON m.organization_id=r.organization_id AND m.user_id=r.actor AND m.active AND m.role='owner'
    WHERE r.action='receiveSite' AND r.subject=split_part(idem,':',2) AND app.account_open(r.actor)
     AND (NOT admit OR (r.at>at_ms-60000 AND EXISTS(SELECT FROM app.organization_event s
       WHERE s.action='transferSite' AND s.actor=who AND s.subject=split_part(idem,':',3)
         AND s.at BETWEEN r.at-60000 AND r.at AND s.target=r.target AND s.after=r.after)));
 END IF;
 RETURN CASE WHEN deadline>at_ms THEN deadline END;
END $$;
REVOKE ALL ON FUNCTION app.link_deadline(text,text,text,bigint,boolean) FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $change$
DECLARE target text; prior text; replacement text; source text;
BEGIN
 FOR target,prior,replacement IN SELECT * FROM (VALUES
  ('billing.connect_pair_open(jsonb)',
   $a$IF m.user_id IS NOT NULL AND prior IS NULL$a$,
   $b$IF m.user_id IS NOT NULL AND prior IS NULL AND billing.mail_pair_available(t.organization_id)$b$),
  ('billing.connect_pair_decide(uuid,text,integer,uuid,boolean,integer,integer,text)',
   $a$IF g.id IS NOT NULL AND g.organization_id=team THEN$a$,
   $b$IF (g.organization_id IS DISTINCT FROM team OR g.revoked_at IS NOT NULL OR g.term<>2)
   AND NOT billing.mail_pair_available(team) THEN RETURN 'limit_reached'; END IF;
 IF g.id IS NOT NULL AND g.organization_id=team THEN$b$),
  ('billing.connect_send_open(uuid,uuid,text,uuid,uuid,text,text,text)',
   $a$prior billing.connect_send; refusal text;$a$,
   $b$prior billing.connect_send; refusal text; destination text;$b$),
  ('billing.connect_send_open(uuid,uuid,text,uuid,uuid,text,text,text)',
   $a$IF FOUND THEN
   IF prior.state<>'sending'$a$,
   $b$IF kind IN ('invite','handover','received') AND
   (prior.event_id IS NULL OR (prior.retry_mac<>'' AND prior.confirmed_at IS NULL)) THEN
   SELECT mail_origin INTO destination FROM billing.connect_grant
    WHERE id=gid AND installation=installation_id AND peer_epoch=peer AND side='cloud'
      AND (mail_probe IS NULL OR mail_checked_at>at_ms-10000)
      AND mail_verified_at>at_ms-900000 AND mail_proof=billing.mail_origin_key(proof,peer,mail_origin);
   IF destination IS NULL AND EXISTS(SELECT FROM billing.connect_grant WHERE id=gid
       AND mail_probe IS NOT NULL AND mail_checked_at>at_ms-10000)
   THEN RETURN '{"state":"checking"}'::jsonb; END IF;
   IF destination IS NULL THEN RETURN billing.connect_send_reply('unavailable'); END IF;
 END IF;
 IF prior.event_id IS NOT NULL THEN
   IF prior.state<>'sending'$b$),
  ('billing.connect_send_open(uuid,uuid,text,uuid,uuid,text,text,text)',
   $a$'warn',false,'created',prior.created_at$a$,
   $b$'warn',false,'origin',destination,'created',prior.created_at$b$),
  ('billing.connect_send_open(uuid,uuid,text,uuid,uuid,text,text,text)',
   $a$RETURN jsonb_build_object('state','sending','warn',billing.connect_mail_warn(at_ms$a$,
   $b$RETURN jsonb_build_object('state','sending','origin',destination,'warn',billing.connect_mail_warn(at_ms$b$),
  ('billing.connect_local_status(uuid,jsonb)',
   $a$UPDATE billing.connect_local SET status=CASE WHEN$a$,
   $b$IF s->'mailLinks'='null'::jsonb AND s->>'state'='active' THEN
   SELECT s||jsonb_build_object('mailLinks',status->'mailLinks') INTO s FROM billing.connect_local WHERE grant_id=gid;
 END IF;
 UPDATE billing.connect_local SET status=CASE WHEN$b$),
  ('app.confirm_signup(text,text)',
   $a$app.join_organization(r.invitation,r.name,r.password)$a$,
   $b$app.join_proven(r.invitation,r.name,r.password)$b$),
  ('app.person_mail_link(text)',
   $a$AND kind IN ('code','reset','address','known','taken','changed','resetAsked','test')$a$,
   $b$AND (kind IN ('code','reset','address','known','taken','changed','resetAsked','test')
      OR (kind IN ('invite','handover','received') AND l.status->'mailLinks'='true'::jsonb
       AND l.status->'mailTemplates' @> '["code","known"]'::jsonb AND l.status_at>billing.now_ms()-900000
       AND l.status->>'mailOrigin' ~ '^[0-9a-f]{64}$'))$b$),
  ('app.operator_invite(uuid,text,jsonb,integer,text)',
   $a$IF NOT EXISTS(SELECT FROM app.mail_setting) THEN$a$,
   $b$IF app.mail_route('invite') IS NULL AND NOT app.link_copy() THEN$b$),
  ('app.org_team(uuid)',
   $a$'expiresAt',v.expires_at) ORDER BY v.created_at$a$,
   $b$'expiresAt',v.expires_at)||app.link_delivery('invite',v.token_hash) ORDER BY v.created_at$b$),
  ('app.site_handover_change(uuid,text,integer,jsonb,text)',
   $a$END) ORDER BY x.expires_at DESC)$a$,
   $b$END)||CASE WHEN x.source=team THEN app.link_delivery('handover',x.token_hash)
          ELSE '{}'::jsonb END ORDER BY x.expires_at DESC)$b$),
  ('app.site_handover_change(uuid,text,integer,jsonb,text)',
   $a$WHEN NOT app.mail_ready() THEN$a$,
   $b$WHEN app.mail_route('handover') IS NULL THEN$b$),
  ('app.site_handover_change(uuid,text,integer,jsonb,text)',
   $a$'mailed',app.mail_ready()$a$,
   $b$'mailed',app.mail_route('received') IS NOT NULL$b$),
  ('app.enqueue_person_mail(text,text,text,text,text,text,text)',
   $a$OR kind NOT IN ('code','known','address','taken','changed','reset','resetAsked')$a$,
   $b$OR kind NOT IN ('code','known','address','taken','changed','reset','resetAsked','invite','handover','received')$b$),
  ('app.enqueue_person_mail(text,text,text,text,text,text,text)',
   $a$IF kind IN ('code','known') THEN$a$,
   $b$IF kind IN ('invite','handover','received') THEN
   IF via<>'connect' OR idem IS NULL OR body IS NULL THEN RAISE insufficient_privilege; END IF;
   deadline:=app.link_deadline(kind,idem,address,at_ms,true);
   IF deadline IS NULL THEN RETURN NULL; END IF;
   IF kind='invite' THEN
     SELECT id INTO queued FROM app.mail_outbox
      WHERE split_part(idempotency,':',2)=split_part(idem,':',2) AND idempotency LIKE 'invitation:%';
     IF FOUND THEN RETURN jsonb_build_object('id',queued,'created',false); END IF;
   END IF;
 ELSIF kind IN ('code','known') THEN$b$),
  ('app.code_live(app.mail_outbox,bigint)',
   $a$ELSE false END)$a$,
   $b$ELSE coalesce(app.link_deadline(m.person_template,m.idempotency,m.recipient,at_ms,false)=m.code_until,false) END)$b$)
 ) changes(target,prior,replacement) LOOP
   source:=replace(pg_get_functiondef(target::regprocedure),E'\r\n',E'\n');
   prior:=replace(prior,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',target,prior; END IF;
   EXECUTE replace(source,prior,replace(replacement,E'\r\n',E'\n'));
 END LOOP;
END $change$;
