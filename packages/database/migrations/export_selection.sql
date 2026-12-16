-- Compare the normalized pages actually examined, independent of file order,
-- filters and transient URL ids. Caller rights restrict both tables. In particular
-- an expired, unpublished or foreign selection cannot produce a fingerprint.
CREATE FUNCTION data.export_selection(w uuid,a uuid) RETURNS text
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(w,jsonb_agg(u.path ORDER BY u.path COLLATE "C"))::text,'UTF8')),'hex')
 FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
 JOIN data.audit r ON r.workspace_id=w AND r.id=a AND r.source='export' AND r.coverage='partial'
 WHERE p.workspace_id=w AND p.audit_id=a HAVING count(*)>0 AND count(*)=max(r.pages_checked)
$$;
REVOKE ALL ON FUNCTION data.export_selection(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.export_selection(uuid,uuid) TO cf_app;

-- Do not infer the original selection from a later run. A legacy package
-- whose full set of pages is already gone cannot prove a comparable change.
UPDATE data.evidence e SET selection_digest=data.export_selection(e.workspace_id,e.audit_id)
WHERE e.selection_digest IS NULL AND e.snapshot->>'source'='export'
  AND e.snapshot->>'coverage'='partial' AND e.expires_at>extract(epoch FROM statement_timestamp())*1000
  AND EXISTS(SELECT FROM data.audit r WHERE r.workspace_id=e.workspace_id AND r.id=e.audit_id
    AND data.expiry(r.checked_at)>extract(epoch FROM statement_timestamp())*1000
    AND r.pages_checked=(SELECT count(*) FROM data.audit_page p WHERE p.workspace_id=e.workspace_id AND p.audit_id=e.audit_id));

CREATE OR REPLACE FUNCTION data.create_package(w uuid,a uuid,u uuid,k text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE initial jsonb; ref text; task uuid; taken bigint; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.lock_site(w);
 IF NOT EXISTS(SELECT FROM data.audit r JOIN jobs.operation j ON j.workspace_id=w AND j.id=r.operation_id
   WHERE r.workspace_id=w AND r.id=a AND j.status='completed' AND j.result_id=a AND
     j.organization_id=app.config('org')::uuid AND (j.customer_id=(SELECT customer FROM app.sites(w)) OR app.admin_session())) THEN RETURN 'not_found'; END IF;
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

CREATE OR REPLACE FUNCTION data.follow_up(w uuid,task uuid,a data.audit) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE original data.evidence; value jsonb; result text; inspected text;
BEGIN
 SELECT e.* INTO original FROM data.evidence e JOIN data.work_package p ON p.workspace_id=e.workspace_id AND p.id=e.package_id
 WHERE e.workspace_id=w AND e.package_id=task AND e.baseline AND p.decision='applied'
   AND e.snapshot IS NOT NULL AND e.expires_at>extract(epoch FROM statement_timestamp())*1000;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF (SELECT count(*) FROM data.evidence WHERE workspace_id=w AND package_id=task)>=33 THEN RAISE insufficient_privilege; END IF;
 SELECT verdict,observed INTO STRICT result,value FROM data.assess(w,original.snapshot,a);
 IF a.source='export' AND a.coverage='partial' THEN inspected:=data.export_selection(w,a.id); END IF;
 IF a.checked_at<=original.checked_at OR
     (a.source='export' AND a.coverage='partial' AND
       (original.selection_digest IS NULL OR original.selection_digest IS DISTINCT FROM inspected))
   THEN result:='not_comparable'; END IF;
 INSERT INTO data.evidence(workspace_id,package_id,audit_id,checked_at,expires_at,baseline,outcome,snapshot,position,selection_digest)
 VALUES(w,task,a.id,a.checked_at,data.expiry(a.checked_at),false,result,value,a.revision,inspected);
END $$;

-- Historical outcomes stay immutable. Never display a positive outcome when
-- its earlier inspected set can no longer be established. The private marker
-- is translated to the existing requiresNewBaseline field by the adapter.
CREATE OR REPLACE FUNCTION data.read_proofs(w uuid,task uuid) RETURNS TABLE(package_id uuid,baseline boolean,proof jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT ON (e.package_id,e.baseline) e.package_id,e.baseline,
   jsonb_build_object('evidenceId',e.id,'expiresAt',e.expires_at)||
    CASE WHEN e.expires_at<=extract(epoch FROM statement_timestamp())*1000 OR e.audit_id IS NULL
      THEN jsonb_build_object('state','expired')
      ELSE jsonb_build_object('state','retained','auditId',e.audit_id,'checkedAt',e.checked_at,
       'outcome',CASE WHEN NOT e.baseline AND e.outcome IN ('fixed','still_present')
          AND b.snapshot->>'source'='export' AND b.snapshot->>'coverage'='partial'
          AND (b.selection_digest IS NULL OR b.selection_digest IS DISTINCT FROM e.selection_digest)
          THEN 'not_comparable' ELSE e.outcome END,'snapshot',e.snapshot)
       || CASE WHEN e.baseline AND e.selection_digest IS NULL
          AND e.snapshot->>'source'='export' AND e.snapshot->>'coverage'='partial'
          THEN '{"missingSelection":true}'::jsonb ELSE '{}'::jsonb END END
 FROM data.evidence e LEFT JOIN data.evidence b ON b.workspace_id=e.workspace_id AND b.package_id=e.package_id AND b.baseline
 WHERE e.workspace_id=w AND (task IS NULL OR e.package_id=task) AND session_user='cf_app' AND app.permits(w,false)
 ORDER BY e.package_id,e.baseline,e.position DESC,e.expires_at DESC
$$;

CREATE OR REPLACE FUNCTION data.check_recheck(w uuid,task uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE state text;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT decision INTO state FROM data.work_package WHERE workspace_id=w AND id=task;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF state IS DISTINCT FROM 'applied' THEN RETURN 'conflict'; END IF;
 IF NOT EXISTS(SELECT FROM data.evidence WHERE workspace_id=w AND package_id=task AND baseline AND snapshot IS NOT NULL
      AND expires_at>extract(epoch FROM statement_timestamp())*1000) THEN RETURN 'detail_expired'; END IF;
 IF EXISTS(SELECT FROM data.evidence WHERE workspace_id=w AND package_id=task AND baseline
      AND (NOT data.baseline_supported(snapshot) OR
          (snapshot->>'source'='export' AND snapshot->>'coverage'='partial' AND selection_digest IS NULL))) THEN RETURN 'conflict'; END IF;
 IF EXISTS(SELECT FROM jobs.operation j WHERE j.workspace_id=w AND (j.input->>'packageId')::uuid=task
    AND j.status IN ('queued','running','acceptance_unknown')) THEN RETURN 'conflict'; END IF;
 IF (SELECT count(*) FROM data.evidence WHERE workspace_id=w AND package_id=task)>=33 THEN RETURN 'limit_reached'; END IF;
 RETURN task::text;
END $$;

-- Two partial folder audits permit a direct comparison. The existing limit
-- for other incomplete sources and the three complete audits stays in force.
CREATE OR REPLACE FUNCTION data.compact(w uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 WITH recent AS (
    SELECT r.id,r.checked_at,r.coverage,r.source,
        row_number() OVER (PARTITION BY r.coverage ORDER BY r.checked_at DESC,r.revision DESC) AS position
    FROM data.audit r WHERE r.workspace_id=w AND r.rule_version IS NOT NULL
      AND EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=r.id)
 ), discarded AS (
    SELECT id FROM recent WHERE position>CASE WHEN coverage='complete' THEN 3 WHEN source='export' THEN 2 ELSE 1 END
       OR data.expiry(checked_at)<=extract(epoch FROM statement_timestamp())*1000
    ORDER BY checked_at LIMIT 10
 )
 DELETE FROM data.audit_page p USING discarded d WHERE p.workspace_id=w AND p.audit_id=d.id;
 UPDATE data.evidence SET snapshot=NULL,selection_digest=NULL,audit_id=NULL,checked_at=NULL,outcome=NULL WHERE id IN
  (SELECT e.id FROM data.evidence e WHERE e.workspace_id=w AND e.audit_id IS NOT NULL
    AND e.expires_at<=extract(epoch FROM statement_timestamp())*1000 ORDER BY e.expires_at LIMIT 100);
 DELETE FROM data.url_ref u WHERE u.workspace_id=w AND u.id IN (
   SELECT z.id FROM data.url_ref z WHERE z.workspace_id=w AND NOT EXISTS (
   SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.url_id=z.id)
   AND NOT EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.baseline AND z.id::text IN (e.snapshot->>'urlId',e.snapshot->>'fromUrlId'))
   LIMIT 1000
 );
END $$;
