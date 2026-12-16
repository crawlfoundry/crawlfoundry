-- Detail rows and frozen observations are independent. There is no runtime
-- grant to modify a stored observation or to copy evidence from another site.
DO $$
DECLARE relation regclass;
BEGIN
 FOREACH relation IN ARRAY ARRAY['data.url_ref','data.audit_page','data.audit_edge','data.work_package','data.evidence']::regclass[] LOOP
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',relation);
  EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK(true)',relation);
  EXECUTE format('CREATE POLICY visible ON %s FOR SELECT TO cf_app USING (app.permits(workspace_id,false))',relation);
 END LOOP;
END $$;
CREATE UNIQUE INDEX one_original ON data.evidence(workspace_id,package_id) WHERE baseline;
GRANT SELECT (workspace_id,id,created_at,decision,decided_at) ON data.work_package TO cf_app;
GRANT SELECT (workspace_id,audit_id,url_id,ordinal,status,incoming,outgoing,issues) ON data.audit_page TO cf_app;
GRANT SELECT (workspace_id,id,path) ON data.url_ref TO cf_app;
CREATE TRIGGER origin_changed BEFORE UPDATE OF origin ON app.workspace FOR EACH ROW EXECUTE FUNCTION app.revise_membership();
CREATE TRIGGER invalidate_origin AFTER UPDATE OF origin ON app.workspace FOR EACH ROW EXECUTE FUNCTION app.invalidate_grants();

CREATE FUNCTION data.lock_site(w uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.workspace WHERE id=w FOR UPDATE;
 IF NOT FOUND OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
END $$;

CREATE FUNCTION data.sample_edit(w uuid,field text,val text) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.lock_site(w);
 IF field NOT IN ('title','description') OR val IS NULL OR length(btrim(val)) NOT BETWEEN 1 AND 150 OR val ~ '[<>[:cntrl:]]'
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.workspace SET sample_title=CASE WHEN field='title' THEN val ELSE sample_title END,
   sample_description=CASE WHEN field='description' THEN val ELSE sample_description END
 WHERE id=w AND origin IS NULL AND (CASE WHEN field='title' THEN sample_title ELSE sample_description END) IS DISTINCT FROM val;
 IF FOUND THEN RETURN app.changed(w); END IF;
 IF NOT EXISTS(SELECT FROM app.workspace WHERE id=w AND origin IS NULL) THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT revision FROM app.workspace WHERE id=w);
END $$;

-- Snapshot only an observation of the requested rule, not the source markup.
CREATE FUNCTION data.observation(w uuid,a uuid,u uuid,rule text,prior jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('urlId',u,'path',url.path,'rule',rule,'status',p.status,
   'severity',CASE WHEN rule IN ('title_missing','canonical_multiple','http_error') THEN 'error' ELSE 'warning' END,
   'pageLimit',r.page_limit,'source',r.source,'domain',r.domain,'coverage',r.coverage,
   'ruleVersion',r.rule_version,'normalization',r.normalization,
   'criterion',CASE WHEN rule='http_error' THEN 'valid_response' ELSE 'rule_passes' END,
   'from',ref.path,'placement',ref.placement,
   'excerpt',CASE WHEN rule IN ('title_missing','title_multiple') THEN p.facts->>'title'
     WHEN rule IN ('description_missing','description_multiple') THEN p.facts->>'description' END,
   'count',coalesce(CASE WHEN rule LIKE 'title_%' THEN (p.facts->>'titles')::integer
     WHEN rule LIKE 'description_%' THEN (p.facts->>'descriptions')::integer
     WHEN rule LIKE 'heading_%' THEN (p.facts->>'headings')::integer
     WHEN rule='alt_missing' THEN (p.facts->>'missingAlt')::integer
     WHEN rule='language_missing' THEN (p.facts->>'language')::boolean::integer
     WHEN rule='canonical_multiple' THEN (p.facts->>'canonicals')::integer
     WHEN rule='noindex' THEN (p.facts->>'noindex')::boolean::integer
     WHEN rule='http_error' THEN p.status END,0))
 FROM data.audit_page p
 JOIN data.url_ref url ON url.workspace_id=p.workspace_id AND url.id=p.url_id
 JOIN data.audit r ON r.workspace_id=p.workspace_id AND r.id=p.audit_id
 LEFT JOIN LATERAL (
   SELECT src.path,e.placement FROM data.audit_edge e
   JOIN data.audit_page sp ON sp.workspace_id=e.workspace_id AND sp.audit_id=e.audit_id AND sp.ordinal=e.src
   JOIN data.url_ref src ON src.workspace_id=sp.workspace_id AND src.id=sp.url_id
   WHERE rule='http_error' AND e.workspace_id=p.workspace_id AND e.audit_id=p.audit_id AND e.dst=p.ordinal
   ORDER BY (src.path=prior->>'from' AND e.placement=prior->>'placement') DESC NULLS LAST,src.path,e.placement LIMIT 1
 ) ref ON true
 WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=u
$$;

CREATE FUNCTION data.expiry(at_ms bigint) RETURNS bigint LANGUAGE sql IMMUTABLE SET timezone='UTC' AS $$
 SELECT floor(extract(epoch FROM to_timestamp(at_ms/1000.0)+interval '13 months')*1000)::bigint
$$;
GRANT EXECUTE ON FUNCTION data.expiry(bigint) TO cf_app;
CREATE POLICY detail_lifetime ON data.audit_page AS RESTRICTIVE FOR SELECT TO cf_app USING (
 EXISTS(SELECT FROM data.audit a WHERE a.workspace_id=audit_page.workspace_id AND a.id=audit_page.audit_id
   AND data.expiry(a.checked_at)>extract(epoch FROM transaction_timestamp())*1000)
);
CREATE POLICY active_address ON data.url_ref AS RESTRICTIVE FOR SELECT TO cf_app USING (
 EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=url_ref.workspace_id AND p.url_id=url_ref.id)
);

CREATE FUNCTION data.findings(w uuid,a uuid) RETURNS TABLE(item jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.observation(w,a,p.url_id,k.rule)
 FROM data.audit_page p CROSS JOIN LATERAL unnest(p.issues) AS k(rule)
 WHERE session_user='cf_app' AND app.permits(w,false) AND p.workspace_id=w AND p.audit_id=a
 AND EXISTS(SELECT FROM data.audit r WHERE r.workspace_id=w AND r.id=a
    AND data.expiry(r.checked_at)>extract(epoch FROM transaction_timestamp())*1000)
 ORDER BY p.ordinal,k.rule
$$;

-- An exact selection is its retry identity. Serialize with publication and compaction.
CREATE FUNCTION data.create_package(w uuid,a uuid,u uuid,k text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ref text; task uuid; taken bigint; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.lock_site(w);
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
 IF (SELECT count(*) FROM data.work_package WHERE workspace_id=w)>=100 THEN RETURN 'limit_reached'; END IF;
 INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at)
  VALUES(w,app.config('actor'),ref,now_ms) RETURNING id INTO task;
 INSERT INTO data.evidence(workspace_id,package_id,audit_id,checked_at,expires_at,baseline,outcome,snapshot)
  VALUES(w,task,a,taken,data.expiry(taken),true,'baseline',data.observation(w,a,u,k));
 PERFORM app.changed(w);
 RETURN task::text;
END $$;

CREATE FUNCTION data.decide_package(w uuid,task uuid,choice text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE previous text;
BEGIN
 PERFORM data.lock_site(w);
 IF choice NOT IN ('applied','declined') OR choice IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT decision INTO previous FROM data.work_package WHERE workspace_id=w AND id=task;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF previous=choice THEN RETURN task::text; END IF;
 IF previous IS NOT NULL THEN RETURN 'conflict'; END IF;
 IF NOT EXISTS(SELECT FROM data.evidence WHERE workspace_id=w AND package_id=task AND baseline
      AND expires_at>extract(epoch FROM statement_timestamp())*1000) THEN RETURN 'detail_expired'; END IF;
 UPDATE data.work_package SET decision=choice,decided_at=floor(extract(epoch FROM clock_timestamp())*1000),
   decided_by=app.config('actor') WHERE workspace_id=w AND id=task;
 PERFORM app.changed(w);
 RETURN task::text;
END $$;

CREATE FUNCTION data.check_recheck(w uuid,task uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE state text;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT decision INTO state FROM data.work_package WHERE workspace_id=w AND id=task;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF state IS DISTINCT FROM 'applied' THEN RETURN 'conflict'; END IF;
 IF NOT EXISTS(SELECT FROM data.evidence WHERE workspace_id=w AND package_id=task AND baseline AND snapshot IS NOT NULL
      AND expires_at>extract(epoch FROM statement_timestamp())*1000) THEN RETURN 'detail_expired'; END IF;
 IF EXISTS(SELECT FROM jobs.operation j WHERE j.workspace_id=w AND (j.input->>'packageId')::uuid=task
    AND j.status IN ('queued','running','acceptance_unknown')) THEN RETURN 'conflict'; END IF;
 IF (SELECT count(*) FROM data.evidence WHERE workspace_id=w AND package_id=task)>=33 THEN RETURN 'limit_reached'; END IF;
 RETURN task::text;
END $$;

ALTER TABLE app.erasure FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.erasure TO cf_migrate USING (true) WITH CHECK(true);

CREATE FUNCTION app.mark_http(is_ready boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); was_ready boolean;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT ready AND seen>at_ms-45000 INTO was_ready FROM app.service_check WHERE name='http' FOR UPDATE;
 INSERT INTO app.service_check(name,seen,ready) VALUES('http',at_ms,is_ready)
 ON CONFLICT(name) DO UPDATE SET seen=EXCLUDED.seen,ready=EXCLUDED.ready;
 IF coalesce(was_ready,false)<>is_ready THEN
   UPDATE app.workspace SET revision=revision+1 WHERE origin IS NOT NULL;
   PERFORM pg_notify('cf_changes','');
 END IF;
END $$;
CREATE FUNCTION app.http_ready(w uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.permits(w,false) AND EXISTS(
 SELECT FROM app.workspace s JOIN app.service_check c ON c.name='http'
 WHERE s.id=w AND s.origin IS NOT NULL AND c.ready AND c.seen>extract(epoch FROM statement_timestamp())*1000-45000)
$$;
GRANT EXECUTE ON FUNCTION app.mark_http(boolean) TO cf_worker;
GRANT EXECUTE ON FUNCTION app.http_ready(uuid) TO cf_app;

CREATE FUNCTION data.guard_target() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user='cf_migrate' THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT FROM app.workspace w WHERE w.id=NEW.workspace_id
    AND (w.origin IS NULL OR app.http_ready(w.id))
    AND NEW.input->>'mode'=CASE WHEN w.origin IS NULL THEN 'sample' ELSE 'http' END
    AND (NEW.input->>'pageLimit')::integer BETWEEN 1 AND CASE WHEN w.origin IS NULL THEN 100 ELSE 25 END)
 THEN RAISE insufficient_privilege; END IF;
 IF NEW.input ? 'packageId' AND data.check_recheck(NEW.workspace_id,(NEW.input->>'packageId')::uuid)
    IS DISTINCT FROM NEW.input->>'packageId' THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER target_guard BEFORE INSERT ON jobs.operation FOR EACH ROW EXECUTE FUNCTION data.guard_target();

-- Every read rechecks access and time. Expiry is enforced without waiting for cleanup.
CREATE FUNCTION data.read_proofs(w uuid,task uuid) RETURNS TABLE(package_id uuid,baseline boolean,proof jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT ON (e.package_id,e.baseline) e.package_id,e.baseline,
   jsonb_build_object('evidenceId',e.id,'expiresAt',e.expires_at)||
    CASE WHEN e.expires_at<=extract(epoch FROM statement_timestamp())*1000 OR e.audit_id IS NULL
      THEN jsonb_build_object('state','expired')
      ELSE jsonb_build_object('state','retained','auditId',e.audit_id,'checkedAt',e.checked_at,
       'outcome',e.outcome,'snapshot',e.snapshot) END
 FROM data.evidence e
 WHERE e.workspace_id=w AND (task IS NULL OR e.package_id=task) AND session_user='cf_app' AND app.permits(w,false)
 ORDER BY e.package_id,e.baseline,e.position DESC,e.expires_at DESC
$$;
GRANT EXECUTE ON FUNCTION data.sample_edit(uuid,text,text),data.findings(uuid,uuid),
 data.create_package(uuid,uuid,uuid,text),data.decide_package(uuid,uuid,text),data.read_proofs(uuid,uuid),
 data.check_recheck(uuid,uuid) TO cf_app;
