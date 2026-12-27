-- A new access for an analytics service that is already connected. The source keeps its identity, so
-- its visitor data, its daily fetch and every report that names it stay. Google has its own way
-- (data.reconnect_google), because its accounts are bound to a person.
CREATE FUNCTION data.renew_source(w uuid,f text,source_id uuid,kind text,remote text,description text,login text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.lock_source(w,f);
 IF login IS NULL THEN RAISE insufficient_privilege; END IF;
 UPDATE data.measurement_source SET epoch=app.config('epoch')::uuid,target=remote,label=description,sealed=login,
   lease=NULL,attempted_at=NULL,failure=NULL
 WHERE workspace_id=w AND feature=f AND id=source_id AND provider=kind
   AND organization_id=app.config('org')::uuid AND kind IN ('umami','plausible','matomo','cloudflare');
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM app.changed(w);
 RETURN source_id;
END $$;
GRANT EXECUTE ON FUNCTION data.renew_source(uuid,text,uuid,text,text,text,text) TO cf_app;
