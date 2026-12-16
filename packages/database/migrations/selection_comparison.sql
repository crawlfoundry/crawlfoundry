-- Missing, added and common findings all depend on the same inspected set.
-- Apply the predicate once per pair before returning any page of results.
CREATE OR REPLACE FUNCTION data.read_slice(w uuid,current_id uuid,previous_id uuid,wanted text,skip_rows int,take_rows int)
RETURNS TABLE(total int,affected int,verdict text,earlier jsonb,later jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE first_run data.audit; last_run data.audit; item record; different_selection boolean:=false;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,false) IS NOT TRUE OR skip_rows IS NULL OR take_rows IS NULL
    OR skip_rows NOT BETWEEN 0 AND 2200 OR take_rows NOT BETWEEN 1 AND 20 THEN RAISE insufficient_privilege; END IF;
 SELECT a.* INTO last_run FROM data.audit a JOIN jobs.operation j ON j.id=a.operation_id AND j.result_id=a.id
   WHERE j.status='completed' AND j.workspace_id=w AND j.organization_id=app.config('org')::uuid AND (j.customer_id=(SELECT customer FROM app.sites(w)) OR app.admin_session())
     AND a.workspace_id=w AND a.id=current_id;
 IF NOT FOUND OR data.expiry(last_run.checked_at)<=extract(epoch FROM transaction_timestamp())*1000
   OR NOT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=w AND audit_id=current_id) THEN RETURN; END IF;
 IF previous_id IS NOT NULL THEN
   SELECT a.* INTO first_run FROM data.audit a JOIN jobs.operation j ON j.id=a.operation_id AND j.result_id=a.id
    WHERE j.status='completed' AND j.workspace_id=w AND j.organization_id=app.config('org')::uuid AND (j.customer_id=(SELECT customer FROM app.sites(w)) OR app.admin_session())
     AND a.workspace_id=w AND a.id=previous_id;
   IF NOT FOUND OR first_run.checked_at>=last_run.checked_at
     OR data.expiry(first_run.checked_at)<=extract(epoch FROM transaction_timestamp())*1000
     OR NOT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=w AND audit_id=previous_id) THEN RETURN; END IF;
   IF last_run.source='export' AND last_run.coverage='partial' THEN
     different_selection:=(data.export_selection(w,current_id)=data.export_selection(w,previous_id)) IS NOT TRUE;
   END IF;
 END IF;
 FOR item IN
   -- A missing and a duplicate element both violate "exactly one".
   -- Pair by that criterion while keeping the observed rule on each side.
   WITH pairs AS (
    SELECT p.url_id,
      max(k.rule) FILTER(WHERE p.audit_id=previous_id) AS old_rule,
      max(k.rule) FILTER(WHERE p.audit_id=current_id) AS new_rule
    FROM data.audit_page p CROSS JOIN LATERAL unnest(p.issues) k(rule)
    WHERE p.workspace_id=w AND p.audit_id IN(current_id,previous_id)
    GROUP BY p.url_id,CASE WHEN k.rule IN ('title_missing','title_multiple','heading_missing','heading_multiple',
      'description_missing','description_multiple') THEN split_part(k.rule,'_',1) ELSE k.rule END
   )
   SELECT url_id,old_rule,new_rule,count(*) OVER() AS all_rows,
     count(*) OVER(PARTITION BY new_rule) AS rule_rows
   FROM pairs WHERE wanted IS NULL OR wanted IN (old_rule,new_rule)
   ORDER BY url_id,coalesce(old_rule,new_rule) LIMIT take_rows OFFSET skip_rows
 LOOP
   total:=item.all_rows;
   affected:=item.rule_rows;
   IF previous_id IS NULL THEN
     later:=data.observation(w,current_id,item.url_id,item.new_rule);
   ELSIF item.old_rule IS NOT NULL THEN
     earlier:=data.observation(w,previous_id,item.url_id,item.old_rule);
     SELECT x.verdict,x.observed INTO STRICT verdict,later FROM data.assess(w,earlier,last_run) x;
     IF item.new_rule IS NOT NULL AND item.new_rule<>item.old_rule THEN
       later:=data.observation(w,current_id,item.url_id,item.new_rule);
       IF verdict='still_present' THEN verdict:='changed'; END IF;
     END IF;
   ELSE
     later:=data.observation(w,current_id,item.url_id,item.new_rule);
     SELECT x.verdict,x.observed INTO STRICT verdict,earlier FROM data.assess(w,later,first_run) x;
     IF verdict='fixed' THEN verdict:='new'; END IF;
   END IF;
   IF different_selection THEN verdict:='not_comparable'; END IF;
   RETURN NEXT;
 END LOOP;
END $$;

-- Changes to a shared edge are uncertain across different selections. Absent
-- links on a partial run still cannot establish an addition or removal.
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
 RETURN (WITH edges AS MATERIALIZED (
   SELECT e.audit_id,sp.url_id AS source_id,tp.url_id AS target_id,e.placement,
     CASE WHEN compare_labels THEN e.extra ELSE (
       SELECT jsonb_agg(x-'emptyAnchor' ORDER BY pos)
       FROM jsonb_array_elements(e.extra) WITH ORDINALITY AS extras(x,pos)
     ) END AS extra,
     jsonb_build_object('count',e.amount,'anchor',e.anchor,'flags',e.flags,
       'requested',CASE WHEN r.source<>'export' THEN e.requested END,
       'emptyAnchor',CASE WHEN compare_labels THEN coalesce(e.empty_anchor,false) END,
       'status',CASE WHEN r.source<>'export' THEN tp.status END) AS summary
   FROM data.graph e
   JOIN data.audit r ON r.workspace_id=w AND r.id=e.audit_id
   JOIN data.audit_page sp ON sp.workspace_id=w AND sp.audit_id=e.audit_id AND sp.ordinal=e.src
   JOIN data.audit_page tp ON tp.workspace_id=w AND tp.audit_id=e.audit_id AND tp.ordinal=e.dst
   WHERE e.workspace_id=w AND e.audit_id IN (prior,a)
 ), paired AS (
   SELECT source_id,target_id,placement,x.summary AS earlier,y.summary AS later FROM
     (SELECT * FROM edges WHERE audit_id=prior) x FULL JOIN (SELECT * FROM edges WHERE audit_id=a) y
     USING (source_id,target_id,placement)
   WHERE x.summary IS DISTINCT FROM y.summary OR x.extra IS DISTINCT FROM y.extra
 ), differences AS MATERIALIZED (
   SELECT p.*,s.path AS source_path,t.path AS target_path,
     CASE WHEN compatible IS NOT TRUE THEN 'uncertain'
       WHEN p.earlier IS NOT NULL AND p.later IS NOT NULL THEN 'changed'
       WHEN complete IS NOT TRUE OR NOT EXISTS (
         SELECT FROM data.audit_page other WHERE other.workspace_id=w AND other.status=200 AND other.url_id=p.source_id
           AND other.audit_id=CASE WHEN p.earlier IS NULL THEN prior ELSE a END
       ) THEN 'uncertain'
       WHEN p.earlier IS NULL THEN 'added' ELSE 'removed' END AS state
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
     'placement',p.placement,'state',p.state,'before',p.earlier,'after',p.later
   ) ORDER BY p.pos) FROM selected p),'[]'::jsonb)
 ) FROM differences);
END $$;
