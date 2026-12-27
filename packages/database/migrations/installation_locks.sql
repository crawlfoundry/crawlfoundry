-- These functions changed the installation after a shared lock on it. Two at once
-- waited for each other until the database cut one off. The lock for the change
-- comes first now, and only the operator can take it.
CREATE FUNCTION app.operator_change() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.installation FOR NO KEY UPDATE;
 RETURN app.operator_actor();
END $$;
REVOKE ALL ON FUNCTION app.operator_change() FROM PUBLIC;

DO $$
DECLARE target regprocedure; source text; part constant text:='app.operator_actor()';
BEGIN
 FOREACH target IN ARRAY ARRAY['app.set_registration(boolean)','app.set_registration_links(text,text)',
   'billing.approve_sales(text)']::regprocedure[] LOOP
   source:=pg_get_functiondef(target);
   IF cardinality(string_to_array(source,part))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   EXECUTE replace(source,part,'app.operator_change()');
 END LOOP;
END $$;
