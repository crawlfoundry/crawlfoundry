-- What one implemented task brought. The measurement starts by itself, once per
-- task: when a person marks it as done, or when a GitHub change passed its live
-- check. Search Console counts Pacific calendar days and delivers final values
-- after three days, so both windows are fixed days of that calendar:
--   before: 28 days up to the last final day when the change was made
--   after:  28 days from the day after it was confirmed live
-- The days between belong to neither window. A day without a delivery is unknown,
-- never zero.

CREATE FUNCTION data.search_day(at_ms bigint) RETURNS date
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (to_timestamp(at_ms/1000.0) AT TIME ZONE 'America/Los_Angeles')::date
$$;
CREATE FUNCTION data.impact_windows(changed bigint,live bigint) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'before',jsonb_build_object('from',data.search_day(changed)-30,'to',data.search_day(changed)-3),
   'after',jsonb_build_object('from',data.search_day(live)+1,'to',data.search_day(live)+28))
$$;
-- The first moment at which the last day of the later window is final.
CREATE FUNCTION data.impact_due(live bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (extract(epoch FROM (data.search_day(live)+31)::timestamp AT TIME ZONE 'America/Los_Angeles')*1000)::bigint
$$;

-- Pages of this website only, without duplicates, in the given order.
CREATE FUNCTION data.impact_pages(w uuid,urls text[]) RETURNS text[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(array_agg(x.url ORDER BY x.n),'{}') FROM (
   SELECT u.url,min(u.n) AS n FROM unnest(urls) WITH ORDINALITY u(url,n) JOIN app.workspace s ON s.id=w
   WHERE length(u.url)<=1024 AND u.url !~ '[?#@[:space:][:cntrl:]]' AND position(chr(92) IN u.url)=0
     AND regexp_replace(lower(split_part(u.url,'/',3)),'^www\.','')=regexp_replace(s.domain,'^www\.','')
     AND u.url ~ '^https?://[^/]+/'
   GROUP BY u.url ORDER BY min(u.n) LIMIT 50) x
$$;
-- The pages a task is about: first its change proposal, then its own evidence.
CREATE FUNCTION data.task_pages(w uuid,task uuid) RETURNS text[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT found.pages FROM (
   SELECT 1 AS rank,data.impact_pages(w,ARRAY(SELECT p.value->>'url' FROM jsonb_array_elements(
       (SELECT c.instruction->'pages' FROM data.change_proposal c WHERE c.workspace_id=w AND c.package_id=task
         AND c.state IN ('ready','approved') ORDER BY c.created_at DESC LIMIT 1)) WITH ORDINALITY p(value,n) ORDER BY p.n)) AS pages
   UNION ALL
   SELECT 2,data.impact_pages(w,ARRAY(SELECT coalesce(s.origin,'https://'||s.domain)||(e.snapshot->>'path')
     FROM data.evidence e JOIN app.workspace s ON s.id=e.workspace_id
     WHERE e.workspace_id=w AND e.package_id=task AND e.baseline AND e.snapshot IS NOT NULL ORDER BY e.position))
   UNION ALL
   SELECT 3,data.impact_pages(w,ARRAY(SELECT e.snapshot->>'url' FROM data.search_evidence e
     WHERE e.workspace_id=w AND e.package_id=task AND e.baseline AND e.snapshot IS NOT NULL))
   UNION ALL
   SELECT 4,data.impact_pages(w,ARRAY(SELECT e.snapshot->>'url' FROM data.data_evidence e
     WHERE e.workspace_id=w AND e.package_id=task AND e.baseline AND e.snapshot->>'url' IS NOT NULL))
 ) found WHERE cardinality(found.pages)>0 ORDER BY found.rank LIMIT 1),'{}')
$$;

-- Private. Starts or restarts one measurement. A second report changes nothing.
-- The company analysis (company_profile.sql) changes no page and is never measured.
CREATE FUNCTION data.begin_impact(w uuid,task uuid,origin text,changed bigint,live bigint,urls text[]) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE known boolean:=cardinality(urls)>0;
BEGIN
 IF EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.id=task AND p.fingerprint LIKE 'company:profile%') THEN
   RETURN false;
 END IF;
 INSERT INTO data.impact_measurement AS m(workspace_id,package_id,source,changed_at,live_at,due_at,pages,state,reason,next_at,measured_at)
 VALUES(w,task,origin,least(changed,live),live,data.impact_due(live),urls,CASE WHEN known THEN 'measuring' ELSE 'not_measurable' END,
   CASE WHEN known THEN NULL ELSE 'no_pages' END,CASE WHEN known THEN live END,CASE WHEN known THEN NULL ELSE live END)
 ON CONFLICT (workspace_id,package_id) DO UPDATE SET source=EXCLUDED.source,changed_at=EXCLUDED.changed_at,
   live_at=EXCLUDED.live_at,due_at=EXCLUDED.due_at,pages=EXCLUDED.pages,state=EXCLUDED.state,reason=EXCLUDED.reason,
   next_at=EXCLUDED.next_at,measured_at=EXCLUDED.measured_at,before=NULL,after=NULL,before_days=0,after_days=0,
   context=NULL,terms=NULL,before_read_at=NULL,read_at=NULL,failure=NULL,lease=NULL,leased_at=NULL
 WHERE m.state='ended';
 RETURN FOUND;
END $$;
-- Private. The change was taken back: no result, whatever was read so far.
CREATE FUNCTION data.end_impact(w uuid,task uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE data.impact_measurement SET state='ended',reason=NULL,after=NULL,after_days=0,context=NULL,terms=NULL,failure=NULL,
   next_at=NULL,lease=NULL,leased_at=NULL,measured_at=floor(extract(epoch FROM clock_timestamp())*1000)
 WHERE workspace_id=w AND package_id=task AND state IN ('measuring','not_measurable');
 RETURN FOUND;
END $$;

-- Every way to "done" ends in work_package.decision (audit, search and data tasks,
-- API and GitHub). A merge alone proves nothing about the live website, so a
-- running publication waits for its live check.
CREATE FUNCTION data.work_live() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE publication data.repository_publication;
BEGIN
 IF NEW.decision='applied' THEN
   SELECT r.* INTO publication FROM data.repository_publication r JOIN data.change_proposal c ON c.id=r.proposal_id
   WHERE r.workspace_id=NEW.workspace_id AND c.package_id=NEW.id AND r.state IN ('merge_pending','merged','verified')
   ORDER BY r.state='verified',r.expires_at DESC LIMIT 1;
   IF publication.state IS NULL OR publication.state='verified' THEN
     PERFORM data.begin_impact(NEW.workspace_id,NEW.id,CASE WHEN publication.state IS NULL THEN 'manual' ELSE 'github' END,
       NEW.decided_at,coalesce(publication.checked_at,NEW.decided_at),data.task_pages(NEW.workspace_id,NEW.id));
   END IF;
 ELSIF OLD.decision='applied' THEN PERFORM data.end_impact(NEW.workspace_id,NEW.id);
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER work_live AFTER UPDATE OF decision ON data.work_package
 FOR EACH ROW WHEN (NEW.decision IS DISTINCT FROM OLD.decision) EXECUTE FUNCTION data.work_live();
CREATE FUNCTION data.publication_live() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.begin_impact(p.workspace_id,p.id,'github',p.decided_at,NEW.checked_at,data.task_pages(p.workspace_id,p.id))
 FROM data.change_proposal c JOIN data.work_package p ON p.workspace_id=c.workspace_id AND p.id=c.package_id
 WHERE c.workspace_id=NEW.workspace_id AND c.id=NEW.proposal_id AND p.decision='applied';
 RETURN NULL;
END $$;
CREATE TRIGGER publication_live AFTER UPDATE OF state ON data.repository_publication
 FOR EACH ROW WHEN (NEW.state='verified' AND OLD.state<>'verified') EXECUTE FUNCTION data.publication_live();

-- Reading ------------------------------------------------------------------------

-- The one projection for the page, the reports and the reviewing agent.
CREATE FUNCTION data.impact_card(m data.impact_measurement) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('packageId',m.package_id,'source',m.source,'changedAt',m.changed_at,'liveAt',m.live_at,
   'dueAt',m.due_at,'pages',to_jsonb(m.pages),'state',m.state,'reason',m.reason,
   'windows',data.impact_windows(m.changed_at,m.live_at),
   'days',jsonb_build_object('before',m.before_days,'after',m.after_days),
   'before',m.before,'after',m.after,'beforeReadAt',m.before_read_at,'readAt',m.read_at,'failure',m.failure,
   'context',coalesce(m.context,'{"site":null,"lastYear":null}'::jsonb)||jsonb_build_object('others',coalesce((
     SELECT jsonb_agg(o.package_id ORDER BY o.live_at,o.package_id) FROM (SELECT x.package_id,x.live_at
       FROM data.impact_measurement x WHERE x.workspace_id=m.workspace_id AND x.package_id<>m.package_id
         AND x.state<>'ended' AND x.pages && m.pages AND NOT data.withheld_work(x.workspace_id,x.package_id)
         AND data.search_day(x.live_at) BETWEEN data.search_day(m.changed_at)-30 AND data.search_day(m.live_at)+28
       ORDER BY x.live_at,x.package_id LIMIT 20) o),'[]'::jsonb)),
   'terms',m.terms)
$$;
CREATE OR REPLACE FUNCTION data.impact_list(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=data.agent_team(w,false); costs boolean:=app.agent_costs(team,app.config('actor'));
BEGIN
 RETURN coalesce((SELECT jsonb_agg(data.impact_card(m)||jsonb_build_object(
     'agentId',(SELECT b.agent_id FROM data.work_brief b WHERE b.workspace_id=w AND b.package_id=m.package_id
       ORDER BY b.version DESC LIMIT 1),
     'chargedCents',CASE WHEN costs THEN (SELECT coalesce(sum(r.charged_cents),0)
       FROM jobs.agent_run r WHERE r.workspace_id=w AND r.package_id=m.package_id) END)
   ORDER BY m.live_at DESC,m.package_id)
   FROM data.impact_measurement m WHERE m.workspace_id=w AND NOT data.withheld_work(w,m.package_id)),'[]'::jsonb);
END $$;
CREATE FUNCTION data.task_impact(w uuid,task uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.agent_team(w,false);
 IF NOT EXISTS(SELECT FROM data.work_package WHERE workspace_id=w AND id=task) OR data.withheld_work(w,task) THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('packageId',task,'suggested',to_jsonb(data.task_pages(w,task)),
   'measurement',(SELECT data.impact_card(m) FROM data.impact_measurement m WHERE m.workspace_id=w AND m.package_id=task));
END $$;

-- A person confirms the pages, takes the change back or reports it live again.
CREATE FUNCTION data.change_impact(w uuid,task uuid,action_name text,urls text[]) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.work_package; m data.impact_measurement; valid text[];
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 IF data.agent_team(w,true) IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND OR data.withheld_work(w,task) THEN RETURN 'not_found'; END IF;
 IF p.decision IS DISTINCT FROM 'applied' THEN RETURN 'conflict'; END IF;
 SELECT * INTO m FROM data.impact_measurement WHERE workspace_id=w AND package_id=task FOR UPDATE;
 IF action_name='end' THEN
   IF m.state='ended' THEN RETURN 'same'; END IF;
   IF NOT data.end_impact(w,task) THEN RETURN 'conflict'; END IF;
 ELSIF action_name IN ('pages','start') THEN
   valid:=data.impact_pages(w,urls);
   IF cardinality(valid)=0 OR cardinality(valid)<>(SELECT count(DISTINCT u) FROM unnest(urls) u) THEN RETURN 'invalid'; END IF;
   IF action_name='start' THEN
     -- Without a measurement this is a merged change that no live check confirmed.
     IF NOT data.begin_impact(w,task,'manual',CASE WHEN m.package_id IS NULL THEN p.decided_at ELSE at_ms END,at_ms,valid)
     THEN RETURN CASE WHEN m.pages=valid THEN 'same' ELSE 'conflict' END; END IF;
   ELSE
     IF m.state='measuring' AND m.pages=valid THEN RETURN 'same'; END IF;
     UPDATE data.impact_measurement SET pages=valid,state='measuring',reason=NULL,measured_at=NULL,next_at=at_ms,before=NULL,
       after=NULL,before_days=0,after_days=0,context=NULL,terms=NULL,before_read_at=NULL,read_at=NULL,failure=NULL,lease=NULL,leased_at=NULL
     WHERE workspace_id=w AND package_id=task AND (state='measuring' OR reason='no_pages');
     IF NOT FOUND THEN RETURN 'conflict'; END IF;
   END IF;
 ELSE RETURN 'invalid';
 END IF;
 PERFORM app.changed(w);
 RETURN 'changed';
END $$;

-- Reading Search Console ---------------------------------------------------------
-- Only the web server opens Google credentials, in the background and without a
-- session. The Google account must still belong to an active manager.

CREATE FUNCTION data.impact_authority(s data.measurement_source) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(w.access_revision,w.domain,w.id,w.organization_id,w.customer_id,s.id,
   s.provider,s.target,s.fingerprint,i.epoch,g.id,g.incarnation)::text,'UTF8')),'hex')
 FROM app.workspace w JOIN app.organization o ON o.id=w.organization_id CROSS JOIN app.installation i
 JOIN data.google_binding b ON b.source=s.id
 JOIN app.google_account g ON g.id=b.account AND g.organization_id=s.organization_id AND g.provider=s.provider AND g.epoch=s.epoch
 JOIN app.membership owner ON owner.organization_id=g.organization_id AND owner.user_id=g.user_id AND owner.active
   AND owner.incarnation=g.incarnation AND (owner.role IN ('owner','admin') OR owner.level='manage')
 WHERE w.id=s.workspace_id AND w.organization_id=s.organization_id AND w.customer_id=s.customer_id
   AND s.feature='googleSearch' AND s.provider='gsc' AND s.epoch=i.epoch AND i.epoch=app.config('epoch')::uuid
   AND app.agents_enabled(s.organization_id) AND 'googleSearch'=ANY(app.features())
   AND NOT 'googleSearch'=ANY(i.disabled_modules||o.disabled_modules)
$$;
CREATE FUNCTION data.impact_only() RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
END $$;
CREATE FUNCTION data.take_impact(at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m data.impact_measurement; s data.measurement_source; token uuid:=gen_random_uuid();
BEGIN
 PERFORM data.impact_only();
 SELECT x.* INTO m FROM data.impact_measurement x JOIN data.measurement_source c ON c.workspace_id=x.workspace_id
   AND c.feature='googleSearch' AND c.provider='gsc'
 WHERE x.state='measuring' AND x.next_at<=at_ms AND (x.lease IS NULL OR x.leased_at<=at_ms-90000)
   AND data.impact_authority(c) IS NOT NULL AND NOT data.withheld_work(x.workspace_id,x.package_id)
 ORDER BY x.next_at,x.workspace_id,x.package_id LIMIT 1 FOR UPDATE OF x SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO STRICT s FROM data.measurement_source WHERE workspace_id=m.workspace_id AND feature='googleSearch';
 UPDATE data.impact_measurement SET lease=token,leased_at=at_ms WHERE workspace_id=m.workspace_id AND package_id=m.package_id;
 RETURN jsonb_build_object('identity',(SELECT jsonb_build_object('site',w.id,'org',w.organization_id,'customer',w.customer_id,
     'domain',w.domain,'actor',(SELECT g.user_id FROM data.google_binding b JOIN app.google_account g ON g.id=b.account WHERE b.source=s.id)) FROM app.workspace w WHERE w.id=m.workspace_id),
   'id',s.id,'provider',s.provider,'target',s.target,'sealed',s.sealed,
   'google',(SELECT jsonb_build_object('id',g.id,'sealed',g.sealed) FROM data.google_binding b
     JOIN app.google_account g ON g.id=b.account WHERE b.source=s.id),
   'packageId',m.package_id,'pages',to_jsonb(m.pages),'windows',data.impact_windows(m.changed_at,m.live_at),
   'lease',token,'stamp',data.impact_authority(s));
END $$;
CREATE FUNCTION data.continue_impact(w uuid,task uuid,token uuid,stamp text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.impact_only();
 RETURN EXISTS(SELECT FROM data.impact_measurement m JOIN data.measurement_source s ON s.workspace_id=m.workspace_id
     AND s.feature='googleSearch'
   WHERE m.workspace_id=w AND m.package_id=task AND m.lease=token AND m.state='measuring' AND data.impact_authority(s)=stamp);
END $$;
-- 28 days in both windows make a result. Four weeks after the due date the
-- missing days will not arrive any more. A lost connection never ends a
-- measurement: Google keeps 16 months, so it is filled once access is back.
CREATE FUNCTION data.finish_impact(w uuid,task uuid,token uuid,stamp text,reading jsonb,issue text,at_ms bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m data.impact_measurement; days_before integer; days_after integer; outcome text; first_read boolean;
BEGIN
 IF (issue IS NULL)=(reading IS NULL) OR issue NOT IN ('access','unavailable','invalid','quota','mismatch','setup','empty')
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM data.impact_measurement WHERE workspace_id=w AND package_id=task FOR UPDATE;
 IF NOT data.continue_impact(w,task,token,stamp) THEN RETURN 'gone'; END IF;
 SELECT * INTO STRICT m FROM data.impact_measurement WHERE workspace_id=w AND package_id=task;
 IF issue IS NOT NULL THEN
   UPDATE data.impact_measurement SET failure=issue,next_at=at_ms+21600000,lease=NULL,leased_at=NULL
   WHERE workspace_id=w AND package_id=task;
   RETURN 'failed';
 END IF;
 days_before:=(reading#>>'{before,days}')::integer; days_after:=(reading#>>'{after,days}')::integer;
 outcome:=CASE WHEN days_before=28 AND days_after=28 THEN 'done'
   WHEN at_ms>=m.due_at+2419200000 THEN 'not_measurable' ELSE 'measuring' END;
 first_read:=m.before_read_at IS NULL AND days_before>0;
 UPDATE data.impact_measurement SET state=outcome,reason=CASE WHEN outcome='not_measurable' THEN 'missing_days' END,
   before=nullif(reading#>'{before,metrics}','null'::jsonb),after=nullif(reading#>'{after,metrics}','null'::jsonb),
   before_days=days_before,after_days=days_after,context=reading->'context',
   terms=CASE WHEN outcome='done' THEN nullif(reading->'terms','null'::jsonb) END,
   before_read_at=CASE WHEN first_read THEN at_ms ELSE m.before_read_at END,read_at=at_ms,failure=NULL,lease=NULL,leased_at=NULL,
   measured_at=CASE WHEN outcome<>'measuring' THEN at_ms END,
   -- Daily while days arrive, and right when the last day is final.
   next_at=CASE WHEN outcome='measuring' THEN CASE WHEN m.due_at>at_ms THEN least(at_ms+86400000,m.due_at) ELSE at_ms+86400000 END END
 WHERE workspace_id=w AND package_id=task;
 -- Interim values do not invalidate what a person is doing on the website.
 IF first_read OR outcome<>'measuring' THEN PERFORM data.agent_touch(w); END IF;
 RETURN outcome;
END $$;

-- The reviewing agent reads the same results for its own website.
CREATE FUNCTION data.evidence_impact(w uuid,target_url text,n integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('kind','impact','note','Compares two periods. It does not prove a cause. Only state done is a result.',
   'connected',EXISTS(SELECT FROM data.measurement_source s WHERE s.workspace_id=w AND data.impact_authority(s) IS NOT NULL),
   'rows',coalesce((SELECT jsonb_agg(data.impact_card(x) ORDER BY x.live_at DESC,x.package_id)
     FROM (SELECT * FROM data.impact_measurement m WHERE m.workspace_id=w AND NOT data.withheld_work(w,m.package_id)
       AND (target_url IS NULL OR m.pages && data.url_variants(ARRAY[target_url]))
       ORDER BY m.live_at DESC,m.package_id LIMIT n) x),'[]'::jsonb))
$$;
DO $$
DECLARE source text:=pg_get_functiondef('data.agent_evidence(uuid,integer,text,text,text,integer)'::regprocedure);
 marker constant text:='WHEN ''domain_profile'' THEN data.evidence_domain(r.workspace_id,n)';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected agent evidence'; END IF;
 EXECUTE replace(source,marker,marker||E'\n   WHEN ''impact'' THEN data.evidence_impact(r.workspace_id,target_url,n)');
END $$;

-- Scheduled reports read the results that became final in their period, each one once.
CREATE FUNCTION data.report_impact(w uuid,lo bigint,hi bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('state',c.card->'state','readAt',c.card->'readAt','before',c.card->'before',
   'after',c.card->'after') ORDER BY m.read_at,m.package_id),'[]'::jsonb)
 FROM data.impact_measurement m CROSS JOIN LATERAL (SELECT data.impact_card(m) AS card) c
 WHERE m.workspace_id=w AND m.state='done' AND m.read_at>=lo AND m.read_at<hi AND NOT data.withheld_work(w,m.package_id)
$$;
DO $$
DECLARE source text:=pg_get_functiondef('app.report_edition_parts(uuid)'::regprocedure);
 marker constant text:='''work'',(SELECT coalesce(jsonb_agg(w.item';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected report parts'; END IF;
 EXECUTE replace(source,marker,'''impact'',CASE WHEN ''googleSearch''=ANY(enabled) THEN data.report_impact(s.id,lo,hi) ELSE ''[]''::jsonb END,
  '||marker);
END $$;

-- The former path had no caller for its start and compared any stored period
-- inside the window, for example 7 days with 28.
DROP FUNCTION data.record_live(uuid,uuid,text[],jsonb);
DROP FUNCTION data.measure_due(bigint,integer);
DROP FUNCTION data.complete_measurement(uuid,uuid,text,jsonb,jsonb,bigint);
DROP FUNCTION data.measure_search(uuid,text[],bigint,bigint);

-- Tasks finished before this version. Google keeps 16 months, so their windows
-- can still be read. A second run changes nothing.
SELECT data.begin_impact(p.workspace_id,p.id,CASE WHEN r.checked_at IS NULL THEN 'manual' ELSE 'github' END,p.decided_at,
  coalesce(r.checked_at,p.decided_at),data.task_pages(p.workspace_id,p.id))
FROM data.work_package p LEFT JOIN LATERAL (SELECT x.state,x.checked_at FROM data.repository_publication x
  JOIN data.change_proposal c ON c.id=x.proposal_id WHERE x.workspace_id=p.workspace_id AND c.package_id=p.id
    AND x.state IN ('merge_pending','merged','verified') ORDER BY (x.state='verified') DESC LIMIT 1) r ON true
WHERE p.decision='applied' AND p.decided_at>(extract(epoch FROM now())*1000)::bigint-450::bigint*86400000
  AND (r.state IS NULL OR r.state='verified');

REVOKE ALL ON FUNCTION data.search_day(bigint),data.impact_windows(bigint,bigint),data.impact_due(bigint),
 data.impact_pages(uuid,text[]),data.task_pages(uuid,uuid),data.begin_impact(uuid,uuid,text,bigint,bigint,text[]),
 data.end_impact(uuid,uuid),data.work_live(),data.publication_live(),data.impact_card(data.impact_measurement),
 data.impact_authority(data.measurement_source),data.impact_only(),data.evidence_impact(uuid,text,integer),
 data.report_impact(uuid,bigint,bigint),
 data.task_impact(uuid,uuid),data.change_impact(uuid,uuid,text,text[]),data.take_impact(bigint),
 data.continue_impact(uuid,uuid,uuid,text),data.finish_impact(uuid,uuid,uuid,text,jsonb,text,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.task_impact(uuid,uuid),data.change_impact(uuid,uuid,text,text[]),data.take_impact(bigint),
 data.continue_impact(uuid,uuid,uuid,text),data.finish_impact(uuid,uuid,uuid,text,jsonb,text,bigint) TO cf_app;
