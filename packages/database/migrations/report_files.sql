-- 1. A file can also be a page of its own (HTML) or that page printed as PDF.
ALTER TABLE app.export_file DROP CONSTRAINT export_file_format_check,
 ADD CONSTRAINT export_file_format_check CHECK(format IN ('csv','xlsx','json','html','pdf'));
-- A page that waits to be printed. The worker takes it to the renderer, stores the PDF as the
-- content of the file and deletes the page. A page nobody could print stays marked for an hour.
CREATE TABLE app.export_print(
 file_id uuid PRIMARY KEY REFERENCES app.export_file(id) ON DELETE CASCADE,
 page bytea NOT NULL CHECK(octet_length(page) BETWEEN 1 AND 4194304),
 failed boolean NOT NULL DEFAULT false,
 at bigint NOT NULL
);
ALTER TABLE app.export_print ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.export_print FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.export_print TO cf_migrate USING (true) WITH CHECK (true);
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+1,'app.export_print','cascade',NULL,NULL,NULL,'{}'::jsonb,'app.export_file';

CREATE FUNCTION app.export_print(file uuid,body bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO app.export_print(file_id,page,at) SELECT f.id,body,floor(extract(epoch FROM clock_timestamp())*1000)
  FROM app.export_file f JOIN app.identity() p ON p.binding=f.binding
  WHERE f.id=file AND f.rows IS NULL AND f.format='pdf';
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
END $$;
-- Whether the caller's page still waits. False once it is printed or could not be printed.
CREATE FUNCTION app.export_waits(file uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.export_print t JOIN app.export_file f ON f.id=t.file_id
  JOIN app.identity() p ON p.binding=f.binding WHERE t.file_id=file AND NOT t.failed)
$$;
CREATE FUNCTION app.claim_export_print(file uuid) RETURNS bytea
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT t.page FROM app.export_print t WHERE t.file_id=file AND NOT t.failed);
END $$;
-- NULL as content: the page could not be printed.
CREATE FUNCTION app.finish_export_print(file uuid,content bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE part constant integer:=1048576;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF content IS NULL THEN UPDATE app.export_print t SET failed=true WHERE t.file_id=file; RETURN; END IF;
 DELETE FROM app.export_print t WHERE t.file_id=file AND NOT t.failed;
 IF NOT FOUND THEN RETURN; END IF;
 INSERT INTO app.export_part(file_id,n,content)
  SELECT file,n,substring(content FROM (n-1)*part+1 FOR part)
  FROM generate_series(1,(octet_length(content)+part-1)/part) n;
 UPDATE app.export_file f SET rows=1,bytes=octet_length(content) WHERE f.id=file AND f.rows IS NULL;
END $$;
DO $$ DECLARE def text; mark text:=' DELETE FROM app.export_file f WHERE f.at<=at_ms-31536000000;'; BEGIN
 def:=pg_get_functiondef('app.expire_exports()'::regprocedure);
 IF (length(def)-length(replace(def,mark,'')))/length(mark)<>1 THEN RAISE 'expire_exports has changed'; END IF;
 EXECUTE replace(def,mark,E' DELETE FROM app.export_print t WHERE t.at<=at_ms-3600000;\n'||mark);
END $$;

-- 2. A finished report as customers get it: the projection of links and mails, with the rule for
-- data that may leave the app. NULL for an unknown report.
CREATE FUNCTION app.report_file(w uuid,doc uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF w IS NULL OR app.module_site('reports',false) IS DISTINCT FROM w THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('draft',coalesce(d.body->'draft'='true'::jsonb,false),
   'allowed',data.market_export(w,jsonb_build_object('kind','report','id',d.id,'revision',d.version)),
   'report',jsonb_build_object('domain',s.domain)||app.report_projection(d.title,d.body))
  FROM app.workspace s JOIN data.document d ON d.workspace_id=s.id AND d.id=doc AND d.kind='report'
  WHERE s.id=w AND NOT app.in_trash(w,'reports.report',d.id::text));
END $$;
REVOKE ALL ON FUNCTION app.export_print(uuid,bytea),app.export_waits(uuid),app.claim_export_print(uuid),
 app.finish_export_print(uuid,bytea),app.report_file(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.export_print(uuid,bytea),app.export_waits(uuid),app.report_file(uuid,uuid) TO cf_app;
GRANT EXECUTE ON FUNCTION app.claim_export_print(uuid),app.finish_export_print(uuid,bytea) TO cf_worker;
