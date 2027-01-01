-- Older app receipts cannot confirm the last word. Never return the receipt to a reader.
CREATE FUNCTION data.visibility_answer_cut(w uuid,doc uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM data.visibility_answer a JOIN data.visibility_run r
   ON r.workspace_id=a.workspace_id AND r.id=a.answer
   WHERE a.workspace_id=w AND a.answer=doc AND a.origin='app'
   AND w=app.module_site('visibility',false) AND r.finished_at IS NOT NULL AND r.failure IS NULL
   AND r.receipt @> '{"shortened":["response"]}' AND NOT (r.receipt ? 'wholeWords'))
$$;
REVOKE ALL ON FUNCTION data.visibility_answer_cut(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.visibility_answer_cut(uuid,uuid) TO cf_app;

DO $$
DECLARE source text:=pg_get_functiondef('data.uncounted_answers(integer,integer)'::regprocedure);
 marker text:=$a$'origin',p.origin,$a$;
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected uncounted_answers'; END IF;
 EXECUTE replace(source,marker,marker||$b$'cut',p.origin='app' AND EXISTS(SELECT FROM data.visibility_run r
           WHERE r.workspace_id=p.workspace_id AND r.id=p.answer AND r.finished_at IS NOT NULL AND r.failure IS NULL
             AND r.receipt @> '{"shortened":["response"]}' AND NOT (r.receipt ? 'wholeWords')),$b$);
END $$;
