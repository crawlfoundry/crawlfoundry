ALTER TABLE billing.connect_mail FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.connect_mail TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.connect_mail FROM PUBLIC,cf_app,cf_worker;
ALTER TABLE billing.connect_mail ADD CONSTRAINT connect_mail_bound CHECK (
 attempts BETWEEN 1 AND 5 AND (state='sending')=(finished_at IS NULL) AND created_at>0 AND (finished_at IS NULL OR finished_at>=created_at)
 AND unsubscribe_hash ~ '^[0-9a-f]{64}$' AND address_hash ~ '^[0-9a-f]{64}$'
 AND provider_id ~ '^[a-zA-Z0-9_-]{1,100}$'
);
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'billing.connect_mail','erase',NULL,
   't.grant_id IN (SELECT id FROM billing.connect_grant WHERE organization_id=$1)',
   't.approver=$1','{}'::jsonb,'Connect notices'
 FROM app.erasure_rule;

-- A later migration may release this product. SMTP settings alone never do.
CREATE FUNCTION billing.connect_mail_released() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT false $$;

CREATE FUNCTION billing.connect_mail_recipient(gid uuid,installation_id uuid,proof text,peer uuid)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT u.email FROM billing.connect_grant g
 JOIN app.membership m ON m.organization_id=g.organization_id AND m.user_id=g.approver
   AND m.incarnation=g.incarnation AND m.active AND m.role='owner'
 JOIN auth."user" u ON u.id=m.user_id AND u."emailVerified"
 WHERE g.id=gid AND g.side='cloud' AND g.peer_epoch=peer AND billing.connect_link_live(g)
   AND app.service_mode() IN ('cloud','connect-cloud')
   AND billing.connect_signer(gid,installation_id,proof) IS NOT NULL
   AND billing.connect_mail_released()
   AND NOT EXISTS(SELECT FROM billing.connect_mail WHERE approver=g.approver AND stopped_at IS NOT NULL)
$$;

CREATE FUNCTION billing.connect_mail_ready(gid uuid,installation_id uuid,proof text,peer uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.connect_mail_recipient(gid,installation_id,proof,peer) IS NOT NULL
$$;

CREATE FUNCTION billing.connect_mail_open(gid uuid,installation_id uuid,proof text,peer uuid,
 event uuid,kind integer,lang text,token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior billing.connect_mail; address text; at_ms bigint; midnight bigint; payer billing.connect_grant;
BEGIN
 IF billing.connect_signer(gid,installation_id,proof) IS NULL THEN RAISE insufficient_privilege; END IF;
 IF NOT billing.connect_mail_released() THEN
   RETURN '{"state":"refused","reason":"mail_unavailable"}'::jsonb;
 END IF;
 IF (kind BETWEEN 1 AND 5 AND lang IN ('de','en') AND event IS NOT NULL
     AND token_hash ~ '^[0-9a-f]{64}$') IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 -- Serialize UTC limits with unsubscribe and count even uncertain submissions.
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 SELECT * INTO payer FROM billing.connect_grant WHERE id=gid FOR UPDATE;
 address:=billing.connect_mail_recipient(gid,installation_id,proof,peer);
 IF address IS NULL THEN RETURN '{"state":"refused","reason":"forbidden"}'::jsonb; END IF;
 at_ms:=billing.now_ms();
 SELECT * INTO prior FROM billing.connect_mail WHERE grant_id=gid AND event_id=event;
 IF FOUND THEN
   IF prior.template<>kind OR prior.language<>lang THEN
     RETURN '{"state":"refused","reason":"rejected"}'::jsonb;
   END IF;
   IF prior.state='sent' THEN RETURN '{"state":"sent"}'::jsonb; END IF;
   IF prior.state='sending' AND prior.created_at>at_ms-90000 THEN RETURN '{"state":"pending"}'::jsonb; END IF;
   IF prior.state<>'retry' OR prior.approver<>payer.approver THEN
     RETURN '{"state":"refused","reason":"rejected"}'::jsonb;
   END IF;
 END IF;
 midnight:=at_ms-at_ms%86400000;
 IF EXISTS (
   SELECT FROM billing.connect_mail m JOIN billing.connect_grant g ON g.id=m.grant_id
   WHERE m.created_at>=midnight AND m.state NOT IN ('retry','exhausted')
   HAVING count(*)>=1000 OR count(*) FILTER (WHERE m.grant_id=gid)>=50
     OR count(*) FILTER (WHERE g.organization_id=payer.organization_id)>=50
     OR (kind<4 AND count(*) FILTER (WHERE g.organization_id=payer.organization_id AND m.template<4)>=40)
 ) THEN
   RETURN '{"state":"refused","reason":"limit_reached"}'::jsonb;
 END IF;
 INSERT INTO billing.connect_mail AS m(grant_id,event_id,approver,attempts,template,language,state,address_hash,unsubscribe_hash,created_at)
 VALUES(gid,event,payer.approver,1,kind,lang,'sending',encode(sha256(convert_to(gid::text||lower(address),'UTF8')),'hex'),token_hash,at_ms)
 ON CONFLICT(grant_id,event_id) DO UPDATE SET attempts=m.attempts+1,state='sending',created_at=at_ms,
   finished_at=NULL,address_hash=excluded.address_hash,unsubscribe_hash=token_hash WHERE m.state='retry';
 RETURN jsonb_build_object('state','sending','recipient',address);
END $$;

CREATE FUNCTION billing.connect_mail_finish(gid uuid,installation_id uuid,proof text,event uuid,
 outcome text,receipt text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result text;
BEGIN
 IF billing.connect_signer(gid,installation_id,proof) IS NULL THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.connect_mail SET state=CASE WHEN outcome='sent' THEN 'sent'
     WHEN outcome='retry' AND attempts<5 THEN 'retry'
     WHEN outcome IN ('retry','exhausted') THEN 'exhausted' ELSE 'failed' END,
   provider_id=receipt,finished_at=billing.now_ms()
 WHERE grant_id=gid AND event_id=event AND state='sending' RETURNING state INTO result;
 RETURN result;
END $$;

CREATE FUNCTION billing.connect_mail_preference(token_hash text,resume boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE person text;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 SELECT m.approver INTO person FROM billing.connect_mail m
 JOIN billing.connect_grant g ON g.id=m.grant_id AND g.approver=m.approver
 WHERE m.unsubscribe_hash=token_hash AND g.revoked_at IS NULL AND m.state NOT IN ('retry','exhausted') FOR UPDATE OF g;
 IF NOT FOUND THEN RETURN false; END IF;
 IF resume THEN
   UPDATE billing.connect_mail SET stopped_at=NULL WHERE approver=person AND stopped_at IS NOT NULL;
 ELSE
   UPDATE billing.connect_mail SET stopped_at=billing.now_ms() WHERE approver=person AND unsubscribe_hash=token_hash;
 END IF;
 RETURN true;
END $$;

CREATE FUNCTION billing.connect_mail_alert(gid uuid,event uuid,title text,body text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE address text;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.service_mode() NOT IN ('cloud','connect-cloud')
   OR NOT EXISTS(SELECT FROM billing.connect_mail WHERE grant_id=gid AND event_id=event AND state IN ('failed','exhausted'))
 THEN RAISE insufficient_privilege; END IF;
 SELECT u.email INTO address FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id;
 IF address IS NULL THEN RETURN NULL; END IF;
 RETURN app.put_mail('message','operator:connect-mail:'||(billing.now_ms()/86400000),address,title,body,NULL);
END $$;

REVOKE ALL ON FUNCTION billing.connect_mail_released(),billing.connect_mail_recipient(uuid,uuid,text,uuid),
 billing.connect_mail_ready(uuid,uuid,text,uuid),billing.connect_mail_open(uuid,uuid,text,uuid,uuid,integer,text,text),
 billing.connect_mail_finish(uuid,uuid,text,uuid,text,text),billing.connect_mail_preference(text,boolean),
 billing.connect_mail_alert(uuid,uuid,text,text) FROM PUBLIC,cf_worker,cf_app;
GRANT EXECUTE ON FUNCTION billing.connect_mail_ready(uuid,uuid,text,uuid),
 billing.connect_mail_open(uuid,uuid,text,uuid,uuid,integer,text,text),
 billing.connect_mail_finish(uuid,uuid,text,uuid,text,text),billing.connect_mail_preference(text,boolean),
 billing.connect_mail_alert(uuid,uuid,text,text) TO cf_app;

-- The local outbox owns the route. An SMTP job never acquires a link.
ALTER TABLE app.mail_outbox
 ADD COLUMN connect_link uuid,
 ADD COLUMN connect_team uuid,
 ADD COLUMN connect_job uuid,
 ADD COLUMN connect_template integer,
 ADD COLUMN connect_language text,
 ADD COLUMN connect_stage text,
 ADD CONSTRAINT mail_connect_route CHECK (
   (connect_link IS NULL AND connect_team IS NULL AND connect_job IS NULL AND connect_template IS NULL AND connect_language IS NULL AND connect_stage IS NULL)
   OR (connect_link IS NOT NULL AND connect_team IS NOT NULL AND connect_template BETWEEN 1 AND 5 AND connect_language IN ('de','en')
     AND (connect_stage IS NULL OR connect_stage IN ('waiting','sending'))
     AND recipient='connect' AND subject='connect' AND text_body='' AND html_body IS NULL) IS TRUE
 );

CREATE UNIQUE INDEX mail_current_job ON app.mail_outbox((coalesce(connect_job,id)));

-- The membership incarnation is the one selected by connect_local_store.
CREATE FUNCTION app.connect_mail_link() RETURNS TABLE(link uuid,team uuid,offered boolean,fresh boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id,m.organization_id,l.status->'mail'='true'::jsonb,
   billing.connect_link_live(g) AND g.peer_epoch=app.config('epoch')::uuid AND l.status->>'state'='active'
   AND l.status_at>=extract(epoch FROM statement_timestamp())*1000-900000
 FROM billing.connect_grant g JOIN billing.connect_local l ON l.grant_id=g.id
 JOIN app.membership m ON m.user_id=g.approver AND m.incarnation=g.incarnation AND m.active AND m.role='owner'
 JOIN app.installation i ON i.operator_id=m.user_id
 WHERE g.side='local' AND g.term=2 AND g.revoked_at IS NULL AND app.service_mode()='selfhost'
$$;

CREATE FUNCTION app.connect_mail_scope(team uuid,idem text,source_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
 WHEN idem LIKE 'auto:%' THEN EXISTS(
   SELECT FROM jobs.automation_run r WHERE r.id=source_id AND r.organization_id=team
   AND (session_user='cf_worker' OR (app.config('org')=team::text AND app.config('action')='start'
     AND app.permits(r.workspace_id,true))))
 WHEN session_user<>'cf_worker' THEN false
 WHEN idem LIKE 'operator:agent:%' THEN EXISTS(
   SELECT FROM jobs.agent_run WHERE id=source_id AND organization_id=team)
 WHEN idem LIKE 'operator:market:%' OR idem LIKE 'operator:outage:%' OR idem LIKE 'operator:local-volume:%' THEN
   coalesce(
     (SELECT organization_id=team FROM jobs.market_order WHERE id=source_id),
     (SELECT organization_id=team FROM jobs.check_order WHERE id=source_id),
     (SELECT organization_id=team FROM jobs.local_volume_order WHERE id=source_id),
     idem LIKE 'operator:market:account:%' AND EXISTS(
       SELECT FROM data.market_place_load WHERE state='failed' AND reason='account'))
 WHEN idem LIKE 'operator:visibility:%' THEN EXISTS(
   SELECT FROM app.organization_event e WHERE e.organization_id=team AND e.action='operatorIssue'
   AND e.target=split_part(idem,':',3)||':'||split_part(idem,':',4)
   AND to_char(to_timestamp(e.at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD')=split_part(idem,':',5))
 WHEN idem LIKE 'operator:webmaster:chrome:%' THEN EXISTS(
   SELECT FROM data.chrome_speed s JOIN app.workspace w ON w.id=s.workspace_id
   WHERE w.organization_id=team AND s.reason='setup' AND s.checked_at/86400000=billing.now_ms()/86400000)
 WHEN idem LIKE 'operator:webmaster:bing:%' THEN EXISTS(
   SELECT FROM data.bing_site b JOIN app.workspace w ON w.id=b.workspace_id
   WHERE w.organization_id=team AND b.failure='setup' AND b.attempted_at/86400000=billing.now_ms()/86400000)
 ELSE idem LIKE 'operator:backup:%' OR idem LIKE 'operator:agreement:%' OR idem LIKE 'operator:connect-supply:%'
 END
$$;

CREATE FUNCTION app.enqueue_connect_notice(idem text,kind integer,lang text,source_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE gid uuid; org uuid; at_ms bigint:=billing.now_ms(); queued uuid;
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready()
   OR (kind BETWEEN 1 AND 5 AND lang IN ('de','en') AND
       (idem='auto:'||source_id||':'||kind||':connect' OR
        (session_user='cf_worker' AND idem LIKE 'operator:%'))) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('app.mail_setting'));
 IF EXISTS(SELECT FROM app.mail_setting) THEN RETURN NULL; END IF;
 IF idem LIKE 'operator:%' THEN
   lang:=coalesce((SELECT a.locale FROM app.installation i JOIN app.appearance a ON a.user_id=i.operator_id),lang);
 END IF;
 SELECT link,team INTO gid,org FROM app.connect_mail_link() WHERE offered;
 IF gid IS NULL OR app.connect_mail_scope(org,idem,source_id) IS NOT TRUE THEN RETURN NULL; END IF;
 PERFORM app.sweep_mail(at_ms);
 SELECT id INTO queued FROM app.mail_outbox WHERE idempotency=idem;
 IF FOUND THEN RETURN jsonb_build_object('id',queued,'created',false); END IF;
 IF (SELECT count(*) FROM app.mail_outbox WHERE state='pending')>=1000 THEN
   RETURN jsonb_build_object('issue','limit_reached');
 END IF;
 INSERT INTO app.mail_outbox(idempotency,purpose,recipient,subject,text_body,created_at,
   connect_link,connect_team,connect_template,connect_language)
 VALUES(idem,CASE WHEN idem LIKE 'operator:%' THEN 'message' ELSE 'automation' END,
   'connect','connect','',at_ms,gid,org,kind,lang)
 ON CONFLICT(idempotency) DO NOTHING RETURNING id INTO queued;
 IF FOUND THEN RETURN jsonb_build_object('id',queued,'created',true); END IF;
 SELECT id INTO STRICT queued FROM app.mail_outbox WHERE idempotency=idem;
 RETURN jsonb_build_object('id',queued,'created',false);
END $$;

-- Only the installation worker can open the link key. It signs claimed jobs only.
CREATE FUNCTION app.defer_connect_mail(message uuid,attempt integer,tomorrow boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms(); due bigint; delivery uuid:=gen_random_uuid();
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 due:=CASE WHEN tomorrow THEN at_ms-at_ms%86400000+86400000 ELSE at_ms+300000 END;
 UPDATE app.mail_outbox SET connect_stage=NULL,attempts=attempts-1,connect_job=delivery
 WHERE id=message AND state='pending' AND connect_stage IS NOT NULL AND attempts=attempt
   AND due<created_at+172800000;
 IF FOUND THEN RETURN jsonb_build_object('deferred',delivery,'due',due); END IF;
 UPDATE app.mail_outbox SET state='failed',finished_at=at_ms,failure='unavailable',connect_stage=NULL
 WHERE id=message AND state='pending' AND connect_stage IS NOT NULL AND attempts=attempt;
 RETURN NULL;
END $$;

CREATE FUNCTION app.next_connect_mail() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.mail_outbox;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO m FROM app.mail_outbox WHERE state='pending' AND connect_stage='waiting'
 ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT FROM app.connect_mail_link() WHERE link=m.connect_link AND team=m.connect_team)
   OR m.created_at<=billing.now_ms()-172800000 OR EXISTS(SELECT FROM app.mail_setting) THEN
   PERFORM app.finish_mail(m.id,m.attempts,'setup');
   RETURN NULL;
 END IF;
 IF NOT EXISTS(SELECT FROM app.connect_mail_link() WHERE link=m.connect_link AND team=m.connect_team AND offered AND fresh) THEN
   RETURN app.defer_connect_mail(m.id,m.attempts,false);
 END IF;
 UPDATE app.mail_outbox SET connect_stage='sending' WHERE id=m.id AND connect_stage='waiting';
 RETURN jsonb_build_object('link',m.connect_link,'attempt',m.attempts,'notice',
   jsonb_build_object('action','mail','event',m.id,'language',m.connect_language,'template',m.connect_template)
   || CASE WHEN m.attempts=5 THEN '{"lastAttempt":true}'::jsonb ELSE '{}'::jsonb END);
END $$;

CREATE FUNCTION app.connect_mail_result(message uuid,attempt integer) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN state='pending' AND connect_stage IS NULL THEN 'retry' ELSE state END
 FROM app.mail_outbox WHERE session_user='cf_worker' AND app.ready() AND id=message
   AND attempts=attempt AND connect_link IS NOT NULL
$$;
REVOKE ALL ON FUNCTION app.connect_mail_scope(uuid,text,uuid),app.defer_connect_mail(uuid,integer,boolean),
 app.connect_mail_link(),app.enqueue_connect_notice(text,integer,text,uuid),
 app.next_connect_mail(),app.connect_mail_result(uuid,integer) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.enqueue_connect_notice(text,integer,text,uuid) TO cf_worker,cf_app;
GRANT EXECUTE ON FUNCTION app.defer_connect_mail(uuid,integer,boolean),app.next_connect_mail(),app.connect_mail_result(uuid,integer) TO cf_worker;

DO $change$
DECLARE target text; prior text; replacement text; source text;
BEGIN
 FOR target,prior,replacement IN SELECT * FROM (VALUES
  ('jobs.agent_notices()',
   $old$RETURNING subject,target$old$,
   $new$RETURNING subject,target,organization_id$new$),
  ('jobs.agent_notices()',
   $old$min(subject) AS run_id$old$,
   $new$coalesce(min(subject) FILTER(WHERE organization_id IN (SELECT team FROM app.connect_mail_link())
     AND NOT EXISTS(SELECT FROM app.mail_setting)),min(subject)) AS run_id$new$),
  ('app.pending_automation_digests(bigint)',
   $old$'scheduleName', s.name,$old$,
   $new$'scheduleName', s.name, 'toolKind', s.tool_kind,
      'runId', (SELECT r.id FROM jobs.automation_run r WHERE r.schedule_id=n.schedule_id
        AND r.organization_id=n.organization_id AND r.workspace_id=n.workspace_id
        AND r.id::text=n.detail->>'runId'),$new$),
  ('billing.connect_local_store(jsonb,text)',
   $old$SET term=2,organization_id=NULL,expires_at=NULL,$old$,
   $new$SET term=2,organization_id=NULL,approver=excluded.approver,incarnation=excluded.incarnation,expires_at=NULL,$new$),
  ('app.forget_person(text,text)',
   $old$PERFORM app.end_access(person);$old$,
   $new$PERFORM pg_advisory_xact_lock(hashtext('billing.connect_mail'));
 DELETE FROM billing.connect_mail WHERE approver=person;
 PERFORM app.end_access(person);$new$),
  ('app.save_mail_settings(integer,text,integer,text,text,text,text)',
   $old$WHERE purpose='test' AND state='pending';$old$,
   $new$WHERE purpose='test' AND state='pending';
 UPDATE app.mail_outbox SET state='failed',finished_at=at_ms,failure='setup',connect_stage=NULL
 WHERE connect_link IS NOT NULL AND state='pending';$new$),
  ('app.claim_mail(uuid)',
   $old$WHERE id=message FOR UPDATE;$old$,
   $new$WHERE coalesce(connect_job,id)=message FOR UPDATE;$new$),
  ('app.claim_mail(uuid)',
   $old$SELECT * INTO s FROM app.mail_setting;$old$,
   $new$IF m.connect_link IS NOT NULL THEN
   IF m.attempts>=5 OR m.created_at<=at_ms-172800000 OR EXISTS(SELECT FROM app.mail_setting)
     OR NOT EXISTS(SELECT FROM app.connect_mail_link() WHERE link=m.connect_link AND team=m.connect_team) THEN
     UPDATE app.mail_outbox SET state='failed',finished_at=at_ms,failure=coalesce(m.failure,'setup'),connect_stage=NULL WHERE id=m.id;
     RETURN NULL;
   END IF;
   UPDATE app.mail_outbox SET attempts=attempts+1,connect_stage='waiting' WHERE id=m.id;
   IF NOT EXISTS(SELECT FROM app.connect_mail_link() WHERE link=m.connect_link AND team=m.connect_team AND offered AND fresh) THEN
     RETURN app.defer_connect_mail(m.id,m.attempts+1,false);
   END IF;
   RETURN jsonb_build_object('id',m.id,'attempt',m.attempts+1,'connect',true);
 END IF;
 SELECT * INTO s FROM app.mail_setting;$new$),
  ('app.finish_mail(uuid,integer,text)',
   $old$SET failure=outcome WHERE id=message;$old$,
   $new$SET failure=outcome,connect_stage=NULL WHERE id=message;$new$),
  ('app.remove_mail_settings(integer)',
   $old$WHERE state='pending';$old$,
   $new$WHERE state='pending' AND connect_link IS NULL;$new$),
  ('app.mail_settings()',
   $old$RETURN jsonb_build_object('configured',$old$,
   $new$RETURN (CASE WHEN EXISTS(SELECT FROM app.connect_mail_link() WHERE offered AND fresh) THEN '{"connect":true}'::jsonb ELSE '{}'::jsonb END)
   || jsonb_build_object('configured',$new$),
  ('billing.connect_links_sweep()',
   $old$DELETE FROM billing.connect_ticket WHERE expires_at<at_ms;$old$,
   $new$DELETE FROM billing.connect_ticket WHERE expires_at<at_ms;
 UPDATE billing.connect_mail SET state='failed',finished_at=at_ms
 WHERE state='sending' AND created_at<at_ms-90000;
 -- Retain the event and opt-out proof while the link can replay it.
 UPDATE billing.connect_mail SET address_hash=NULL,provider_id=NULL
 WHERE created_at<at_ms-2592000000 AND address_hash IS NOT NULL;
 DELETE FROM billing.connect_mail m USING billing.connect_grant g
 WHERE g.id=m.grant_id AND g.revoked_at<at_ms-2592000000 AND m.stopped_at IS NULL;$new$)
 ) changes(target,prior,replacement) LOOP
   source:=pg_get_functiondef(target::regprocedure);
   IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   EXECUTE replace(source,prior,replacement);
 END LOOP;
END $change$;
