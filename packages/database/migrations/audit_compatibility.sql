-- Only carry over rules with unchanged semantics. Version 3 added JSON-LD
-- and corrected the robots parser, so a v2 noindex flag cannot be cleared
-- by the new parser alone. Historical snapshots remain immutable.
CREATE FUNCTION data.rule_matches(earlier int,later int,k text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(earlier=later OR (earlier IN (2,3) AND later IN (2,3) AND k IN (
   'title_missing','title_multiple','heading_missing','heading_multiple','description_missing',
   'description_multiple','language_missing','alt_missing','canonical_multiple','http_error')),false)
$$;
CREATE FUNCTION data.baseline_supported(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((value->>'normalization')::int=1 AND
   data.rule_matches((value->>'ruleVersion')::int,3,value->>'rule'),false)
$$;
REVOKE ALL ON FUNCTION data.rule_matches(int,int,text),data.baseline_supported(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.rule_matches(int,int,text),data.baseline_supported(jsonb) TO cf_app;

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
      AND NOT data.baseline_supported(snapshot)) THEN RETURN 'conflict'; END IF;
 IF EXISTS(SELECT FROM jobs.operation j WHERE j.workspace_id=w AND (j.input->>'packageId')::uuid=task
    AND j.status IN ('queued','running','acceptance_unknown')) THEN RETURN 'conflict'; END IF;
 IF (SELECT count(*) FROM data.evidence WHERE workspace_id=w AND package_id=task)>=33 THEN RETURN 'limit_reached'; END IF;
 RETURN task::text;
END $$;

CREATE OR REPLACE FUNCTION data.assess(w uuid,prior jsonb,a data.audit)
RETURNS TABLE(verdict text,observed jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.audit_page; k text:=prior->>'rule'; actual text; alternative record;
BEGIN
 SELECT * INTO p FROM data.audit_page WHERE workspace_id=w AND audit_id=a.id AND url_id=(prior->>'urlId')::uuid;
 IF FOUND THEN
   actual:=k;
   IF k IN ('title_missing','title_multiple','heading_missing','heading_multiple','description_missing','description_multiple')
     AND p.status=200 THEN
     actual:=coalesce((SELECT r FROM unnest(p.issues) r WHERE split_part(r,'_',1)=split_part(k,'_',1)),k);
   END IF;
   observed:=data.observation(w,a.id,p.url_id,actual,prior);
 END IF;
 IF NOT data.rule_matches((prior->>'ruleVersion')::int,a.rule_version,k) OR a.coverage<>prior->>'coverage'
     OR a.normalization IS DISTINCT FROM (prior->>'normalization')::integer OR a.domain<>prior->>'domain'
     OR a.source<>prior->>'source' OR a.page_limit<>(prior->>'pageLimit')::integer THEN
   verdict:='not_comparable';
   RETURN NEXT;
   RETURN;
 END IF;
 verdict:=CASE
   WHEN observed IS NULL OR (p.status<>200 AND k<>'http_error') THEN 'not_checked'
   WHEN k='http_error' AND (
     observed->>'from' IS DISTINCT FROM prior->>'from' OR observed->>'placement' IS DISTINCT FROM prior->>'placement'
     OR observed->>'requested' IS DISTINCT FROM prior->>'requested'
     OR observed->>'fromUrlId' IS DISTINCT FROM prior->>'fromUrlId') THEN 'not_comparable'
   WHEN actual=ANY(p.issues) THEN 'still_present'
   WHEN k IN ('title_missing','title_multiple','heading_missing','heading_multiple','description_missing','description_multiple')
     AND (observed->>'count')::int<>1 THEN 'still_present'
   ELSE 'fixed' END;
 IF k='http_error' AND prior->>'excerpt' IS NOT NULL AND prior->>'fromUrlId' IS NOT NULL
    AND a.coverage='complete'
    AND verdict IN ('not_checked','not_comparable') THEN
   WITH links AS MATERIALIZED (
     SELECT * FROM data.source_links(w,a.id,(prior->>'fromUrlId')::uuid,prior->>'placement')
   )
   SELECT l.destination,l.requested INTO alternative FROM links l
   JOIN data.audit_page d ON d.workspace_id=w AND d.audit_id=a.id AND d.url_id=l.destination
   WHERE d.status=200 AND l.label=prior->>'excerpt'
     AND (SELECT count(*) FROM links WHERE label=l.label)=1
     AND (SELECT count(*) FROM links WHERE requested=l.requested)=1
     AND NOT EXISTS(SELECT FROM links WHERE requested=prior->>'requested' AND destination<>l.destination);
   IF FOUND THEN
     observed:=data.page_observation(w,a.id,alternative.destination,k)||jsonb_build_object(
       'requested',alternative.requested,'from',prior->>'from','fromUrlId',prior->>'fromUrlId',
       'placement',prior->>'placement','excerpt',prior->>'excerpt');
     verdict:='fixed';
   END IF;
 END IF;
 RETURN NEXT;
END $$;

CREATE OR REPLACE FUNCTION data.create_package(w uuid,a uuid,u uuid,k text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE initial jsonb; ref text; task uuid; taken bigint; now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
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
 initial:=data.observation(w,a,u,k);
 IF NOT data.baseline_supported(initial) THEN RETURN 'conflict'; END IF;
 IF (SELECT count(*) FROM data.work_package WHERE workspace_id=w)>=100 THEN RETURN 'limit_reached'; END IF;
 INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at)
  VALUES(w,app.config('actor'),ref,now_ms) RETURNING id INTO task;
 INSERT INTO data.evidence(workspace_id,package_id,audit_id,checked_at,expires_at,baseline,outcome,snapshot)
  VALUES(w,task,a,taken,data.expiry(taken),true,'baseline',initial);
 PERFORM app.changed(w);
 RETURN task::text;
END $$;
