ALTER TABLE billing.connect_send FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.connect_mail_replay FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.connect_mail_hook FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.mail_block FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.connect_send TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON billing.connect_mail_replay TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON billing.connect_mail_hook TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON billing.mail_block TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.connect_send,billing.connect_mail_replay,billing.connect_mail_hook,billing.mail_block
 FROM PUBLIC,cf_app,cf_worker,cf_auth;

INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT (SELECT max(position) FROM app.erasure_rule)+n,rel,mode,NULL,
 CASE WHEN mode='erase' THEN 't.grant_id IN (SELECT id FROM billing.connect_grant WHERE organization_id=$1)' END,
 NULL,'{}',note FROM (VALUES
 (1,'billing.connect_send','erase','Connect mail deliveries'),
 (2,'billing.connect_mail_replay','erase','Connect mail replay protection'),
 (3,'billing.connect_mail_hook','shared','Short-lived webhook fingerprints'),
 (4,'billing.mail_block','shared','Address suppression across all installations')
 ) rules(n,rel,mode,note);

-- Only notices are bound to the original verified recipient.
CREATE FUNCTION billing.connect_mail_owner(gid uuid,installation_id uuid,proof text,peer uuid,original boolean)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT u.email FROM billing.connect_grant g
 JOIN app.membership m ON m.organization_id=g.organization_id
   AND (NOT original OR (m.user_id=g.approver AND m.incarnation=g.incarnation)) AND m.active AND m.role='owner'
 JOIN auth."user" u ON u.id=m.user_id AND u."emailVerified" AND app.account_open(u.id)
 WHERE g.id=gid AND g.side='cloud' AND g.peer_epoch=peer AND billing.connect_link_live(g)
   AND app.service_mode() IN ('cloud','connect-cloud') AND app.config('credential') IS NULL
   AND billing.connect_signer(gid,installation_id,proof) IS NOT NULL
   AND NOT EXISTS(SELECT FROM app.closure WHERE kind='organization' AND target=g.organization_id::text)
 LIMIT 1
$$;

CREATE OR REPLACE FUNCTION billing.connect_mail_recipient(gid uuid,installation_id uuid,proof text,peer uuid)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_mail_owner(gid,installation_id,proof,peer,true)
 WHERE billing.connect_mail_enabled(gid)
   AND NOT EXISTS(SELECT FROM billing.connect_mail m JOIN billing.connect_grant g ON g.approver=m.approver
     WHERE g.id=gid AND m.stopped_at IS NOT NULL)
$$;

CREATE FUNCTION billing.connect_mail_offer(gid uuid,installation_id uuid,proof text,peer uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('templates',billing.connect_mail_enabled(gid)
   AND billing.connect_mail_owner(gid,installation_id,proof,peer,false) IS NOT NULL,
   'recipient',billing.connect_mail_recipient(gid,installation_id,proof,peer))
$$;

CREATE FUNCTION billing.connect_mail_blocked(mac text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user<>'cf_app' OR NOT app.ready() OR app.service_mode() NOT IN ('cloud','connect-cloud')
   OR EXISTS(SELECT FROM billing.mail_block WHERE address_mac=mac)
$$;

-- Include uncertain submissions, even if a provider confirmation is still missing.
CREATE FUNCTION billing.connect_mail_total(midnight bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (SELECT count(*) FROM billing.connect_mail WHERE created_at>=midnight AND state NOT IN ('retry','exhausted'))
   +(SELECT count(*) FROM billing.connect_send WHERE created_at>=midnight AND (reason IS NULL OR reason='unavailable'))
$$;
CREATE FUNCTION billing.connect_mail_maximum() RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((billing.connect_mail_setting(NULL)).daily,1000)
$$;
CREATE FUNCTION billing.connect_mail_warn(midnight bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_mail_total(midnight)=(billing.connect_mail_maximum()::bigint*4+4)/5
$$;

-- Only an undisputed live payment can qualify for the reserve.
CREATE FUNCTION billing.new_mail_payer(team uuid,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM billing.checkout c WHERE c.organization_id=team
   AND c.mode='live' AND c.provider<>'sample' AND c.paid_at<=at_ms-604800000
   AND c.net>0 AND c.refunded_gross=0 AND billing.refunded_net(c)=0 AND c.refund_hold IS NULL
   AND billing.purchase_proof(team,c.id))
$$;
REVOKE ALL ON FUNCTION billing.new_mail_payer(uuid,bigint) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Count each delivery once, including notices. A resume starts a new observation period.
CREATE FUNCTION billing.check_mail_payer(gid uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; prior billing.connect_mail_control; at_ms bigint:=billing.now_ms(); since_ms bigint;
BEGIN
 SELECT organization_id INTO STRICT team FROM billing.connect_grant WHERE id=gid;
 prior:=billing.payer_mail_setting(team);
 IF prior.enabled IS FALSE THEN RETURN false; END IF;
 since_ms:=greatest(at_ms-604800000,prior.changed_at);
 IF NOT EXISTS(SELECT FROM billing.connect_mail_hook WHERE issue IS NOT NULL AND created_at>=since_ms)
 THEN RETURN false; END IF;
 IF EXISTS(
   WITH deliveries AS (
     SELECT s.grant_id,s.event_id,'mail-send:' AS prefix FROM billing.connect_send s
      WHERE s.created_at>since_ms AND (s.state='sent' OR s.confirmed_at IS NOT NULL)
     UNION ALL
     SELECT m.grant_id,m.event_id,'mail:' FROM billing.connect_mail m
      WHERE m.created_at>since_ms AND (m.state='sent' OR m.provider_id IS NOT NULL)
   ), events AS (
     SELECT encode(sha256(convert_to(d.prefix||d.grant_id::text||':'||d.event_id::text,'UTF8')),'hex') AS dispatch
     FROM deliveries d JOIN billing.connect_grant g ON g.id=d.grant_id WHERE g.organization_id=team
   )
   SELECT FROM events e LEFT JOIN billing.connect_mail_hook h ON h.dispatch=e.dispatch
   HAVING count(DISTINCT e.dispatch) FILTER(WHERE h.issue='complained')>=2
     OR (count(DISTINCT e.dispatch)>=20 AND
       count(DISTINCT e.dispatch) FILTER(WHERE h.issue='bounced')*10>count(DISTINCT e.dispatch))
 ) THEN
   INSERT INTO billing.connect_mail_control(epoch,payer_id,enabled,changed_at,changed_by)
    SELECT epoch,team,false,at_ms,'automatic' FROM app.installation;
   RETURN true;
 END IF;
 RETURN false;
END $$;
REVOKE ALL ON FUNCTION billing.check_mail_payer(uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- New payers share at most four fifths of the daily budget.
CREATE FUNCTION billing.connect_mail_full(gid uuid,midnight bigint,reserved boolean DEFAULT false,recovery boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH payer AS (
   SELECT organization_id AS team,billing.new_mail_payer(organization_id,billing.now_ms()) AS fresh,
     billing.connect_mail_maximum()::bigint AS maximum FROM billing.connect_grant WHERE id=gid
 ), deliveries AS (
   SELECT grant_id,template IN ('code','reset','address','taken','invite','handover') AS priority,
     template IN ('reset','address','taken') AS recovery_mail FROM billing.connect_send WHERE created_at>=midnight AND (reason IS NULL OR reason='unavailable')
   UNION ALL
   SELECT grant_id,false,false FROM billing.connect_mail WHERE created_at>=midnight AND state NOT IN ('retry','exhausted')
 )
 SELECT billing.connect_mail_total(midnight)>=maximum
   OR (fresh AND billing.connect_mail_total(midnight)>=maximum*4/5)
   OR (fresh AND NOT recovery AND (SELECT count(*) FROM deliveries m
     JOIN billing.connect_grant g ON g.id=m.grant_id WHERE g.organization_id=team AND NOT m.recovery_mail)>=17)
   OR (fresh AND NOT reserved AND (SELECT count(*) FROM deliveries m
     JOIN billing.connect_grant g ON g.id=m.grant_id WHERE g.organization_id=team AND NOT m.priority)>=12)
   OR (SELECT count(*) FROM deliveries m JOIN billing.connect_grant g ON g.id=m.grant_id
     WHERE g.organization_id=team)>=least(CASE WHEN fresh THEN 20 ELSE 200 END,maximum*4/5)
 FROM payer
$$;

-- Use the same check before and inside the reservation lock.
CREATE FUNCTION billing.connect_notice_full(gid uuid,kind integer,midnight bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_mail_full(gid,midnight) OR EXISTS (
   SELECT FROM billing.connect_mail m JOIN billing.connect_grant g ON g.id=m.grant_id
   JOIN billing.connect_grant payer ON payer.id=gid AND payer.organization_id=g.organization_id
   WHERE m.created_at>=midnight AND m.state NOT IN ('retry','exhausted')
   HAVING count(*)>=50 OR (kind<4 AND count(*) FILTER(WHERE m.template<4)>=40))
$$;
REVOKE ALL ON FUNCTION billing.connect_notice_full(uuid,integer,bigint) FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $change$
DECLARE source text; prior text:=$a$IF EXISTS (
   SELECT FROM billing.connect_mail m JOIN billing.connect_grant g ON g.id=m.grant_id
   WHERE m.created_at>=midnight AND m.state NOT IN ('retry','exhausted')
   HAVING count(*)>=1000 OR count(*) FILTER (WHERE m.grant_id=gid)>=50
     OR count(*) FILTER (WHERE g.organization_id=payer.organization_id)>=50
     OR (kind<4 AND count(*) FILTER (WHERE g.organization_id=payer.organization_id AND m.template<4)>=40)
 ) THEN$a$;
BEGIN
 source:=replace(pg_get_functiondef('billing.connect_mail_open(uuid,uuid,text,uuid,uuid,integer,text,text)'::regprocedure),E'\r\n',E'\n');
 prior:=replace(prior,E'\r\n',E'\n');
 IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected mail limit'; END IF;
 EXECUTE replace(source,prior,'IF billing.connect_notice_full(gid,kind,midnight) THEN');
END $change$;
REVOKE ALL ON FUNCTION billing.connect_mail_open(uuid,uuid,text,uuid,uuid,integer,text,text) FROM cf_app;

-- A signed provider receipt may precede the response to the HTTP request.
DO $change$
DECLARE source text; prior text; replacement text;
BEGIN
 source:=pg_get_functiondef('billing.connect_mail_finish(uuid,uuid,text,uuid,text,text)'::regprocedure);
 FOR prior,replacement IN SELECT * FROM (VALUES
   ($a$UPDATE billing.connect_mail SET state=$a$,
    $b$PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 UPDATE billing.connect_mail SET state=$b$),
   ($a$RETURN result;$a$,
    $b$IF result='sent' AND billing.check_mail_payer(gid) THEN RETURN 'sent_warn'; END IF;
 RETURN result;$b$),
   ($a$WHEN outcome='sent'$a$,$b$WHEN outcome='sent' OR provider_id IS NOT NULL$b$),
   ('provider_id=receipt,finished_at','provider_id=coalesce(receipt,provider_id),finished_at')
 ) changes(prior,replacement) LOOP
   IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected mail receipt'; END IF;
   source:=replace(source,prior,replacement);
 END LOOP;
 EXECUTE source;
END $change$;

CREATE FUNCTION billing.connect_notice_open(gid uuid,installation_id uuid,proof text,peer uuid,
 event uuid,kind integer,lang text,token_hash text,expected text,mac text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE address text; answer jsonb; opened bigint; now_ms bigint:=billing.now_ms();
BEGIN
 IF billing.connect_mail_recipient(gid,installation_id,proof,peer) IS NOT NULL
   AND NOT billing.connect_mail_blocked(mac)
   AND NOT EXISTS(SELECT FROM billing.connect_mail WHERE grant_id=gid AND event_id=event AND state<>'retry')
   AND billing.connect_notice_full(gid,kind,now_ms-now_ms%86400000)
 THEN RETURN '{"state":"refused","reason":"limit_reached"}'::jsonb; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 PERFORM FROM billing.connect_grant WHERE id=gid FOR UPDATE;
 IF NOT billing.connect_mail_released() THEN RETURN '{"state":"refused","reason":"mail_unavailable"}'::jsonb; END IF;
 address:=billing.connect_mail_recipient(gid,installation_id,proof,peer);
 IF address IS NULL OR encode(sha256(convert_to(gid::text||lower(address),'UTF8')),'hex') IS DISTINCT FROM expected
   OR (mac ~ '^[0-9a-f]{64}$') IS NOT TRUE OR billing.connect_mail_blocked(mac)
 THEN RETURN '{"state":"refused","reason":"forbidden"}'::jsonb; END IF;
 answer:=billing.connect_mail_open(gid,installation_id,proof,peer,event,kind,lang,token_hash);
 IF answer->>'state'='sending' THEN
   UPDATE billing.connect_mail SET address_hash=mac
    WHERE grant_id=gid AND event_id=event AND state='sending' AND address_hash=expected RETURNING created_at INTO opened;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   answer:=answer||jsonb_build_object('warn',billing.connect_mail_warn(opened-opened%86400000));
 END IF;
 RETURN answer;
END $$;

CREATE FUNCTION billing.connect_send_reply(reason text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN reason IS NULL THEN '{"state":"sent"}'::jsonb
   ELSE jsonb_build_object('state','refused','reason',reason) END
$$;

CREATE FUNCTION billing.connect_send_limit(gid uuid,mac text,kind text,at_ms bigint) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE midnight bigint:=at_ms-at_ms%86400000; payer billing.connect_grant;
BEGIN
 SELECT * INTO STRICT payer FROM billing.connect_grant WHERE id=gid;
 IF billing.connect_mail_blocked(mac) THEN RETURN 'blocked'; END IF;
 IF EXISTS(SELECT FROM billing.connect_send s JOIN billing.connect_grant g ON g.id=s.grant_id
     WHERE s.address_mac=mac AND s.created_at>at_ms-86400000 AND (s.reason IS NULL OR s.reason='unavailable')
       AND (s.template IN ('code','address','reset'))=(kind IN ('code','address','reset'))
     HAVING count(*)>=CASE WHEN kind IN ('code','address','reset') THEN 50 ELSE 20 END
       OR count(*) FILTER(WHERE g.organization_id=payer.organization_id)>=20
       OR count(*) FILTER(WHERE g.installation=payer.installation)>=
         CASE WHEN kind IN ('code','address','reset') THEN 10 ELSE 5 END
       OR max(s.created_at) FILTER(WHERE g.installation=payer.installation)>at_ms-45000)
 THEN RETURN 'recipient_limit'; END IF;
 IF EXISTS(SELECT FROM billing.connect_send s JOIN billing.connect_grant g ON g.id=s.grant_id
     WHERE g.installation=payer.installation AND s.created_at>=midnight AND (s.reason IS NULL OR s.reason='unavailable')
     HAVING count(*)>=(CASE WHEN payer.issued_at>at_ms-604800000 THEN 20 ELSE 100 END))
   OR billing.connect_mail_full(gid,midnight)
 THEN RETURN 'limit'; END IF;
 RETURN NULL;
END $$;

-- Local delivery checks the actual expiry and revocation before every attempt.
CREATE FUNCTION billing.mail_retry_window(kind text) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE kind WHEN 'invite' THEN 604800000 WHEN 'reset' THEN 86400000 ELSE 900000 END
$$;
REVOKE ALL ON FUNCTION billing.mail_retry_window(text) FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION billing.connect_send_open(gid uuid,installation_id uuid,proof text,peer uuid,
 event uuid,kind text,mac text,retry_key text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint; prior billing.connect_send; refusal text;
BEGIN
 IF billing.connect_signer(gid,installation_id,proof) IS NULL OR event IS NULL
   OR (mac IS NOT NULL AND mac !~ '^[0-9a-f]{64}$') THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_send'),hashtext(gid::text||event::text));
 -- Fast refusal only. Recheck under the lock before reserving a delivery.
 IF billing.connect_mail_owner(gid,installation_id,proof,peer,false) IS NULL THEN
   RETURN billing.connect_send_reply('paused');
 END IF;
 SELECT * INTO prior FROM billing.connect_send WHERE grant_id=gid AND event_id=event;
 IF FOUND AND prior.state<>'sending' THEN RETURN billing.connect_send_reply(prior.reason); END IF;
 IF mac IS NOT NULL AND prior.event_id IS NULL
   AND NOT EXISTS(SELECT FROM billing.connect_mail_replay WHERE grant_id=gid
     AND fingerprint=encode(sha256(uuid_send(gid)||uuid_send(event)),'hex')) THEN
   refusal:=CASE WHEN NOT billing.connect_mail_enabled(gid) THEN 'paused'
     ELSE billing.connect_send_limit(gid,mac,kind,billing.now_ms()) END;
   IF refusal IS NOT NULL THEN RETURN billing.connect_send_reply(refusal); END IF;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 PERFORM FROM billing.connect_grant WHERE id=gid AND installation=installation_id FOR UPDATE;
 IF billing.connect_mail_owner(gid,installation_id,proof,peer,false) IS NULL THEN
   RETURN billing.connect_send_reply('paused');
 END IF;
 SELECT reason INTO refusal FROM billing.connect_mail_replay WHERE grant_id=gid
   AND fingerprint=encode(sha256(uuid_send(gid)||uuid_send(event)),'hex');
 IF FOUND THEN RETURN billing.connect_send_reply(refusal); END IF;
 at_ms:=billing.now_ms();
 SELECT * INTO prior FROM billing.connect_send WHERE grant_id=gid AND event_id=event FOR UPDATE;
 IF FOUND THEN
   IF prior.state<>'sending' THEN RETURN billing.connect_send_reply(prior.reason); END IF;
   -- The empty marker keeps a concurrent retry from reopening this claim.
   IF prior.retry_mac<>'' AND prior.confirmed_at IS NULL AND prior.created_at>at_ms-billing.mail_retry_window(prior.template) THEN
     IF NOT billing.connect_mail_enabled(gid) THEN RETURN billing.connect_send_reply('paused'); END IF;
     IF prior.retry_mac IS DISTINCT FROM retry_key OR prior.address_mac IS DISTINCT FROM mac
       OR prior.template IS DISTINCT FROM kind THEN RETURN billing.connect_send_reply('unavailable'); END IF;
     IF billing.connect_mail_blocked(mac) THEN RETURN billing.connect_send_reply('blocked'); END IF;
     UPDATE billing.connect_send SET retry_mac='' WHERE grant_id=gid AND event_id=event AND state='sending';
     RETURN jsonb_build_object('state','sending','warn',false,'created',prior.created_at);
   END IF;
   IF prior.created_at>at_ms-(CASE WHEN prior.retry_mac IS NULL THEN 90000 ELSE billing.mail_retry_window(prior.template) END) AND prior.confirmed_at IS NULL THEN RETURN '{"state":"pending"}'::jsonb; END IF;
   UPDATE billing.connect_send SET state=CASE WHEN confirmed_at IS NULL THEN 'refused' ELSE 'sent' END,
     reason=CASE WHEN confirmed_at IS NULL THEN 'unavailable' END,finished_at=at_ms
     WHERE grant_id=gid AND event_id=event AND state='sending' RETURNING reason INTO refusal;
   RETURN billing.connect_send_reply(refusal);
 END IF;
 IF mac IS NULL THEN
   INSERT INTO billing.connect_mail_replay(fingerprint,grant_id,reason)
     VALUES(encode(sha256(uuid_send(gid)||uuid_send(event)),'hex'),gid,'unavailable');
   RETURN billing.connect_send_reply('unavailable');
 END IF;
 refusal:=CASE WHEN NOT billing.connect_mail_enabled(gid) THEN 'paused'
   ELSE billing.connect_send_limit(gid,mac,kind,at_ms) END;
 IF refusal IS NOT NULL THEN RETURN billing.connect_send_reply(refusal); END IF;
 INSERT INTO billing.connect_send(grant_id,event_id,template,address_mac,state,created_at)
 VALUES(gid,event,kind,mac,'sending',at_ms);
 RETURN jsonb_build_object('state','sending','warn',billing.connect_mail_warn(at_ms-at_ms%86400000),'created',at_ms);
END $$;

CREATE FUNCTION billing.connect_send_finish(gid uuid,installation_id uuid,proof text,event uuid,accepted boolean,retry_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE refusal text;
BEGIN
 IF billing.connect_signer(gid,installation_id,proof) IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 IF NOT accepted AND retry_key IS NOT NULL THEN
   UPDATE billing.connect_send SET retry_mac=retry_key
    WHERE grant_id=gid AND event_id=event AND state='sending' AND confirmed_at IS NULL
      AND template IN ('code','address','reset','invite') AND created_at>billing.now_ms()-billing.mail_retry_window(template);
   IF FOUND THEN RETURN '{"state":"pending"}'::jsonb; END IF;
 END IF;
 UPDATE billing.connect_send SET finished_at=billing.now_ms(),retry_mac=NULL,
   state=CASE WHEN accepted OR confirmed_at IS NOT NULL THEN 'sent' ELSE 'refused' END,
   reason=CASE WHEN accepted OR confirmed_at IS NOT NULL THEN NULL ELSE 'unavailable' END
 WHERE grant_id=gid AND event_id=event AND state='sending' RETURNING reason INTO refusal;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF refusal IS NULL AND billing.check_mail_payer(gid) THEN RETURN '{"state":"sent","warn":true}'::jsonb; END IF;
 RETURN billing.connect_send_reply(refusal);
END $$;

CREATE FUNCTION billing.unblock_connect_mail(mac text) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_migrate' OR (mac ~ '^[0-9a-f]{64}$') IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 DELETE FROM billing.mail_block WHERE address_mac=mac;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION billing.unblock_connect_mail(text) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- A verified receipt can settle a lost response. Never change an answer already returned.
CREATE FUNCTION billing.connect_mail_feedback(mac text,kind text,hook text,dispatch text,receipt uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms(); gid uuid; eid uuid;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL
   OR app.service_mode() NOT IN ('cloud','connect-cloud') OR (mac ~ '^[0-9a-f]{64}$') IS NOT TRUE
   OR (kind IN ('recipient','unblock','bounced','complained','suppressed','sent','delivered')) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 IF kind='unblock' THEN
   DELETE FROM billing.mail_block WHERE address_mac=mac AND reason='recipient';
   RETURN 'true'::jsonb;
 END IF;
 IF kind<>'recipient' THEN
   -- Only deliveries reserved here may affect relay suppression.
   SELECT grant_id,event_id INTO gid,eid FROM billing.connect_send
    WHERE address_mac=mac AND (reason IS NULL OR reason='unavailable')
     AND encode(sha256(convert_to('mail-send:'||grant_id::text||':'||event_id::text,'UTF8')),'hex')=dispatch
   UNION ALL
   SELECT grant_id,event_id FROM billing.connect_mail WHERE address_hash=mac
     AND encode(sha256(convert_to('mail:'||grant_id::text||':'||event_id::text,'UTF8')),'hex')=dispatch;
   IF NOT FOUND THEN RETURN 'false'::jsonb; END IF;
   IF (hook ~ '^[0-9a-f]{64}$') IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
   INSERT INTO billing.connect_mail_hook(fingerprint,created_at,dispatch,issue)
    VALUES(hook,at_ms,dispatch,CASE WHEN kind IN ('bounced','complained') THEN kind END) ON CONFLICT DO NOTHING;
   IF NOT FOUND THEN RETURN 'false'::jsonb; END IF;
   IF dispatch IS NOT NULL THEN
     UPDATE billing.connect_send SET confirmed_at=at_ms WHERE address_mac=mac AND confirmed_at IS NULL
       AND (reason IS NULL OR reason='unavailable')
       AND encode(sha256(convert_to('mail-send:'||grant_id::text||':'||event_id::text,'UTF8')),'hex')=dispatch;
     IF NOT FOUND AND receipt IS NOT NULL THEN
       UPDATE billing.connect_mail SET provider_id=receipt::text
       WHERE address_hash=mac AND provider_id IS NULL AND state IN ('sending','failed')
         AND encode(sha256(convert_to('mail:'||grant_id::text||':'||event_id::text,'UTF8')),'hex')=dispatch;
     END IF;
   END IF;
 END IF;
 IF kind NOT IN ('sent','delivered') THEN
   INSERT INTO billing.mail_block AS b(address_mac,reason,created_at) VALUES(mac,kind,at_ms)
     ON CONFLICT(address_mac) DO UPDATE SET reason=excluded.reason,created_at=excluded.created_at
     WHERE b.reason='recipient' AND excluded.reason<>'recipient';
 END IF;
 IF gid IS NOT NULL AND billing.check_mail_payer(gid) THEN
   RETURN jsonb_build_object('link',gid,'event',eid);
 END IF;
 RETURN 'true'::jsonb;
END $$;

CREATE OR REPLACE FUNCTION billing.connect_mail_alert(gid uuid,event uuid,title text,body text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE address text; at_ms bigint:=billing.now_ms(); failed boolean; issued bigint; category text:='connect-mail';
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.service_mode() NOT IN ('cloud','connect-cloud')
 THEN RAISE insufficient_privilege; END IF;
 SELECT created_at,state IN ('failed','exhausted') INTO issued,failed FROM billing.connect_mail
   WHERE grant_id=gid AND event_id=event;
 IF NOT FOUND THEN
   SELECT created_at,coalesce(reason='unavailable',false) INTO issued,failed FROM billing.connect_send
     WHERE grant_id=gid AND event_id=event AND (reason IS NULL OR reason='unavailable');
 END IF;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF (billing.payer_mail_setting((SELECT organization_id FROM billing.connect_grant WHERE id=gid))).enabled IS FALSE THEN
   category:='connect-mail-pause-'||event::text;
   body:='Connect hat den E-Mail-Versand wegen Rückläufern oder Beschwerden angehalten. Prüfe den Zahler vor der Freigabe.'
     ||E'\r\nConnect paused email after bounces or complaints. Review the payer before resuming.'
     ||E'\r\n'||(SELECT organization_id::text FROM billing.connect_grant WHERE id=gid);
 ELSIF billing.connect_mail_total(issued-issued%86400000)*5>=billing.connect_mail_maximum()::bigint*4 THEN
   category:='connect-mail-limit';
   body:=CASE WHEN failed THEN body||E'\r\n' ELSE '' END
     ||'Connect hat mindestens 80 % des Tageslimits erreicht. Prüfe den Versand und das Tageslimit.'
     ||E'\r\nConnect has reached at least 80% of its daily email limit. Check sending activity and the daily limit.';
 ELSIF NOT failed THEN RETURN NULL;
 END IF;
 SELECT u.email INTO address FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id;
 IF address IS NULL THEN RETURN NULL; END IF;
 RETURN app.put_mail('message','operator:'||category||':'||(at_ms/86400000),address,title,body,NULL);
END $$;

CREATE FUNCTION billing.connect_mail_expire(at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 DELETE FROM billing.connect_mail_hook WHERE created_at<at_ms-CASE WHEN issue IS NULL THEN 660000 ELSE 604800000 END;
 UPDATE billing.connect_send SET state=CASE WHEN confirmed_at IS NULL THEN 'refused' ELSE 'sent' END,
   reason=CASE WHEN confirmed_at IS NULL THEN 'unavailable' END,finished_at=at_ms,retry_mac=NULL
 WHERE state='sending' AND created_at<at_ms-CASE WHEN retry_mac IS NULL THEN 90000 ELSE billing.mail_retry_window(template) END;
 WITH expired AS (
   DELETE FROM billing.connect_send WHERE created_at<at_ms-2592000000 RETURNING grant_id,event_id,reason
 )
 INSERT INTO billing.connect_mail_replay(fingerprint,grant_id,reason)
 SELECT encode(sha256(uuid_send(s.grant_id)||uuid_send(s.event_id)),'hex'),s.grant_id,s.reason
 FROM expired s JOIN billing.connect_grant g ON g.id=s.grant_id WHERE g.revoked_at IS NULL;
 DELETE FROM billing.connect_mail_replay r USING billing.connect_grant g
 WHERE g.id=r.grant_id AND g.revoked_at IS NOT NULL;
END $$;
REVOKE ALL ON FUNCTION billing.connect_mail_expire(bigint) FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $change$
DECLARE source text; prior text:='DELETE FROM billing.connect_ticket WHERE expires_at<at_ms;';
BEGIN
 source:=pg_get_functiondef('billing.connect_links_sweep()'::regprocedure);
 IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected mail sweep'; END IF;
 EXECUTE replace(source,prior,prior||' PERFORM billing.connect_mail_expire(at_ms);');
END $change$;

REVOKE ALL ON FUNCTION billing.connect_mail_owner(uuid,uuid,text,uuid,boolean),
 billing.connect_mail_total(bigint),billing.connect_mail_maximum(),billing.connect_mail_warn(bigint),
 billing.connect_send_reply(text),billing.connect_send_limit(uuid,text,text,bigint),billing.connect_mail_full(uuid,bigint,boolean,boolean),
 billing.connect_mail_offer(uuid,uuid,text,uuid),billing.connect_mail_blocked(text),
 billing.connect_notice_open(uuid,uuid,text,uuid,uuid,integer,text,text,text,text),
 billing.connect_send_open(uuid,uuid,text,uuid,uuid,text,text,text),
 billing.connect_send_finish(uuid,uuid,text,uuid,boolean,text),billing.connect_mail_feedback(text,text,text,text,uuid)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.connect_mail_offer(uuid,uuid,text,uuid),billing.connect_mail_blocked(text),
 billing.connect_notice_open(uuid,uuid,text,uuid,uuid,integer,text,text,text,text),
 billing.connect_send_open(uuid,uuid,text,uuid,uuid,text,text,text),
 billing.connect_send_finish(uuid,uuid,text,uuid,boolean,text),billing.connect_mail_feedback(text,text,text,text,uuid)
 TO cf_app;
