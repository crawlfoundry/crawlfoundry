-- Only the relay knows the key for the opaque organization, domain and mailbox binding.
ALTER TABLE billing.report_consent FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.report_consent TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.report_consent FROM PUBLIC,cf_app,cf_worker,cf_auth;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'billing.report_consent','shared',NULL,NULL,NULL,'{}','Report subscriptions and refusals'
 FROM app.erasure_rule;

CREATE FUNCTION billing.report_decision(gid uuid,installation_id uuid,proof text,peer uuid,mac text,binding text,recipient text)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN billing.connect_mail_blocked(mac) THEN 'blocked'
   WHEN EXISTS(SELECT FROM billing.report_consent v WHERE v.address_mac=mac AND v.grant_id IS NULL AND (v.recipient_mac=recipient OR v.payer_id=g.organization_id)
      AND v.accepted IS FALSE) THEN 'declined'
   WHEN c.accepted THEN 'confirmed' WHEN NOT c.accepted THEN 'declined'
   WHEN c.asked_at>billing.now_ms()-2592000000 THEN 'asked' ELSE 'new' END
 FROM billing.connect_grant g LEFT JOIN billing.report_consent c ON c.scope=binding AND c.address_mac=mac AND c.report_link=gid AND c.payer_id=g.organization_id
 WHERE session_user='cf_app' AND app.ready() AND g.id=gid AND g.installation=installation_id
   AND billing.connect_mail_enabled(gid)
   AND billing.connect_mail_owner(gid,installation_id,proof,peer,false) IS NOT NULL
$$;

REVOKE ALL ON FUNCTION billing.report_decision(uuid,uuid,text,uuid,text,text,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Do not disclose suppression to a connection without prior contact.
CREATE FUNCTION billing.report_consent_state(gid uuid,installation_id uuid,proof text,peer uuid,mac text,binding text,recipient text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN decision IN ('blocked','declined') AND NOT EXISTS(
   SELECT FROM billing.report_consent WHERE report_link=gid AND address_mac=mac
   UNION ALL SELECT FROM billing.connect_send WHERE grant_id=gid AND address_mac=mac
     AND NOT rejected AND (state='sent' OR confirmed_at IS NOT NULL))
   THEN 'new' ELSE decision END
 FROM billing.report_decision(gid,installation_id,proof,peer,mac,binding,recipient) decision
$$;

CREATE FUNCTION billing.report_receipt(gid uuid,installation_id uuid,proof text,peer uuid,event uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN s.event_id IS NULL THEN 'missing'
   WHEN s.confirmed_at IS NOT NULL OR s.state='sent' THEN 'sent'
   WHEN s.rejected THEN 'rejected' ELSE 'unclear' END
 FROM billing.connect_grant g LEFT JOIN billing.connect_send s ON s.grant_id=g.id
   AND s.event_id=event AND s.template IN ('confirm','report')
 WHERE session_user='cf_app' AND app.ready() AND g.id=gid AND g.installation=installation_id
   AND billing.connect_mail_owner(gid,installation_id,proof,peer,false) IS NOT NULL
$$;
REVOKE ALL ON FUNCTION billing.report_receipt(uuid,uuid,text,uuid,uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.report_receipt(uuid,uuid,text,uuid,uuid) TO cf_app;

CREATE FUNCTION billing.answer_report(binding text,event uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL
    OR app.service_mode() NOT IN ('cloud','connect-cloud') THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 UPDATE billing.report_consent c SET accepted=true WHERE c.scope=binding AND c.question=event AND c.accepted IS NULL AND c.asked_at>billing.now_ms()-1209600000
     AND NOT billing.connect_mail_blocked(c.address_mac)
     AND NOT EXISTS(SELECT FROM billing.report_consent v WHERE v.payer_id=c.payer_id
       AND v.address_mac=c.address_mac AND v.accepted IS FALSE)
     AND EXISTS(SELECT FROM billing.connect_grant g WHERE g.id=coalesce(c.grant_id,c.report_link)
       AND billing.connect_link_live(g) AND billing.connect_mail_enabled(g.id) FOR SHARE);
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE billing.connect_send s SET answered_at=coalesce(s.answered_at,billing.now_ms())
 FROM billing.report_consent c WHERE c.scope=binding AND c.question=s.event_id AND c.address_mac=s.address_mac
   AND s.template IN ('confirm','alertAsk') AND s.grant_id=coalesce(c.grant_id,c.report_link);
 RETURN true;
END $$;

CREATE FUNCTION billing.end_alert_consent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM billing.report_consent WHERE grant_id=OLD.id OR (report_link=OLD.id AND accepted);
 RETURN NEW;
END $$;
CREATE TRIGGER end_alert_consent AFTER UPDATE OF revoked_at ON billing.connect_grant
 FOR EACH ROW WHEN (NEW.revoked_at IS NOT NULL) EXECUTE FUNCTION billing.end_alert_consent();
CREATE TRIGGER delete_report_consent AFTER DELETE ON billing.connect_grant
 FOR EACH ROW EXECUTE FUNCTION billing.end_alert_consent();
REVOKE ALL ON FUNCTION billing.end_alert_consent() FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Removal must survive both delivery cleanup and the end of the grant.
ALTER TABLE billing.mail_removal FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.mail_removal TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.mail_removal FROM PUBLIC,cf_app,cf_worker,cf_auth;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'billing.mail_removal','shared',NULL,NULL,NULL,'{}','Persistent unsubscribe links'
 FROM app.erasure_rule;

CREATE FUNCTION billing.removal_preview(token uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('domain',domain,'origin',origin) FROM billing.mail_removal
 WHERE id=token AND report_link IS NOT NULL AND session_user='cf_app' AND app.ready()
   AND app.config('credential') IS NULL AND app.service_mode() IN ('cloud','connect-cloud')
$$;
CREATE FUNCTION billing.stop_subscription(token uuid,alerts boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE item billing.mail_removal;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL
    OR app.service_mode() NOT IN ('cloud','connect-cloud') THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 SELECT * INTO item FROM billing.mail_removal WHERE id=token AND (report_link IS NULL)=alerts;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF alerts THEN
   PERFORM billing.connect_mail_feedback(encode(sha256(convert_to('alerts:'||item.address_mac,'UTF8')),'hex'),
     'recipient',NULL,NULL,NULL);
   RETURN 'alerts';
 END IF;
 INSERT INTO billing.report_consent AS prior(scope,report_link,payer_id,address_mac,recipient_mac,
   team_mac,question,asked_at,accepted)
 VALUES(item.scope,item.report_link,item.payer_id,item.address_mac,item.recipient_mac,item.scope,item.id,0,false)
 ON CONFLICT(scope) DO UPDATE SET accepted=false
   WHERE prior.payer_id=item.payer_id AND prior.address_mac=item.address_mac AND prior.report_link=item.report_link;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE billing.connect_send s SET answered_at=coalesce(s.answered_at,billing.now_ms())
   WHERE s.grant_id=item.report_link AND s.stop_scope=item.scope AND s.address_mac=item.address_mac AND s.template='confirm';
 RETURN 'reports';
END $$;
REVOKE ALL ON FUNCTION billing.stop_subscription(uuid,boolean),billing.removal_preview(uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.stop_subscription(uuid,boolean),billing.removal_preview(uuid) TO cf_app;

-- Only a relay-issued mailbox proof for this grant admits member content.
CREATE FUNCTION billing.member_delivery_open(gid uuid,installation_id uuid,proof text,peer uuid,
 event uuid,kind text,mac text,retry_key text,binding text,mailbox text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE consent billing.report_consent; answer jsonb; question_id uuid;
BEGIN
 IF (binding ~ '^[0-9a-f]{64}$' AND mac ~ '^[0-9a-f]{64}$' AND mailbox ~ '^[0-9a-f]{64}$')
    IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_send'),hashtext(gid::text||event::text));
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 PERFORM FROM billing.connect_grant WHERE id=gid AND installation=installation_id FOR UPDATE;
 IF billing.connect_mail_owner(gid,installation_id,proof,peer,false) IS NULL OR NOT billing.connect_mail_enabled(gid)
 THEN RETURN billing.connect_send_reply('paused'); END IF;
 IF billing.connect_send_limit(gid,NULL,kind,billing.now_ms())='limit'
 THEN RETURN billing.connect_send_reply('limit'); END IF;
 IF billing.delivery_blocked(mac,kind) OR EXISTS(
   SELECT FROM billing.connect_mail m JOIN auth."user" u ON u.id=m.approver
   WHERE m.stopped_at IS NOT NULL AND (m.address_hash=mac OR
     encode(sha256(convert_to(lower(u.email),'UTF8')),'hex')=mailbox))
 THEN RETURN billing.connect_send_reply('blocked'); END IF;
 SELECT * INTO consent FROM billing.report_consent c
 WHERE c.scope=binding AND c.grant_id=gid AND c.address_mac=mac;
 IF consent.accepted IS FALSE THEN RETURN billing.connect_send_reply('blocked'); END IF;
 IF consent.accepted THEN
   answer:=billing.connect_send_open(gid,installation_id,proof,peer,event,kind,mac,retry_key);
   IF answer->>'state'='sending' THEN
     INSERT INTO billing.mail_removal(scope,address_mac) VALUES(binding,mac) ON CONFLICT DO NOTHING;
     SELECT id INTO STRICT question_id FROM billing.mail_removal
       WHERE scope=binding AND address_mac=mac AND report_link IS NULL;
     answer:=answer||jsonb_build_object('removal',question_id);
   END IF;
   RETURN answer;
 END IF;
 IF consent.asked_at>billing.now_ms()-2592000000 THEN
   IF consent.asked_at<=billing.now_ms()-1209600000 OR EXISTS(
     SELECT FROM billing.connect_send WHERE grant_id=gid AND event_id=consent.question
       AND rejected AND confirmed_at IS NULL)
   THEN RETURN billing.connect_send_reply('unavailable'); END IF;
   IF NOT EXISTS(SELECT FROM billing.connect_send WHERE grant_id=gid AND event_id=consent.question
     AND template='alertAsk' AND state='sending' AND retry_mac=retry_key)
   THEN RETURN billing.connect_send_reply('confirmation_pending'); END IF;
   question_id:=consent.question;
 ELSE
   question_id:=gen_random_uuid();
 END IF;
 answer:=billing.connect_send_open(gid,installation_id,proof,peer,question_id,'alertAsk',mac,retry_key);
 IF answer->>'state'<>'sending' THEN RETURN answer; END IF;
 INSERT INTO billing.report_consent(scope,grant_id,team_mac,recipient_mac,address_mac,question,asked_at)
 VALUES(binding,gid,binding,binding,mac,question_id,(answer->>'created')::bigint)
 ON CONFLICT(scope) DO UPDATE SET question=excluded.question,asked_at=excluded.asked_at
   WHERE report_consent.accepted IS NULL AND report_consent.grant_id=gid;
 RETURN answer||jsonb_build_object('question',question_id);
END $$;
REVOKE ALL ON FUNCTION billing.member_delivery_open(uuid,uuid,text,uuid,uuid,text,text,text,text,text)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- The common gate still owns identity, usage, replay, origin and retry checks.
REVOKE EXECUTE ON FUNCTION billing.connect_send_open(uuid,uuid,text,uuid,uuid,text,text,text) FROM cf_app;
CREATE FUNCTION billing.mail_delivery_open(gid uuid,installation_id uuid,proof text,peer uuid,
 event uuid,kind text,mac text,retry_key text,binding text,origin_hash text,team text,recipient text,site_name text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE answer jsonb; decision text; at_ms bigint; prior uuid; payer uuid; removal uuid;
BEGIN
 IF kind IN ('alert','digest') THEN
   RETURN billing.member_delivery_open(gid,installation_id,proof,peer,event,kind,mac,retry_key,binding,team);
 END IF;
 IF kind='alertAsk' THEN RAISE insufficient_privilege; END IF;
 IF kind NOT IN ('confirm','report') THEN
   RETURN billing.connect_send_open(gid,installation_id,proof,peer,event,kind,mac,retry_key);
 END IF;
 IF (binding ~ '^[0-9a-f]{64}$' AND team ~ '^[0-9a-f]{64}$' AND recipient ~ '^[0-9a-f]{64}$' AND mac ~ '^[0-9a-f]{64}$' AND origin_hash ~ '^[0-9a-f]{64}$' AND length(site_name) BETWEEN 1 AND 253) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_send'),hashtext(gid::text||event::text));
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 SELECT organization_id INTO payer FROM billing.connect_grant WHERE id=gid AND installation=installation_id FOR UPDATE;
 IF billing.connect_mail_owner(gid,installation_id,proof,peer,false) IS NULL OR NOT billing.connect_mail_enabled(gid)
 THEN RETURN billing.connect_send_reply('paused'); END IF;
 IF NOT EXISTS(SELECT FROM billing.connect_grant WHERE id=gid
   AND encode(sha256(convert_to(mail_origin,'UTF8')),'hex')=origin_hash)
 THEN RETURN billing.connect_send_reply('unavailable'); END IF;
 IF EXISTS(SELECT FROM billing.connect_send WHERE grant_id=gid AND event_id=event
   AND template=kind AND address_mac=mac AND stop_scope=binding AND NOT rejected) THEN
   RETURN jsonb_build_object('state',billing.report_receipt(gid,installation_id,proof,peer,event));
 END IF;
 at_ms:=billing.now_ms();
 IF billing.connect_send_limit(gid,NULL,kind,at_ms)='limit'
 THEN RETURN billing.connect_send_reply('limit'); END IF;
 IF kind='confirm' THEN
   SELECT question INTO prior FROM billing.report_consent WHERE scope=binding;
   IF (SELECT count(*) FROM billing.report_consent
      WHERE asked_at>=at_ms-at_ms%86400000 AND team_mac=team)>=20 OR
     (SELECT count(*) FROM billing.connect_send s JOIN billing.connect_grant g ON g.id=s.grant_id
      WHERE s.created_at>=at_ms-at_ms%86400000 AND g.organization_id=payer AND s.template='confirm'
        AND (NOT s.rejected OR s.confirmed_at IS NOT NULL))>=20
   THEN RETURN billing.connect_send_reply('limit'); END IF;
 END IF;
 decision:=billing.report_decision(gid,installation_id,proof,peer,mac,binding,recipient);
 IF decision IS NULL THEN RETURN billing.connect_send_reply('paused'); END IF;
 IF decision IN ('declined','blocked') OR (kind='report' AND decision<>'confirmed')
 THEN RETURN billing.connect_send_reply('blocked'); END IF;
 IF kind='confirm' THEN
   IF prior IS DISTINCT FROM event AND (decision<>'new' OR EXISTS(
     SELECT FROM billing.report_consent WHERE address_mac=mac AND payer_id=payer AND accepted IS NULL AND asked_at>at_ms-2592000000))
   THEN RETURN billing.connect_send_reply('recipient_limit'); END IF;
 END IF;
 answer:=billing.connect_send_open(gid,installation_id,proof,peer,event,kind,mac,retry_key);
 IF answer->>'state'='sending' THEN
   UPDATE billing.connect_send SET stop_scope=binding,payer_id=payer
   WHERE grant_id=gid AND event_id=event AND template=kind;
   INSERT INTO billing.mail_removal(scope,address_mac,report_link,payer_id,recipient_mac,domain,origin)
     VALUES(binding,mac,gid,payer,recipient,site_name,answer->>'origin') ON CONFLICT DO NOTHING;
   SELECT id INTO STRICT removal FROM billing.mail_removal WHERE scope=binding AND address_mac=mac
     AND report_link=gid AND payer_id=payer AND recipient_mac=recipient AND domain=site_name
     AND origin=answer->>'origin';
   answer:=answer||jsonb_build_object('removal',removal);
 END IF;
 IF answer->>'state'='sending' AND kind='confirm' THEN
   at_ms:=(answer->>'created')::bigint;
   INSERT INTO billing.report_consent(scope,address_mac,question,asked_at,team_mac,recipient_mac,report_link,payer_id)
    VALUES(binding,mac,event,at_ms,team,recipient,gid,payer) ON CONFLICT(scope) DO UPDATE SET question=excluded.question,
      asked_at=excluded.asked_at WHERE report_consent.accepted IS NULL;
 END IF;
 RETURN answer;
END $$;
REVOKE ALL ON FUNCTION billing.report_consent_state(uuid,uuid,text,uuid,text,text,text),
 billing.answer_report(text,uuid),billing.mail_delivery_open(uuid,uuid,text,uuid,uuid,text,text,text,text,text,text,text,text)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.report_consent_state(uuid,uuid,text,uuid,text,text,text),
 billing.answer_report(text,uuid),billing.mail_delivery_open(uuid,uuid,text,uuid,uuid,text,text,text,text,text,text,text,text)
 TO cf_app;

-- Keep uncertain claims closed until a signed receipt arrives.
DO $change$
DECLARE target text; prior text; replacement text; source text;
BEGIN
 FOR target,prior,replacement IN SELECT * FROM (VALUES
  ('billing.connect_send_limit(uuid,text,text,bigint)',
   $a$AND s.answered_at IS NULL$a$,
   $b$AND s.answered_at IS NULL AND NOT s.rejected$b$),
  ('billing.connect_mail_expire(bigint)',
   $a$DELETE FROM billing.connect_mail_hook$a$,
   $b$DELETE FROM billing.report_consent WHERE accepted IS NULL AND asked_at<=at_ms-2592000000;
 DELETE FROM billing.connect_mail_hook$b$),
  ('billing.connect_send_finish(uuid,uuid,text,uuid,boolean,text)',
   $a$UPDATE billing.connect_send SET finished_at=billing.now_ms(),retry_mac=NULL,$a$,
   $b$UPDATE billing.connect_send SET finished_at=billing.now_ms(),retry_mac=NULL,
   rejected=accepted IS FALSE AND confirmed_at IS NULL AND template IN ('alertAsk','confirm','report'),$b$),
  ('billing.connect_send_finish(uuid,uuid,text,uuid,boolean,text)',
   $a$RETURN billing.connect_send_reply(refusal);$a$,
   $b$IF refusal IS NOT NULL THEN
   IF accepted IS FALSE THEN
     DELETE FROM billing.report_consent c USING billing.connect_send s
      WHERE s.grant_id=gid AND s.event_id=event AND s.rejected AND s.template IN ('confirm','alertAsk')
        AND c.question=s.event_id AND coalesce(c.grant_id,c.report_link)=gid AND c.accepted IS NULL;
   ELSIF accepted IS NULL THEN
     RETURN '{"state":"unclear"}'::jsonb;
   END IF;
 END IF;
 RETURN billing.connect_send_reply(refusal);$b$),
  ('billing.connect_send_open(uuid,uuid,text,uuid,uuid,text,text,text)',
   $a$IF kind IN ('invite','handover','received') AND$a$,
   $b$IF kind IN ('invite','handover','received','confirm','report') AND$b$)
 ) changes(target,prior,replacement) LOOP
   source:=pg_get_functiondef(target::regprocedure);
   IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   EXECUTE replace(source,prior,replacement);
 END LOOP;
END $change$;

-- A delivery is already scoped, cascades with its link and records one row per recipient.
ALTER TABLE app.report_delivery_recipient
 ADD COLUMN report_event uuid UNIQUE,
 ADD COLUMN question_event uuid,
 ADD COLUMN relay_id uuid,
 ADD COLUMN reader_id uuid,
 ADD COLUMN origin_hash text,
 ADD COLUMN report_domain text,
 ADD COLUMN consent text CHECK(consent IN ('new','asked','confirmed','declined','blocked')),
 ADD COLUMN question_at bigint,
 ADD COLUMN question_reserved_at bigint,
 ADD COLUMN report_wait text CHECK(report_wait IN ('delayed','limit','recipient_limit','confirmation')),
 ADD COLUMN report_sent_at bigint,
 ADD COLUMN report_failure text CONSTRAINT report_recipient_failure CHECK(report_failure IN
   ('access','report','not_shared','limit_reached','recipients','unavailable','unresolved','server_changed')),
 ADD COLUMN report_due bigint,
 ADD COLUMN report_attempt uuid,
 ADD COLUMN report_unclear boolean NOT NULL DEFAULT false,
 ADD COLUMN report_hash text CHECK(report_hash ~ '^[0-9a-f]{64}$'),
 ADD COLUMN release_at bigint,
 ADD COLUMN site_access integer,
 ADD COLUMN report_authority text;
-- @online
CREATE INDEX report_due ON app.report_delivery_recipient(report_due) WHERE report_due IS NOT NULL;

-- SMTP cannot check a later Connect refusal. Never transfer an existing subscription.
CREATE FUNCTION app.stop_relay_reports() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE app.report_delivery_recipient SET report_failure='server_changed',report_due=NULL,
   report_attempt=NULL,question_reserved_at=NULL
 WHERE report_due IS NOT NULL AND report_hash IS NULL;
 IF FOUND THEN PERFORM pg_notify('cf_changes',''); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER stop_relay_reports AFTER INSERT ON app.mail_setting
 FOR EACH ROW EXECUTE FUNCTION app.stop_relay_reports();
REVOKE ALL ON FUNCTION app.stop_relay_reports() FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION app.report_relay(team uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.link FROM app.person_mail_link('report') a WHERE a.team=$1
 ORDER BY a.link LIMIT 1
$$;
CREATE FUNCTION app.report_route(w uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT app.ready() OR w IS NULL OR session_user NOT IN ('cf_app','cf_worker') OR
    (session_user='cf_app' AND app.module_site('reports',false) IS DISTINCT FROM w)
 THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM app.mail_setting) THEN RETURN 'smtp'; END IF;
 RETURN (SELECT 'connect' FROM app.workspace s WHERE s.id=w AND app.report_relay(s.organization_id) IS NOT NULL
   AND (session_user='cf_worker' OR s.organization_id=app.config('org')::uuid));
END $$;

CREATE FUNCTION app.report_mail_status(p app.report_delivery_recipient) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN p.consent IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('connect',
   jsonb_build_object('consent',p.consent,'sentAt',p.report_sent_at,'failure',p.report_failure)||
   CASE WHEN p.report_sent_at IS NOT NULL OR p.report_failure IS NOT NULL THEN '{}'::jsonb
     WHEN p.report_hash IS NOT NULL THEN '{"unclear":true}'::jsonb
     ELSE coalesce((SELECT jsonb_strip_nulls(jsonb_build_object('waiting',CASE
       WHEN l.status->>'mailReportsDelayed' IS NOT NULL OR l.status_at<=billing.now_ms()-900000 THEN 'delayed'
       WHEN l.status->'mailReports'='[]'::jsonb THEN 'unavailable'
       ELSE coalesce(p.report_wait,CASE WHEN p.consent='asked' THEN 'confirmation' END) END)) FROM billing.connect_local l WHERE l.grant_id=p.relay_id),
       '{"waiting":"unavailable"}'::jsonb) END) END
$$;

CREATE FUNCTION app.report_mail_state(p app.report_delivery_recipient,previous text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN p.consent IS NULL THEN previous WHEN p.report_sent_at IS NOT NULL THEN 'sent'
   WHEN p.report_failure IS NOT NULL OR p.consent IN ('blocked','declined') THEN 'failed' ELSE 'pending' END
$$;

CREATE FUNCTION app.queue_report_mail(w uuid,message uuid,origin_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE delivery app.report_delivery; peer uuid; reader uuid; host text; revision_no int;
 previous app.report_delivery_recipient; item app.report_delivery_recipient; result jsonb:='[]';
BEGIN
 PERFORM pg_advisory_xact_lock_shared(hashtext('app.mail_setting'));
 IF w IS NULL OR app.report_route(w) IS DISTINCT FROM 'connect' THEN RETURN NULL; END IF;
 SELECT d.* INTO delivery FROM app.report_delivery d
 WHERE d.id=message AND d.workspace_id=w AND NOT d.pdf
   AND (session_user='cf_worker' OR d.xmin=pg_current_xact_id()::xid)
 FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF session_user='cf_app' THEN
   IF app.module_site('reports',true) IS DISTINCT FROM w OR app.report_manager(w) IS NOT TRUE
     OR delivery.organization_id IS DISTINCT FROM app.config('org')::uuid
     OR delivery.created_by IS DISTINCT FROM app.config('actor') THEN RAISE insufficient_privilege; END IF;
   reader:=app.connection_id();
   IF app.channel()<>'app' AND reader IS NULL THEN RAISE insufficient_privilege; END IF;
 ELSE
   SELECT s.grant_id INTO reader FROM app.report_send s
   WHERE s.id=message AND s.workspace_id=w AND s.organization_id=delivery.organization_id
     AND s.document_id=delivery.document_id AND s.state='sent' AND s.epoch=app.config('epoch')::uuid;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 peer:=app.report_relay(delivery.organization_id);
 SELECT s.domain,s.access_revision INTO host,revision_no
 FROM app.workspace s JOIN billing.connect_local l ON l.grant_id=peer AND l.status->>'mailOrigin'=origin_digest
 WHERE s.id=w AND s.organization_id=delivery.organization_id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('report.mail'),hashtext(delivery.organization_id::text));
 FOR item IN SELECT * FROM app.report_delivery_recipient WHERE delivery_id=message ORDER BY ord_no FOR UPDATE LOOP
   IF item.mail_id IS NOT NULL OR item.report_event IS NOT NULL
      OR app.report_recipient_allowed(w,delivery.organization_id,item.address) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
   SELECT p.* INTO previous FROM app.report_delivery_recipient p JOIN app.report_delivery d ON d.id=p.delivery_id
    WHERE d.organization_id=delivery.organization_id AND p.report_domain=host
      AND p.relay_id=peer AND p.origin_hash=origin_digest AND lower(p.address)=lower(item.address)
    ORDER BY d.created_at DESC,d.id LIMIT 1 FOR UPDATE OF p;
   IF previous.consent IN ('new','asked') AND previous.report_due IS NOT NULL AND previous.report_hash IS NULL THEN
     UPDATE app.report_delivery_recipient SET report_due=NULL,report_failure='recipients',report_attempt=NULL,question_reserved_at=NULL
      WHERE report_event=previous.report_event AND delivery_id=previous.delivery_id AND report_sent_at IS NULL;
   END IF;
   UPDATE app.report_delivery_recipient SET relay_id=peer,reader_id=reader,origin_hash=origin_digest,
     report_domain=host,site_access=revision_no,report_event=gen_random_uuid(),
     report_authority=app.report_schedule_authority(CASE WHEN delivery.created_by='schedule' THEN
       (SELECT s.created_by FROM app.report_send s WHERE s.id=message AND s.workspace_id=w
        AND s.organization_id=delivery.organization_id) ELSE delivery.created_by END,w),
     question_event=gen_random_uuid(),report_due=app.slug_now(),consent=coalesce(previous.consent,'new'),
     release_at=(SELECT a.at FROM app.report_release a WHERE a.workspace_id=w AND a.document_id=delivery.document_id
      AND a.organization_id=delivery.organization_id)
   WHERE delivery_id=message AND ord_no=item.ord_no AND report_event IS NULL RETURNING * INTO STRICT item;
   result:=result||jsonb_build_array(jsonb_build_object('address',item.address,'domain',host)
       ||(app.report_mail_status(item)->'connect'));
 END LOOP;
 RETURN result;
END $$;

-- Recheck the report, issuing actor, plan, grant, customer and verified installation immediately before sending.
CREATE FUNCTION app.report_mail_live(p app.report_delivery_recipient) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN NOT EXISTS(
  SELECT FROM app.report_delivery r
  JOIN app.workspace w ON w.id=r.workspace_id AND w.organization_id=r.organization_id
  JOIN app.organization o ON o.id=w.organization_id
  JOIN app.public_report_link l ON l.id=r.link_id AND l.workspace_id=w.id
    AND l.organization_id=w.organization_id AND l.document_id=r.document_id
  JOIN data.document d ON d.workspace_id=w.id AND d.id=r.document_id AND d.kind='report'
  JOIN app.installation i ON i.enabled AND i.epoch=l.epoch AND i.epoch=app.config('epoch')::uuid
  JOIN billing.connect_grant g ON g.id=p.relay_id AND g.side='local' AND g.term=2
    AND g.revoked_at IS NULL AND g.peer_epoch=i.epoch AND g.epoch=i.epoch
  JOIN billing.connect_share cs ON cs.grant_id=g.id AND cs.organization_id=r.organization_id
  JOIN billing.connect_local c ON c.grant_id=g.id
    AND (c.status->>'mailOrigin' IS NULL OR c.status->>'mailOrigin'=p.origin_hash)
  LEFT JOIN app.report_send s ON s.id=r.id AND s.workspace_id=w.id AND s.organization_id=w.organization_id
    AND s.document_id=d.id AND s.state='sent' AND s.epoch=i.epoch
  WHERE r.id=p.delivery_id AND w.domain=p.report_domain AND w.access_revision=p.site_access
    AND app.closure_state(w.id) IS NULL AND NOT 'reports'=ANY(app.setup_hidden(w.id)) AND NOT app.transfer_pending(w.id)
    AND 'reports'=ANY(app.features()) AND NOT 'reports'=ANY(i.disabled_modules||o.disabled_modules)
    AND l.revoked_at IS NULL
    AND (l.expires_at IS NULL OR l.expires_at>app.slug_now()) AND app.link_channel(l) IS TRUE
    AND NOT app.in_trash(w.id,'reports.report',d.id::text) AND d.body->'draft' IS DISTINCT FROM 'true'::jsonb
    AND app.report_recipient_allowed(w.id,w.organization_id,p.address) IS TRUE
    AND (p.release_at IS NULL OR EXISTS(SELECT FROM app.report_release a WHERE a.workspace_id=w.id
      AND a.organization_id=w.organization_id AND a.document_id=d.id AND a.at=p.release_at
      AND a.epoch=i.epoch AND a.access_revision=w.access_revision AND a.revision=d.version))
    AND app.report_schedule_authority(coalesce(s.created_by,r.created_by),w.id)=p.report_authority
    AND CASE WHEN r.created_by<>'schedule' THEN EXISTS(
       SELECT FROM app.membership m WHERE m.organization_id=w.organization_id
       AND m.user_id=coalesce(s.created_by,r.created_by) AND m.active AND (m.role IN ('owner','admin') OR m.level='manage'))
    ELSE EXISTS(SELECT FROM app.report_edition e JOIN app.report_schedule a ON a.id=e.schedule_id
       JOIN app.report_plan plan ON plan.workspace_id=w.id AND plan.organization_id=w.organization_id
         AND plan.document_id=a.document_id AND plan.recipients ? p.address
       WHERE e.delivery=r.id AND e.workspace_id=w.id AND e.document_id=d.id AND a.workspace_id=w.id
        AND a.organization_id=w.organization_id AND a.actor=s.created_by AND app.report_schedule_valid(a) IS TRUE) END
    AND (p.reader_id IS NULL OR EXISTS(SELECT FROM app.access_grant g
      JOIN app.grant_site t ON t.grant_id=g.id AND t.workspace_id=w.id
      JOIN app.grant_right gr ON gr.grant_id=g.id AND gr.area='reports' AND gr.need='write'
      WHERE g.id=p.reader_id AND g.organization_id=w.organization_id AND g.customer_id=w.customer_id
       AND app.live_grant(g) AND app.grant_owner(g)))) THEN false
 WHEN EXISTS(SELECT FROM app.report_delivery d JOIN billing.connect_local l ON l.grant_id=p.relay_id
   WHERE d.id=p.delivery_id AND app.report_relay(d.organization_id)=p.relay_id
     AND l.status_at>billing.now_ms()-900000 AND l.status->>'mailOrigin'=p.origin_hash
     AND l.status->>'mailReportsDelayed' IS NULL
     AND (p.report_hash IS NOT NULL OR NOT EXISTS(SELECT FROM app.mail_setting))) THEN true END
$$;

CREATE FUNCTION app.next_report_mail() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p app.report_delivery_recipient; at_ms bigint:=app.slug_now(); live boolean; deadline bigint;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO p FROM app.report_delivery_recipient WHERE report_due<=at_ms
   ORDER BY report_due LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 live:=app.report_mail_live(p);
 SELECT created_at+1209600000 INTO deadline FROM app.report_delivery WHERE id=p.delivery_id;
 IF live IS NOT TRUE OR deadline<=at_ms THEN
   UPDATE app.report_delivery_recipient SET report_attempt=NULL,
    report_failure=CASE WHEN deadline<=at_ms AND p.report_hash IS NOT NULL THEN 'unresolved'
      WHEN NOT live AND p.report_hash IS NULL THEN 'not_shared' WHEN deadline<=at_ms THEN 'unavailable' END,
    report_unclear=p.report_hash IS NOT NULL AND deadline>at_ms,
    report_due=CASE WHEN deadline>at_ms AND (live IS NULL OR p.report_hash IS NOT NULL)
      THEN least(deadline,at_ms+900000) END
    WHERE report_event=p.report_event AND delivery_id=p.delivery_id;
   PERFORM pg_notify('cf_changes','');
   RETURN NULL;
 END IF;
 UPDATE app.report_delivery_recipient SET report_attempt=gen_random_uuid(),report_due=at_ms+90000
   WHERE delivery_id=p.delivery_id AND report_event=p.report_event RETURNING * INTO STRICT p;
 RETURN (SELECT jsonb_build_object('event',p.report_event,'question',p.question_event,'attempt',p.report_attempt,
   'relay',p.relay_id,'organization',r.organization_id,'to',p.address,'domain',p.report_domain,
   'originHash',p.origin_hash,'linkId',l.id,'language',coalesce(l.content->>'language','de'),
   'unclear',p.report_unclear,'asking',p.question_reserved_at IS NOT NULL,'sending',p.report_hash IS NOT NULL)
   FROM app.report_delivery r JOIN app.public_report_link l ON l.id=r.link_id AND l.workspace_id=r.workspace_id
    AND l.document_id=r.document_id AND l.organization_id=r.organization_id WHERE r.id=p.delivery_id);
END $$;

-- A new question and the daily reservation share the same organization lock.
CREATE FUNCTION app.admit_report_mail(event uuid,attempt uuid,token_hash text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p app.report_delivery_recipient; team uuid; at_ms bigint:=app.slug_now(); live boolean; deadline bigint;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('app.mail_setting'));
 SELECT d.organization_id,d.created_at+1209600000 INTO team,deadline FROM app.report_delivery_recipient x JOIN app.report_delivery d
  ON d.id=x.delivery_id WHERE x.report_event=event AND x.report_attempt=attempt;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('report.mail'),hashtext(team::text));
 SELECT * INTO p FROM app.report_delivery_recipient WHERE report_event=event AND report_attempt=attempt
   AND report_due>at_ms FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 live:=app.report_mail_live(p);
 IF p.report_hash IS NOT NULL OR p.report_unclear THEN RETURN false; END IF;
 IF live IS NOT TRUE OR deadline<=at_ms THEN
   UPDATE app.report_delivery_recipient SET report_due=CASE WHEN live IS NOT FALSE AND deadline>at_ms
       THEN least(deadline,at_ms+900000) END,
     report_failure=CASE WHEN NOT live THEN 'not_shared' WHEN deadline<=at_ms THEN 'unavailable' END,
     report_attempt=NULL
    WHERE report_event=event AND report_attempt=attempt;
   RETURN false;
 END IF;
 IF token_hash IS NULL AND (p.question_at IS NULL OR p.question_at<at_ms-at_ms%86400000) AND (SELECT count(*) FROM app.report_delivery_recipient x
   JOIN app.report_delivery d ON d.id=x.delivery_id
   WHERE d.organization_id=team AND (x.question_at>=at_ms-at_ms%86400000 OR
     (x.question_reserved_at>=at_ms-at_ms%86400000 AND x.report_attempt IS NOT NULL AND x.report_due>at_ms)))>=20 THEN
   UPDATE app.report_delivery_recipient SET report_due=least(deadline,at_ms-at_ms%86400000+86400000),report_wait='limit',report_attempt=NULL,question_reserved_at=NULL
    WHERE report_event=event AND report_attempt=attempt;
   RETURN false;
 END IF;
 UPDATE app.report_delivery_recipient SET report_hash=token_hash,
   question_reserved_at=CASE WHEN token_hash IS NULL THEN at_ms END
  WHERE report_event=event AND report_attempt=attempt AND (report_hash IS NULL OR report_hash=token_hash);
 RETURN FOUND;
END $$;

CREATE FUNCTION app.finish_report_connect(event uuid,attempt uuid,decision text,outcome text,why text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=app.slug_now();
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() OR outcome NOT IN ('sent','stop','wait','retry','tomorrow','asked','unclear','rejected','check')
 THEN RAISE insufficient_privilege; END IF;
 -- The server can change while the relay is declining an attempt.
 PERFORM pg_advisory_xact_lock_shared(hashtext('app.mail_setting'));
 IF outcome IN ('wait','retry','tomorrow','asked','rejected') AND EXISTS(SELECT FROM app.mail_setting)
   AND NOT EXISTS(SELECT FROM app.report_delivery_recipient WHERE report_event=event AND report_unclear)
 THEN outcome:='stop'; why:='server_changed'; END IF;
 UPDATE app.report_delivery_recipient p SET report_attempt=NULL,consent=coalesce(decision,p.consent),
   report_unclear=outcome='unclear' OR (p.report_unclear AND outcome IN ('retry','check')),
   report_hash=CASE WHEN outcome IN ('unclear','sent','check') OR (p.report_unclear AND outcome='retry') THEN p.report_hash END,
   report_event=CASE WHEN outcome='rejected' AND p.report_hash IS NOT NULL THEN gen_random_uuid() ELSE p.report_event END,
   question_event=CASE WHEN outcome='rejected' AND p.report_hash IS NULL THEN gen_random_uuid() ELSE p.question_event END,
   question_at=CASE WHEN outcome='asked' THEN coalesce(p.question_reserved_at,at_ms) ELSE p.question_at END,
   question_reserved_at=CASE WHEN outcome IN ('check','retry') THEN p.question_reserved_at END,
   report_wait=CASE WHEN outcome='tomorrow' THEN 'limit'
     WHEN outcome='wait' AND decision IS DISTINCT FROM 'asked' THEN 'recipient_limit'
     WHEN outcome IN ('wait','asked') THEN 'confirmation'
     WHEN outcome IN ('rejected','retry','check') THEN 'delayed' END,
   report_sent_at=CASE WHEN outcome='sent' THEN at_ms END,
   report_failure=why,
   report_due=CASE WHEN outcome NOT IN ('stop','sent') THEN least(d.created_at+1209600000,
     CASE WHEN outcome='tomorrow' THEN at_ms-at_ms%86400000+86400000
       WHEN outcome IN ('retry','rejected','check') OR (outcome='wait' AND decision='confirmed')
         THEN at_ms+60000 ELSE at_ms+900000 END) END
 FROM app.report_delivery d WHERE d.id=p.delivery_id AND p.report_event=event AND p.report_attempt=attempt
  AND p.report_sent_at IS NULL;
 IF FOUND THEN PERFORM pg_notify('cf_changes',''); END IF;
END $$;

-- Only the digest of the worker-generated fragment is retained. The original
-- link still controls the entire public projection, expiry and revocation.
CREATE FUNCTION app.report_mail_lookup(link text,candidate text) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN v IS NOT NULL AND EXISTS(
   SELECT FROM app.report_delivery d JOIN app.report_delivery_recipient p ON p.delivery_id=d.id
    JOIN app.public_report_link l ON l.id=d.link_id AND l.organization_id=d.organization_id
      AND l.workspace_id=d.workspace_id AND l.document_id=d.document_id
    WHERE l.id=link AND p.report_hash=candidate AND l.password_hash IS NULL
      AND app.report_recipient_allowed(d.workspace_id,d.organization_id,p.address) IS TRUE)
   THEN v||jsonb_build_object('digest',candidate) ELSE v END
 FROM app.public_report_lookup(link) v
$$;

REVOKE ALL ON FUNCTION app.report_relay(uuid),app.report_route(uuid),
 app.report_mail_status(app.report_delivery_recipient),app.report_mail_state(app.report_delivery_recipient,text),
 app.queue_report_mail(uuid,uuid,text),app.report_mail_live(app.report_delivery_recipient),
 app.next_report_mail(),app.admit_report_mail(uuid,uuid,text),app.finish_report_connect(uuid,uuid,text,text,text),
 app.report_mail_lookup(text,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.report_mail_lookup(text,text) TO cf_app;
GRANT EXECUTE ON FUNCTION app.report_route(uuid),app.queue_report_mail(uuid,uuid,text) TO cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.next_report_mail(),app.admit_report_mail(uuid,uuid,text),
 app.finish_report_connect(uuid,uuid,text,text,text) TO cf_worker;

DO $change$
DECLARE target text; prior text; replacement text; source text;
BEGIN
 FOR target,prior,replacement IN SELECT * FROM (VALUES
  ('billing.connect_local_status(uuid,jsonb)',
   $a$UPDATE billing.connect_local SET status=CASE WHEN$a$,
   $b$IF s->'mailReports'='null'::jsonb AND s->>'state'<>'ended' THEN
   SELECT s||jsonb_build_object('mailReports',status->'mailReports','mailReportsDelayed',true,
     'mailOrigin',coalesce(s->>'mailOrigin',status->>'mailOrigin')) INTO s
   FROM billing.connect_local WHERE grant_id=gid;
 END IF;
 UPDATE billing.connect_local SET status=CASE WHEN$b$),
  ('app.person_mail_link(text)',
   $a$WHERE kind IN ('alert','digest') AND g.side='local'$a$,
   $b$WHERE kind IN ('alert','digest','report') AND g.side='local'$b$),
  ('app.person_mail_link(text)',
   $a$AND l.status->'mailKinds'->'templates' @> '["alert","digest"]'::jsonb$a$,
   $b$AND CASE WHEN kind='report' THEN l.status->'mailReports' @> '["confirm","report"]'::jsonb
       AND l.status->>'mailOrigin' ~ '^[0-9a-f]{64}$'
     ELSE l.status->'mailKinds'->'templates' @> '["alert","digest"]'::jsonb END$b$),
  ('app.claim_report_send(uuid)',
   $a$target IS NOT NULL OR EXISTS(SELECT FROM app.mail_setting)$a$,
   $b$target IS NOT NULL OR app.report_route(s.workspace_id) IS NOT NULL$b$),
  ('app.claim_report_send(uuid)',
   $a$ELSIF NOT EXISTS(SELECT FROM app.mail_setting) THEN$a$,
   $b$ELSIF app.report_route(x.workspace_id) IS NULL THEN$b$),
  ('app.report_plan_view(uuid,uuid)',
   $a$'mailReady',EXISTS(SELECT FROM app.mail_setting)$a$,
   $b$'mailReady',app.report_route(w) IS NOT NULL$b$),
  ('app.report_deliveries(uuid,uuid)',
   $a$coalesce(m.state,'sent')) ORDER BY p.ord_no$a$,
   $b$app.report_mail_state(p,coalesce(m.state,'sent')))||app.report_mail_status(p) ORDER BY p.ord_no$b$),
  ('app.report_schedule_view(uuid,uuid)',
   $a$WHEN bool_or(m.state='failed')$a$,
   $b$WHEN bool_or(app.report_mail_state(p,m.state)='failed')$b$),
  ('app.report_schedule_view(uuid,uuid)',
   $a$WHEN bool_or(m.state='pending')$a$,
   $b$WHEN bool_or(app.report_mail_state(p,m.state)='pending')$b$),
  ('app.report_activity(uuid,uuid[])',
   $a$coalesce(m.state,'sent')) ORDER BY x.ord_no$a$,
   $b$app.report_mail_state(x,coalesce(m.state,'sent')))||app.report_mail_status(x) ORDER BY x.ord_no$b$),
  ('app.report_activity(uuid,uuid[])',
   $a$max(r.created_at) FROM app.report_delivery r$a$,
   $b$max(CASE WHEN p.consent IS NULL THEN r.created_at ELSE p.report_sent_at END)
      FROM app.report_delivery r JOIN app.report_delivery_recipient p ON p.delivery_id=r.id$b$),
  ('app.report_recipient_list(uuid)',
   $a$max(d.created_at) FROM app.report_delivery d$a$,
   $b$max(CASE WHEN p.consent IS NULL THEN d.created_at ELSE p.report_sent_at END) FROM app.report_delivery d$b$),
  ('app.report_recipient_list(uuid)',
   $a$'lastSentAt',x.sent) ORDER BY$a$,
   $b$'lastSentAt',x.sent)||coalesce((SELECT app.report_mail_status(p)
      FROM app.report_delivery_recipient p JOIN app.report_delivery d ON d.id=p.delivery_id
      JOIN app.workspace s ON s.id=d.workspace_id AND s.organization_id=d.organization_id
      WHERE d.workspace_id=w AND d.organization_id=x.organization_id AND lower(p.address)=x.key
       AND p.report_domain=s.domain AND p.relay_id=app.report_relay(s.organization_id)
       AND EXISTS(SELECT FROM billing.connect_local l WHERE l.grant_id=p.relay_id AND l.status->>'mailOrigin'=p.origin_hash)
      ORDER BY d.created_at DESC,d.id LIMIT 1),CASE WHEN app.report_route(w)='connect'
       THEN '{"connect":{"consent":"new","sentAt":null,"failure":null}}'::jsonb ELSE '{}'::jsonb END) ORDER BY$b$),
  ('app.mail_kinds()',
   $a$), limits AS ($a$,
   $b$ UNION ALL SELECT 'reports' FROM app.report_delivery_recipient p CROSS JOIN day_start
   CROSS JOIN LATERAL (VALUES(p.question_at),(p.report_sent_at)) sent(at_ms)
   WHERE sent.at_ms>=midnight AND sent.at_ms<midnight+86400000
 ), limits AS ($b$),
  ('app.mail_kinds()',
   $a$(5,'reports',CASE WHEN EXISTS(SELECT FROM app.mail_setting) THEN 'smtp' ELSE 'link' END,NULL)$a$,
   $b$(5,'reports',CASE WHEN EXISTS(SELECT FROM app.mail_setting) THEN 'smtp'
      WHEN EXISTS(SELECT FROM app.person_mail_link('report'))
       THEN 'connect' ELSE 'link' END,'alerts')$b$)
 ) changes(target,prior,replacement) LOOP
   source:=pg_get_functiondef(target::regprocedure);
   IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   EXECUTE replace(source,prior,replacement);
 END LOOP;
END $change$;
