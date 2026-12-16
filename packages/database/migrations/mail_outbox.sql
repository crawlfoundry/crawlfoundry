-- Optional SMTP delivery for a self-hosted installation. Without a row in
-- app.mail_setting nothing is queued or sent. The application seals the
-- password before it reaches the database and only returns whether it exists.
CREATE TABLE app.mail_setting (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 host text NOT NULL,
 port integer NOT NULL,
 security text NOT NULL,
 username text,
 sealed text,
 sender text NOT NULL,
 version integer NOT NULL,
 updated_at bigint NOT NULL,
 CONSTRAINT mail_setting_bound CHECK (port BETWEEN 1 AND 65535 AND security IN ('tls','starttls')
   AND host ~ '^[a-z0-9.-]{1,253}$' AND length(sender) BETWEEN 3 AND 254 AND sender !~ '[[:cntrl:]<>"]'
   AND (username IS NULL)=(sealed IS NULL) AND length(username)<=254 AND username !~ '[[:cntrl:]]'
   AND length(sealed)<=4096 AND version>0)
);

-- One row per logical message. The idempotency key deduplicates for as long as
-- the row is retained. Bodies are cleared once a message is finished.
CREATE TABLE app.mail_outbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 idempotency text NOT NULL UNIQUE,
 purpose text NOT NULL,
 recipient text NOT NULL,
 subject text NOT NULL,
 text_body text NOT NULL,
 html_body text,
 state text NOT NULL DEFAULT 'pending',
 attempts smallint NOT NULL DEFAULT 0,
 failure text,
 created_at bigint NOT NULL,
 finished_at bigint,
 CONSTRAINT mail_outbox_bound CHECK (state IN ('pending','sent','failed') AND purpose IN ('test','message')
   AND (state='pending')=(finished_at IS NULL) AND (state<>'failed' OR failure IS NOT NULL)
   AND attempts BETWEEN 0 AND 5
   AND failure IN ('connection','timeout','tls','auth','rejected','unavailable','setup')
   AND length(recipient) BETWEEN 3 AND 254 AND recipient !~ '[[:cntrl:]<>"]'
   AND length(subject) BETWEEN 1 AND 200 AND subject !~ '[[:cntrl:]]'
   AND length(idempotency) BETWEEN 1 AND 200 AND length(text_body)<=100000 AND length(html_body)<=200000)
);
CREATE INDEX mail_outbox_pending ON app.mail_outbox(created_at) WHERE state='pending';
CREATE INDEX mail_outbox_finished ON app.mail_outbox(finished_at) WHERE finished_at IS NOT NULL;
CREATE INDEX mail_outbox_test ON app.mail_outbox(created_at DESC) WHERE purpose='test';

ALTER TABLE app.mail_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.mail_setting FORCE ROW LEVEL SECURITY;
ALTER TABLE app.mail_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.mail_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.mail_setting TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON app.mail_outbox TO cf_migrate USING (true) WITH CHECK (true);

-- Only the installation operator's own browser session qualifies.
CREATE FUNCTION app.mail_operator() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.actor FROM app.installation i JOIN app.identity() p ON p.actor=i.operator_id AND p.granted_site IS NULL
 WHERE session_user='cf_app' AND app.ready()
$$;

-- Bounded housekeeping on every enqueue. Finished messages stay for 30 days.
-- A message that no delivery finished within two days counts as failed.
CREATE FUNCTION app.sweep_mail(at_ms bigint) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE app.mail_outbox SET state='failed',failure=coalesce(failure,'unavailable'),finished_at=at_ms,
   text_body='',html_body=NULL
 WHERE id IN (SELECT id FROM app.mail_outbox WHERE state='pending' AND created_at<at_ms-172800000
   ORDER BY created_at LIMIT 100);
 DELETE FROM app.mail_outbox WHERE id IN (SELECT id FROM app.mail_outbox WHERE finished_at<at_ms-2592000000
   ORDER BY finished_at LIMIT 100);
$$;

CREATE FUNCTION app.put_mail(kind text,idem text,address text,subject_line text,body text,html text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); queued uuid;
BEGIN
 IF NOT EXISTS(SELECT FROM app.mail_setting) THEN RETURN NULL; END IF;
 PERFORM app.sweep_mail(at_ms);
 SELECT id INTO queued FROM app.mail_outbox WHERE idempotency=idem;
 IF queued IS NOT NULL THEN RETURN jsonb_build_object('id',queued,'created',false); END IF;
 IF (SELECT count(*) FROM app.mail_outbox WHERE state='pending')>=1000 THEN
   RETURN jsonb_build_object('issue','limit_reached');
 END IF;
 INSERT INTO app.mail_outbox(idempotency,purpose,recipient,subject,text_body,html_body,created_at)
 VALUES(idem,kind,address,subject_line,body,html,at_ms) ON CONFLICT (idempotency) DO NOTHING RETURNING id INTO queued;
 IF queued IS NOT NULL THEN RETURN jsonb_build_object('id',queued,'created',true); END IF;
 SELECT id INTO STRICT queued FROM app.mail_outbox WHERE idempotency=idem;
 RETURN jsonb_build_object('id',queued,'created',false);
END $$;

CREATE FUNCTION app.enqueue_mail(idem text,address text,subject_line text,body text,html text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN app.put_mail('message',idem,address,subject_line,body,html);
END $$;

CREATE FUNCTION app.mail_settings() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s app.mail_setting;
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO s FROM app.mail_setting;
 RETURN jsonb_build_object('configured',s.singleton IS NOT NULL,'version',coalesce(s.version,0),
   'host',s.host,'port',s.port,'security',s.security,'username',s.username,'sender',s.sender,
   'passwordSet',s.sealed IS NOT NULL,
   'test',(SELECT jsonb_build_object('id',m.id,'state',m.state,'failure',m.failure,'attempts',m.attempts,
       'createdAt',m.created_at,'finishedAt',m.finished_at)
     FROM app.mail_outbox m WHERE m.purpose='test' ORDER BY m.created_at DESC,m.id LIMIT 1));
END $$;

-- A changed account or host needs the password again, so a stored password
-- cannot be redirected to another server.
CREATE FUNCTION app.save_mail_settings(expected int,host_name text,port_no int,mode text,user_name text,
 secret text,sender_address text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s app.mail_setting; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('app.mail_setting'));
 SELECT * INTO s FROM app.mail_setting FOR UPDATE;
 IF coalesce(s.version,0) IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 IF user_name IS NULL THEN
   secret:=NULL;
 ELSIF secret IS NULL THEN
   IF s.sealed IS NULL OR s.username IS DISTINCT FROM user_name OR s.host IS DISTINCT FROM host_name THEN
     RETURN 'password_required';
   END IF;
   secret:=s.sealed;
 END IF;
 INSERT INTO app.mail_setting(singleton,host,port,security,username,sealed,sender,version,updated_at)
 VALUES(true,host_name,port_no,mode,user_name,secret,sender_address,expected+1,at_ms)
 ON CONFLICT (singleton) DO UPDATE SET host=excluded.host,port=excluded.port,security=excluded.security,
   username=excluded.username,sealed=excluded.sealed,sender=excluded.sender,version=excluded.version,
   updated_at=excluded.updated_at;
 RETURN 'ok';
END $$;

-- One pending test at a time keeps repeated clicks from flooding the mailbox.
CREATE FUNCTION app.queue_mail_test(subject_line text,body text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.mail_operator(); address text; waiting uuid;
BEGIN
 IF who IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT email INTO STRICT address FROM auth."user" WHERE id=who;
 SELECT id INTO waiting FROM app.mail_outbox WHERE purpose='test' AND state='pending' LIMIT 1;
 IF waiting IS NOT NULL THEN RETURN jsonb_build_object('id',waiting,'created',false); END IF;
 RETURN app.put_mail('test','operator-test:'||gen_random_uuid(),address,subject_line,body,NULL);
END $$;

-- Each claim counts as an attempt before anything leaves the installation.
CREATE FUNCTION app.claim_mail(message uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.mail_outbox; s app.mail_setting; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO m FROM app.mail_outbox WHERE id=message FOR UPDATE;
 IF NOT FOUND OR m.state<>'pending' THEN RETURN NULL; END IF;
 SELECT * INTO s FROM app.mail_setting;
 IF s.singleton IS NULL OR m.attempts>=5 THEN
   UPDATE app.mail_outbox SET state='failed',finished_at=at_ms,text_body='',html_body=NULL,
     failure=CASE WHEN s.singleton IS NULL THEN 'setup' ELSE coalesce(m.failure,'unavailable') END
   WHERE id=message;
   RETURN NULL;
 END IF;
 UPDATE app.mail_outbox SET attempts=attempts+1 WHERE id=message;
 RETURN jsonb_build_object('id',m.id,'attempt',m.attempts+1,'to',m.recipient,'subject',m.subject,
   'text',m.text_body,'html',m.html_body,'settings',jsonb_build_object('host',s.host,'port',s.port,
   'security',s.security,'username',s.username,'sealed',s.sealed,'sender',s.sender));
END $$;

-- Configuration, certificate, credential and recipient failures do not improve by retrying.
CREATE FUNCTION app.finish_mail(message uuid,attempt int,outcome text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.mail_outbox; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF outcome IS NULL OR outcome NOT IN ('sent','connection','timeout','tls','auth','rejected','unavailable','setup') THEN
   RAISE EXCEPTION 'Invalid mail outcome' USING ERRCODE='22023';
 END IF;
 SELECT * INTO m FROM app.mail_outbox WHERE id=message FOR UPDATE;
 IF NOT FOUND OR m.state<>'pending' OR m.attempts<>attempt THEN RETURN 'same'; END IF;
 IF outcome='sent' THEN
   UPDATE app.mail_outbox SET state='sent',failure=NULL,finished_at=at_ms,text_body='',html_body=NULL WHERE id=message;
   RETURN 'sent';
 END IF;
 IF m.attempts>=5 OR outcome IN ('setup','tls','auth','rejected') THEN
   UPDATE app.mail_outbox SET state='failed',failure=outcome,finished_at=at_ms,text_body='',html_body=NULL
   WHERE id=message;
   RETURN 'failed';
 END IF;
 UPDATE app.mail_outbox SET failure=outcome WHERE id=message;
 RETURN 'retry';
END $$;

REVOKE ALL ON FUNCTION app.mail_operator(),app.sweep_mail(bigint),app.put_mail(text,text,text,text,text,text),
 app.enqueue_mail(text,text,text,text,text),app.mail_settings(),
 app.save_mail_settings(int,text,int,text,text,text,text),app.queue_mail_test(text,text),
 app.claim_mail(uuid),app.finish_mail(uuid,int,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mail_settings(),app.save_mail_settings(int,text,int,text,text,text,text),
 app.queue_mail_test(text,text) TO cf_app;
GRANT EXECUTE ON FUNCTION app.enqueue_mail(text,text,text,text,text) TO cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.claim_mail(uuid),app.finish_mail(uuid,int,text) TO cf_worker;
