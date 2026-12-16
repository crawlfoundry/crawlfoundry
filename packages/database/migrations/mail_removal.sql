-- Removes the installation's SMTP configuration and fails pending outbox
-- deliveries so queued messages cannot linger after mail delivery is disabled.
CREATE FUNCTION app.remove_mail_settings(expected int) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s app.mail_setting; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('app.mail_setting'));
 SELECT * INTO s FROM app.mail_setting FOR UPDATE;
 IF s.singleton IS NULL THEN
   RETURN CASE WHEN expected=0 THEN 'not_configured' ELSE 'conflict' END;
 END IF;
 IF s.version IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 DELETE FROM app.mail_setting WHERE singleton;
 UPDATE app.mail_outbox SET state='failed',failure='setup',finished_at=at_ms,text_body='',html_body=NULL
 WHERE state='pending';
 RETURN 'ok';
END $$;

REVOKE ALL ON FUNCTION app.remove_mail_settings(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.remove_mail_settings(int) TO cf_app;
