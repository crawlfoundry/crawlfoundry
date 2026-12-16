-- Pair both runs on narrow scalar columns. Each side stays a separate inlined
-- scan, so only candidate rows carry their fields onward. JSONB summaries are
-- built just for the visible page. Scalar equality matches JSONB equality here
-- (integers, deterministic text, booleans, NULL as JSON null).
CREATE OR REPLACE FUNCTION data.insight_link_changes(w uuid,a uuid,prior uuid,change_filter text,page_number int,needle text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
DECLARE compatible boolean; complete boolean; compare_labels boolean;
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE OR data.insight_visible(w,prior) IS NOT TRUE THEN RETURN NULL; END IF;
 IF page_number IS NULL OR page_number NOT BETWEEN 1 AND 10000 OR length(needle)>64
   OR change_filter NOT IN ('added','removed','changed','uncertain')
 THEN RAISE insufficient_privilege; END IF;
 SELECT x.domain=y.domain AND x.source=y.source AND x.page_limit=y.page_limit
      AND x.rule_version=y.rule_version AND x.normalization=y.normalization
      AND (x.source<>'export' OR (x.coverage=y.coverage AND
        (x.coverage='complete' OR data.export_selection(w,a)=data.export_selection(w,prior)))),
      x.coverage='complete' AND y.coverage='complete',
      x.rule_version>=3 AND y.rule_version>=3
 INTO compatible,complete,compare_labels
 FROM data.audit x JOIN data.audit y ON y.workspace_id=w AND y.id=a
 WHERE x.workspace_id=w AND x.id=prior AND x.checked_at<y.checked_at;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN (WITH edges AS NOT MATERIALIZED (
   SELECT e.audit_id,sp.url_id AS source_id,tp.url_id AS target_id,e.placement,e.amount,e.anchor,e.flags,
     CASE WHEN r.source<>'export' THEN e.requested END AS requested,
     CASE WHEN compare_labels THEN coalesce(e.empty_anchor,false) END AS empty_anchor,
     CASE WHEN r.source<>'export' THEN tp.status END AS status,
     CASE WHEN compare_labels THEN e.extra ELSE (
       SELECT jsonb_agg(x-'emptyAnchor' ORDER BY pos)
       FROM jsonb_array_elements(e.extra) WITH ORDINALITY AS extras(x,pos)
     ) END AS extra
   FROM data.graph e
   JOIN data.audit r ON r.workspace_id=w AND r.id=e.audit_id
   JOIN data.audit_page sp ON sp.workspace_id=w AND sp.audit_id=e.audit_id AND sp.ordinal=e.src
   JOIN data.audit_page tp ON tp.workspace_id=w AND tp.audit_id=e.audit_id AND tp.ordinal=e.dst
   WHERE e.workspace_id=w
 ), paired AS (
   SELECT source_id,target_id,placement,x.audit_id IS NOT NULL AS had,y.audit_id IS NOT NULL AS has,
     x.amount AS old_amount,x.anchor AS old_anchor,x.flags AS old_flags,x.requested AS old_requested,
     x.empty_anchor AS old_empty,x.status AS old_status,
     y.amount AS new_amount,y.anchor AS new_anchor,y.flags AS new_flags,y.requested AS new_requested,
     y.empty_anchor AS new_empty,y.status AS new_status
   FROM (SELECT * FROM edges WHERE audit_id=prior) x FULL JOIN (SELECT * FROM edges WHERE audit_id=a) y
     USING (source_id,target_id,placement)
   WHERE (x.audit_id IS NULL)<>(y.audit_id IS NULL)
     OR (x.amount,x.anchor,x.flags,x.requested,x.empty_anchor,x.status)
       IS DISTINCT FROM (y.amount,y.anchor,y.flags,y.requested,y.empty_anchor,y.status)
     OR x.extra IS DISTINCT FROM y.extra
 ), differences AS MATERIALIZED (
   SELECT p.*,s.path AS source_path,t.path AS target_path,
     CASE WHEN compatible IS NOT TRUE THEN 'uncertain'
       WHEN p.had AND p.has THEN 'changed'
       WHEN complete IS NOT TRUE OR NOT EXISTS (
         SELECT FROM data.audit_page other WHERE other.workspace_id=w AND other.status=200 AND other.url_id=p.source_id
           AND other.audit_id=CASE WHEN p.had THEN a ELSE prior END
       ) THEN 'uncertain'
       WHEN p.has THEN 'added' ELSE 'removed' END AS state
   FROM paired p JOIN data.url_ref s ON s.workspace_id=w AND s.id=p.source_id
   JOIN data.url_ref t ON t.workspace_id=w AND t.id=p.target_id
   WHERE needle IS NULL OR strpos(lower(s.path),lower(needle))>0 OR strpos(lower(t.path),lower(needle))>0
 ), selected AS (
   SELECT d.*,row_number() OVER (ORDER BY source_path COLLATE "C",target_path COLLATE "C",placement) AS pos
   FROM differences d WHERE change_filter IS NULL OR d.state=change_filter
   ORDER BY pos LIMIT 20 OFFSET (page_number-1)*20
 )
 SELECT jsonb_build_object('total',count(*) FILTER(WHERE change_filter IS NULL OR state=change_filter),
   'counts',jsonb_build_object('added',count(*) FILTER(WHERE state='added'),'removed',count(*) FILTER(WHERE state='removed'),
     'changed',count(*) FILTER(WHERE state='changed'),'uncertain',count(*) FILTER(WHERE state='uncertain')),
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object(
     'source',jsonb_build_object('urlId',p.source_id,'path',p.source_path),
     'target',jsonb_build_object('urlId',p.target_id,'path',p.target_path),
     'placement',p.placement,'state',p.state,
     'before',CASE WHEN p.had THEN jsonb_build_object('count',p.old_amount,'anchor',p.old_anchor,'flags',p.old_flags,
       'requested',p.old_requested,'emptyAnchor',p.old_empty,'status',p.old_status) END,
     'after',CASE WHEN p.has THEN jsonb_build_object('count',p.new_amount,'anchor',p.new_anchor,'flags',p.new_flags,
       'requested',p.new_requested,'emptyAnchor',p.new_empty,'status',p.new_status) END
   ) ORDER BY p.pos) FROM selected p),'[]'::jsonb)
 ) FROM differences);
END $$;
