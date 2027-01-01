-- Keep the existing guards, variable window size and empty-page result.
DO $load$
DECLARE
 source text;
 marker text;
 ordering text:=$sort$CASE WHEN NOT reverse_order THEN c.metric END ASC,
     CASE WHEN reverse_order THEN c.metric END DESC,
     CASE WHEN reverse_order AND ordering='path' AND NOT by_folder THEN c.path END COLLATE "C" DESC,
     c.path COLLATE "C",c.ordinal$sort$;
BEGIN
 -- Sort only the requested window. The rollup already counted the matching pages.
 source:=pg_get_functiondef('data.inventory_window(uuid,uuid,uuid,text,text,boolean,integer,text,text,text,text,boolean,text)'::regprocedure);
 marker:=$old$SELECT c.*,count(*) OVER() AS total,row_number() OVER sorting AS pos
   FROM candidates c WINDOW sorting AS (ORDER BY
     $old$||ordering||$old$)
   ORDER BY pos LIMIT$old$;
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected inventory sort'; END IF;
 source:=replace(source,marker,$new$SELECT c.*,CASE WHEN by_folder THEN (SELECT count(*) FROM groups WHERE folder IS NOT NULL)
     ELSE (SELECT amount FROM groups WHERE folder IS NULL) END AS total
   FROM candidates c ORDER BY $new$||ordering||' LIMIT');
 marker:='END ORDER BY s.pos)';
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected inventory order'; END IF;
 EXECUTE replace(source,marker,'END ORDER BY '||replace(ordering,'c.','s.')||')');

 -- Count all, logged and filtered pages together, including on an empty page.
 source:=pg_get_functiondef('data.crawl_log(uuid,uuid,boolean,bigint,integer,integer,integer,integer)'::regprocedure);
 marker:='n integer;';
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected log variables'; END IF;
 source:=replace(source,marker,'n integer; logged_pages integer; matching_pages integer;');
 marker:='SELECT count(*) INTO n FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a;';
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected log count'; END IF;
 source:=replace(source,marker,$new$SELECT count(*),count(p.fetched_at),count(*) FILTER (WHERE p.status BETWEEN lowest AND highest)
 INTO n,logged_pages,matching_pages FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a;$new$);
 marker:='(SELECT count(*) FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a AND p.status BETWEEN lowest AND highest)';
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected status count'; END IF;
 source:=replace(source,marker,'matching_pages');
 marker:='(SELECT count(*) FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a AND p.fetched_at IS NOT NULL)';
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected fetch count'; END IF;
 EXECUTE replace(source,marker,'logged_pages');

 -- The audit grant is constant within one invocation for one website.
 source:=pg_get_functiondef('jobs.run_entries(uuid,uuid[],text[],bigint,bigint,boolean,boolean)'::regprocedure);
 marker:='jobs.run_shown(w,''audit'')';
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected audit grant'; END IF;
 EXECUTE replace(source,marker,'(SELECT '||marker||')');

 -- Let the planner join the visible operations instead of a subquery per audit.
 source:=pg_get_functiondef('app.dashboard_inputs(uuid,uuid,text,text,text[],bigint,bigint,boolean,boolean)'::regprocedure);
 marker:=$old$CASE WHEN e.kind='audit' THEN
     (SELECT jsonb_build_array(j.input->'mode',j.input->'scope',j.input->'urls',j.input->'packageId',j.input->'render')
      FROM jobs.operation j WHERE j.workspace_id=w AND j.id=e.operation_id AND j.organization_id=team) END$old$;
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected crawl key'; END IF;
 source:=replace(source,marker,$new$CASE WHEN j.id IS NOT NULL THEN
     jsonb_build_array(j.input->'mode',j.input->'scope',j.input->'urls',j.input->'packageId',j.input->'render') END$new$);
 marker:=$old$) e;
 IF w IS NULL THEN RETURN result;$old$;
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected dashboard entries'; END IF;
 EXECUTE replace(source,marker,$new$) e LEFT JOIN jobs.operation j ON e.kind='audit' AND j.workspace_id=w
   AND j.id=e.operation_id AND j.organization_id=team;
 IF w IS NULL THEN RETURN result;$new$);
END $load$;
