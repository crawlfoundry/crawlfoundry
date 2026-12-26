-- Files a person or a connection asked for. The content is kept in parts, so neither writing nor
-- reading holds a whole file. It opens only for whoever asked, for one day. The row without its
-- content stays a year as the record of who took which data out.
CREATE TABLE app.export_file(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid REFERENCES app.workspace(id) ON DELETE CASCADE,
 organization_id uuid REFERENCES app.organization(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind ~ '^[a-z_]{2,30}[.][a-z_]{2,30}$'),
 format text NOT NULL CHECK(format IN ('csv','xlsx','json')),
 name text NOT NULL CHECK(name ~ '^[a-z0-9_.-]{1,120}$'),
 -- NULL while the file is written.
 rows integer CHECK(rows>=0),
 bytes bigint CHECK(bytes>=0),
 actor text NOT NULL,
 -- The session of a person or the connection: app.identity().binding.
 binding text NOT NULL,
 at bigint NOT NULL,
 expires_at bigint NOT NULL,
 CHECK((workspace_id IS NULL)<>(organization_id IS NULL)),
 CHECK((rows IS NULL)=(bytes IS NULL))
);
CREATE INDEX export_file_binding ON app.export_file(binding,at DESC);
CREATE INDEX export_file_at ON app.export_file(at);
CREATE TABLE app.export_part(
 file_id uuid NOT NULL REFERENCES app.export_file(id) ON DELETE CASCADE,
 n integer NOT NULL CHECK(n BETWEEN 1 AND 100),
 content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 1048576),
 PRIMARY KEY(file_id,n)
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['export_file','export_part'] LOOP
  EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON app.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
 END LOOP;
END $$;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,v.mode,v.site,v.organization,NULL,'{}'::jsonb,v.note FROM (VALUES
 (1,'app.export_part','cascade',NULL,NULL,'app.export_file'),
 (2,'app.export_file','erase','workspace_id=$1','organization_id=$1','')) v(n,relation,mode,site,organization,note);

CREATE FUNCTION app.export_view(f app.export_file) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',f.id,'kind',f.kind,'format',f.format,'name',f.name,'rows',f.rows,'bytes',f.bytes,
  'at',f.at,'expiresAt',f.expires_at)
$$;
-- Reading is enough. Whether these rows may leave the app is decided where they are read.
CREATE FUNCTION app.export_open(w uuid,team uuid,kind_name text,format_name text,file_name text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p record; made uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF (CASE WHEN w IS NULL THEN app.org_info(team) IS NOT NULL ELSE team IS NULL AND app.permits(w,false) END) IS NOT TRUE THEN
  RAISE insufficient_privilege; END IF;
 SELECT * INTO p FROM app.identity();
 -- The newest 20 files stay open, an older one gives way.
 DELETE FROM app.export_part c WHERE c.file_id IN(
  SELECT f.id FROM app.export_file f WHERE f.binding=p.binding ORDER BY f.at DESC,f.id OFFSET 19);
 INSERT INTO app.export_file(workspace_id,organization_id,kind,format,name,actor,binding,at,expires_at)
  VALUES(w,team,kind_name,format_name,file_name,p.actor,p.binding,at_ms,at_ms+86400000) RETURNING id INTO made;
 RETURN made;
END $$;
CREATE FUNCTION app.export_add(file uuid,part integer,body bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO app.export_part(file_id,n,content) SELECT f.id,part,body FROM app.export_file f
  JOIN app.identity() p ON p.binding=f.binding WHERE f.id=file AND f.rows IS NULL;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
END $$;
CREATE FUNCTION app.export_close(file uuid,row_count integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE f app.export_file;
BEGIN
 UPDATE app.export_file x SET rows=row_count,
   bytes=(SELECT coalesce(sum(octet_length(c.content)),0) FROM app.export_part c WHERE c.file_id=x.id)
  FROM app.identity() p WHERE x.id=file AND x.binding=p.binding AND x.rows IS NULL RETURNING x.* INTO f;
 IF f.id IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN app.export_view(f);
END $$;
-- The connection that asked, or the person behind it in their own session. NULL for everybody else,
-- after a day and when the website is no longer open to them.
CREATE FUNCTION app.export_find(w uuid,team uuid,file uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.export_view(f) FROM app.export_file f JOIN app.identity() p
   ON p.binding=f.binding OR (p.binding='user:'||f.actor)
 WHERE f.id=file AND f.rows IS NOT NULL AND f.expires_at>extract(epoch FROM statement_timestamp())*1000
  AND f.workspace_id IS NOT DISTINCT FROM w AND f.organization_id IS NOT DISTINCT FROM team
  AND CASE WHEN w IS NULL THEN app.org_info(team) IS NOT NULL ELSE app.permits(w,false) END
  AND (f.bytes=0 OR EXISTS(SELECT FROM app.export_part c WHERE c.file_id=f.id))
$$;
CREATE FUNCTION app.export_content(w uuid,team uuid,file uuid,part integer) RETURNS bytea
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.content FROM app.export_part c WHERE c.file_id=file AND c.n=part AND app.export_find(w,team,file) IS NOT NULL
$$;
-- The worker. Contents go after a day or an hour after a writer broke off, records after a year.
CREATE FUNCTION app.expire_exports() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 DELETE FROM app.export_part c USING app.export_file f WHERE f.id=c.file_id
  AND (f.expires_at<=at_ms OR (f.rows IS NULL AND f.at<=at_ms-3600000));
 DELETE FROM app.export_file f WHERE f.at<=at_ms-31536000000;
END $$;
GRANT EXECUTE ON FUNCTION app.export_open(uuid,uuid,text,text,text),app.export_add(uuid,integer,bytea),app.export_close(uuid,integer),
 app.export_find(uuid,uuid,uuid),app.export_content(uuid,uuid,uuid,integer) TO cf_app;
GRANT EXECUTE ON FUNCTION app.expire_exports() TO cf_worker;
