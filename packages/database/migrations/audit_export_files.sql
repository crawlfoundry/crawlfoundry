-- Keep the file grant, lifetime and size limits of every other download.
ALTER TABLE app.export_file DROP CONSTRAINT export_file_format_check,
 ADD CONSTRAINT export_file_format_check CHECK(format IN ('csv','xlsx','json','html','pdf')
   OR (format='markdown' AND workspace_id IS NOT NULL AND kind='audit.findings'));

-- Keep both page identities in the stream. Break path ties before paging the two lists.
DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.links_from(uuid,uuid,integer,text,text)',
    $a$'source',s.path,'target',t.path$a$,
    $b$'source',jsonb_build_object('urlId',p.url_id,'path',s.path),
     'target',jsonb_build_object('urlId',q.url_id,'path',t.path)$b$),
   ('data.insight_links(uuid,uuid,uuid,text,text,text,integer,text)',
    $a$ORDER BY u.path COLLATE "C"$a$,$b$ORDER BY u.path COLLATE "C",p.ordinal$b$),
   ('data.insight_links(uuid,uuid,uuid,text,text,text,integer,text)',
    $a$g.flags,g.empty_anchor)$a$,$b$g.flags,g.empty_anchor,g.dst)$b$),
   ('data.audit_link_rows(uuid,uuid,uuid,text,text,text,integer,text,boolean)',
    $a$g.requested COLLATE "C",g.flags,g.empty_anchor$a$,$b$g.requested COLLATE "C",g.flags,g.empty_anchor,g.src,g.dst$b$),
   ('data.audit_link_rows(uuid,uuid,uuid,text,text,text,integer,text,boolean)',
    $a$p.requested COLLATE "C",p.flags,p.empty_anchor$a$,$b$p.requested COLLATE "C",p.flags,p.empty_anchor,p.src,p.dst$b$)
 ) changes(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;
