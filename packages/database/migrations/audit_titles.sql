-- Retrieve only the already redacted titles on the selected findings page.
-- Use stable IDs from that audit, never arbitrary paths or another workspace.
CREATE FUNCTION data.insight_titles(w uuid,a uuid,ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF ids IS NULL OR cardinality(ids) NOT BETWEEN 1 AND 20
    OR (SELECT count(DISTINCT id) FROM unnest(ids) AS id)<>cardinality(ids)
 THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_agg(jsonb_build_object('urlId',p.url_id,'title',p.facts->>'title') ORDER BY selected.pos)
    FROM unnest(ids) WITH ORDINALITY AS selected(id,pos)
    JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.url_id=selected.id
    HAVING count(*)=cardinality(ids));
END $$;
REVOKE ALL ON FUNCTION data.insight_titles(uuid,uuid,uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.insight_titles(uuid,uuid,uuid[]) TO cf_app;
