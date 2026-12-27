-- Keep the later visibility and reading rules of both functions.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.rank_order_keywords(uuid,uuid)',
    $a$'failed','blocked','unresolved') THEN 'missing'$a$,
    $b$'failed','blocked','unresolved','cancelled') THEN 'missing'$b$),
   ('data.save_link_import(uuid,text,jsonb,integer)',
    $a$DELETE FROM app.trash_entry t WHERE t.owner=w AND t.kind='backlinks.import' AND t.item=import_day;$a$,
    $b$IF app.in_trash(w,'backlinks.import',import_day) THEN RAISE serialization_failure; END IF;$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected function %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

-- Only destinations of visible lists, including pages beyond the table excerpt.
CREATE FUNCTION data.backlink_targets(w uuid,targets text[],upto text) RETURNS TABLE(url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT coalesce(r.item->>'to',r.item->>'url')
 FROM data.domain_lists(w,targets,ARRAY['linkReport','marketLinks','targetLinkReport'],upto) l
 JOIN data.document d ON d.workspace_id=l.workspace_id AND d.id=l.document_id
 CROSS JOIN LATERAL jsonb_array_elements(data.domain_items(d.kind,d.body)) r(item)
 WHERE l.module IN ('links','linkPages','sourceLinks','bestLinks','targetLinks','targetReferrers')
   AND (r.item->>'lost') IS NULL AND (r.item->>'links') IS DISTINCT FROM '0'
   AND coalesce(r.item->>'to',r.item->>'url') IS NOT NULL
$$;
REVOKE ALL ON FUNCTION data.backlink_targets(uuid,text[],text) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.backlink_targets(uuid,text[],text) TO cf_app;
