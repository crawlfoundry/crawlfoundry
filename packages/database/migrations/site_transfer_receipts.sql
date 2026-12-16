-- Historical outcomes travel by explicit receipt. An operation and its
-- internal diagnostics are never columns in the receiving application's view.
ALTER TABLE data.transferred_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.transferred_audit TO cf_migrate USING (true) WITH CHECK(true);
REVOKE SELECT ON data.audit FROM cf_app;
GRANT SELECT (id,workspace_id,checked_at,domain,revision,page_limit,pages_checked,
 finding_count,warning_count,coverage,source,rule_version,normalization,next_action) ON data.audit TO cf_app;

-- Only signed-in website members can see these result IDs. The grant binds
-- to the receiving organization, customer and exact generation at acceptance.
CREATE FUNCTION data.received_audits(w uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(
   SELECT t.audit_id FROM data.transferred_audit t
   JOIN app.workspace s ON s.id=t.workspace_id AND s.organization_id=t.organization_id
     AND s.customer_id=t.customer_id AND s.access_revision=t.access_revision
   JOIN data.audit r ON r.workspace_id=t.workspace_id AND r.id=t.audit_id AND r.source='export' AND r.domain=s.domain
   WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.permits(w,false) AND t.workspace_id=w AND t.organization_id=app.config('org')::uuid
   ORDER BY r.checked_at DESC,r.id)
$$;
REVOKE ALL ON FUNCTION data.received_audits(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.received_audits(uuid) TO cf_app;

-- Preserve the existing job policy, including its original customer. An
-- additional policy on the result alone never grants access to jobs.operation.
CREATE POLICY received_result ON data.audit FOR SELECT TO cf_app USING (
 workspace_id=(SELECT app.config('site')::uuid) AND source='export'
 AND id=ANY((SELECT data.received_audits(app.config('site')::uuid))::uuid[])
);

-- Definer projections read the same approved set as the result policy. This
-- check also applies to direct URL, finding, comparison and task lookups.
CREATE FUNCTION data.accessible_audit(w uuid,a uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.permits(w,false) AND (
   EXISTS(SELECT FROM jobs.operation j WHERE j.workspace_id=w AND j.result_id=a AND j.status='completed'
     AND j.organization_id=app.config('org')::uuid
     AND (j.customer_id=(SELECT customer FROM app.sites(w)) OR app.admin_session()))
   OR a=ANY(data.received_audits(w)))
$$;
REVOKE ALL ON FUNCTION data.accessible_audit(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION data.insight_visible(w uuid,a uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND app.config('action')='read' AND data.accessible_audit(w,a)
   AND EXISTS(SELECT FROM data.audit r WHERE r.workspace_id=w AND r.id=a
       AND data.expiry(r.checked_at)>extract(epoch FROM statement_timestamp())*1000)
$$;

CREATE OR REPLACE FUNCTION data.url_window(w uuid,a uuid,kind text,ordering text,reverse_order boolean,page_number int)
RETURNS TABLE(url_id uuid,path text,status int,incoming int,outgoing int,findings int,total int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,false) IS NOT TRUE OR page_number IS NULL
    OR page_number NOT BETWEEN 1 AND 10000 OR kind IS NULL OR kind NOT IN ('all','issues','errors','clean')
    OR ordering IS NULL OR ordering NOT IN ('path','status','incoming','outgoing','findings') OR reverse_order IS NULL
 THEN RAISE insufficient_privilege; END IF;
 IF data.accessible_audit(w,a) IS NOT TRUE OR NOT EXISTS(
   SELECT FROM data.audit r WHERE r.workspace_id=w AND r.id=a
    AND data.expiry(r.checked_at)>extract(epoch FROM statement_timestamp())*1000)
 THEN RETURN; END IF;
 RETURN QUERY WITH selected AS (
   SELECT p.url_id,u.path,p.status,p.incoming,p.outgoing,cardinality(p.issues) AS findings,
     CASE ordering WHEN 'status' THEN p.status WHEN 'incoming' THEN p.incoming
       WHEN 'outgoing' THEN p.outgoing WHEN 'findings' THEN cardinality(p.issues) END AS metric
    FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
    WHERE p.workspace_id=w AND p.audit_id=a AND CASE kind
     WHEN 'errors' THEN p.status>=400 WHEN 'issues' THEN cardinality(p.issues)>0
     WHEN 'clean' THEN cardinality(p.issues)=0 ELSE true END
 )
 SELECT s.url_id,s.path,s.status,s.incoming,s.outgoing,s.findings,count(*) OVER()::int
 FROM selected s ORDER BY
   CASE WHEN NOT reverse_order THEN s.metric END ASC,
   CASE WHEN reverse_order THEN s.metric END DESC,
   CASE WHEN reverse_order AND ordering='path' THEN s.path END COLLATE "C" DESC,
   s.path COLLATE "C",s.url_id
 LIMIT 20 OFFSET (page_number-1)*20;
END $$;

CREATE OR REPLACE FUNCTION data.url_findings(w uuid,a uuid,u uuid) RETURNS TABLE(item jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.observation(w,a,p.url_id,k.rule)
 FROM data.audit_page p CROSS JOIN LATERAL unnest(p.issues) AS k(rule)
 WHERE data.accessible_audit(w,a) AND p.workspace_id=w AND p.audit_id=a AND p.url_id=u
 AND EXISTS(SELECT FROM data.audit r WHERE r.workspace_id=w AND r.id=a
    AND data.expiry(r.checked_at)>extract(epoch FROM transaction_timestamp())*1000)
 ORDER BY k.rule
$$;

CREATE OR REPLACE FUNCTION data.findings(w uuid,a uuid) RETURNS TABLE(item jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.observation(w,a,p.url_id,k.rule)
 FROM data.audit_page p CROSS JOIN LATERAL unnest(p.issues) AS k(rule)
 WHERE data.accessible_audit(w,a) AND p.workspace_id=w AND p.audit_id=a
 AND EXISTS(SELECT FROM data.audit r WHERE r.workspace_id=w AND r.id=a
    AND data.expiry(r.checked_at)>extract(epoch FROM transaction_timestamp())*1000)
 ORDER BY p.ordinal,k.rule
$$;

CREATE OR REPLACE FUNCTION data.read_slice(w uuid,current_id uuid,previous_id uuid,wanted text,skip_rows int,take_rows int)
RETURNS TABLE(total int,affected int,verdict text,earlier jsonb,later jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE first_run data.audit; last_run data.audit; item record; different_selection boolean:=false;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,false) IS NOT TRUE OR skip_rows IS NULL OR take_rows IS NULL
    OR skip_rows NOT BETWEEN 0 AND 2200 OR take_rows NOT BETWEEN 1 AND 20 THEN RAISE insufficient_privilege; END IF;
 SELECT a.* INTO last_run FROM data.audit a
    WHERE a.workspace_id=w AND a.id=current_id AND data.accessible_audit(w,current_id);
 IF NOT FOUND OR data.expiry(last_run.checked_at)<=extract(epoch FROM transaction_timestamp())*1000
   OR NOT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=w AND audit_id=current_id) THEN RETURN; END IF;
 IF previous_id IS NOT NULL THEN
   SELECT a.* INTO first_run FROM data.audit a
    WHERE a.workspace_id=w AND a.id=previous_id AND data.accessible_audit(w,previous_id);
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

CREATE OR REPLACE FUNCTION data.create_package(w uuid,a uuid,u uuid,k text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE initial jsonb; ref text; task uuid; taken bigint; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.lock_site(w);
 IF data.accessible_audit(w,a) IS NOT TRUE THEN RETURN 'not_found'; END IF;
 ref:=encode(sha256(convert_to(jsonb_build_array(a,u,k)::text,'UTF8')),'hex');
 SELECT id INTO task FROM data.work_package WHERE workspace_id=w AND fingerprint=ref;
 IF FOUND THEN RETURN task::text; END IF;
 SELECT r.checked_at INTO taken FROM data.audit r JOIN jobs.operation j ON j.id=r.operation_id AND j.status='completed'
  WHERE r.workspace_id=w AND r.id=a;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF data.expiry(taken)<=now_ms OR NOT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=w AND audit_id=a)
 THEN RETURN 'detail_expired'; END IF;
 IF NOT EXISTS(SELECT FROM data.audit_page WHERE workspace_id=w AND audit_id=a AND url_id=u AND k=ANY(issues))
 THEN RETURN 'not_found'; END IF;
 initial:=data.observation(w,a,u,k);
 IF NOT data.baseline_supported(initial) THEN RETURN 'conflict'; END IF;
 IF (SELECT count(*) FROM data.work_package WHERE workspace_id=w)>=100 THEN RETURN 'limit_reached'; END IF;
 INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at)
  VALUES(w,app.config('actor'),ref,now_ms) RETURNING id INTO task;
 INSERT INTO data.evidence(workspace_id,package_id,audit_id,checked_at,expires_at,baseline,outcome,snapshot,selection_digest)
  VALUES(w,task,a,taken,data.expiry(taken),true,'baseline',initial,
     CASE WHEN initial->>'source'='export' AND initial->>'coverage'='partial'
       THEN data.export_selection(w,a) END);
 PERFORM app.changed(w);
 RETURN task::text;
END $$;

-- A finding copied to a new work package retains the original result's
-- restrictions. Neither a read key nor a future customer may recover it via
-- the package, its evidence, assignment, decision or recheck. Search Console
-- work, locally produced audit packages and their existing gates are unchanged.
CREATE FUNCTION data.withheld_work(w uuid, task uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(
   SELECT FROM data.evidence e JOIN data.transferred_audit t
    ON t.workspace_id=e.workspace_id AND t.audit_id=e.audit_id
   WHERE e.workspace_id=w AND e.package_id=task AND e.baseline
     AND NOT (t.audit_id=ANY(data.received_audits(w))))
$$;
REVOKE ALL ON FUNCTION data.withheld_work(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION data.audit_package(w uuid, task uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.permits(w,false) AND NOT data.withheld_work(w,task)
   AND EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=task AND e.baseline)
$$;

-- Keep the existing selection, expiry, member and approval logic in one
-- place. Only the public projections below can call the private implementations.
ALTER FUNCTION data.read_proofs(uuid,uuid) RENAME TO project_proofs;
ALTER FUNCTION data.work_context(uuid,uuid) RENAME TO project_work_context;
ALTER FUNCTION data.check_recheck(uuid,uuid) RENAME TO check_visible_work;
ALTER FUNCTION data.change_work(uuid,uuid,text,uuid,integer) RENAME TO change_visible_work;
REVOKE ALL ON FUNCTION data.project_proofs(uuid,uuid),data.project_work_context(uuid,uuid),
 data.check_visible_work(uuid,uuid),data.change_visible_work(uuid,uuid,text,uuid,integer) FROM PUBLIC,cf_app;

CREATE FUNCTION data.read_proofs(w uuid,task uuid)
RETURNS TABLE(package_id uuid,baseline boolean,proof jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.* FROM data.project_proofs(w,task) p WHERE NOT data.withheld_work(w,p.package_id)
$$;
CREATE FUNCTION data.work_context(w uuid,task uuid)
RETURNS TABLE(package_id uuid,assignment jsonb,search jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.* FROM data.project_work_context(w,task) p WHERE NOT data.withheld_work(w,p.package_id)
$$;
CREATE FUNCTION data.check_recheck(w uuid,task uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.permits(w,true) AND data.withheld_work(w,task)
   THEN 'not_found' ELSE data.check_visible_work(w,task) END
$$;
CREATE FUNCTION data.change_work(w uuid, task uuid, action_name text, member_id uuid, expected integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.permits(w,true) AND data.withheld_work(w,task) THEN RETURN 'not_found'; END IF;
 RETURN data.change_visible_work(w,task,action_name,member_id,expected);
END $$;
REVOKE ALL ON FUNCTION data.read_proofs(uuid,uuid),data.work_context(uuid,uuid),
 data.check_recheck(uuid,uuid),data.change_work(uuid,uuid,text,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.read_proofs(uuid,uuid),data.work_context(uuid,uuid),
 data.check_recheck(uuid,uuid),data.change_work(uuid,uuid,text,uuid,integer) TO cf_app;
