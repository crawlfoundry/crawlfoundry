CREATE FUNCTION app.mark_renderer(is_ready boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.service_check(name,seen,ready)
 VALUES('renderer',floor(extract(epoch FROM clock_timestamp())*1000),is_ready)
 ON CONFLICT(name) DO UPDATE SET seen=excluded.seen,ready=excluded.ready;
END $$;

CREATE FUNCTION app.renderer_online() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.mail_operator() IS NOT NULL AND EXISTS(
   SELECT FROM app.service_check r,app.service_check w
   WHERE r.name='renderer' AND r.ready AND r.seen>extract(epoch FROM statement_timestamp())*1000-90000
     AND w.name='worker' AND w.ready AND w.seen>extract(epoch FROM statement_timestamp())*1000-45000)
$$;
REVOKE ALL ON FUNCTION app.mark_renderer(boolean),app.renderer_online() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mark_renderer(boolean) TO cf_worker;
GRANT EXECUTE ON FUNCTION app.renderer_online() TO cf_app;
