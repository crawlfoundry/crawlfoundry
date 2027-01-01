-- A dismissal requires a package and lasts 30 days when deferred. A suggestion
-- may never have a package. Keep labels and source references, never a full finding.
ALTER TABLE data.suggestion_review FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.suggestion_review TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON data.suggestion_review FROM PUBLIC,cf_app,cf_worker,cf_auth;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'data.suggestion_review','erase','workspace_id=$1',NULL,NULL,'{}','Action Center'
 FROM app.erasure_rule;

-- Other areas also open the same modules. Check the right for the actual source.
CREATE FUNCTION data.review_right(w uuid,kind text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN kind='audit' THEN data.lends(w,'audit')
   ELSE app.module_site(data.data_feature(kind),false) IS NOT DISTINCT FROM w AND CASE
     WHEN kind='ranking' THEN data.lends(w,'rankings')
     WHEN kind='market' THEN data.lends(w,'domains')
     WHEN kind='gap' THEN data.lends(w,'competitors') AND data.lends(w,'rankings')
     WHEN kind='study' THEN data.lends(w,'competitors')
     WHEN kind='answer_lab' THEN data.lends(w,'ai_visibility')
     WHEN kind='comparison' THEN data.lends(w,'content')
     WHEN kind IN ('link','spam') THEN data.lends(w,'backlinks')
     ELSE false END END
$$;

CREATE FUNCTION data.review_access(w uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.agent_team(w,false);
 IF app.channel()<>'app' AND (app.channel() NOT IN ('api','mcp') OR app.grant_allows(w,'actions','read') IS NOT TRUE)
   THEN RAISE insufficient_privilege; END IF;
END $$;

CREATE FUNCTION data.review_lock(w uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_module(w,'agents');
 PERFORM data.agent_team(w,true);
 IF app.channel()<>'app' AND (app.channel() NOT IN ('api','mcp')
   OR app.config('credential')::jsonb->>'area' IS DISTINCT FROM 'actions'
   OR NOT data.right_among('write') OR app.grant_allows(w,'actions','write') IS NOT TRUE)
   THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('revision',s.revision,'open',
   (SELECT count(*) FROM data.work_package p WHERE p.workspace_id=w AND p.decision IS NULL))
   FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid FOR UPDATE);
END $$;

CREATE FUNCTION data.review_owner(w uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.data_fingerprint(jsonb_build_array(s.organization_id,s.customer_id))
 FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid
$$;

CREATE FUNCTION data.review_reader(w uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.data_fingerprint(jsonb_build_array(app.channel(),p.binding,s.organization_id,s.customer_id,app.config('stamp')))
 FROM app.identity() p JOIN app.workspace s ON s.id=w AND s.organization_id=app.config('org')::uuid
$$;

CREATE FUNCTION data.review_topic(f jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.data_fingerprint(CASE WHEN f ? 'auditId'
   THEN jsonb_build_array('audit',f->>'urlId',f->>'rule')
   ELSE jsonb_build_array('data',data.action_subject(f)) END)
$$;

-- As in finding_series, a new date alone is not a new finding.
CREATE FUNCTION data.review_reading(w uuid,f jsonb) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
   WHEN f ? 'auditId' THEN data.audit_key(w,(f->>'auditId')::uuid,(f->>'urlId')::uuid,f->>'rule')
   WHEN f->>'source' IN ('ranking','market') THEN data.rank_key(w,NULL,f->>'url')
   WHEN f->>'source'='link' THEN data.data_fingerprint(jsonb_build_array(f->'url',f->'status'))
   WHEN f->>'source'='gap' THEN data.data_fingerprint(f)
   WHEN f->>'source'='spam' THEN data.data_fingerprint(jsonb_build_array(f->'domain',(f->>'spam')::int/10))
   ELSE data.data_fingerprint(f-'number'-'evidence'-'rank') END
$$;

CREATE FUNCTION data.review_block(w uuid,f jsonb) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN r.state='planned' THEN 'known' ELSE r.state END FROM data.suggestion_review r
 WHERE r.workspace_id=w AND r.audience=data.review_owner(w) AND r.topic=data.review_topic(f)
   AND (r.state='not_relevant' OR (r.state='later' AND r.until>billing.now_ms())
    OR (r.state='planned' AND r.context ? 'batch' AND EXISTS(
      SELECT FROM data.work_package p JOIN data.evidence e ON e.workspace_id=w AND e.package_id=p.id AND e.baseline
      WHERE p.workspace_id=w AND p.id=r.package_id AND p.decision IS DISTINCT FROM 'declined'
        AND e.audit_id IS NOT NULL AND e.expires_at>billing.now_ms() AND NOT data.withheld_work(w,p.id)
        AND (p.decision IS NULL OR coalesce((
          SELECT x.outcome<>'fixed' AND x.expires_at>billing.now_ms() AND x.audit_id IS NOT NULL
          FROM data.evidence x WHERE x.workspace_id=w AND x.package_id=p.id AND NOT x.baseline
          ORDER BY x.position DESC,x.expires_at DESC LIMIT 1),true))))
    OR (r.state='wrong_finding' AND EXISTS(
      SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.package_id=r.id
       AND d.fingerprint='review:'||r.ref AND d.code='wrong_finding' AND d.revoked_at IS NULL
       AND d.finding_key=r.reading AND (r.reading=data.review_reading(w,f)
         OR r.context->'support' ? data.review_reading(w,f)))))
 ORDER BY r.at DESC LIMIT 1
$$;

CREATE FUNCTION data.review_holds(w uuid,items jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.agent_team(w,false);
 -- An additional page does not overturn a shared decision. A changed
 -- reading on a previously rejected page still passes through review_block.
 RETURN (WITH selected AS MATERIALIZED (
   SELECT i->>'ref' ref,i->>'cluster' cluster,data.review_topic(i->'finding') topic,
     data.review_block(w,i->'finding') reason
   FROM jsonb_array_elements(items) i
   WHERE data.lends(w,'actions') AND data.review_right(w,coalesce(i#>>'{finding,source}','audit'))
 ), prior AS MATERIALIZED (
   SELECT r.topic,r.context->>'cluster' cluster,r.state FROM data.suggestion_review r
   WHERE r.workspace_id=w AND r.audience=data.review_owner(w) AND r.source='audit'
     AND r.state IN ('not_relevant','later','wrong_finding') AND r.context ? 'batch'
 ), held AS (
   SELECT DISTINCT ON (s.cluster) s.cluster,s.reason FROM selected s JOIN prior p USING(cluster,topic)
   WHERE s.reason=p.state ORDER BY s.cluster,s.reason
 )
 SELECT coalesce(jsonb_object_agg(s.ref,coalesce(s.reason,h.reason)),'{}')
 FROM selected s LEFT JOIN held h ON h.cluster=s.cluster
   AND NOT EXISTS(SELECT FROM prior p WHERE p.cluster=s.cluster AND p.topic=s.topic)
 WHERE s.reason IS NOT NULL OR h.reason IS NOT NULL);
END $$;

-- Only the corresponding care action is hidden. Other issues on the same page remain visible.
CREATE FUNCTION data.review_care(w uuid,a uuid,u uuid,path_name text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(DISTINCT coalesce(r.rule,r.action)),'[]')
 FROM data.suggestion_review r
 WHERE r.workspace_id=w AND r.audience=data.review_owner(w) AND r.page_key=data.data_fingerprint(jsonb_build_array(path_name))
   AND (r.state='not_relevant' OR (r.state='later' AND r.until>billing.now_ms())
    OR (r.state='wrong_finding' AND CASE
      WHEN r.rule IS NOT NULL THEN r.reading=data.audit_key(w,a,u,r.rule)
      WHEN r.source IN ('ranking','market') THEN EXISTS(
        SELECT FROM app.workspace s CROSS JOIN LATERAL unnest(data.market_names(s.domain)) host
        WHERE s.id=w AND r.reading=data.rank_key(w,NULL,'https://'||host||path_name))
      ELSE true END))
$$;

DO $$
DECLARE edit record; body text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
 ('app.empty_domain_data(app.workspace)',
  $a$AND NOT EXISTS(SELECT FROM data.parked_row WHERE workspace_id=s.id)$a$,
  $b$AND NOT EXISTS(SELECT FROM data.parked_row WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM data.suggestion_review WHERE workspace_id=s.id AND state<>'cache')$b$),
 ('data.create_package(uuid,uuid,uuid,text)',
  $a$initial:=data.observation(w,a,u,k);$a$,
  $b$IF data.review_block(w,jsonb_build_object('auditId',a,'urlId',u,'rule',k)) IS NOT NULL THEN RETURN 'conflict'; END IF;
 initial:=data.observation(w,a,u,k);$b$),
 ('data.content_pages(uuid,uuid)',
  $a$'readingKey',data.reading_key(p,r.rule_version),$a$,
  $b$'readingKey',data.reading_key(p,r.rule_version),'blockedCare',data.review_care(w,a,p.url_id,u.path),$b$),
 ('data.save_search_work(uuid,uuid,jsonb,integer)',
  $a$page:=subject->>'page'; term:=subject->>'query';$a$,
  $b$page:=subject->>'page'; term:=subject->>'query';
   IF data.review_block(w,jsonb_build_object('source','ranking','url',page)) IS NOT NULL THEN RETURN 'conflict'; END IF;$b$),
 ('data.task_suggestions(uuid)',
  $a$WHERE data.action_available(w,c.snapshot) AND$a$,
  $b$WHERE (app.channel()='app' OR (app.grant_allows(w,'actions','read') AND data.review_right(w,c.source)))
    AND data.action_available(w,c.snapshot) AND$b$),
 ('data.derive_data_work(uuid,text[])',
  $a$PERFORM data.lock_site(w);$a$,
  $b$-- A program chooses a question of a content comparison in the content area. That needs the right to
 -- write there and in the Action Center, and reaches nothing but these questions.
 IF app.channel() IN ('api','mcp') AND app.config('credential')::jsonb->>'area'='content' THEN
   IF data.comparison_scope(w,'write') IS NOT TRUE OR app.grant_allows(w,'actions','write') IS NOT TRUE
     OR jobs.schedule_module_enabled(app.config('org')::uuid,'agents',w) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
   refs:=ARRAY(SELECT q.ref FROM data.comparison_candidates(w) q WHERE q.ref=ANY(refs));
 ELSE PERFORM data.review_lock(w); END IF;
 PERFORM data.lock_site(w);$b$),
 ('data.derive_data_work(uuid,text[])',
  $a$CONTINUE WHEN c.fingerprint<>ALL(refs)$a$,
  $b$CONTINUE WHEN c.fingerprint<>ALL(refs) OR data.review_right(w,c.source) IS NOT TRUE$b$),
 ('data.action_allowed(uuid,jsonb,bigint)',
  $a$SELECT data.action_available(w,f) AND$a$,
  $b$SELECT data.review_block(w,f) IS NULL AND data.action_available(w,f) AND$b$)
 ) changes(routine,marker,replacement) LOOP
   body:=pg_get_functiondef(edit.routine::regprocedure);
   IF cardinality(string_to_array(body,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.routine; END IF;
   EXECUTE replace(body,edit.marker,edit.replacement);
 END LOOP;
END $$;

-- Freeze only the label. The remaining fields identify the original source for access checks.
CREATE FUNCTION data.review_label(f jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT nullif(jsonb_strip_nulls(jsonb_build_object(
   'path',coalesce(f->>'path',CASE WHEN f->>'source' IS DISTINCT FROM 'gap' AND f->>'url' IS NOT NULL
     THEN coalesce(nullif(regexp_replace(f->>'url','^https?://[^/]+',''),''),'/') END),
   'term',coalesce(f->>'term',f->>'keyword',f->>'query',f->>'question'),'rule',f->>'rule')),'{}'::jsonb)
$$;

CREATE FUNCTION data.review_contexts(w uuid,items jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM jsonb_array_elements(items) i WHERE i ? 'original') THEN RETURN '{}'; END IF;
 RETURN (SELECT jsonb_object_agg(i->>'ref',jsonb_strip_nulls(jsonb_build_object(
    'subject',data.review_label(c.snapshot),'keywordId',c.keyword_id,'documentId',c.document_id,
    'checkedAt',c.checked_at,'proof',data.data_fingerprint(c.snapshot))))
   FROM app.workspace s CROSS JOIN LATERAL data.data_candidates(w,s.domain,billing.now_ms()) c
   JOIN jsonb_array_elements(items) i ON c.fingerprint=i->>'original' AND c.snapshot=i->'finding'
     AND c.checked_at=(i->>'checkedAt')::bigint
   WHERE s.id=w AND s.organization_id=app.config('org')::uuid AND data.review_right(w,c.source)
     AND data.finding_shared(w,c.source,c.keyword_id,c.document_id,c.checked_at));
END $$;

CREATE FUNCTION data.review_subject(r data.suggestion_review) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=r.workspace_id; c jsonb:=r.context; moment bigint:=(c->>'checkedAt')::bigint;
 word uuid:=(c->>'keywordId')::uuid; doc uuid:=(c->>'documentId')::uuid;
BEGIN
 IF c IS NULL OR data.review_right(w,r.source) IS NOT TRUE THEN RETURN NULL; END IF;
 IF r.source='audit' THEN
   IF data.accessible_audit(w,(c->>'auditId')::uuid) AND EXISTS(
     SELECT FROM data.audit a JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a.id
     WHERE a.workspace_id=w AND a.id=(c->>'auditId')::uuid AND p.url_id=(c->>'urlId')::uuid
       AND data.expiry(a.checked_at)>billing.now_ms()) THEN RETURN data.review_label(c->'subject'); END IF;
   RETURN NULL;
 END IF;
 IF moment IS NULL OR data.expiry(moment)<=billing.now_ms()
    OR data.finding_shared(w,r.source,word,doc,moment) IS NOT TRUE THEN RETURN NULL; END IF;
 IF r.source='ranking' AND NOT EXISTS(
   SELECT FROM data.keyword_reading k WHERE k.workspace_id=w AND k.keyword_id=word AND k.kind='serp'
     AND k.observed_at=moment AND ((k.order_id IS NULL AND k.source<>'provider' AND k.profile='')
      OR (k.profile<>'' AND k.profile=data.rank_profile() AND k.order_id IS NOT NULL AND jobs.keyword_readable(w,k.order_id))))
   THEN RETURN NULL; END IF;
 IF r.source IN ('gap','link') AND NOT EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=doc
   AND data.market_readable(d) AND NOT data.domain_parked(w,d.id)) THEN RETURN NULL; END IF;
 IF r.source='market' AND NOT EXISTS(
   SELECT FROM app.workspace s JOIN data.domain_profile d ON d.organization_id=s.organization_id
     AND d.customer_id=s.customer_id AND d.domain=ANY(data.market_names(s.domain))
   JOIN data.domain_observation o ON o.profile_id=d.id AND o.erased_at IS NULL
     AND data.domain_entity_kind(o.module)='keyword'
     AND o.observed_day=to_char(to_timestamp(moment/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD')
   WHERE s.id=w HAVING bool_and(data.market_source(w,o))) THEN RETURN NULL; END IF;
 IF r.source='comparison' AND NOT EXISTS(SELECT FROM data.comparison_candidates(w) x
   WHERE data.data_fingerprint(x.finding)=c->>'proof') THEN RETURN NULL; END IF;
 IF r.source='answer_lab' AND NOT EXISTS(SELECT FROM data.answer_lab_candidates(w) x
   WHERE data.data_fingerprint(x.finding)=c->>'proof') THEN RETURN NULL; END IF;
 IF r.source='study' AND NOT EXISTS(SELECT FROM jobs.study_candidates(w) x
   WHERE data.data_fingerprint(x.snapshot)=c->>'proof') THEN RETURN NULL; END IF;
 RETURN data.review_label(c->'subject');
END $$;

-- An observation belongs to one reader. Losing access never retires another reader's suggestions.
CREATE FUNCTION data.review_observe(w uuid,rev bigint,items jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE viewer text; moment bigint:=billing.now_ms(); labels jsonb;
BEGIN
 PERFORM data.review_access(w);
 SELECT data.review_reader(w) INTO viewer FROM app.workspace s WHERE s.id=w
   AND s.organization_id=app.config('org')::uuid AND s.revision=rev FOR SHARE;
 IF viewer IS NULL OR jsonb_typeof(items)<>'array' OR jsonb_array_length(items)>3000 THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.review'),hashtext(w::text||viewer));
 DELETE FROM data.suggestion_review r USING jsonb_array_elements(items) i
 WHERE r.workspace_id=w AND r.audience=viewer AND r.state IN ('open','answered')
   AND r.topic=data.review_topic(i->'finding') AND r.ref<>i->>'ref';
 UPDATE data.suggestion_review r SET state='obsolete',at=moment
 WHERE r.workspace_id=w AND r.audience=viewer AND (r.state='open' OR (r.state='answered' AND r.until<=moment))
   AND NOT EXISTS(SELECT FROM jsonb_array_elements(items) i WHERE i->>'ref'=r.ref);
 -- The server computed this context for the same finding before. Readers still check access to it.
 SELECT coalesce(jsonb_object_agg(r.ref,(SELECT jsonb_object_agg(c.key,c.value) FROM jsonb_each(r.context) c
   WHERE c.key IN ('subject','keywordId','documentId','checkedAt','proof'))),'{}') INTO labels
 FROM data.suggestion_review r JOIN jsonb_array_elements(items) i ON i->>'ref'=r.ref
 WHERE r.workspace_id=w AND r.audience=viewer AND i ? 'original'
   AND r.context->>'proof'=data.data_fingerprint(i->'finding')
   AND r.context->'checkedAt'=i->'checkedAt' AND data.review_right(w,r.source);
 labels:=labels||coalesce(data.review_contexts(w,(SELECT coalesce(jsonb_agg(i),'[]')
   FROM jsonb_array_elements(items) i WHERE NOT labels ? (i->>'ref'))),'{}');
 INSERT INTO data.suggestion_review(workspace_id,audience,ref,id,topic,reading,source,action,state,at,context)
 SELECT w,viewer,i->>'ref',gen_random_uuid(),data.review_topic(i->'finding'),'',
   coalesce(i#>>'{finding,source}','audit'),i->>'action','open',moment,
   CASE WHEN i#>>'{finding,auditId}' IS NULL THEN labels->(i->>'ref')
     ELSE (SELECT jsonb_build_object('auditId',p.audit_id,'urlId',p.url_id,
       'pageCount',1+jsonb_array_length(i->'related'),'subject',jsonb_build_object(
       'path',u.path,'rule',i#>>'{finding,rule}'))
       FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
       WHERE p.workspace_id=w AND p.audit_id=(i#>>'{finding,auditId}')::uuid AND p.url_id=(i#>>'{finding,urlId}')::uuid
         AND i#>>'{finding,rule}'=ANY(p.issues) AND data.review_right(w,'audit') AND data.accessible_audit(w,p.audit_id)) END
 FROM jsonb_array_elements(items) i WHERE i->>'ref' ~ '^[0-9a-f]{64}$'
 ON CONFLICT(workspace_id,audience,ref) DO UPDATE SET state='open',until=NULL,at=excluded.at,
   action=excluded.action,context=excluded.context;
 INSERT INTO data.suggestion_review(workspace_id,audience,ref,id,topic,reading,source,action,state,at)
 VALUES(w,viewer,'',gen_random_uuid(),'','','','','cache',moment)
 ON CONFLICT(workspace_id,audience,ref) DO UPDATE SET at=excluded.at;
 RETURN true;
END $$;

CREATE FUNCTION data.review_count(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE viewer text;
BEGIN
 PERFORM data.review_access(w);
 viewer:=data.review_reader(w);
 RETURN (SELECT jsonb_build_object('asOf',max(r.at) FILTER(WHERE r.state='cache'),
   'count',CASE WHEN bool_or(r.state='cache') THEN count(*) FILTER(WHERE r.state='open'
     OR (r.state='answered' AND r.until<=billing.now_ms())) END)
   FROM data.suggestion_review r WHERE r.workspace_id=w AND r.audience=viewer AND r.state IN ('open','cache','answered')
     AND (r.state='cache' OR data.review_right(w,r.source)));
END $$;


CREATE FUNCTION data.review_entry(r data.suggestion_review) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object('ref',coalesce(r.context->>'batch',r.ref),'decisionId',CASE WHEN r.actor IS NOT NULL THEN r.id END,
   'pageCount',r.context->'pageCount','subject',data.review_subject(r),'action',r.action,'reason',r.state,'at',r.at,'actor',r.actor,'until',r.until,'packageId',r.package_id,
   'number',(SELECT p.number FROM data.work_package p WHERE p.workspace_id=r.workspace_id AND p.id=r.package_id)))
$$;

CREATE FUNCTION data.review_task_visible(w uuid,task uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.id=task)
   AND NOT data.withheld_work(w,task)
   AND (app.channel() NOT IN ('agent','chat') OR ARRAY[task] @> (SELECT app.agent_task_scope(w,false)))
   AND NOT EXISTS(SELECT FROM data.data_evidence e WHERE e.workspace_id=w AND e.package_id=task
     AND e.baseline AND (data.review_right(w,e.source) IS NOT TRUE
       OR data.finding_shared(w,e.source,e.keyword_id,e.document_id,e.checked_at) IS NOT TRUE
       OR (e.source IN ('study','answer_lab','comparison') AND data.data_proof(e)->>'state'='withheld')))
   AND NOT EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=task AND e.baseline
     AND (data.review_right(w,'audit') IS NOT TRUE OR data.accessible_audit(w,e.audit_id) IS NOT TRUE))
   AND NOT EXISTS(SELECT FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=task AND e.baseline
     AND (app.module_site('googleSearch',false) IS DISTINCT FROM w OR data.lends_search(w) IS NOT TRUE
       OR NOT EXISTS(
         SELECT FROM data.measurement_source m JOIN app.workspace s ON s.id=w AND s.organization_id=m.organization_id
           AND s.customer_id=m.customer_id
         WHERE m.workspace_id=w AND m.feature='googleSearch' AND m.epoch=app.config('epoch')::uuid
           AND e.binding=data.search_binding(m))))
$$;

CREATE FUNCTION data.review_visible(r data.suggestion_review) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN r.source='audit' THEN app.channel()='app' OR app.grant_allows(r.workspace_id,'audit','read')
   ELSE data.review_right(r.workspace_id,r.source) END
   AND (r.package_id IS NULL OR data.review_task_visible(r.workspace_id,r.package_id))
$$;

CREATE FUNCTION data.review_current(w uuid,refs text[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.review_access(w);
 RETURN (SELECT coalesce(jsonb_agg(data.review_entry(r) ORDER BY r.at DESC,r.id),'[]')
   FROM data.suggestion_review r WHERE r.workspace_id=w AND r.audience=data.review_owner(w)
    AND r.ref=ANY(refs) AND coalesce(r.context->>'batch',r.ref)=r.ref
    AND data.review_visible(r));
END $$;

-- Older runs only have the excerpt and peers matched on the full text.
CREATE FUNCTION data.review_repair_keys(w uuid,a uuid,k text,ids uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH selected AS MATERIALIZED (
   SELECT p.url_id,p.ordinal,p.facts,split_part(k,'_',1) field
   FROM data.audit_page p
   WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=ANY(ids) AND k=ANY(p.issues)
 ), redirects AS (
   SELECT p.url_id,jsonb_agg(DISTINCT jsonb_build_array(x.path,t.url_id)) AS targets
   FROM selected p JOIN data.graph e ON e.workspace_id=w AND e.audit_id=a AND e.src=p.ordinal
   JOIN data.audit_page t ON t.workspace_id=w AND t.audit_id=a AND t.ordinal=e.dst
   CROSS JOIN LATERAL (
     SELECT e.requested AS path UNION ALL SELECT v->>'requested' FROM jsonb_array_elements(e.extra) v
   ) x
   WHERE k='link_redirect' AND x.path IS NOT NULL
   GROUP BY p.url_id,p.facts HAVING count(DISTINCT x.path)=(p.facts#>>'{links,redirected}')::int
 ), repairs AS (
   SELECT p.url_id,CASE
     -- Pages with the same complete set of targets share one repair. All pages whose targets are
     -- not fully stored share another, so a menu link never becomes one suggestion per page.
     -- That group ends with its crawl, so declining it never hides pages found later.
     WHEN k='link_redirect' THEN coalesce(d.targets,jsonb_build_array(a,'open'))
     WHEN k='external_link_broken' THEN coalesce((
       SELECT jsonb_agg(DISTINCT x->'url') FROM jsonb_array_elements(p.facts#>'{external,proof}') x
       WHERE x->>'state'='broken' HAVING count(*)=(p.facts#>>'{external,broken}')::int),jsonb_build_array(a,'open'))
     WHEN k IN ('description_duplicate','title_duplicate') THEN CASE
       WHEN length(p.facts->>field)=(p.facts->'technical'->>(field||'Chars'))::int
         THEN to_jsonb(p.facts->>field)
       WHEN p.facts->'relations' ? (field||'Group') THEN
         jsonb_build_array(a,p.facts->'relations'->(field||'Group'))
       ELSE (
         SELECT jsonb_build_array(least(u.path,peer.path),greatest(u.path,peer.path))
         FROM data.url_ref base JOIN data.url_ref u ON u.workspace_id=w AND u.host=base.host
           AND u.normalization=base.normalization AND u.path=(
             SELECT x->>'path' FROM jsonb_array_elements(p.facts#>'{relations,peers}') x
             WHERE x->'fields' ? field LIMIT 1)
         JOIN data.audit_page q ON q.workspace_id=w AND q.audit_id=a AND q.url_id=u.id AND k=ANY(q.issues)
         CROSS JOIN LATERAL (
           SELECT y->>'path' AS path FROM jsonb_array_elements(q.facts#>'{relations,peers}') y
           WHERE y->'fields' ? field LIMIT 1
         ) peer
         WHERE base.workspace_id=w AND base.id=p.url_id AND p.facts->>field=q.facts->>field)
       END END AS value
   FROM selected p LEFT JOIN redirects d USING(url_id)
 )
 SELECT coalesce(jsonb_object_agg(url_id,data.data_fingerprint(value)) FILTER(WHERE value IS NOT NULL),'{}')
 FROM repairs
$$;

CREATE FUNCTION data.review_repairs(w uuid,a uuid,k text,ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE OR data.review_right(w,'audit') IS NOT TRUE
   OR k NOT IN ('description_duplicate','title_duplicate','link_redirect','external_link_broken')
   OR cardinality(ids)>500 THEN RETURN '{}'; END IF;
 RETURN data.review_repair_keys(w,a,k,ids);
END $$;

-- One statement for all other pages. Only the first decision is shown to readers.
CREATE FUNCTION data.review_bind(head data.suggestion_review,related jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=head.workspace_id; a uuid:=(head.context->>'auditId')::uuid;
 first_id uuid:=(head.context->>'urlId')::uuid; saved integer; examples jsonb; repairs jsonb;
BEGIN
 IF head.rule IN ('description_duplicate','title_duplicate','link_redirect','external_link_broken') THEN
   repairs:=data.review_repair_keys(w,a,head.rule,
     ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(jsonb_build_array(first_id)||related)));
 END IF;
 WITH pages AS MATERIALIZED (
   SELECT p.url_id,u.path,coalesce('https://'||h.name,'')||u.path address,i.n,
     jsonb_build_object('auditId',a,'urlId',p.url_id,'rule',k.rule) finding
   FROM jsonb_array_elements_text(jsonb_build_array(first_id)||related) WITH ORDINALITY i(id,n)
   CROSS JOIN LATERAL (SELECT CASE WHEN head.rule='http_error' AND i.n>1 THEN 'link_broken'
     ELSE head.rule END AS rule) k
   JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.url_id=i.id::uuid
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   JOIN data.url_ref base ON base.workspace_id=w AND base.id=first_id
     AND (base.host=u.host OR head.rule IN ('html_large','http_error','link_broken'))
   JOIN data.audit_page root ON root.workspace_id=w AND root.audit_id=a AND root.url_id=first_id
   LEFT JOIN data.site_host h ON h.workspace_id=w AND h.id=u.host
   WHERE k.rule=ANY(p.issues) AND (i.n=1 OR (p.url_id<>first_id AND CASE
     WHEN head.rule='http_error' THEN root.status>=400 AND EXISTS(
       SELECT FROM data.graph e WHERE e.workspace_id=w AND e.audit_id=a AND e.src=p.ordinal AND e.dst=root.ordinal)
     WHEN head.rule='link_broken' THEN EXISTS(
       SELECT FROM data.graph e JOIN data.graph x ON x.workspace_id=w AND x.audit_id=a AND x.dst=e.dst
       JOIN data.audit_page t ON t.workspace_id=w AND t.audit_id=a AND t.ordinal=e.dst AND t.status>=400
       WHERE e.workspace_id=w AND e.audit_id=a AND e.src=p.ordinal AND x.src=root.ordinal)
     WHEN repairs IS NOT NULL THEN repairs->>p.url_id::text=repairs->>first_id::text
     ELSE true END))
 ), bound AS (
   INSERT INTO data.suggestion_review(workspace_id,audience,ref,id,topic,reading,source,action,state,at,actor,package_id,until,page_key,rule,context)
   SELECT w,head.audience,data.data_fingerprint(jsonb_build_array(head.ref,p.url_id)),gen_random_uuid(),
     data.review_topic(p.finding),data.review_reading(w,p.finding),'audit',head.action,head.state,head.at,
     head.actor,head.package_id,head.until,data.data_fingerprint(jsonb_build_array(p.path)),p.finding->>'rule',
     jsonb_build_object('auditId',a,'urlId',p.url_id,'batch',head.ref,'cluster',head.context->>'cluster')
   FROM pages p WHERE p.n>1 AND data.review_block(w,p.finding) IS NULL
   ON CONFLICT(workspace_id,audience,ref) DO UPDATE SET id=excluded.id,state=excluded.state,at=excluded.at,
     context=excluded.context,reading=excluded.reading,actor=excluded.actor,package_id=excluded.package_id,until=excluded.until
   WHERE suggestion_review.until<=head.at OR suggestion_review.state='wrong_finding'
     OR (suggestion_review.state='planned' AND NOT EXISTS(SELECT FROM data.work_package old
       WHERE old.workspace_id=w AND old.id=suggestion_review.package_id))
   RETURNING ref
 )
 SELECT (SELECT count(*) FROM bound),jsonb_agg(address ORDER BY n) FILTER(WHERE n<=5)
 INTO saved,examples FROM pages;
 IF saved<>jsonb_array_length(related) THEN RAISE insufficient_privilege; END IF;
 UPDATE data.suggestion_review SET context=context||jsonb_build_object('pages',examples)
 WHERE workspace_id=w AND audience=head.audience AND ref=head.ref AND id=head.id;
END $$;

-- The server passes the selection it resolved under the website lock.
CREATE FUNCTION data.review_decide(w uuid,choice jsonb,reason text,task uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.suggestion_review; f jsonb:=choice->'finding'; moment bigint:=billing.now_ms(); path_name text;
 candidates jsonb; support jsonb;
BEGIN
 PERFORM data.review_lock(w);
 IF reason NOT IN ('planned','not_relevant','wrong_finding','later') OR reason IS NULL
   OR (reason='planned')<>(task IS NOT NULL) OR choice->>'ref' !~ '^[0-9a-f]{64}$'
   OR choice->>'action' NOT IN ('fix','improve','recover','write','redirect','checkLinks','earnLinks','answer','compare')
   OR data.review_block(w,f) IS NOT NULL THEN RETURN NULL; END IF;
 IF f ? 'auditId' THEN
   IF choice ? 'related' AND (jsonb_array_length(choice->'related')<1 OR choice->>'cluster' IS NULL
      OR choice->>'action'<>'fix' OR f->>'rule' NOT IN ('viewport_missing','viewport_fixed','language_missing',
      'description_missing','title_missing','heading_missing','hsts_missing','title_multiple','description_multiple',
      'canonical_multiple','heading_multiple','text_encoding','html_large','description_duplicate',
      'title_duplicate','link_broken','http_error','link_redirect','external_link_broken')) THEN RETURN NULL; END IF;
   IF (app.channel()<>'app' AND app.grant_allows(w,'audit','read') IS NOT TRUE)
      OR data.accessible_audit(w,(f->>'auditId')::uuid) IS NOT TRUE THEN RETURN NULL; END IF;
   SELECT u.path INTO path_name FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
    JOIN data.audit a ON a.workspace_id=w AND a.id=p.audit_id
    WHERE p.workspace_id=w AND p.audit_id=(f->>'auditId')::uuid AND p.url_id=(f->>'urlId')::uuid
      AND f->>'rule'=ANY(p.issues) AND a.normalization=1 AND NOT data.action_unverified(f->>'rule',a.rule_version);
   IF NOT FOUND THEN RETURN NULL; END IF;
 ELSE
   IF choice ? 'related' OR data.review_right(w,f->>'source') IS NOT TRUE THEN RETURN NULL; END IF;
   IF task IS NULL THEN
     candidates:=data.task_suggestions(w);
     IF NOT EXISTS(SELECT FROM jsonb_array_elements(candidates) x
       WHERE x->'finding'=f AND x->>'ref'=choice->>'original') THEN RETURN NULL; END IF;
     IF reason='wrong_finding' AND choice ? 'support' THEN
       -- Keep only verified reading keys. The single dismissal also revokes them together.
       SELECT jsonb_agg(data.review_reading(w,i->'finding')) INTO support
       FROM jsonb_array_elements(choice->'support') i
       WHERE data.review_topic(i->'finding')=data.review_topic(f)
         AND data.review_right(w,i#>>'{finding,source}')
         AND EXISTS(SELECT FROM jsonb_array_elements(candidates) x
           WHERE x->'finding'=i->'finding' AND x->'checkedAt'=i->'checkedAt');
       IF jsonb_array_length(support) IS DISTINCT FROM jsonb_array_length(choice->'support')
         OR jsonb_array_length(support)>20 THEN RETURN NULL; END IF;
     END IF;
   END IF;
   IF f->>'source'<>'gap' AND f->>'url' IS NOT NULL THEN
     path_name:=coalesce(nullif(regexp_replace(f->>'url','^https?://[^/]+',''),''),'/');
   END IF;
 END IF;
 IF task IS NOT NULL AND NOT EXISTS(
   SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.id=task AND p.decision IS NULL
    AND p.creator=coalesce('proposer:'||app.caller_grant(),app.config('actor')) AND p.created_at>=floor(extract(epoch FROM transaction_timestamp())*1000)
    AND NOT data.withheld_work(w,p.id)
    AND (EXISTS(SELECT FROM data.data_evidence e WHERE e.workspace_id=w AND e.package_id=p.id AND e.baseline AND e.snapshot=f)
     OR EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=p.id AND e.baseline
        AND e.audit_id::text=f->>'auditId' AND e.snapshot->>'rule'=f->>'rule' AND e.snapshot->>'urlId'=f->>'urlId')))
   THEN RETURN NULL; END IF;
 INSERT INTO data.suggestion_review(workspace_id,audience,ref,id,topic,reading,source,action,state,at,actor,package_id,until,page_key,rule,context)
 SELECT w,data.review_owner(w),choice->>'ref',gen_random_uuid(),data.review_topic(f),data.review_reading(w,f),
   coalesce(f->>'source','audit'),choice->>'action',reason,moment,h.ref,task,
   CASE WHEN reason='later' THEN moment+2419200000 END,
   CASE WHEN path_name IS NOT NULL THEN data.data_fingerprint(jsonb_build_array(path_name)) END,f->>'rule',
   CASE WHEN f ? 'auditId' THEN jsonb_strip_nulls(jsonb_build_object('auditId',f->>'auditId','urlId',f->>'urlId',
     'subject',jsonb_build_object('path',path_name,'rule',f->>'rule'),'cluster',choice->>'cluster',
     'batch',CASE WHEN choice ? 'related' THEN choice->>'ref' END,'pageCount',1+jsonb_array_length(choice->'related')))
   ELSE (data.review_contexts(w,jsonb_build_array(choice))->(choice->>'ref'))
     ||jsonb_strip_nulls(jsonb_build_object('support',support)) END
 FROM jobs.task_holder() h
 ON CONFLICT(workspace_id,audience,ref) DO UPDATE SET id=excluded.id,state=excluded.state,at=excluded.at,
   context=excluded.context,reading=excluded.reading,actor=excluded.actor,package_id=excluded.package_id,until=excluded.until
 WHERE suggestion_review.until<=moment OR suggestion_review.state='wrong_finding'
   OR (suggestion_review.state='planned' AND NOT EXISTS(SELECT FROM data.work_package old
     WHERE old.workspace_id=w AND old.id=suggestion_review.package_id))
 RETURNING * INTO r;
 IF NOT FOUND OR data.review_visible(r) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF choice ? 'related' THEN PERFORM data.review_bind(r,choice->'related'); END IF;
 IF reason='wrong_finding' THEN
   INSERT INTO data.work_dismissal(workspace_id,fingerprint,package_id,code,actor,at,source,source_notified_at,finding_key)
   SELECT w,'review:'||v.ref,v.id,'wrong_finding',v.actor,moment,'source:review',moment,v.reading
   FROM data.suggestion_review v WHERE v.workspace_id=w AND v.audience=r.audience
     AND coalesce(v.context->>'batch',v.ref)=r.ref
   ON CONFLICT(workspace_id,fingerprint) DO UPDATE SET package_id=excluded.package_id,at=moment,
     actor=excluded.actor,finding_key=excluded.finding_key,source_notified_at=moment,revoked_at=NULL;
 END IF;
 UPDATE data.suggestion_review x SET state='answered',until=r.until WHERE x.workspace_id=w AND x.state IN ('open','answered')
   AND x.topic IN (SELECT v.topic FROM data.suggestion_review v WHERE v.workspace_id=w AND v.audience=r.audience
     AND coalesce(v.context->>'batch',v.ref)=r.ref);
 PERFORM app.changed(w);
 RETURN data.review_entry(r);
END $$;

CREATE FUNCTION data.review_undo(w uuid,decision_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE task uuid; chosen data.suggestion_review;
BEGIN
 PERFORM data.review_lock(w);
 SELECT * INTO chosen FROM data.suggestion_review v
 WHERE v.workspace_id=w AND v.audience=data.review_owner(w) AND v.id=decision_id
   AND coalesce(v.context->>'batch',v.ref)=v.ref AND data.review_visible(v) FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','current','items','[]'::jsonb); END IF;
 task:=chosen.package_id;
 IF EXISTS(SELECT FROM data.suggestion_review v WHERE v.workspace_id=w AND v.audience=chosen.audience
   AND v.context->>'batch'=chosen.ref AND (v.source<>chosen.source OR v.package_id IS DISTINCT FROM task
     OR v.context->>'auditId' IS DISTINCT FROM chosen.context->>'auditId')) THEN RAISE insufficient_privilege; END IF;
 IF task IS NOT NULL THEN
   IF data.open_task(w,task) IS NOT TRUE THEN RAISE SQLSTATE 'CF001'; END IF;
   DELETE FROM data.work_package p WHERE p.workspace_id=w AND p.id=task AND p.decision IS NULL
     AND p.received_audit_id IS NULL AND p.assignee IS NULL AND p.approved_by IS NULL
     AND p.confirmed_brief IS NULL AND p.priority='normal' AND p.assignment_changed_at IS NULL
     AND NOT EXISTS(SELECT FROM data.work_brief b WHERE b.workspace_id=w AND b.package_id=task
       AND (b.actor<>'system' OR b.version>1 OR b.agent_id IS NOT NULL))
     AND NOT EXISTS(SELECT FROM data.task_step t WHERE t.workspace_id=w AND t.package_id=task
       AND (t.kind<>'created' OR t.actor NOT IN ('system',chosen.actor)))
     AND NOT EXISTS(SELECT FROM jobs.task_wake q WHERE q.workspace_id=w AND q.package_id=task)
     AND NOT EXISTS(SELECT FROM jobs.agent_run j WHERE j.workspace_id=w AND j.package_id=task)
     AND NOT EXISTS(SELECT FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=task)
     AND NOT EXISTS(SELECT FROM data.company_proposal c WHERE c.workspace_id=w AND c.package_id=task)
     AND NOT EXISTS(SELECT FROM data.impact_measurement m WHERE m.workspace_id=w AND m.package_id=task)
     AND NOT EXISTS(SELECT FROM data.task_link l WHERE l.workspace_id=w AND l.package_id=task)
     AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.package_id=task);
   IF NOT FOUND THEN RAISE SQLSTATE 'CF001'; END IF;
 END IF;
 UPDATE data.work_dismissal d SET revoked_at=billing.now_ms() FROM data.suggestion_review v
 WHERE v.workspace_id=w AND v.audience=chosen.audience AND coalesce(v.context->>'batch',v.ref)=chosen.ref
   AND d.workspace_id=w AND d.fingerprint='review:'||v.ref AND d.package_id=v.id
   AND d.code='wrong_finding' AND d.revoked_at IS NULL;
 WITH removed AS (
   DELETE FROM data.suggestion_review v WHERE v.workspace_id=w AND v.audience=chosen.audience
     AND coalesce(v.context->>'batch',v.ref)=chosen.ref AND v.package_id IS NOT DISTINCT FROM task
   RETURNING v.topic,v.at
 )
 UPDATE data.suggestion_review x SET state='open',until=NULL FROM removed r
 WHERE x.workspace_id=w AND x.state='answered' AND x.topic=r.topic
   AND NOT EXISTS(SELECT FROM data.suggestion_review newer WHERE newer.workspace_id=w AND newer.audience=chosen.audience
     AND newer.topic=r.topic AND newer.at>=r.at AND coalesce(newer.context->>'batch',newer.ref)<>chosen.ref);
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','undone','items','[]'::jsonb);
EXCEPTION WHEN SQLSTATE 'CF001' THEN
 RETURN jsonb_build_object('status','worked','items',jsonb_build_array(data.review_entry(chosen)));
END $$;

-- Keep the existing brief filters. Group examples expire with their audit.
CREATE FUNCTION data.review_brief(b data.work_brief) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE card jsonb:=data.brief_card(b);
BEGIN
 IF NOT EXISTS(SELECT FROM jsonb_array_elements(card#>'{body,evidence}') x
   WHERE x->>'source'='site_audit' AND starts_with(x->>'ref','review:')) THEN RETURN card; END IF;
 IF EXISTS(
   SELECT FROM data.evidence e JOIN data.work_package p ON p.workspace_id=e.workspace_id AND p.id=e.package_id
   JOIN app.workspace s ON s.id=p.workspace_id
   JOIN data.suggestion_review r ON r.workspace_id=s.id AND r.package_id=p.id AND r.context->>'batch'=r.ref
     AND r.audience=data.data_fingerprint(jsonb_build_array(s.organization_id,s.customer_id))
     AND r.state='planned' AND r.context->>'auditId'=e.audit_id::text
   WHERE e.workspace_id=b.workspace_id AND e.package_id=b.package_id AND e.baseline
     AND e.audit_id IS NOT NULL AND e.expires_at>billing.now_ms()
     AND CASE WHEN session_user='cf_worker' THEN p.received_audit_id IS NULL AND NOT data.withheld_work(e.workspace_id,p.id)
       ELSE data.review_task_visible(e.workspace_id,p.id) END
 ) THEN RETURN card; END IF;
 RETURN jsonb_set(card,'{body,evidence}',coalesce((SELECT jsonb_agg(x ORDER BY n)
   FROM jsonb_array_elements(card#>'{body,evidence}') WITH ORDINALITY i(x,n)
   WHERE x->>'source'<>'site_audit' OR NOT starts_with(x->>'ref','review:')),'[]'));
END $$;

-- The original evidence guards scope, comparability and expiry for the whole group.
CREATE FUNCTION data.review_recheck(w uuid,task uuid,a data.audit,original data.evidence,result text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE head data.suggestion_review; remaining integer; missing integer; checked integer;
BEGIN
 SELECT * INTO head FROM data.suggestion_review r WHERE r.workspace_id=w AND r.package_id=task
   AND r.state='planned' AND r.context->>'batch'=r.ref AND r.context->>'auditId'=original.audit_id::text;
 IF NOT FOUND OR result='not_comparable' THEN RETURN result; END IF;
 SELECT count(*),count(*) FILTER(WHERE v.verdict='still_present'),
   count(*) FILTER(WHERE v.verdict IS DISTINCT FROM 'fixed' AND v.verdict IS DISTINCT FROM 'still_present')
 INTO checked,remaining,missing
 FROM data.suggestion_review r
 CROSS JOIN LATERAL data.assess(w,(CASE WHEN r.rule=head.rule THEN original.snapshot
   ELSE data.observation(w,original.audit_id,(r.context->>'urlId')::uuid,r.rule) END)||jsonb_build_object(
   'urlId',r.context->>'urlId','assetRun',original.audit_id),a) v
 WHERE r.workspace_id=w AND r.package_id=task AND r.audience=head.audience AND r.state='planned'
   AND (r.rule=head.rule OR (head.rule='http_error' AND r.rule='link_broken'))
   AND r.context->>'batch'=head.ref AND r.context->>'auditId'=original.audit_id::text;
 IF checked IS DISTINCT FROM (head.context->>'pageCount')::int THEN RETURN 'not_checked'; END IF;
 IF remaining=0 AND (missing>0 OR result<>'fixed' OR a.coverage<>'complete') THEN RETURN 'not_checked'; END IF;
 UPDATE data.suggestion_review SET context=context||jsonb_build_object('remaining',remaining)
 WHERE workspace_id=w AND audience=head.audience AND ref=head.ref AND package_id=task;
 RETURN CASE WHEN remaining>0 THEN 'still_present' ELSE 'fixed' END;
END $$;

DO $$
DECLARE edit record; body text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.task_record(uuid,uuid)',$a$data.brief_card(b)$a$,$b$data.review_brief(b)$b$),
   ('data.run_agenda(uuid,integer)',$a$data.brief_card(b)$a$,$b$data.review_brief(b)$b$),
   ('data.follow_up(uuid,uuid,data.audit)',
     $a$INSERT INTO data.evidence(workspace_id,package_id,audit_id$a$,
     $b$result:=data.review_recheck(w,task,a,original,result);
 INSERT INTO data.evidence(workspace_id,package_id,audit_id$b$),
   ('data.recheck_task(uuid,uuid,data.audit)',
     $a$DECLARE last text; result text;$a$,
     $b$DECLARE last text; result text; previous integer;$b$),
   ('data.recheck_task(uuid,uuid,data.audit)',
     $a$PERFORM data.follow_up(w,task,a);$a$,
     $b$SELECT (r.context->>'remaining')::int INTO previous FROM data.suggestion_review r
     WHERE r.workspace_id=w AND r.package_id=task AND r.context->>'batch'=r.ref;
   PERFORM data.follow_up(w,task,a);$b$),
   ('data.recheck_task(uuid,uuid,data.audit)',
     $a$OR result IS NOT DISTINCT FROM last THEN$a$,
     $b$OR (result IS NOT DISTINCT FROM last AND NOT EXISTS(
     SELECT FROM data.suggestion_review r WHERE r.workspace_id=w AND r.package_id=task
       AND r.context->>'batch'=r.ref AND (r.context->>'remaining')::int IS DISTINCT FROM previous)) THEN$b$)
 ) v(routine,marker,replacement) LOOP
   body:=pg_get_functiondef(edit.routine::regprocedure);
   IF cardinality(string_to_array(body,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.routine; END IF;
   EXECUTE replace(body,edit.marker,edit.replacement);
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION data.read_proofs(w uuid,task uuid)
RETURNS TABLE(package_id uuid,baseline boolean,proof jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.package_id,p.baseline,p.proof||CASE WHEN r.id IS NULL THEN '{}'::jsonb
   ELSE jsonb_build_object('group',jsonb_strip_nulls(jsonb_build_object(
     'pageCount',r.context->'pageCount','pages',r.context->'pages','remaining',r.context->'remaining'))) END
 FROM data.project_proofs(w,task) p LEFT JOIN data.suggestion_review r
   ON p.baseline AND p.proof->>'state'='retained' AND r.workspace_id=w AND r.package_id=p.package_id
   AND r.state='planned' AND r.context->>'batch'=r.ref AND r.audience=data.review_owner(w)
   AND r.context->>'auditId'=p.proof->>'auditId' AND data.review_task_visible(w,p.package_id)
 WHERE NOT data.withheld_work(w,p.package_id)
$$;

CREATE FUNCTION data.review_planned(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.agent_team(w,false);
 RETURN (SELECT coalesce(jsonb_agg(p.id),'[]') FROM data.work_package p
   WHERE p.workspace_id=w AND p.decision IS NULL AND data.lends(w,'actions') AND data.review_task_visible(w,p.id)
    AND (EXISTS(SELECT FROM data.data_evidence e WHERE e.workspace_id=w AND e.package_id=p.id AND e.baseline)
      OR EXISTS(SELECT FROM data.suggestion_review r WHERE r.workspace_id=w AND r.audience=data.review_owner(w)
        AND r.package_id=p.id AND r.state='planned' AND r.source='audit' AND data.review_visible(r))));
END $$;


CREATE FUNCTION data.review_export(w uuid,skip_rows integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.review_access(w);
 RETURN (SELECT coalesce(jsonb_agg(data.review_entry(r.entry) ORDER BY r.at DESC,r.id),'[]')
   FROM (SELECT v AS entry,v.at,v.id FROM data.suggestion_review v WHERE v.workspace_id=w
     AND (v.audience=data.review_owner(w) OR (v.audience=data.review_reader(w) AND v.state='obsolete'))
     AND coalesce(v.context->>'batch',v.ref)=v.ref
     AND data.review_visible(v) ORDER BY v.at DESC,v.id OFFSET greatest(0,skip_rows) LIMIT 500) r);
END $$;

CREATE FUNCTION data.review_archive(w uuid,skip_rows integer,take_rows integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE viewer text;
BEGIN
 PERFORM data.review_access(w);
 viewer:=data.review_reader(w);
 RETURN (WITH entries AS (
   SELECT r.at,r.id,data.review_entry(r) item FROM data.suggestion_review r
   WHERE r.workspace_id=w AND coalesce(r.context->>'batch',r.ref)=r.ref
    AND ((r.audience=data.review_owner(w) AND r.state IN ('not_relevant','later','wrong_finding'))
    OR (r.audience=viewer AND r.state='obsolete' AND NOT EXISTS(
      SELECT FROM data.suggestion_review x WHERE x.workspace_id=w AND x.audience=data.review_owner(w) AND x.ref=r.ref)))
    AND data.review_visible(r)
   UNION ALL
   SELECT coalesce(d.at,p.decided_at),p.id,jsonb_strip_nulls(jsonb_build_object(
    'subject',(SELECT data.review_label(e.snapshot) FROM (
      SELECT x.snapshot FROM data.evidence x WHERE x.workspace_id=w AND x.package_id=p.id AND x.baseline
        AND x.expires_at>billing.now_ms()
      UNION ALL SELECT x.snapshot FROM data.data_evidence x WHERE x.workspace_id=w AND x.package_id=p.id
        AND x.baseline AND data.data_proof(x)->>'state'='retained'
      UNION ALL SELECT x.snapshot FROM data.search_evidence x WHERE x.workspace_id=w AND x.package_id=p.id
        AND x.baseline AND x.expires_at>billing.now_ms()) e LIMIT 1),
    'pageCount',(SELECT r.context->'pageCount' FROM data.suggestion_review r WHERE r.workspace_id=w
      AND r.audience=data.review_owner(w) AND r.package_id=p.id AND r.context->>'batch'=r.ref LIMIT 1),
    'packageId',p.id,'number',p.number,'at',coalesce(d.at,p.decided_at),'actor',coalesce(d.actor,p.decided_by),
    'reason',coalesce(d.code,CASE WHEN p.decided_by='source:recheck' THEN 'obsolete' ELSE 'declined' END),
    'detail',(SELECT t.result FROM data.task_step t WHERE t.workspace_id=w AND t.package_id=p.id
      AND t.actor='source:recheck' AND t.kind='checked' ORDER BY t.seq DESC LIMIT 1)))
   FROM data.work_package p LEFT JOIN data.work_dismissal d
     ON d.workspace_id=w AND d.package_id=p.id AND d.revoked_at IS NULL
   WHERE p.workspace_id=w AND p.decision='declined' AND data.review_task_visible(w,p.id)
 ), page AS (SELECT * FROM entries ORDER BY at DESC,id DESC OFFSET greatest(0,skip_rows) LIMIT least(500,take_rows))
 SELECT jsonb_build_object('total',(SELECT count(*) FROM entries),
  'items',coalesce((SELECT jsonb_agg(item ORDER BY at DESC,id DESC) FROM page),'[]')));
END $$;

CREATE FUNCTION data.review_sources(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE site app.workspace; crawl data.audit; ranks record; links record;
BEGIN
 PERFORM data.review_access(w);
 SELECT * INTO STRICT site FROM app.workspace WHERE id=w AND organization_id=app.config('org')::uuid;
 SELECT a.* INTO crawl FROM data.audit a JOIN jobs.operation j ON j.workspace_id=w AND j.id=a.operation_id
   AND j.organization_id=site.organization_id AND j.customer_id IS NOT DISTINCT FROM site.customer_id AND j.status='completed'
 WHERE a.workspace_id=w AND (app.channel()='app' OR app.grant_allows(w,'audit','read')) AND data.accessible_audit(w,a.id)
 ORDER BY a.checked_at DESC,a.revision DESC LIMIT 1;
 SELECT count(*) n,max(r.observed_at) checked,
   count(*) FILTER(WHERE r.position IS NULL OR r.position NOT BETWEEN 4 AND 20) unconfirmed,
   count(*) FILTER(WHERE r.position BETWEEN 4 AND 20 AND r.landing IS NULL) unverified,
   count(*) FILTER(WHERE r.position BETWEEN 4 AND 20 AND r.landing IS NOT NULL AND data.expiry(r.observed_at)<=billing.now_ms()) stale
 INTO ranks FROM data.keyword k CROSS JOIN LATERAL data.action_rank(w,k.id) r
 WHERE k.workspace_id=w AND k.tracked AND data.review_right(w,'ranking')
   AND data.finding_shared(w,'ranking',k.id,NULL,r.observed_at);
 SELECT count(*) n,max(d.updated_at) checked INTO links FROM data.document d
 WHERE d.workspace_id=w AND d.kind IN ('marketLinks','linkReport') AND data.review_right(w,'link')
   AND data.market_readable(d) AND NOT data.domain_parked(w,d.id)
   AND (app.channel()='app' OR billing.market_permitted(d.workspace_id,d.id,app.channel()));
 RETURN jsonb_build_object('held',jsonb_build_object('unconfirmed',ranks.unconfirmed,'unverified',ranks.unverified,'stale',ranks.stale),
  'sources',jsonb_build_array(
  jsonb_build_object('source','crawl','connected',crawl.id IS NOT NULL,'quantity',coalesce(crawl.pages_checked,0),'checkedAt',crawl.checked_at),
  jsonb_build_object('source','rankings','connected',ranks.n>0,'quantity',ranks.n,'checkedAt',ranks.checked),
  jsonb_build_object('source','backlinks','connected',links.n>0,'quantity',links.n,'checkedAt',links.checked)));
END $$;

-- Latest verified landing page of each measured week. Never fill gaps.
CREATE FUNCTION data.review_weeks(w uuid,refs text[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.review_access(w);
 IF data.review_right(w,'ranking') IS NOT TRUE THEN RETURN '{}'; END IF;
 RETURN (WITH weeks AS (
   SELECT DISTINCT ON (k.id,week_start) data.data_fingerprint(jsonb_build_array('data','ranking',k.id)) ref,
     date_trunc('week',to_timestamp(p.observed_at/1000.0) AT TIME ZONE 'UTC')::date week_start,p.position,data.data_page(r.landing) page
   FROM data.keyword k JOIN app.workspace s ON s.id=k.workspace_id
   CROSS JOIN LATERAL (SELECT h.profile FROM data.rank_latest h
     WHERE h.workspace_id=w AND h.keyword_id=k.id AND (h.profile='' OR h.profile=data.rank_profile())
     ORDER BY h.observed_at DESC,h.profile DESC LIMIT 1) l
   JOIN data.rank_point p ON p.workspace_id=w AND p.keyword_id=k.id AND p.profile=l.profile
     AND p.observed_at BETWEEN billing.now_ms()-4838400000 AND billing.now_ms()
   JOIN data.keyword_reading r ON r.workspace_id=w AND r.keyword_id=k.id AND r.profile=p.profile AND r.kind='serp'
     AND r.observed_at=p.observed_at AND r.position=p.position
   WHERE k.workspace_id=w AND k.tracked AND data.data_fingerprint(jsonb_build_array('data','ranking',k.id))=ANY(refs)
     AND ((r.order_id IS NULL AND r.source<>'provider' AND r.profile='')
       OR (r.profile<>'' AND r.profile=data.rank_profile() AND r.order_id IS NOT NULL AND jobs.keyword_readable(w,r.order_id)))
     AND split_part(data.data_page(r.landing),'/',3)=ANY(data.market_names(s.domain))
     AND data.finding_shared(w,'ranking',k.id,NULL,p.observed_at) AND p.position>0
     AND NOT EXISTS(SELECT FROM data.rank_doubt d WHERE d.workspace_id=w AND d.keyword_id=k.id AND d.profile=p.profile
       AND d.observed_at=p.observed_at AND d.state IN ('checking','open','shallow'))
   ORDER BY k.id,week_start,p.observed_at DESC,l.profile DESC
 ), series AS (
   SELECT ref,jsonb_agg(jsonb_build_object('week',week_start,'page',page,'position',position) ORDER BY week_start) rows
   FROM (SELECT *,row_number() OVER(PARTITION BY ref ORDER BY week_start DESC) n FROM weeks WHERE page IS NOT NULL) x
   WHERE n<=8 GROUP BY ref
 ) SELECT coalesce(jsonb_object_agg(ref,rows),'{}') FROM series);
END $$;

-- Saved page series only. A missing day makes the whole week unknown.
CREATE FUNCTION data.review_page_weeks(w uuid,urls text[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.module_site('googleSearch',false) IS DISTINCT FROM w OR data.lends_search(w) IS NOT TRUE
   OR data.lends(w,'actions') IS NOT TRUE OR app.agents_enabled(app.config('org')::uuid,w) IS NOT TRUE
   THEN RETURN '{}'; END IF;
 RETURN (WITH reports AS MATERIALIZED (
   SELECT data.period_match(s,p.selection)->>'page' page,p.fetched_at,
     data.read_period(w,s.feature,p.binding,p.span,p.selection) report
   FROM data.measurement_source s JOIN app.workspace a ON a.id=w AND a.organization_id=s.organization_id
     AND a.customer_id=s.customer_id
   JOIN data.dashboard_period p ON p.source=s.id AND p.binding=data.period_binding(s)
   WHERE s.workspace_id=w AND s.feature='googleSearch' AND s.provider='gsc'
    AND s.organization_id=app.config('org')::uuid AND s.epoch=app.config('epoch')::uuid
    AND s.failure IS NULL AND p.failure IS NULL AND p.selection->>'group'='page'
    AND p.fetched_at>=s.fetched_at AND data.period_calendar(p,s.snapshot#>>'{current,period,to}')
 ), days AS (
   SELECT DISTINCT ON (page,d->>'date') page,(d->>'date')::date measured,(d->>'clicks')::bigint clicks
   FROM reports CROSS JOIN LATERAL jsonb_array_elements(report#>'{series,current,days}') d
   WHERE page=ANY(urls) AND report->>'stale'='false' AND d->>'clicks' IS NOT NULL
   ORDER BY page,d->>'date',fetched_at DESC
 ), weeks AS (
   SELECT page,date_trunc('week',measured::timestamp)::date monday,sum(clicks) clicks
   FROM days GROUP BY 1,2 HAVING count(*)=7
 ), series AS (
   SELECT page,jsonb_agg(jsonb_build_object('week',monday,'clicks',clicks) ORDER BY monday) points
   FROM (SELECT *,row_number() OVER(PARTITION BY page ORDER BY monday DESC) n FROM weeks) x
   WHERE n<=8 GROUP BY page
 ) SELECT coalesce(jsonb_object_agg(page,points),'{}') FROM series);
END $$;

CREATE FUNCTION data.review_websites(w uuid,urls text[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE targets text[];
BEGIN
 PERFORM data.review_access(w);
 IF data.review_right(w,'link') IS NOT TRUE THEN RETURN '{}'; END IF;
 SELECT data.market_names(s.domain) INTO STRICT targets FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid;
 RETURN (WITH links AS (
   SELECT i->>'to' destination,lower(split_part(split_part(i->>'from','/',3),':',1)) host,
     count(DISTINCT i->>'from') n
   FROM data.backlink_selections(w,targets,to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD')) d
   CROSS JOIN LATERAL jsonb_array_elements(data.domain_items(d.kind,d.body)) i
   WHERE i->>'to'=ANY(urls) AND i->>'from' ~ '^https?://' AND (app.channel()='app' OR billing.market_permitted(d.workspace_id,d.id,app.channel()))
   GROUP BY 1,2
 ), websites AS (
   SELECT destination,jsonb_agg(jsonb_build_object('domain',host,'links',n) ORDER BY n DESC,host) rows
   FROM (SELECT *,row_number() OVER(PARTITION BY destination ORDER BY n DESC,host) pos FROM links WHERE host<>'') x
   WHERE pos<=10 GROUP BY 1
 ) SELECT coalesce(jsonb_object_agg(destination,rows),'{}') FROM websites);
END $$;

DO $$
DECLARE routine text;
BEGIN
 FOREACH routine IN ARRAY ARRAY['data.review_right(uuid,text)','data.review_access(uuid)',
  'data.review_bind(data.suggestion_review,jsonb)','data.review_repair_keys(uuid,uuid,text,uuid[])',
  'data.review_brief(data.work_brief)',
  'data.review_recheck(uuid,uuid,data.audit,data.evidence,text)',
  'data.review_owner(uuid)','data.review_reader(uuid)','data.review_topic(jsonb)','data.review_reading(uuid,jsonb)',
  'data.review_block(uuid,jsonb)','data.review_care(uuid,uuid,uuid,text)','data.review_entry(data.suggestion_review)',
  'data.review_label(jsonb)','data.review_contexts(uuid,jsonb)','data.review_subject(data.suggestion_review)',
  'data.review_task_visible(uuid,uuid)','data.review_visible(data.suggestion_review)'] LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,cf_app,cf_worker,cf_auth',routine);
 END LOOP;
 FOREACH routine IN ARRAY ARRAY['data.review_observe(uuid,bigint,jsonb)','data.review_count(uuid)','data.review_holds(uuid,jsonb)',
  'data.review_current(uuid,text[])','data.review_lock(uuid)','data.review_decide(uuid,jsonb,text,uuid)',
  'data.review_repairs(uuid,uuid,text,uuid[])',
  'data.review_undo(uuid,uuid)','data.review_planned(uuid)','data.review_export(uuid,integer)','data.review_archive(uuid,integer,integer)',
  'data.review_sources(uuid)','data.review_weeks(uuid,text[])','data.review_page_weeks(uuid,text[])','data.review_websites(uuid,text[])'] LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,cf_worker,cf_auth',routine);
   EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO cf_app',routine);
 END LOOP;
END $$;
