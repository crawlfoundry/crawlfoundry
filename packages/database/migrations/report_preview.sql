-- Managers can proof the public fields of the current release. Neither the
-- customer reference nor a private source is returned to the preview.
CREATE FUNCTION app.report_preview(w uuid,doc uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.report_state(w,doc)->>'releasedAt' IS NULL THEN RETURN NULL; END IF;
 RETURN (SELECT jsonb_build_object('domain',s.domain)||app.report_projection(d.title,d.body)
   FROM app.workspace s JOIN data.document d ON d.workspace_id=s.id AND d.id=doc
   WHERE s.id=w AND d.kind='report');
END $$;
REVOKE ALL ON FUNCTION app.report_preview(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_preview(uuid,uuid) TO cf_app;
