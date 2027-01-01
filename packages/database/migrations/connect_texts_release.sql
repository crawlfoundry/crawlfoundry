CREATE OR REPLACE FUNCTION billing.connect_texts_released() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.service_mode() IN ('selfhost','cloud') OR billing.test_profile()
$$;
