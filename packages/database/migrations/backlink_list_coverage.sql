-- Check visible pages before filtering any links. Keep the stored row count for paging.
DO $coverage$
DECLARE edit record; source text; marker text; check_list text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.domain_lists(uuid,text[],text[],text)','sized','z'),
   ('data.domain_observations(uuid,text,integer)','lists','l')
 ) v(signature,next_cte,ref) LOOP
   source:=pg_get_functiondef(edit.signature::regprocedure);
   marker:=edit.next_cte||' AS (';
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected lists in %',edit.signature; END IF;
   source:=replace(source,marker,$sql$short_lists AS MATERIALIZED (
     SELECT p.workspace_id,p.profile_id,p.module,p.lid
     FROM (
       SELECT workspace_id,profile_id,module,lid,max(total) AS expected
       FROM seen WHERE delivery IS NOT NULL AND erased_at IS NULL AND compacted_at IS NULL
         AND (kind='marketLinks' OR (kind='linkReport' AND module='referrers'))
       GROUP BY 1,2,3,4 HAVING count(*)>1 AND max(total)>0
     ) p JOIN seen s USING (workspace_id,profile_id,module,lid)
     JOIN data.document d ON d.workspace_id=s.workspace_id AND d.id=s.document_id AND d.kind=s.kind
     LEFT JOIN LATERAL jsonb_array_elements(data.domain_items(d.kind,d.body)) item ON true
     WHERE s.erased_at IS NULL AND s.compacted_at IS NULL
     GROUP BY 1,2,3,4,p.expected
     HAVING count(DISTINCT CASE WHEN s.kind='marketLinks' THEN jsonb_build_array(item->'from',item->'to')
       ELSE item->'domain' END) FILTER (WHERE item IS NOT NULL)<p.expected
   ), $sql$||marker);
   marker:=format('%1$s.sheets=%1$s.last_sheet',edit.ref);
   check_list:=format($sql$ AND NOT EXISTS(SELECT FROM short_lists b
     WHERE b.workspace_id=%1$s.workspace_id AND b.profile_id=%1$s.profile_id AND b.module=%1$s.module AND b.lid=%1$s.lid)$sql$,edit.ref);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected coverage in %',edit.signature; END IF;
   EXECUTE replace(source,marker,marker||check_list);
 END LOOP;
END $coverage$;
