-- Run numbers use the same row policies as the other audit figures.
GRANT SELECT (number) ON data.audit TO cf_app;

-- Keep market visibility, lab admission and charge settlement in their owning functions.
DO $$
DECLARE
 lists text:='data.domain_entity_page(uuid,text,text,text,text,text,text,text,text[],boolean,integer,integer)';
 lab text:='data.start_audit_lab(uuid,uuid,jsonb)';
 stats text:='data.run_stats_base(uuid,uuid)';
 edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   (lists,$a$WHEN 'first' THEN e.first_seen$a$,
     $b$WHEN 'first' THEN CASE WHEN entity IN ('anchor','referrer','linkPage','linkGap','link')
       THEN e.value->>'first' ELSE e.first_seen END$b$),
   (lists,$a$strpos(lower(e.key),lower(search))>0$a$,
     $b$strpos(lower(e.key),lower(search))>0 OR
       (entity IN ('keyword','paidKeyword','gapKeyword') AND strpos(lower(e.value->>'url'),lower(search))>0)$b$),
   -- Select both measurements from exactly the same page.
   (lab,'SELECT o.lab FROM','SELECT o FROM'),
   (lab,'SET lab=w.lab FROM wanted w','SET lab=(w.lab).lab,lab_desktop=(w.lab).lab_desktop FROM wanted w'),
   (lab,'WHERE w.lab IS NOT NULL','WHERE (w.lab).lab IS NOT NULL'),
   (lab,'reused_count:=jsonb_array_length(reused);',$b$reused_count:=jsonb_array_length(reused);
 IF reused_count>0 THEN
   UPDATE data.audit_performance SET lab_desktop=(
     SELECT CASE WHEN count(*) FILTER(WHERE f.lab_desktop->>'state'='measured')=reused_count THEN 'measured'
       WHEN count(f.lab_desktop)>0 THEN 'partial' ELSE 'none' END
     FROM data.audit_page_performance f WHERE f.workspace_id=r.workspace_id AND f.audit_id=r.audit_id)
   WHERE workspace_id=r.workspace_id AND audit_id=r.audit_id;
 END IF;$b$),
   ('data.store_audit_lab_desktop_state(uuid,uuid,text)','SET lab_desktop=state',
     $b$SET lab_desktop=CASE
     WHEN r.lab_desktop='partial' OR (r.lab_desktop='measured' AND state<>'measured')
       OR (r.lab_desktop='none' AND state='measured') THEN 'partial' ELSE state END$b$),
   (stats,'::int<51200','::int<50000'),
   (stats,'BETWEEN 51200 AND 102399','BETWEEN 50000 AND 99999'),
   (stats,'BETWEEN 102400 AND 255999','BETWEEN 100000 AND 249999'),
   (stats,'BETWEEN 256000 AND 499999','BETWEEN 250000 AND 499999')
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
