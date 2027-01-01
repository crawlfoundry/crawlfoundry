-- Account preference independent of the schedule owner and of the transport.
ALTER TABLE app.alert_opt_out FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.alert_opt_out TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.alert_opt_out FROM PUBLIC,cf_app,cf_worker,cf_auth;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'app.alert_opt_out','erase',NULL,NULL,'user_id=$1','{}','Personal alert preference'
 FROM app.erasure_rule;

CREATE FUNCTION app.alerts_off() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT true FROM app.alert_opt_out WHERE user_id=app.personal_actor()
$$;

CREATE FUNCTION app.choose_alert_mail(enabled boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.personal_actor();
BEGIN
 IF subject IS NULL OR enabled IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM auth.session s JOIN app.membership m ON m.user_id=s."userId" AND m.active
 WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."userId"=subject AND s."expiresAt">clock_timestamp()
 LIMIT 1 FOR SHARE OF s,m;
 IF NOT FOUND OR app.personal_actor() IS DISTINCT FROM subject THEN RAISE insufficient_privilege; END IF;
 IF enabled THEN DELETE FROM app.alert_opt_out WHERE user_id=subject;
 ELSE INSERT INTO app.alert_opt_out(user_id) VALUES(subject) ON CONFLICT DO NOTHING; END IF;
 PERFORM pg_notify('cf_changes','');
END $$;
REVOKE ALL ON FUNCTION app.alerts_off(),app.choose_alert_mail(boolean) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.alerts_off(),app.choose_alert_mail(boolean) TO cf_app;

-- The limits advertised by the relay also govern admission. Recipient windows,
-- global caps and the reserve for recovery still apply independently.
CREATE FUNCTION billing.account_mail_cap(issued bigint,at_ms bigint) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN issued>at_ms-604800000 THEN 20 ELSE 100 END
$$;
CREATE FUNCTION billing.invitation_mail_cap(team uuid,at_ms bigint) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN billing.new_mail_payer(team,at_ms) THEN 5 ELSE 20 END
$$;
CREATE FUNCTION billing.notice_mail_cap() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT 50 $$;

-- Shared by alerts, requests for consent and report deliveries.
CREATE FUNCTION billing.alert_mail_cap(g billing.connect_grant,at_ms bigint) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT least(CASE WHEN g.issued_at>at_ms-604800000 OR billing.new_mail_payer(g.organization_id,at_ms)
   THEN 5 ELSE 60 END,billing.connect_mail_maximum()*3::bigint/5)::integer
$$;
CREATE FUNCTION billing.optional_mail_full(g billing.connect_grant,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT count(*)>=billing.connect_mail_maximum()*3::bigint/5
   OR count(*) FILTER(WHERE p.organization_id=g.organization_id)>=
     CASE WHEN billing.new_mail_payer(g.organization_id,at_ms) THEN 5 ELSE 60 END
   OR count(*) FILTER(WHERE p.installation=g.installation)>=billing.alert_mail_cap(g,at_ms)
 FROM billing.connect_send s JOIN billing.connect_grant p ON p.id=s.grant_id
 -- Carry open reservations across midnight, including retries settled today.
 WHERE s.created_at>=at_ms-at_ms%86400000-billing.mail_retry_window('alert')
   AND (s.created_at>=at_ms-at_ms%86400000 OR s.state='sending' OR s.finished_at>=at_ms-at_ms%86400000)
   AND (s.reason IS NULL OR s.reason='unavailable')
   AND s.template IN ('alert','digest','alertAsk','confirm','report')
$$;
REVOKE ALL ON FUNCTION billing.alert_mail_cap(billing.connect_grant,bigint),
 billing.optional_mail_full(billing.connect_grant,bigint) FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION billing.connect_mail_kinds(gid uuid,installation_id uuid,proof text,peer uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('templates',jsonb_build_array('alert','digest'),
   'limits',jsonb_build_object('accounts',least(billing.account_mail_cap(g.issued_at,billing.now_ms()),
       CASE WHEN g.issued_at>billing.now_ms()-604800000 OR billing.new_mail_payer(g.organization_id,billing.now_ms())
         THEN 20 ELSE 100 END,billing.connect_mail_maximum()*4::bigint/5),
     'alerts',billing.alert_mail_cap(g,billing.now_ms()),
     'invitations',least(billing.invitation_mail_cap(g.organization_id,billing.now_ms()),billing.connect_mail_maximum()*4::bigint/5),
     'notices',least(billing.notice_mail_cap(),billing.connect_mail_maximum()*4::bigint/5,
       CASE WHEN billing.new_mail_payer(g.organization_id,billing.now_ms()) THEN 12 ELSE 50 END)))
 FROM billing.connect_grant g WHERE g.id=gid AND g.installation=installation_id
   AND session_user='cf_app' AND app.ready() AND billing.connect_mail_enabled(gid)
   AND billing.connect_mail_owner(gid,installation_id,proof,peer,false) IS NOT NULL
$$;
REVOKE ALL ON FUNCTION billing.account_mail_cap(bigint,bigint),billing.invitation_mail_cap(uuid,bigint),
 billing.notice_mail_cap(),billing.connect_mail_kinds(uuid,uuid,text,uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.connect_mail_kinds(uuid,uuid,text,uuid) TO cf_app;

-- Alert opt-outs use a separate key in the existing suppression list.
CREATE FUNCTION billing.delivery_blocked(mac text,kind text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_mail_blocked(mac) OR (kind IN ('alert','digest') AND
   billing.connect_mail_blocked(encode(sha256(convert_to('alerts:'||mac,'UTF8')),'hex')))
$$;
REVOKE ALL ON FUNCTION billing.delivery_blocked(text,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- The isolated SMTP worker has no public origin in its environment.
CREATE FUNCTION app.set_mail_origin(location text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL OR
   (location ~ '^https://([a-z0-9.-]+|\[[0-9a-f:]+\])(:[0-9]+)?$' OR location ~ '^http://(localhost|127[.]0[.]0[.]1)(:[0-9]+)?$') IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.installation SET mail_origin=location WHERE epoch=app.config('epoch')::uuid
   AND policy=app.config('policy') AND mail_origin IS DISTINCT FROM location;
END $$;
REVOKE ALL ON FUNCTION app.set_mail_origin(text) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.set_mail_origin(text) TO cf_app;

-- The installation binds each message to the exact notifications and membership.
ALTER TABLE app.mail_outbox
 DROP CONSTRAINT mail_outbox_person_template_check,
 ADD CONSTRAINT mail_outbox_person_template_check CHECK(person_template IN
   ('code','reset','address','known','taken','changed','resetAsked','test','invite','handover','received','alert','digest')),
 ADD COLUMN alert_ids uuid[],
 ADD COLUMN alert_member uuid,
 ADD COLUMN alert_domain text,
 ADD COLUMN alert_event text,
 ADD COLUMN alert_language text,
 ADD CONSTRAINT mail_alert_binding CHECK(
   CASE WHEN person_template IN ('alert','digest') THEN
    (purpose='automation' AND cardinality(alert_ids)>0 AND alert_member IS NOT NULL
     AND alert_domain IS NOT NULL AND alert_language IN ('de','en') AND alert_event IN ('budget_low','finished','failed','threshold_reached')
     AND (person_template='digest' OR cardinality(alert_ids)=1)) IS TRUE
   ELSE num_nonnulls(alert_ids,alert_member,alert_domain,alert_event,alert_language)=0 END);

-- Allow the existing delayed job mechanism for member mail only.
DO $change$
DECLARE prior text;
BEGIN
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT prior FROM pg_constraint
 WHERE conrelid='app.mail_outbox'::regclass AND conname='mail_connect_route';
 ALTER TABLE app.mail_outbox DROP CONSTRAINT mail_connect_route;
 EXECUTE format('ALTER TABLE app.mail_outbox ADD CONSTRAINT mail_connect_route CHECK ((%s) OR
   (person_template IN (''alert'',''digest'') AND connect_link IS NOT NULL AND connect_team IS NOT NULL
    AND connect_job IS NOT NULL AND connect_template IS NULL AND connect_language IN (''de'',''en'')
    AND (connect_stage IS NULL OR connect_stage IN (''waiting'',''sending'')) AND html_body IS NULL
    AND text_body='''') IS TRUE)',prior);
END $change$;

ALTER TABLE app.automation_notification ADD COLUMN mail_status text
 CHECK(mail_status IN ('confirmation','expired','timeout','unavailable','upgrade'));

-- Earlier rows have no membership or rule binding that can be rechecked.
DO $legacy$
DECLARE item uuid; at_ms bigint:=billing.now_ms();
BEGIN
 IF NOT EXISTS(SELECT FROM app.mail_outbox WHERE state='pending' AND purpose='automation' AND alert_ids IS NULL)
 THEN RETURN; END IF;
 -- One cursor snapshot preserves the digest's original transaction across updates.
 FOR item IN SELECT n.id FROM app.automation_notification n
 WHERE EXISTS(SELECT FROM app.mail_outbox m
   WHERE m.state='pending' AND m.purpose='automation' AND m.alert_ids IS NULL AND (
     m.idempotency='auto:'||(n.detail->>'runId')||':'||n.event||':'||n.recipient_user_id
     OR (n.event='failed' AND n.delivered_email AND EXISTS(
       SELECT FROM jobs.automation_run r WHERE r.schedule_id=n.schedule_id AND r.workspace_id=n.workspace_id
         AND r.organization_id=n.organization_id AND m.idempotency='auto:'||r.id||':failed:'||n.recipient_user_id
         AND (m.xmin=n.xmin OR n.detail->>'runId'=r.id::text)))
     OR (n.event='threshold_reached' AND m.idempotency='auto:'||(n.detail->>'runId')||':'||
       coalesce(n.rule_id::text,split_part(m.idempotency,':',3))||':'||n.event||':'||n.recipient_user_id
       AND (n.rule_id IS NOT NULL OR (
         -- Deleting a rule cleared the reference. Only recover an unambiguous immediate mail.
         n.delivered_email AND n.email_digest_status IS NULL
         AND NOT EXISTS(SELECT FROM app.automation_rule r WHERE r.schedule_id=n.schedule_id
           AND r.id::text=split_part(m.idempotency,':',3))
         AND NOT EXISTS(SELECT FROM app.automation_notification other
           WHERE other.workspace_id=n.workspace_id AND other.recipient_user_id=n.recipient_user_id
             AND other.event=n.event AND other.detail->>'runId'=n.detail->>'runId' AND other.id<>n.id
             AND other.rule_id IS NULL AND other.delivered_email AND other.email_digest_status IS NULL))))
     OR (m.connect_team=n.organization_id AND
       ((m.connect_template IN (1,2,3) AND n.event='finished') OR (m.connect_template=5 AND n.event='budget_low'))
       AND m.idempotency='auto:'||(n.detail->>'runId')||':'||m.connect_template||':connect')
     OR (n.email_digest_status='sent' AND n.delivered_email AND m.idempotency LIKE 'auto-digest:%' AND EXISTS(
       SELECT FROM app.automation_notification first_item
       WHERE first_item.id=CASE WHEN pg_input_is_valid(split_part(m.idempotency,':',-1),'uuid')
           THEN split_part(m.idempotency,':',-1)::uuid END
         AND first_item.organization_id=n.organization_id AND first_item.recipient_user_id=n.recipient_user_id
         AND first_item.xmin=n.xmin AND first_item.email_digest_status='sent'
         -- Marking several digests read together can give them the same xmin.
         AND NOT EXISTS(SELECT FROM app.mail_outbox sent WHERE sent.state='sent'
           AND sent.idempotency='auto-digest:'||n.recipient_user_id||':'||n.organization_id||':'||n.id)
         AND m.idempotency='auto-digest:'||n.recipient_user_id||':'||n.organization_id||':'||first_item.id))))
 LOOP
   UPDATE app.automation_notification SET delivered_in_app=true,delivered_email=false,mail_status='upgrade'
   WHERE id=item;
 END LOOP;
 FOR item IN SELECT id FROM app.mail_outbox WHERE state='pending' AND purpose='automation' AND alert_ids IS NULL
 LOOP
   UPDATE app.mail_outbox SET state='failed',finished_at=at_ms,failure='setup',
     text_body='',html_body=NULL,connect_stage=NULL
   WHERE id=item AND state='pending' AND purpose='automation' AND alert_ids IS NULL;
 END LOOP;
END $legacy$;

CREATE FUNCTION app.member_mail_ids(m app.mail_outbox) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN count(DISTINCT n.workspace_id)=1 THEN array_agg(n.id ORDER BY n.created_at,n.id) END
 FROM app.automation_notification n
 JOIN jobs.automation_schedule s ON s.id=n.schedule_id AND s.organization_id=n.organization_id
   AND s.workspace_id=n.workspace_id AND s.deleted_at IS NULL
 JOIN app.workspace w ON w.id=n.workspace_id AND w.organization_id=n.organization_id
 JOIN app.membership p ON p.user_id=n.recipient_user_id AND p.organization_id=n.organization_id AND p.active
 JOIN auth."user" u ON u.id=p.user_id AND u."emailVerified" AND u.email=m.recipient
 JOIN app.automation_rule r ON r.id=n.rule_id AND r.schedule_id=s.id AND r.workspace_id=w.id
   AND r.enabled AND r.event=n.event AND 'email'=ANY(r.channels)
   AND (u.id=ANY(r.recipients) OR (cardinality(r.recipients)=0 AND s.created_by=u.id))
 WHERE n.id=ANY(m.alert_ids) AND p.incarnation=m.alert_member AND w.domain=m.alert_domain
   AND (n.detail->>'runId' IS NULL OR EXISTS(
     SELECT FROM jobs.automation_run a WHERE a.id::text=n.detail->>'runId' AND a.schedule_id=s.id
       AND a.organization_id=n.organization_id AND a.workspace_id=n.workspace_id))
   AND n.event=m.alert_event AND app.account_open(u.id) AND NOT app.closed_to(w.id,u.id)
   AND NOT EXISTS(SELECT FROM app.alert_opt_out WHERE user_id=u.id)
   AND EXISTS(SELECT FROM app.authority(u.id,w.id) a WHERE a.site=w.id AND a.org=n.organization_id)
   AND (m.connect_link IS NULL OR (m.connect_team=n.organization_id AND EXISTS(
     SELECT FROM billing.connect_share x WHERE x.grant_id=m.connect_link AND x.organization_id=n.organization_id)))
$$;

-- Drop revoked entries from the locked claim, including after a delay.
CREATE FUNCTION app.filter_member_mail(m app.mail_outbox) RETURNS uuid[]
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE live uuid[]:=app.member_mail_ids(m);
BEGIN
 IF live IS DISTINCT FROM m.alert_ids THEN
   UPDATE app.automation_notification SET delivered_in_app=true,delivered_email=false,mail_status='unavailable'
   WHERE id=ANY(m.alert_ids) AND NOT (id=ANY(coalesce(live,'{}')));
   IF live IS NOT NULL THEN
     UPDATE app.mail_outbox SET alert_ids=live WHERE id=m.id AND state='pending' AND alert_ids=m.alert_ids;
   END IF;
 END IF;
 RETURN live;
END $$;

CREATE FUNCTION app.member_mail_delayed(m app.mail_outbox) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT m.alert_ids IS NOT NULL AND m.connect_link IS NOT NULL AND EXISTS(
   SELECT FROM billing.connect_local l WHERE l.grant_id=m.connect_link
     AND (l.status_at<=billing.now_ms()-900000 OR l.status->'mailKindsDelayed'='true'::jsonb))
$$;

CREATE FUNCTION app.enqueue_member_mail(ids uuid[],idem text,kind text,lang text,address text,host text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n app.automation_notification; m app.mail_outbox; via text; queued uuid;
 at_ms bigint:=billing.now_ms(); inserted boolean:=false; amount integer;
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready()
   OR (cardinality(ids)>0 AND kind IN ('alert','digest') AND lang IN ('de','en') AND
     ((kind='alert' AND cardinality(ids)=1 AND idem LIKE 'auto:%')
      OR (kind='digest' AND session_user='cf_worker' AND idem LIKE 'auto-digest:%'))) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO n FROM app.automation_notification WHERE id=ids[1]
   AND (kind='digest' OR detail->>'runId' IS NOT NULL)
   AND (session_user='cf_worker' OR (organization_id::text=app.config('org')
     AND app.config('action')='start' AND app.permits(workspace_id,true) AND app.person_or_grant(workspace_id)));
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('app.mail_setting'));
 PERFORM FROM app.automation_notification a WHERE a.id=ANY(ids) AND a.email_digest_status='pending'
   AND a.recipient_user_id=n.recipient_user_id AND a.organization_id=n.organization_id
   AND a.workspace_id=n.workspace_id AND a.event=n.event ORDER BY a.id FOR UPDATE;
 GET DIAGNOSTICS amount=ROW_COUNT;
 IF amount<>cardinality(ids) THEN RETURN NULL; END IF;
 m.alert_ids:=ids;
 m.alert_domain:=host;
 m.alert_event:=n.event;
 m.recipient:=address;
 SELECT incarnation INTO m.alert_member FROM app.membership
 WHERE user_id=n.recipient_user_id AND organization_id=n.organization_id AND active;
 via:=app.mail_route(kind);
 IF via='connect' THEN
   SELECT link INTO m.connect_link FROM app.person_mail_link(kind) WHERE team=n.organization_id;
   m.connect_team:=n.organization_id;
   IF m.connect_link IS NULL THEN via:=NULL; END IF;
 END IF;
 IF via IS NOT NULL THEN m.alert_ids:=app.member_mail_ids(m); END IF;
 IF via IS NOT NULL AND m.alert_ids IS NOT NULL THEN
   PERFORM app.sweep_mail(at_ms);
   SELECT id INTO queued FROM app.mail_outbox WHERE idempotency=idem AND purpose='automation'
     AND state<>'failed' AND alert_member=m.alert_member AND recipient=address AND alert_domain=host AND alert_event=n.event;
   IF NOT FOUND THEN
     IF kind='alert' AND (SELECT count(*) FROM app.mail_outbox q
       WHERE q.person_template='alert' AND q.recipient=address AND q.state<>'failed'
         AND (q.state='pending' OR q.finished_at>=at_ms-at_ms%86400000))>=5 THEN
       UPDATE app.automation_notification SET email_digest_due_at=at_ms-at_ms%86400000+86400000
       WHERE id=n.id AND recipient_user_id=n.recipient_user_id AND workspace_id=n.workspace_id
         AND organization_id=n.organization_id AND email_digest_status='pending';
       RETURN NULL;
     END IF;
     IF (SELECT count(*) FROM app.mail_outbox WHERE state='pending')>=1000
       OR (SELECT count(*) FROM app.mail_outbox WHERE state='pending' AND alert_ids IS NOT NULL)>=900 THEN
       RETURN jsonb_build_object('issue','limit_reached');
     END IF;
     INSERT INTO app.mail_outbox(idempotency,purpose,recipient,subject,text_body,created_at,
       connect_link,connect_team,connect_language,person_template,alert_ids,alert_member,alert_domain,alert_event,alert_language)
     VALUES(idem,'automation',address,'Crawl Foundry','',at_ms,
       m.connect_link,m.connect_team,CASE WHEN via='connect' THEN lang END,kind,m.alert_ids,m.alert_member,host,n.event,lang)
     ON CONFLICT(idempotency) DO NOTHING RETURNING id INTO queued;
     inserted:=FOUND;
   END IF;
 END IF;
 UPDATE app.automation_notification SET email_digest_status='sent',delivered_email=false,
    delivered_in_app=delivered_in_app OR queued IS NULL OR NOT (id=ANY(m.alert_ids)),
    mail_status=CASE WHEN (queued IS NULL OR NOT (id=ANY(m.alert_ids)))
      AND NOT EXISTS(SELECT FROM app.alert_opt_out WHERE user_id=n.recipient_user_id) THEN 'unavailable' END
 WHERE id=ANY(ids) AND recipient_user_id=n.recipient_user_id AND workspace_id=n.workspace_id
   AND organization_id=n.organization_id AND email_digest_status='pending';
 IF queued IS NULL THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('id',queued,'created',inserted);
END $$;

CREATE FUNCTION app.member_mail_result() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE app.automation_notification SET delivered_in_app=delivered_in_app OR NEW.state='failed',
   delivered_email=NEW.state='sent',mail_status=CASE WHEN NEW.state='failed' THEN
     CASE WHEN mail_status='confirmation' AND NEW.failure='unavailable' THEN 'expired'
       WHEN NEW.failure='unavailable' AND NEW.finished_at>=NEW.created_at+172500000 THEN 'timeout'
       ELSE 'unavailable' END END
 WHERE id=ANY(NEW.alert_ids);
 PERFORM pg_notify('cf_changes','');
 RETURN NEW;
END $$;
CREATE TRIGGER member_mail_result AFTER UPDATE OF state ON app.mail_outbox
 FOR EACH ROW WHEN (NEW.alert_ids IS NOT NULL AND NEW.state IN ('failed','sent')) EXECUTE FUNCTION app.member_mail_result();
REVOKE ALL ON FUNCTION app.member_mail_ids(app.mail_outbox),app.filter_member_mail(app.mail_outbox),
 app.member_mail_delayed(app.mail_outbox),app.member_mail_result(),
 app.enqueue_member_mail(uuid[],text,text,text,text,text),
 app.enqueue_automation_mail(text,text,text,text,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.enqueue_member_mail(uuid[],text,text,text,text,text) TO cf_app,cf_worker;

CREATE FUNCTION app.defer_member_mail(message uuid,attempt integer,reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.mail_outbox; status text:=CASE WHEN reason='confirmation_pending' THEN 'confirmation' END;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() OR (reason IN ('confirmation_pending','limit','recipient_limit')) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO m FROM app.mail_outbox WHERE id=message AND state='pending' AND alert_ids IS NOT NULL
   AND connect_stage='sending' AND attempts=attempt FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE app.automation_notification SET mail_status=status,delivered_in_app=true,delivered_email=false
 WHERE id=ANY(m.alert_ids) AND organization_id=m.connect_team AND mail_status IS DISTINCT FROM status;
 IF FOUND THEN PERFORM pg_notify('cf_changes',''); END IF;
 RETURN app.defer_connect_mail(message,attempt,reason='limit');
END $$;
REVOKE ALL ON FUNCTION app.defer_member_mail(uuid,integer,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.defer_member_mail(uuid,integer,text) TO cf_worker;

-- Count only positive receipts, including earlier routes on the same UTC day.
CREATE FUNCTION app.mail_kinds() RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH day_start AS (
   SELECT floor(extract(epoch FROM statement_timestamp())/86400)::bigint*86400000 AS midnight
 ), deliveries AS (
   SELECT CASE
     WHEN purpose='automation' THEN 'alerts'
     WHEN report_id IS NOT NULL OR idempotency LIKE 'report:%' THEN 'reports'
     WHEN person_template IN ('invite','handover','received') OR idempotency LIKE 'invitation:%'
       OR idempotency LIKE 'handover:%' OR idempotency LIKE 'handover-received:%' THEN 'invitations'
     WHEN person_template IN ('code','address','reset','known','taken','resetAsked','changed') THEN 'codes'
     WHEN connect_template IS NOT NULL OR idempotency LIKE 'operator:%' THEN 'notices'
   END AS kind
   FROM app.mail_outbox CROSS JOIN day_start
   WHERE state='sent' AND finished_at>=midnight AND finished_at<midnight+86400000
 ), limits AS (
   SELECT l.status->'mailKinds'->'limits' AS caps FROM billing.connect_local l
   JOIN billing.connect_grant g ON g.id=l.grant_id AND g.side='local'
   WHERE billing.connect_link_live(g) AND g.peer_epoch=app.config('epoch')::uuid
     AND l.status->>'state'='active' LIMIT 1
 ), routes(ord,kind,way,pool) AS (VALUES
   (1,'codes',CASE WHEN app.mail_route('known') IS NOT NULL AND app.mail_route('address') IS NOT NULL
       AND app.mail_route('reset') IS NOT NULL THEN app.mail_route('code') END,'accounts'),
   (2,'notices',app.mail_route('notice'),'notices'),
   (3,'invitations',coalesce(app.mail_route('invite'),'link'),'invitations'),
   (4,'alerts',app.mail_route('alert'),'alerts'),
   (5,'reports',CASE WHEN EXISTS(SELECT FROM app.mail_setting) THEN 'smtp' ELSE 'link' END,NULL))
 SELECT jsonb_agg(jsonb_build_object('kind',r.kind,'way',coalesce(way,'off'),
   'today',(SELECT count(*) FROM deliveries d WHERE d.kind=r.kind),
   'limit',CASE WHEN way='connect' THEN CASE WHEN kind='reports'
      THEN least((caps->>pool)::integer,(caps->>'alerts')::integer)
      ELSE (caps->>pool)::integer END END)
   || CASE WHEN way IS NULL THEN '{"reason":"mail_unavailable"}'::jsonb ELSE '{}'::jsonb END
   || CASE WHEN way='connect' AND caps ? pool AND EXISTS(
       SELECT FROM routes other WHERE other.kind<>r.kind AND other.way='connect' AND other.pool=r.pool)
     THEN '{"shared":true}'::jsonb ELSE '{}'::jsonb END ORDER BY ord)
 FROM routes r LEFT JOIN limits ON true
$$;
REVOKE ALL ON FUNCTION app.mail_kinds() FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $change$
DECLARE target text; prior text; replacement text; source text;
BEGIN
 FOR target,prior,replacement IN SELECT * FROM (VALUES
  ('billing.connect_local_status(uuid,jsonb)',
   $a$UPDATE billing.connect_local SET status=CASE WHEN$a$,
   $b$IF s->'mailKinds'='null'::jsonb AND s->>'state'='active'
     AND s->'mailTemplates' IS DISTINCT FROM '[]'::jsonb THEN
   SELECT s||jsonb_build_object('mailKinds',status->'mailKinds','mailKindsDelayed',true)
     INTO s FROM billing.connect_local WHERE grant_id=gid;
 END IF;
 UPDATE billing.connect_local SET status=CASE WHEN$b$),
  ('app.automation_notifications(uuid,boolean)',
   $a$'message',n.message,'detail',n.detail$a$,
   $b$'message',n.message,'detail',n.detail,'mailStatus',n.mail_status,
   'mailLanguage',coalesce((SELECT locale FROM app.appearance WHERE user_id=n.recipient_user_id),'de')$b$),
  ('app.forget_person(text,text)',
   $a$DELETE FROM app.appearance WHERE user_id=person;$a$,
   $b$DELETE FROM app.alert_opt_out WHERE user_id=person;
 DELETE FROM app.appearance WHERE user_id=person;$b$),
  ('app.mail_settings()',
   $a$jsonb_build_object('configured',$a$,
   $b$jsonb_build_object('kinds',app.mail_kinds(),'configured',$b$),
  ('app.person_mail_link(text)',
   $a$AND l.status->'mailTemplates' @> jsonb_build_array(kind)$a$,
   $b$AND l.status->'mailTemplates' @> jsonb_build_array(kind)
 UNION ALL
 SELECT g.id,s.organization_id FROM billing.connect_grant g
 JOIN billing.connect_local l ON l.grant_id=g.id
 JOIN billing.connect_share s ON s.grant_id=g.id
 WHERE kind IN ('alert','digest') AND g.side='local' AND app.service_mode()='selfhost'
   AND billing.connect_link_live(g) AND g.peer_epoch=app.config('epoch')::uuid
   AND l.status->>'state'='active'
   AND l.status->'mailKinds'->'templates' @> '["alert","digest"]'::jsonb
   AND EXISTS(SELECT FROM app.membership m WHERE m.organization_id=s.organization_id
     AND m.active AND m.role='owner' AND app.account_open(m.user_id))
   AND NOT EXISTS(SELECT FROM app.closure WHERE kind='organization' AND target=s.organization_id::text)$b$),
  ('app.enqueue_connect_notice(text,integer,text,uuid)',
   $a$IF app.mail_route('notice') IS DISTINCT FROM 'connect'$a$,
   $b$IF idem LIKE 'auto:%' OR app.mail_route('notice') IS DISTINCT FROM 'connect'$b$),
  ('app.code_live(app.mail_outbox,bigint)',
   $a$SELECT m.code_until IS NULL OR$a$,
   $b$SELECT CASE WHEN m.purpose='automation' THEN m.alert_ids IS NOT NULL ELSE m.code_until IS NULL END OR$b$),
  ('app.claim_mail(uuid)',
   $a$IF NOT app.code_live(m,at_ms) OR$a$,
   $b$IF m.alert_ids IS NOT NULL THEN
   m.alert_ids:=app.filter_member_mail(m);
   IF m.alert_ids IS NULL OR m.created_at<=at_ms-172800000 THEN
     UPDATE app.mail_outbox SET state='failed',finished_at=at_ms,failure='unavailable' WHERE id=m.id;
     RETURN NULL;
   END IF;
 END IF;
 IF NOT app.code_live(m,at_ms) OR$b$),
  ('app.claim_mail(uuid)',
   $a$UPDATE app.mail_outbox SET attempts=attempts+1,connect_stage='waiting' WHERE id=m.id;
   RETURN jsonb_build_object('id',m.id,'attempt',m.attempts+1,'connect',true);$a$,
   $b$UPDATE app.mail_outbox SET attempts=attempts+1,connect_stage='waiting' WHERE id=m.id;
   IF app.member_mail_delayed(m) THEN RETURN app.defer_connect_mail(m.id,m.attempts+1,false); END IF;
   RETURN jsonb_build_object('id',m.id,'attempt',m.attempts+1,'connect',true);$b$),
  ('app.defer_connect_mail(uuid,integer,boolean)',
   $a$jsonb_build_object('deferred',delivery,'due',due)$a$,
   $b$jsonb_build_object('deferred',delivery,'due',due,'alert',
      EXISTS(SELECT FROM app.mail_outbox WHERE id=message AND alert_ids IS NOT NULL))$b$),
  ('app.next_connect_mail()',
   $a$ORDER BY code_until NULLS LAST,created_at$a$,
   $b$ORDER BY code_until NULLS LAST,(alert_ids IS NOT NULL),created_at$b$),
  ('app.claim_mail(uuid)',
   $a$UPDATE app.mail_outbox SET attempts=attempts+1 WHERE id=message;$a$,
   $b$IF m.alert_ids IS NOT NULL AND m.attempts>0 AND m.failure IS NULL THEN RETURN NULL; END IF;
 UPDATE app.mail_outbox SET attempts=attempts+1,
   failure=CASE WHEN m.alert_ids IS NULL THEN failure END WHERE id=message;$b$),
  ('app.claim_mail(uuid)',
   $a$RETURN jsonb_build_object('id',m.id,'attempt',m.attempts+1,'to',m.recipient,$a$,
   $b$RETURN (CASE WHEN m.alert_ids IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('alert',
     jsonb_build_object('template',m.person_template,'language',m.alert_language,'domain',m.alert_domain,
       'type',m.alert_event,'count',cardinality(m.alert_ids),
       'origin',(SELECT mail_origin FROM app.installation WHERE epoch=app.config('epoch')::uuid),
       'entries',(SELECT jsonb_agg(jsonb_build_object('name',plan.name,'title',n.title,'message',n.message)
         ORDER BY n.created_at,n.id) FROM app.automation_notification n
         JOIN jobs.automation_schedule plan ON plan.id=n.schedule_id AND plan.workspace_id=n.workspace_id
           AND plan.organization_id=n.organization_id WHERE n.id=ANY(m.alert_ids)))) END)
    || jsonb_build_object('id',m.id,'attempt',m.attempts+1,'to',m.recipient,$b$),
  ('app.next_connect_mail()',
   $a$IF m.person_template IS NOT NULL THEN$a$,
   $b$IF m.alert_ids IS NOT NULL THEN m.alert_ids:=app.filter_member_mail(m); END IF;
 IF m.purpose='automation' AND m.alert_ids IS NULL THEN
   PERFORM app.finish_mail(m.id,m.attempts,'setup');
   RETURN NULL;
 END IF;
 IF m.person_template IS NOT NULL THEN$b$),
  ('app.next_connect_mail()',
   $a$UPDATE app.mail_outbox SET connect_stage='sending' WHERE id=m.id AND connect_stage='waiting';
   RETURN jsonb_build_object('link',m.connect_link,'attempt',m.attempts,'person',$a$,
   $b$IF app.member_mail_delayed(m) THEN RETURN app.defer_connect_mail(m.id,m.attempts,false); END IF;
   UPDATE app.mail_outbox SET connect_stage='sending' WHERE id=m.id AND connect_stage='waiting';
   RETURN jsonb_build_object('link',m.connect_link,'attempt',m.attempts,'person',$b$),
  ('app.next_connect_mail()',
   $a$'to',m.recipient,'body',m.text_body)$a$,
   $b$'to',m.recipient,'body',m.text_body) ||
     CASE WHEN m.alert_ids IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('alert',
       jsonb_strip_nulls(jsonb_build_object('domain',m.alert_domain,'type',m.alert_event,
       'count',cardinality(m.alert_ids),'originHash',(SELECT status->>'mailOrigin'
         FROM billing.connect_local WHERE grant_id=m.connect_link)))) END$b$),
  ('app.finish_mail(uuid,integer,text)',
   $a$AND code_until IS NOT NULL AND connect_link IS NULL;$a$,
   $b$AND (code_until IS NOT NULL OR alert_ids IS NOT NULL) AND connect_link IS NULL;$b$),
  ('billing.connect_send_limit(uuid,text,text,bigint)',
   $a$CASE WHEN payer.issued_at>at_ms-604800000 THEN 20 ELSE 100 END$a$,
   $b$billing.account_mail_cap(payer.issued_at,at_ms)$b$),
  ('billing.connect_send_limit(uuid,text,text,bigint)',
   $a$CASE WHEN billing.new_mail_payer(payer.organization_id,at_ms) THEN 5 ELSE 20 END$a$,
   $b$billing.invitation_mail_cap(payer.organization_id,at_ms)$b$),
  ('billing.connect_notice_full(uuid,integer,bigint)',
   $a$count(*)>=50$a$,$b$count(*)>=billing.notice_mail_cap()$b$),
  ('billing.connect_send_limit(uuid,text,text,bigint)',
   $a$IF links AND EXISTS$a$,
   $b$IF (member OR kind IN ('confirm','report')) AND billing.optional_mail_full(payer,at_ms)
 THEN RETURN 'limit'; END IF;
 IF links AND EXISTS$b$),
  ('billing.connect_send_limit(uuid,text,text,bigint)',
   $a$IF billing.connect_mail_blocked(mac) THEN$a$,
   $b$IF billing.delivery_blocked(mac,kind) THEN$b$),
  ('billing.connect_send_finish(uuid,uuid,text,uuid,boolean,text)',
   $a$template IN ('code','address','reset','invite')$a$,
   $b$template IN ('code','address','reset','invite','alert','digest')$b$),
  ('billing.connect_send_open(uuid,uuid,text,uuid,uuid,text,text,text)',
   $a$IF billing.connect_mail_blocked(mac) THEN$a$,
   $b$IF billing.delivery_blocked(mac,kind) THEN$b$),
  ('billing.connect_send_open(uuid,uuid,text,uuid,uuid,text,text,text)',
   $a$IF prior.event_id IS NOT NULL THEN$a$,
   $b$IF kind IN ('alert','digest') AND
   (prior.event_id IS NULL OR (prior.retry_mac<>'' AND prior.confirmed_at IS NULL)) THEN
   SELECT mail_origin INTO destination FROM billing.connect_grant
    WHERE id=gid AND installation=installation_id AND peer_epoch=peer AND side='cloud'
      AND mail_probe IS NULL AND mail_verified_at>at_ms-900000
      AND mail_proof=billing.mail_origin_key(proof,peer,mail_origin);
 END IF;
 IF prior.event_id IS NOT NULL THEN$b$)
 ) changes(target,prior,replacement) LOOP
   source:=replace(pg_get_functiondef(target::regprocedure),E'\r\n',E'\n');
   prior:=replace(prior,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   EXECUTE replace(source,prior,replace(replacement,E'\r\n',E'\n'));
 END LOOP;
END $change$;
