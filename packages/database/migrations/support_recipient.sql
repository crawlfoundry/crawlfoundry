-- Problem reports go to the operator of the installation when no support address
-- is configured. There is one installation row and therefore one operator. Only a
-- signed-in person's application session learns the address, never an API grant.
-- mail tells whether a mail server is configured, without revealing its settings.
CREATE FUNCTION app.support_recipient() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'operator',(SELECT u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id),
   'mail',EXISTS(SELECT FROM app.mail_setting))
 WHERE session_user='cf_app' AND app.ready() AND app.personal_actor() IS NOT NULL
$$;
REVOKE ALL ON FUNCTION app.support_recipient() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.support_recipient() TO cf_app;
