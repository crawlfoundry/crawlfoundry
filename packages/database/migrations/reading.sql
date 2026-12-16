-- One comparison rule for a frozen finding and an ad hoc pair of runs.
-- Time order is checked by the caller so the reverse observation can also
-- establish whether a previously good, verified page has a new finding.
CREATE FUNCTION data.assess(w uuid,prior jsonb,a data.audit)
RETURNS TABLE(verdict text,observed jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.audit_page; k text:=prior->>'rule';
BEGIN
 SELECT * INTO p FROM data.audit_page WHERE workspace_id=w AND audit_id=a.id AND url_id=(prior->>'urlId')::uuid;
 IF FOUND THEN observed:=data.observation(w,a.id,p.url_id,k,prior); END IF;
 verdict:=CASE
   WHEN a.rule_version IS DISTINCT FROM (prior->>'ruleVersion')::integer OR a.coverage<>prior->>'coverage'
     OR a.normalization IS DISTINCT FROM (prior->>'normalization')::integer OR a.domain<>prior->>'domain'
     OR a.source<>prior->>'source' OR a.page_limit<>(prior->>'pageLimit')::integer THEN 'not_comparable'
   WHEN observed IS NULL OR (p.status<>200 AND k<>'http_error') THEN 'not_checked'
   WHEN k='http_error' AND (
     observed->>'from' IS DISTINCT FROM prior->>'from' OR observed->>'placement' IS DISTINCT FROM prior->>'placement'
     OR observed->>'requested' IS DISTINCT FROM prior->>'requested'
     OR observed->>'fromUrlId' IS DISTINCT FROM prior->>'fromUrlId') THEN 'not_comparable'
   WHEN k=ANY(p.issues) THEN 'still_present'
   WHEN k IN ('title_missing','title_multiple','heading_missing','heading_multiple','description_missing','description_multiple')
     AND (observed->>'count')::int<>1 THEN 'still_present'
   ELSE 'fixed' END;
 RETURN NEXT;
END $$;

CREATE OR REPLACE FUNCTION data.follow_up(w uuid,task uuid,a data.audit) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE original data.evidence; value jsonb; result text;
BEGIN
 SELECT e.* INTO original FROM data.evidence e JOIN data.work_package p ON p.workspace_id=e.workspace_id AND p.id=e.package_id
 WHERE e.workspace_id=w AND e.package_id=task AND e.baseline AND p.decision='applied'
   AND e.snapshot IS NOT NULL AND e.expires_at>extract(epoch FROM statement_timestamp())*1000;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF (SELECT count(*) FROM data.evidence WHERE workspace_id=w AND package_id=task)>=33 THEN RAISE insufficient_privilege; END IF;
 SELECT verdict,observed INTO STRICT result,value FROM data.assess(w,original.snapshot,a);
 IF a.checked_at<=original.checked_at THEN result:='not_comparable'; END IF;
 INSERT INTO data.evidence(workspace_id,package_id,audit_id,checked_at,expires_at,baseline,outcome,snapshot,position)
 VALUES(w,task,a.id,a.checked_at,data.expiry(a.checked_at),false,result,value,a.revision);
END $$;

-- The selected keyset is immutable until detail expiry. Only construct
-- excerpts for this page. Neither an unbound session nor an unknown run
-- may distinguish which evidence exists.
CREATE FUNCTION data.read_slice(w uuid,current_id uuid,previous_id uuid,wanted text,skip_rows int,take_rows int)
RETURNS TABLE(total int,affected int,verdict text,earlier jsonb,later jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE first_run data.audit; last_run data.audit; item record;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,false) IS NOT TRUE OR skip_rows IS NULL OR take_rows IS NULL
    OR skip_rows NOT BETWEEN 0 AND 2200 OR take_rows NOT BETWEEN 1 AND 20 THEN RAISE insufficient_privilege; END IF;
 SELECT a.* INTO last_run FROM data.audit a JOIN jobs.operation j ON j.id=a.operation_id AND j.result_id=a.id
   WHERE j.status='completed' AND j.workspace_id=w AND a.workspace_id=w AND a.id=current_id;
 IF NOT FOUND OR data.expiry(last_run.checked_at)<=extract(epoch FROM transaction_timestamp())*1000
   OR NOT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=w AND audit_id=current_id) THEN RETURN; END IF;
 IF previous_id IS NOT NULL THEN
   SELECT a.* INTO first_run FROM data.audit a JOIN jobs.operation j ON j.id=a.operation_id AND j.result_id=a.id
    WHERE j.status='completed' AND j.workspace_id=w AND a.workspace_id=w AND a.id=previous_id;
   IF NOT FOUND OR first_run.checked_at>=last_run.checked_at
     OR data.expiry(first_run.checked_at)<=extract(epoch FROM transaction_timestamp())*1000
     OR NOT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=w AND audit_id=previous_id) THEN RETURN; END IF;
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
   RETURN NEXT;
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION data.read_slice(uuid,uuid,uuid,text,int,int) TO cf_app;
