-- Account mail uses the signed capabilities of the existing installation link.
-- A brief outage must not turn registration by code into manual approval.
CREATE FUNCTION app.person_mail_link(kind text) RETURNS TABLE(link uuid, team uuid)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.link,c.team FROM app.connect_mail_link() c
 WHERE kind='notice' AND c.offered AND EXISTS(
   SELECT FROM billing.connect_local l JOIN billing.connect_grant g ON g.id=l.grant_id
   WHERE g.id=c.link AND billing.connect_link_live(g) AND g.peer_epoch=app.config('epoch')::uuid
     AND l.status->>'state'='active')
 UNION ALL
 SELECT g.id,team.organization_id FROM billing.connect_grant g
 JOIN billing.connect_local l ON l.grant_id=g.id
 CROSS JOIN LATERAL (
   SELECT s.organization_id FROM billing.connect_share s
   JOIN app.membership m ON m.organization_id=s.organization_id AND m.active AND m.role='owner'
   WHERE s.grant_id=g.id AND app.account_open(m.user_id)
     AND NOT EXISTS(SELECT FROM app.closure WHERE kind='organization' AND target=s.organization_id::text)
   ORDER BY s.changed_at,s.organization_id LIMIT 1
 ) team
 WHERE g.side='local' AND app.service_mode()='selfhost' AND billing.connect_link_live(g)
   AND g.peer_epoch=app.config('epoch')::uuid AND l.status->>'state'='active'
   AND kind IN ('code','reset','address','known','taken','changed','resetAsked','test')
   AND l.status->'mailTemplates' @> jsonb_build_array(kind)
$$;

CREATE FUNCTION app.mail_route(kind text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() THEN NULL
   WHEN EXISTS(SELECT FROM app.mail_setting) THEN 'smtp'
   WHEN EXISTS(SELECT FROM app.person_mail_link(kind)) THEN 'connect' END
$$;

-- These RLS tables, including the outbox, are owned by SQL migrations.
ALTER TABLE app.password_reset
 ADD COLUMN other_codes jsonb NOT NULL DEFAULT '{}',
 ADD COLUMN prior_hash text CHECK(prior_hash ~ '^[0-9a-f]{64}$'),
 ADD COLUMN prior_until bigint,
 ADD COLUMN code_hash text CHECK(code_hash ~ '^[0-9a-f]{64}$');
CREATE INDEX password_reset_code ON app.password_reset(code_hash) WHERE code_hash IS NOT NULL;
CREATE INDEX password_reset_other_codes ON app.password_reset USING gin(other_codes);
ALTER TABLE app.email_change
 ADD COLUMN session_handle text,
 ADD COLUMN attempts smallint NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3);

-- Keep at most ten short-lived, address-specific network hashes.
ALTER TABLE app.attempt_limit ADD COLUMN requests jsonb NOT NULL DEFAULT '[]';
CREATE FUNCTION app.code_request(address_key text,network_key text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms(); recent jsonb; pause integer; oldest bigint;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR (address_key ~ '^[0-9a-f]{64}$'
    AND (network_key IS NULL OR network_key ~ '^[0-9a-f]{64}$')) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.attempt_limit(kind,subject,ends_at) VALUES('code_day',address_key,at_ms+86400000)
 ON CONFLICT DO NOTHING;
 SELECT requests INTO STRICT recent FROM app.attempt_limit
  WHERE kind='code_day' AND subject=address_key FOR UPDATE;
 SELECT coalesce(jsonb_agg(r),'[]'),greatest(
    CASE WHEN count(*)>=10 THEN min((r->>0)::bigint) END,
    CASE WHEN count(*) FILTER(WHERE r->>1=network_key)>=3 THEN min((r->>0)::bigint) FILTER(WHERE r->>1=network_key) END)
 INTO recent,oldest FROM jsonb_array_elements(recent) r WHERE (r->>0)::bigint>at_ms-86400000;
 IF oldest IS NOT NULL THEN RETURN ceil((oldest+86400000-at_ms)/1000.0); END IF;
 pause:=app.count_attempt('mail_minute',address_key);
 IF pause>0 THEN RETURN pause; END IF;
 UPDATE app.attempt_limit SET requests=recent||jsonb_build_array(jsonb_build_array(at_ms,network_key)),ends_at=at_ms+86400000
  WHERE kind='code_day' AND subject=address_key;
 RETURN 0;
END $$;
REVOKE ALL ON FUNCTION app.code_request(text,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.code_request(text,text) TO cf_app;

ALTER TABLE app.mail_outbox
 ADD COLUMN person_template text,
 ADD CONSTRAINT mail_outbox_person_template_check CHECK(person_template IN
   ('code','reset','address','known','taken','changed','resetAsked','test')) NOT VALID,
 ADD COLUMN code_until bigint,
 ADD COLUMN delivery_reason text,
 ADD CONSTRAINT mail_code_reason CHECK(delivery_reason = ANY(ARRAY['code_undelivered'::text])) NOT VALID,
 ADD CONSTRAINT mail_code_deadline CHECK((code_until IS NOT NULL)=coalesce(person_template IN ('code','reset','address'),false)) NOT VALID;
-- @online
ALTER TABLE app.mail_outbox VALIDATE CONSTRAINT mail_code_reason;

-- The original notice constraint remains intact for all existing messages.
DO $change$
DECLARE prior text;
BEGIN
 SELECT pg_get_expr(conbin,conrelid) INTO prior FROM pg_constraint
 WHERE conrelid='app.mail_outbox'::regclass AND conname='mail_connect_route';
 IF prior IS NULL THEN RAISE EXCEPTION 'Missing mail route constraint'; END IF;
 ALTER TABLE app.mail_outbox DROP CONSTRAINT mail_connect_route;
 EXECUTE format('ALTER TABLE app.mail_outbox ADD CONSTRAINT mail_connect_route CHECK (
  ((person_template IS NULL OR connect_link IS NULL) AND (%s))
  OR (person_template IS NOT NULL AND connect_link IS NOT NULL AND connect_team IS NOT NULL
    AND connect_job IS NULL AND connect_template IS NULL AND connect_language IN (''de'',''en'')
    AND (connect_stage IS NULL OR connect_stage IN (''waiting'',''sending'')) AND html_body IS NULL
    AND (code_until IS NOT NULL OR text_body='''')) IS TRUE) NOT VALID',prior);
 -- member_mail validates the expanded route before commit.
END $change$;

-- Also covers cancellation by a change of mail settings and disaster recovery.
CREATE FUNCTION app.clear_person_mail() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 NEW.text_body:='';
 NEW.html_body:=NULL;
 NEW.connect_stage:=NULL;
 IF NEW.state='failed' AND NEW.person_template IN ('code','known','reset','address') THEN NEW.delivery_reason:='code_undelivered'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER clear_person_mail BEFORE UPDATE OF state ON app.mail_outbox
 FOR EACH ROW WHEN (NEW.person_template IS NOT NULL AND NEW.state<>'pending')
 EXECUTE FUNCTION app.clear_person_mail();

-- Old subjects carried the code even after successful delivery.
DO $redact$
DECLARE message_id uuid;
BEGIN
 FOR message_id IN SELECT id FROM app.mail_outbox
   WHERE idempotency LIKE 'signup:%' AND subject ~ '^Crawl Foundry: [0-9]{6}$'
 LOOP
   UPDATE app.mail_outbox SET subject='Crawl Foundry',text_body='',html_body=NULL,
     state=CASE WHEN state='pending' THEN 'failed' ELSE state END,
     finished_at=coalesce(finished_at,billing.now_ms()),
     failure=CASE WHEN state='pending' THEN 'unavailable' ELSE failure END,
     delivery_reason=CASE WHEN state='pending' THEN 'code_undelivered' END
   WHERE id=message_id;
 END LOOP;
END $redact$;

CREATE FUNCTION app.enqueue_person_mail(idem text,address text,title text,body text,kind text,lang text,via text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms(); gid uuid; org uuid; queued uuid; deadline bigint;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR via IS NULL OR lang NOT IN ('de','en')
   OR address IS NULL OR lang IS NULL OR kind IS NULL OR kind NOT IN ('code','known','address','taken','changed','reset','resetAsked')
 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('app.mail_setting'));
 IF app.mail_route(kind) IS DISTINCT FROM via THEN RETURN NULL; END IF;
 IF via='connect' THEN
   SELECT link,team INTO gid,org FROM app.person_mail_link(kind);
   IF gid IS NULL THEN RETURN NULL; END IF;
 END IF;
 IF kind IN ('code','known') THEN
   SELECT CASE WHEN kind='code' THEN r.code_until END INTO deadline FROM app.signup_request r
    WHERE app.visitor() AND r.epoch::text=app.config('epoch') AND r.email=address
     AND idem='signup:'||r.code_hash
     AND (r.password IS NULL)=(kind='known') AND r.code_until>at_ms;
   IF NOT FOUND THEN RETURN NULL; END IF;
 ELSIF kind='reset' THEN
   SELECT r.expires_at INTO deadline FROM app.password_reset r JOIN auth."user" u ON u.id=r.user_id
    WHERE app.visitor() AND r.epoch::text=app.config('epoch') AND r.code_hash IS NOT NULL
     AND u.email=address AND idem='password-reset:'||r.token_hash AND r.expires_at>at_ms;
   IF NOT FOUND THEN RETURN NULL; END IF;
 ELSIF kind IN ('address','taken') THEN
   SELECT CASE WHEN kind='address' THEN c.expires_at END INTO deadline FROM app.email_change c
    WHERE c.user_id=app.personal_actor() AND c.epoch::text=app.config('epoch') AND c.email=address
     AND c.session_handle=app.session_handle(app.config('credential')::jsonb->>'sessionId')
     AND idem='email-change:'||c.token_hash AND c.expires_at>at_ms;
   IF NOT FOUND THEN RETURN NULL; END IF;
   IF kind='taken' THEN
     UPDATE app.email_change SET token_hash=encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'hex')
      WHERE user_id=app.personal_actor() AND email=address;
   END IF;
 ELSIF kind='changed' THEN
   IF NOT EXISTS(SELECT FROM app.account_state s JOIN app.operator_event e ON e.subject=s.user_id
      WHERE e.action='changeEmail' AND e.at>at_ms-60000 AND e.actor=e.subject
       AND (s.former_emails->(-1)->>'email')=lower(address)
       AND (app.visitor() OR app.personal_actor()=s.user_id))
   THEN RAISE insufficient_privilege; END IF;
 ELSIF kind='resetAsked' THEN
   IF NOT EXISTS(SELECT FROM app.operator_event e JOIN auth."user" u ON u.id=e.subject
     WHERE u.email=address AND e.actor=app.operator_actor() AND e.action='resetPassword' AND e.at>at_ms-60000)
   THEN RAISE insufficient_privilege; END IF;
 END IF;
 IF deadline IS NOT NULL AND (length(body)<40 OR (via='smtp' AND body NOT LIKE 'cf-handover-v1:%'))
 THEN RAISE insufficient_privilege; END IF;
 PERFORM app.sweep_mail(at_ms);
 SELECT id INTO queued FROM app.mail_outbox WHERE idempotency=idem;
 IF FOUND THEN RETURN jsonb_build_object('id',queued,'created',false); END IF;
 IF (SELECT count(*) FROM app.mail_outbox WHERE state='pending')>=1000 THEN
   RETURN jsonb_build_object('issue','limit_reached');
 END IF;
 INSERT INTO app.mail_outbox(idempotency,purpose,recipient,subject,text_body,created_at,
    connect_link,connect_team,connect_language,person_template,code_until)
 VALUES(idem,'message',address,title,CASE WHEN gid IS NULL OR deadline IS NOT NULL THEN body ELSE '' END,
    at_ms,gid,org,CASE WHEN gid IS NOT NULL THEN lang END,kind,deadline)
 ON CONFLICT(idempotency) DO NOTHING RETURNING id INTO queued;
 IF FOUND THEN RETURN jsonb_build_object('id',queued,'created',true); END IF;
 SELECT id INTO STRICT queued FROM app.mail_outbox WHERE idempotency=idem;
 RETURN jsonb_build_object('id',queued,'created',false);
END $$;

-- All proofs share the revocation and lifetime of the account row.
CREATE FUNCTION app.live_reset_codes(r app.password_reset,at_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_object_agg(k,v),'{}'::jsonb)
 FROM jsonb_each(r.other_codes || CASE WHEN r.code_hash IS NOT NULL THEN
   jsonb_build_object(r.code_hash,jsonb_build_object('ticket',r.token_hash,'until',r.expires_at))
   ELSE '{}'::jsonb END) e(k,v)
 WHERE r.epoch::text=app.config('epoch') AND (v->>'until')::bigint>at_ms
$$;
REVOKE ALL ON FUNCTION app.live_reset_codes(app.password_reset,bigint) FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION app.request_reset_code(mail text,ticket_hash text,code_hash text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE person text; address text; at_ms bigint:=billing.now_ms();
BEGIN
 IF app.visitor() IS NOT TRUE OR mail IS NULL OR ticket_hash IS NULL OR ticket_hash !~ '^[0-9a-f]{64}$'
   OR code_hash IS NULL OR code_hash !~ '^[0-9a-f]{64}$' THEN RAISE insufficient_privilege; END IF;
 IF app.mail_route('reset') IS NULL THEN RETURN NULL; END IF;
 SELECT u.id,u.email INTO person,address FROM auth."user" u JOIN auth.account a ON a."userId"=u.id
  WHERE lower(u.email)=mail AND a."providerId"='credential' AND a."accountId"=u.id FOR UPDATE OF u;
 IF NOT FOUND OR app.account_open(person) IS NOT TRUE
   OR EXISTS(SELECT FROM app.password_reset WHERE user_id=person AND created_at>at_ms-60000) THEN RETURN NULL; END IF;
 INSERT INTO app.password_reset AS old(user_id,token_hash,code_hash,epoch,created_at,expires_at)
 VALUES(person,ticket_hash,code_hash,app.config('epoch')::uuid,at_ms,at_ms+86400000)
 ON CONFLICT(user_id) DO UPDATE SET
   other_codes=(SELECT coalesce(jsonb_object_agg(k,v),'{}') FROM (
     SELECT k,v FROM jsonb_each(app.live_reset_codes(old,at_ms)) e(k,v)
     ORDER BY (v->>'until')::bigint DESC LIMIT 2
   ) recent),
   prior_hash=CASE WHEN old.epoch=excluded.epoch THEN coalesce(old.prior_hash,
     CASE WHEN old.code_hash IS NULL THEN old.token_hash END) END,
   prior_until=CASE WHEN old.epoch=excluded.epoch THEN coalesce(old.prior_until,
     CASE WHEN old.code_hash IS NULL THEN old.expires_at END) END,
   token_hash=excluded.token_hash,code_hash=excluded.code_hash,
   epoch=excluded.epoch,created_at=excluded.created_at,expires_at=excluded.expires_at;
 RETURN address;
END $$;

-- Lock only after a proof matches. Wrong guesses never wait on a particular user.
CREATE FUNCTION app.reset_by_code(mail text,proof text,replacement text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE person text; ticket text; deadline bigint; outcome text;
BEGIN
 IF app.visitor() IS NOT TRUE OR proof IS NULL OR replacement IS NULL OR length(replacement) NOT BETWEEN 64 AND 512
 THEN RAISE insufficient_privilege; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtext('cf.schema')) THEN RETURN 'busy'; END IF;
 SELECT r.user_id INTO person FROM app.password_reset r
 WHERE r.code_hash=proof OR r.other_codes ? proof;
 IF NOT FOUND THEN RETURN 'wrong'; END IF;
 PERFORM FROM auth."user" WHERE id=person AND lower(email)=mail FOR UPDATE;
 IF NOT FOUND OR app.account_open(person) IS NOT TRUE THEN RETURN 'wrong'; END IF;
 SELECT e.value->>'ticket',(e.value->>'until')::bigint INTO ticket,deadline FROM app.password_reset r
 CROSS JOIN LATERAL jsonb_each(app.live_reset_codes(r,billing.now_ms())) e
 WHERE r.user_id=person AND e.key=proof FOR UPDATE OF r;
 IF NOT FOUND THEN RETURN 'wrong'; END IF;
 UPDATE app.password_reset SET code_hash=NULL,token_hash=ticket,other_codes='{}',
   expires_at=deadline WHERE user_id=person;
 outcome:=app.reset_password(ticket,replacement);
 IF outcome<>'done' THEN
   DELETE FROM app.password_reset WHERE user_id=person AND token_hash=ticket;
   RETURN 'wrong';
 END IF;
 RETURN outcome;
END $$;

CREATE FUNCTION app.email_retry_after() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT greatest(1,ceil((created_at+60000-billing.now_ms())/1000.0))::integer
 FROM app.email_change WHERE user_id=app.personal_actor()
$$;
REVOKE ALL ON FUNCTION app.email_retry_after() FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.email_retry_after() TO cf_app;

-- Public status cannot depend on the existence, backlog or result of an account mail.
CREATE FUNCTION app.code_channel(kind text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.mail_route(kind) IS NULL OR
   (app.mail_route(kind)='connect' AND NOT EXISTS(
      SELECT FROM app.person_mail_link(kind) c JOIN billing.connect_local l ON l.grant_id=c.link
      WHERE l.status_at>=extract(epoch FROM statement_timestamp())*1000-900000))
   OR (SELECT count(*) FROM app.mail_outbox WHERE state='pending' AND person_template IS NULL)>=1000
   THEN '{"reason":"code_undelivered"}'::jsonb ELSE '{}'::jsonb END
$$;
REVOKE ALL ON FUNCTION app.code_channel(text) FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION app.reset_code_state(ticket text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.visitor() AND ticket ~ '^[0-9a-f]{64}$' THEN app.code_channel('reset')
   ELSE '{}'::jsonb END
$$;

-- Check the original challenge again, including after a renewal, cancellation or restore.
CREATE FUNCTION app.code_live(m app.mail_outbox,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT m.code_until IS NULL OR (m.code_until>at_ms AND CASE m.person_template
   WHEN 'code' THEN EXISTS(SELECT FROM app.signup_request r WHERE r.email=m.recipient
    AND r.epoch::text=app.config('epoch') AND m.idempotency='signup:'||r.code_hash AND r.attempts<3
    AND r.code_until>at_ms AND r.expires_at>at_ms AND (r.invitation IS NOT NULL OR app.registration()='code'))
   WHEN 'reset' THEN EXISTS(SELECT FROM app.password_reset r JOIN auth."user" u ON u.id=r.user_id
    WHERE r.epoch::text=app.config('epoch') AND u.email=m.recipient
     AND m.idempotency LIKE 'password-reset:%'
     AND EXISTS(SELECT FROM jsonb_each(app.live_reset_codes(r,at_ms)) e
       WHERE e.value->>'ticket'=substr(m.idempotency,16)) AND app.account_open(r.user_id))
   WHEN 'address' THEN EXISTS(SELECT FROM app.email_change c JOIN auth.session s ON s."userId"=c.user_id
    WHERE c.epoch::text=app.config('epoch') AND m.idempotency='email-change:'||c.token_hash AND c.email=m.recipient
     AND app.session_handle(s.id)=c.session_handle AND s."expiresAt">statement_timestamp()
     AND c.expires_at>at_ms AND c.attempts<3 AND app.account_open(c.user_id))
   ELSE false END)
$$;

REVOKE ALL ON FUNCTION app.person_mail_link(text),app.mail_route(text),app.clear_person_mail(),
 app.enqueue_person_mail(text,text,text,text,text,text,text),app.code_live(app.mail_outbox,bigint),
 app.request_reset_code(text,text,text),app.reset_by_code(text,text,text),app.reset_code_state(text)
 FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.mail_route(text),app.enqueue_person_mail(text,text,text,text,text,text,text),
 app.request_reset_code(text,text,text),app.reset_by_code(text,text,text),app.reset_code_state(text) TO cf_app;

DO $change$
DECLARE target text; prior text; replacement text; source text;
BEGIN
 FOR target,prior,replacement IN SELECT * FROM (VALUES
  ('billing.connect_local_status(uuid,jsonb)',
   $a$UPDATE billing.connect_local SET status=s,status_at=at_ms$a$,
   $b$UPDATE billing.connect_local SET status=CASE WHEN s->'mailTemplates'='null'::jsonb AND s->>'state'='active'
      THEN s||jsonb_build_object('mailTemplates',status->'mailTemplates','mail',status->'mail')
      ELSE s END,status_at=at_ms$b$),
  ('app.registration()',
   $a$EXISTS(SELECT FROM app.mail_setting)$a$,
   $b$(EXISTS(SELECT FROM app.mail_setting) OR (i.registration_mode='code'
      AND app.mail_route('code')='connect' AND app.mail_route('known')='connect'))$b$),
  ('app.confirm_signup(text,text)',$a$r.attempts>=5$a$,$b$r.attempts>=3$b$),
  ('app.confirm_signup(text,text)',$a$r.attempts=4$a$,$b$r.attempts=2$b$),
  ('app.count_attempt(text,text)',$a$('mail_day',5,86400000)$a$,
   $b$('mail_day',5,86400000),('origin_ip',30,60000),
     ('reset_ip',20,3600000),('reset_guess_ip',30,3600000),('reset_guess',3,900000)$b$),
  ('app.signup_state(text)',
   $a$'codeUntil',r.code_until)$a$,
   $b$'codeUntil',r.code_until)||CASE WHEN r.step='code' THEN app.code_channel('code') ELSE '{}'::jsonb END$b$),
  ('app.sweep_registration()',
   $a$DELETE FROM app.signup_request$a$,
   $b$UPDATE app.mail_outbox SET state='failed',finished_at=at_ms,failure='unavailable'
    WHERE state='pending' AND code_until<=at_ms;
 DELETE FROM app.signup_request$b$),
  ('app.password_reset_open(text)',
   $a$r.token_hash=ticket
  AND r.epoch::text=app.config('epoch') AND r.expires_at>extract(epoch FROM statement_timestamp())*1000$a$,
   $b$r.epoch::text=app.config('epoch') AND (
    (r.token_hash=ticket AND r.code_hash IS NULL AND r.expires_at>extract(epoch FROM statement_timestamp())*1000)
    OR (r.prior_hash=ticket AND r.prior_until>extract(epoch FROM statement_timestamp())*1000))$b$),
  ('app.reset_password(text,text)',
   $a$FROM app.password_reset WHERE token_hash=ticket;$a$,
   $b$FROM app.password_reset WHERE token_hash=ticket OR prior_hash=ticket;$b$),
  ('app.request_reset(text,text)',
   $a$IF NOT EXISTS(SELECT FROM app.mail_setting) THEN$a$,
   $b$IF app.mail_route('reset') IS DISTINCT FROM 'smtp' THEN$b$),
  ('app.request_reset(text,text)',
   $a$SET token_hash=excluded.token_hash,$a$,
   $b$SET token_hash=excluded.token_hash,prior_hash=NULL,prior_until=NULL,code_hash=NULL,other_codes=app.live_reset_codes(r,at_ms),$b$),
  ('app.operator_obstacle(text,text)',
   $a$NOT EXISTS(SELECT FROM app.mail_setting)$a$,
   $b$(app.mail_route('resetAsked') IS NULL OR app.mail_route('reset') IS NULL)$b$),
  ('app.operator_user(text)',
   $a$EXISTS(SELECT FROM app.mail_setting)$a$,
   $b$app.mail_route('resetAsked') IS NOT NULL AND app.mail_route('reset') IS NOT NULL$b$),
  ('app.operator_change(text,integer,text,text,text)',
   $a$IF EXISTS(SELECT FROM app.password_reset WHERE user_id=person AND created_at>at_ms-60000)
   THEN RETURN jsonb_build_object('error','rate_limited'); END IF;
   INSERT INTO app.password_reset AS r(user_id,token_hash,epoch,created_at,expires_at)
   VALUES(person,ticket,app.config('epoch')::uuid,at_ms,at_ms+3600000)
   ON CONFLICT (user_id) DO UPDATE SET token_hash=excluded.token_hash,epoch=excluded.epoch,
     created_at=excluded.created_at,expires_at=excluded.expires_at;$a$,
   $b$IF EXISTS(SELECT FROM app.operator_event WHERE subject=person AND action='resetPassword' AND at>at_ms-60000)
     OR EXISTS(SELECT FROM app.password_reset WHERE user_id=person AND created_at>at_ms-60000)
   THEN RETURN jsonb_build_object('error','rate_limited'); END IF;$b$),
  ('app.personal_email()',
   $a$EXISTS(SELECT FROM app.mail_setting)$a$,
   $b$app.mail_route('address') IS NOT NULL AND app.mail_route('taken') IS NOT NULL AND app.mail_route('changed') IS NOT NULL$b$),
  ('app.personal_email()',
   $a$'expiresAt',c.expires_at)$a$,
   $b$'expiresAt',c.expires_at,'code',c.session_handle=app.session_handle(app.config('credential')::jsonb->>'sessionId'))$b$),
  ('app.request_email(text,text,text)',
   $a$NOT EXISTS(SELECT FROM app.mail_setting)$a$,
   $b$app.mail_route('address') IS NULL OR app.mail_route('taken') IS NULL OR app.mail_route('changed') IS NULL$b$),
  ('app.request_email(text,text,text)',
   $a$at_ms+3600000)$a$,$b$at_ms+900000)$b$),
  ('app.request_email(text,text,text)',
   $a$RETURN CASE WHEN EXISTS(SELECT FROM auth."user"$a$,
   $b$UPDATE app.email_change SET attempts=0,session_handle=app.session_handle(app.config('credential')::jsonb->>'sessionId')
   WHERE user_id=subject AND token_hash=ticket;
 RETURN CASE WHEN EXISTS(SELECT FROM auth."user"$b$),
  ('app.confirm_email(text)',
   $a$IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 SELECT user_id INTO person FROM app.email_change WHERE token_hash=ticket;
 IF NOT FOUND THEN RETURN NULL; END IF;$a$,
   $b$IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF app.config('credential') IS NULL THEN
   SELECT user_id INTO person FROM app.email_change WHERE token_hash=ticket AND session_handle IS NULL;
   IF NOT FOUND THEN RETURN NULL; END IF;
 ELSE
   person:=app.hold_person();
   SELECT * INTO c FROM app.email_change WHERE user_id=person AND epoch::text=app.config('epoch')
    AND session_handle=app.session_handle(app.config('credential')::jsonb->>'sessionId')
    AND expires_at>billing.now_ms() AND attempts<3 FOR UPDATE;
   IF NOT FOUND THEN RETURN NULL; END IF;
   IF c.token_hash IS DISTINCT FROM ticket THEN
     UPDATE app.email_change SET attempts=attempts+1,
       expires_at=CASE WHEN attempts=2 THEN created_at+1 ELSE expires_at END WHERE user_id=person;
     RETURN NULL;
   END IF;
 END IF;$b$),
  ('app.enqueue_connect_notice(text,integer,text,uuid)',
   $a$IF EXISTS(SELECT FROM app.mail_setting) THEN RETURN NULL; END IF;$a$,
   $b$IF app.mail_route('notice') IS DISTINCT FROM 'connect' THEN RETURN NULL; END IF;$b$),
  ('app.claim_mail(uuid)',
   $a$IF m.connect_link IS NOT NULL THEN$a$,
   $b$IF NOT app.code_live(m,at_ms) OR (m.code_until IS NOT NULL AND m.connect_link IS NULL AND m.attempts>=2) THEN
   UPDATE app.mail_outbox SET state='failed',finished_at=at_ms,failure='unavailable' WHERE id=m.id;
   RETURN NULL;
 END IF;
 IF m.connect_link IS NOT NULL AND m.person_template IS NOT NULL THEN
   IF m.attempts>=5 OR app.mail_route(m.person_template) IS DISTINCT FROM 'connect'
     OR NOT EXISTS(SELECT FROM app.person_mail_link(m.person_template) WHERE link=m.connect_link AND team=m.connect_team) THEN
     UPDATE app.mail_outbox SET state='failed',finished_at=at_ms,failure='setup' WHERE id=m.id;
     RETURN NULL;
   END IF;
   UPDATE app.mail_outbox SET attempts=attempts+1,connect_stage='waiting' WHERE id=m.id;
   RETURN jsonb_build_object('id',m.id,'attempt',m.attempts+1,'connect',true);
 END IF;
 IF m.connect_link IS NOT NULL THEN$b$),
  ('app.next_connect_mail()',
   $a$ORDER BY created_at LIMIT 1$a$,$b$ORDER BY code_until NULLS LAST,created_at LIMIT 1$b$),
  ('app.next_connect_mail()',
   $a$IF NOT EXISTS(SELECT FROM app.connect_mail_link() WHERE link=m.connect_link AND team=m.connect_team)$a$,
   $b$IF m.person_template IS NOT NULL THEN
   IF NOT app.code_live(m,billing.now_ms()) OR (m.person_template<>'invite' AND m.created_at<=billing.now_ms()-172800000)
     OR app.mail_route(m.person_template) IS DISTINCT FROM 'connect'
     OR NOT EXISTS(SELECT FROM app.person_mail_link(m.person_template) WHERE link=m.connect_link AND team=m.connect_team) THEN
     PERFORM app.finish_mail(m.id,m.attempts,'setup');
     RETURN NULL;
   END IF;
   UPDATE app.mail_outbox SET connect_stage='sending' WHERE id=m.id AND connect_stage='waiting';
   RETURN jsonb_build_object('link',m.connect_link,'attempt',m.attempts,'person',
     jsonb_build_object('event',m.id,'language',m.connect_language,'template',m.person_template,
       'to',m.recipient,'body',m.text_body));
 END IF;
 IF NOT EXISTS(SELECT FROM app.connect_mail_link() WHERE link=m.connect_link AND team=m.connect_team)$b$),
  ('app.finish_mail(uuid,integer,text)',
   $a$IF outcome IS NULL OR outcome NOT IN$a$,
   $b$IF outcome='uncertain' THEN
   UPDATE app.mail_outbox SET state='failed',failure='unavailable',finished_at=at_ms,text_body='',html_body=NULL
    WHERE id=message AND attempts=attempt AND state='pending' AND code_until IS NOT NULL AND connect_link IS NULL;
   IF FOUND THEN RETURN 'failed'; END IF;
   outcome:='unavailable';
 END IF;
 IF outcome IS NULL OR outcome NOT IN$b$),
  ('app.finish_mail(uuid,integer,text)',
   $a$IF m.attempts>=5 OR outcome IN$a$,
   $b$IF (m.person_template IN ('code','known','reset','address','taken')
       AND (m.code_until IS NULL OR NOT app.code_live(m,at_ms)
         OR CASE WHEN m.connect_link IS NULL THEN m.attempts>=2 ELSE outcome<>'connection' END))
       OR m.attempts>=5 OR outcome IN$b$)
 ) changes(target,prior,replacement) LOOP
   source:=replace(pg_get_functiondef(target::regprocedure),E'\r\n',E'\n');
   prior:=replace(prior,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',target,prior; END IF;
   EXECUTE replace(source,prior,replace(replacement,E'\r\n',E'\n'));
 END LOOP;
END $change$;
