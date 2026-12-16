-- Keep Search Console evidence out of the audit reader grant. The application
-- cannot select these rows or write a snapshot, even for an authorized site.
ALTER TABLE data.search_evidence FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.search_evidence TO cf_migrate USING (true) WITH CHECK(true);
CREATE UNIQUE INDEX one_search_original ON data.search_evidence(workspace_id,package_id) WHERE baseline;
CREATE FUNCTION data.audit_package(w uuid, task uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.permits(w,false) AND EXISTS(
   SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=task AND e.baseline)
$$;
CREATE POLICY audit_reader ON data.work_package AS RESTRICTIVE FOR SELECT TO cf_app
 USING (data.audit_package(workspace_id,id));

-- The account owner must still have management rights to this site. Viewing an
-- existing measurement never grants access to the owner's Google credentials.
-- This identifier survives a new cutoff but not a transfer or reconnection.
CREATE FUNCTION data.search_binding(s data.measurement_source) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(s.workspace_id,s.organization_id,s.customer_id,
   s.epoch,s.id,s.fingerprint,s.target,g.id,g.incarnation)::text,'UTF8')),'hex')
 FROM data.google_binding b JOIN app.google_account g ON g.id=b.account
 JOIN app.membership m ON m.organization_id=g.organization_id AND m.user_id=g.user_id
   AND m.active AND m.incarnation=g.incarnation AND (m.role IN ('owner','admin') OR m.level='manage')
 CROSS JOIN LATERAL app.authority(g.user_id,s.workspace_id) a
 WHERE b.source=s.id AND g.provider='gsc' AND g.epoch=s.epoch AND g.organization_id=s.organization_id
   AND a.site=s.workspace_id AND a.org=s.organization_id AND a.customer=s.customer_id AND a.writable
   AND s.provider='gsc' AND s.epoch=app.config('epoch')::uuid AND s.created_at<=s.fetched_at
   AND coalesce(s.failure,'') NOT IN ('access','mismatch','setup')
$$;

-- Disconnecting a source or withdrawing the binding also erases the retained
-- measurements. Keep the opaque package and deletion receipt paths intact.
CREATE FUNCTION data.clear_search_work() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE site uuid;
BEGIN
 IF TG_TABLE_NAME='google_binding' THEN
   SELECT s.workspace_id INTO site FROM data.measurement_source s WHERE s.id=OLD.source AND s.provider='gsc';
 ELSIF OLD.provider='gsc' AND (TG_OP='DELETE' OR
   (OLD.id,OLD.epoch,OLD.workspace_id,OLD.organization_id,OLD.customer_id,OLD.target,OLD.fingerprint)
   IS DISTINCT FROM (NEW.id,NEW.epoch,NEW.workspace_id,NEW.organization_id,NEW.customer_id,NEW.target,NEW.fingerprint)) THEN
   site:=OLD.workspace_id;
 END IF;
 IF site IS NOT NULL THEN
   UPDATE data.search_evidence SET snapshot=NULL WHERE workspace_id=site AND snapshot IS NOT NULL;
 END IF;
 RETURN coalesce(NEW,OLD);
END $$;
CREATE TRIGGER clear_search_work BEFORE DELETE OR UPDATE OF id,epoch,workspace_id,organization_id,customer_id,target,fingerprint
 ON data.measurement_source FOR EACH ROW EXECUTE FUNCTION data.clear_search_work();
CREATE TRIGGER revoke_search_work BEFORE DELETE ON data.google_binding FOR EACH ROW EXECUTE FUNCTION data.clear_search_work();

-- An assignment binds one active membership incarnation, not an email address.
CREATE FUNCTION data.work_members(w uuid)
RETURNS TABLE(id uuid, name text, mine boolean, manager boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT m.incarnation,u.name,m.user_id=app.config('actor'),m.role IN ('owner','admin') OR m.level='manage'
 FROM app.membership m JOIN auth."user" u ON u.id=m.user_id
 CROSS JOIN LATERAL app.authority(m.user_id,w) a
 WHERE m.active AND m.organization_id=app.config('org')::uuid AND a.org=m.organization_id AND a.writable
$$;
CREATE FUNCTION data.work_team(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('workspaceId',w,'members',coalesce((
   SELECT jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY name,id)
   FROM data.work_members(w) WHERE app.preferences(w)->>'canManage'='true'),'[]'))
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false)
$$;

-- Read the original and the latest observation. The outcome compares just the
-- named metric. It is never a statement about a technical fix or its cause.
CREATE FUNCTION data.search_proof(e data.search_evidence, original data.search_evidence) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('evidenceId',e.id,'expiresAt',e.expires_at)||
   CASE WHEN e.snapshot IS NULL OR original.snapshot IS NULL OR least(e.expires_at,original.expires_at)<=extract(epoch FROM statement_timestamp())*1000
   THEN jsonb_build_object('state','expired')
   ELSE jsonb_build_object('state','retained','checkedAt',e.checked_at,'snapshot',e.snapshot,
      'outcome',CASE WHEN e.baseline THEN 'baseline' WHEN change=0 THEN 'unchanged'
        WHEN (change>0)=(original.snapshot->>'criterion'='clicks') THEN 'improved' ELSE 'worse' END)
   END
 FROM (SELECT (e.snapshot->'values'->>(original.snapshot->>'criterion'))::numeric-
             (original.snapshot->'values'->>(original.snapshot->>'criterion'))::numeric AS change) d
 WHERE e.id IS NOT NULL AND e.binding=original.binding
$$;
CREATE FUNCTION data.work_context(w uuid, task uuid)
RETURNS TABLE(package_id uuid,assignment jsonb,search jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH people AS MATERIALIZED (SELECT * FROM data.work_members(w)),
 live AS (SELECT data.search_binding(s) AS binding FROM data.measurement_source s
   WHERE s.workspace_id=w AND s.feature='googleSearch' AND s.organization_id=app.config('org')::uuid
   AND app.module_site('googleSearch',false)=w)
 SELECT p.id,jsonb_build_object('name',m.name,'mine',coalesce(m.mine,false),'approvedBy',r.name,
     'approvedAt',CASE WHEN r.id IS NOT NULL THEN p.approved_at END),
   CASE WHEN b.id IS NOT NULL THEN jsonb_build_object('createdAt',p.created_at,'decision',p.decision,
      'decidedAt',p.decided_at,'before',data.search_proof(b,b),'after',data.search_proof(f.observation,b)) END
 FROM data.work_package p
 LEFT JOIN people m ON m.id=p.assignee
 LEFT JOIN people r ON r.id=p.approved_by AND r.manager
 LEFT JOIN data.search_evidence b ON b.workspace_id=w AND b.package_id=p.id AND b.baseline
 LEFT JOIN LATERAL (SELECT e AS observation FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=p.id
     AND NOT e.baseline ORDER BY checked_at DESC LIMIT 1) f ON true
 WHERE p.workspace_id=w AND (task IS NULL OR p.id=task) AND p.assignee IS NOT NULL
   AND (b.id IS NULL OR b.binding=(SELECT binding FROM live))
   AND session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false)
$$;

-- The browser identifies an existing row, never its metrics. A follow-up reads
-- the same site, binding, URL, optional query and span from the frozen baseline.
CREATE FUNCTION data.search_values(item jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('clicks',item->'clicks','impressions',item->'impressions','position',item->'position')
 WHERE jsonb_typeof(item->'clicks')='number' AND jsonb_typeof(item->'impressions')='number'
   AND jsonb_typeof(item->'position') IN ('number','null')
$$;
CREATE FUNCTION data.save_search_work(w uuid, task uuid, choice jsonb, expected integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 s data.measurement_source; site app.workspace; original data.search_evidence; current_task data.work_package;
 source_key text; measured bigint; moment bigint; span_days integer; selection jsonb; subject jsonb;
 report jsonb; breakdown jsonb; rows_json jsonb; item jsonb; prior jsonb; values_now jsonb;
 start_day date; end_day date; criterion text; page text; term text; group_name text; frozen jsonb; ref text;
BEGIN
 PERFORM app.lock_module(w,'googleSearch');
 SELECT * INTO STRICT site FROM app.workspace WHERE id=w AND organization_id=app.config('org')::uuid;
 SELECT * INTO s FROM data.measurement_source WHERE workspace_id=w AND organization_id=site.organization_id
   AND customer_id=site.customer_id AND feature='googleSearch' FOR SHARE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 source_key:=data.search_binding(s);
 IF source_key IS NULL THEN RETURN 'not_found'; END IF;
 moment:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF s.failure IS NOT NULL OR s.fetched_at>moment OR s.fetched_at<=moment-86400000 THEN RETURN 'conflict'; END IF;
 IF task IS NULL THEN
   selection:=choice->'selection';
   span_days:=(choice->>'span')::integer;
   subject:=data.period_match(s,selection);
   IF subject->>'page' IS NULL OR data.period_binding(s) IS DISTINCT FROM choice->>'key' OR expected IS NOT NULL
      OR (selection ? 'saved' AND selection#>'{saved,span}' IS DISTINCT FROM choice->'span') THEN RETURN 'conflict'; END IF;
   page:=subject->>'page'; term:=subject->>'query';
 ELSE
   SELECT * INTO original FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=task
     AND e.baseline AND e.binding=source_key;
   IF NOT FOUND THEN RETURN 'not_found'; END IF;
   IF original.snapshot IS NULL OR original.expires_at<=moment THEN RETURN 'detail_expired'; END IF;
   SELECT * INTO STRICT current_task FROM data.work_package WHERE workspace_id=w AND id=task;
   IF current_task.decision IS DISTINCT FROM 'applied' OR site.revision IS DISTINCT FROM expected OR choice IS NOT NULL
      THEN RETURN 'conflict'; END IF;
   span_days:=(original.snapshot->>'span')::integer;
   criterion:=original.snapshot->>'criterion';
   page:=original.snapshot->>'url'; term:=original.snapshot->>'query';
 END IF;
 IF span_days IS NULL OR span_days NOT IN (7,28,30,60,90,180,365,480) OR
    NOT (starts_with(page,'https://'||site.domain||'/') OR starts_with(page,'http://'||site.domain||'/'))
    OR (site.origin IS NOT NULL AND NOT starts_with(page,site.origin||'/'))
    OR page ~ '[?#@[:space:][:cntrl:]]' OR position(chr(92) in page)>0
    OR (CASE WHEN starts_with(s.target,'sc-domain:') THEN
       right('.'||site.domain,length(substr(s.target,11))+1)<>'.'||substr(s.target,11)
       ELSE NOT starts_with(page,s.target) END)
    THEN RETURN 'conflict'; END IF;
 group_name:=CASE WHEN term IS NULL THEN 'page' ELSE 'queryPage' END;
 end_day:=(s.snapshot#>>'{current,period,to}')::date;
 start_day:=CASE WHEN span_days IN (7,28) THEN end_day+1-span_days
   ELSE ((end_day+1)-make_interval(months=>CASE span_days WHEN 365 THEN 12 ELSE span_days/30 END))::date END;
 IF (task IS NULL AND NOT selection ? 'saved') OR (task IS NOT NULL AND
     s.snapshot#>>'{current,period,from}'=start_day::text) THEN
   report:=s.snapshot; breakdown:=report; measured:=s.fetched_at;
 ELSE
   SELECT p.series,p.series->'breakdown',p.fetched_at INTO report,breakdown,measured
   FROM data.dashboard_period p WHERE p.source=s.id AND p.binding=data.period_binding(s) AND p.span=span_days
     AND p.selection='{}'::jsonb AND p.failure IS NULL AND p.fetched_at BETWEEN s.fetched_at AND moment
     AND data.period_calendar(p,end_day::text)
     AND (task IS NOT NULL OR choice#>'{selection,saved,at}'=to_jsonb(p.fetched_at));
   IF NOT FOUND THEN RETURN 'conflict'; END IF;
 END IF;
 IF report->>'kind' IS DISTINCT FROM 'search' OR breakdown IS NULL OR
    report#>'{current,period}' IS DISTINCT FROM jsonb_build_object('from',start_day,'to',end_day) OR
    report->'current' ? 'availableFrom' OR end_day>=(to_timestamp(measured/1000.0) AT TIME ZONE 'America/Los_Angeles')::date
    OR breakdown->'unavailable' ? group_name OR breakdown->'limited' ? group_name
    OR (breakdown->>'partial'='true' AND breakdown->>'totals' IS DISTINCT FROM 'direct')
   THEN RETURN 'conflict'; END IF;
 rows_json:=CASE WHEN term IS NULL THEN breakdown#>'{groups,page}' ELSE breakdown->'queryPages' END;
 -- A query-only list cannot prove where the query landed. Missing or duplicate
 -- rows are not observations, including when a page drops out of the top list.
 SELECT CASE WHEN count(*)=1 THEN jsonb_agg(r)->0 END INTO item FROM jsonb_array_elements(rows_json) r
 WHERE r->>'name'=coalesce(term,page) AND (term IS NULL OR r->>'page'=page);
 values_now:=data.search_values(item);
 IF values_now IS NULL THEN RETURN 'conflict'; END IF;
 IF task IS NULL THEN
   IF choice->'period' IS DISTINCT FROM report#>'{current,period}' OR breakdown->'unavailable' ? 'previous'
      OR report->'previous' ? 'availableFrom' OR report#>'{previous,period}' IS DISTINCT FROM
       jsonb_build_object('from',start_day-(end_day-start_day+1),'to',start_day-1)
      OR data.search_values(item->'previous') IS NULL THEN RETURN 'conflict'; END IF;
   prior:=jsonb_build_object('period',report#>'{previous,period}','values',data.search_values(item->'previous'));
   IF (item->>'clicks')::bigint < (item#>>'{previous,clicks}')::bigint THEN criterion:='clicks';
   ELSIF (item->>'position')::numeric > (item#>>'{previous,position}')::numeric THEN criterion:='position';
   ELSE RETURN 'conflict'; END IF;
 ELSE
   IF measured<=current_task.decided_at OR measured<=original.checked_at
     OR start_day<=(to_timestamp(current_task.decided_at/1000.0) AT TIME ZONE 'America/Los_Angeles')::date
     OR start_day<=(original.snapshot#>>'{period,to}')::date
     OR end_day-start_day<>(original.snapshot#>>'{period,to}')::date-(original.snapshot#>>'{period,from}')::date
     OR values_now->>criterion IS NULL OR EXISTS(
       SELECT FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=task
         AND (e.checked_at>=measured OR (e.snapshot#>>'{period,to}')::date>=end_day))
     THEN RETURN 'conflict'; END IF;
   IF (SELECT count(*) FROM data.search_evidence WHERE workspace_id=w AND package_id=task)>=33
     THEN RETURN 'limit_reached'; END IF;
 END IF;
 frozen:=jsonb_build_object('url',page,'query',term,'criterion',criterion,'span',span_days,
   'period',report#>'{current,period}','values',values_now,'previous',prior);
 IF task IS NULL THEN
   ref:=encode(sha256(convert_to(jsonb_build_array('gsc',source_key,page,term,span_days,start_day,end_day)::text,'UTF8')),'hex');
   SELECT id INTO task FROM data.work_package WHERE workspace_id=w AND fingerprint=ref;
   IF FOUND THEN RETURN task::text; END IF;
   IF (SELECT count(*) FROM data.work_package WHERE workspace_id=w)>=100 THEN RETURN 'limit_reached'; END IF;
   INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at,assignee)
    SELECT w,app.config('actor'),ref,moment,id FROM data.work_members(w) WHERE mine RETURNING id INTO STRICT task;
 END IF;
 INSERT INTO data.search_evidence(workspace_id,package_id,baseline,checked_at,expires_at,binding,snapshot)
 VALUES(w,task,original.id IS NULL,measured,data.expiry(measured),source_key,frozen);
 PERFORM app.changed(w);
 RETURN task::text;
EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow OR numeric_value_out_of_range
  THEN RETURN 'conflict';
END $$;

-- Assigned work requires an explicit approval from a current manager. A
-- reassignment clears the old approval, even when both members can edit.
CREATE FUNCTION data.change_work(w uuid, task uuid, action_name text, member_id uuid, expected integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p data.work_package; b data.search_evidence; manager uuid; moment bigint; revision_no integer;
BEGIN
 IF app.permits(w,true) IS NOT TRUE OR task IS NULL OR action_name IS NULL
    OR action_name NOT IN ('assign','approve','applied','declined') THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=task) THEN
   PERFORM app.lock_module(w,'googleSearch');
 END IF;
 IF action_name IN ('assign','approve') THEN PERFORM app.lock_management(w,false);
 ELSE PERFORM data.lock_site(w); END IF;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 SELECT revision INTO revision_no FROM app.workspace WHERE id=w;
 moment:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT * INTO b FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=task AND e.baseline;
 IF FOUND THEN
   IF b.binding IS DISTINCT FROM (SELECT data.search_binding(s) FROM data.measurement_source s
     WHERE s.workspace_id=w AND s.feature='googleSearch' AND s.organization_id=app.config('org')::uuid)
     THEN RETURN 'not_found'; END IF;
   IF b.snapshot IS NULL OR b.expires_at<=moment THEN RETURN 'detail_expired'; END IF;
 ELSIF NOT EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=task AND e.baseline
    AND e.expires_at>moment AND e.snapshot IS NOT NULL) THEN RETURN 'detail_expired'; END IF;
 IF p.decision=action_name THEN RETURN task::text; END IF;
 IF p.decision IS NOT NULL OR ((expected IS NOT NULL OR p.assignee IS NOT NULL OR action_name IN ('assign','approve'))
    AND revision_no IS DISTINCT FROM expected) THEN RETURN 'conflict'; END IF;
 SELECT m.id INTO manager FROM data.work_members(w) m WHERE m.mine AND m.manager;
 IF action_name='assign' THEN
   IF NOT EXISTS(SELECT FROM data.work_members(w) WHERE id=member_id) THEN RETURN 'not_found'; END IF;
   IF p.assignee=member_id THEN RETURN task::text; END IF;
   UPDATE data.work_package SET assignee=member_id,approved_by=NULL,approved_at=NULL WHERE workspace_id=w AND id=task;
 ELSIF action_name='approve' THEN
   IF manager IS NULL OR NOT EXISTS(SELECT FROM data.work_members(w) WHERE id=p.assignee) THEN RETURN 'conflict'; END IF;
   IF EXISTS(SELECT FROM data.work_members(w) m WHERE m.manager AND m.id=p.approved_by) THEN RETURN task::text; END IF;
   UPDATE data.work_package SET approved_by=manager,approved_at=moment WHERE workspace_id=w AND id=task;
 ELSE
   IF p.assignee IS NOT NULL THEN
     IF NOT EXISTS(SELECT FROM data.work_members(w) WHERE id=p.assignee AND mine)
        AND NOT (action_name='declined' AND manager IS NOT NULL) THEN RAISE insufficient_privilege; END IF;
     IF action_name='applied' AND NOT EXISTS(SELECT FROM data.work_members(w) m WHERE m.manager AND m.id=p.approved_by)
       THEN RETURN 'conflict'; END IF;
   END IF;
   UPDATE data.work_package SET decision=action_name,decided_at=moment,decided_by=app.config('actor')
   WHERE workspace_id=w AND id=task;
 END IF;
 PERFORM app.changed(w);
 RETURN task::text;
END $$;
CREATE OR REPLACE FUNCTION data.decide_package(w uuid,task uuid,choice text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF choice NOT IN ('applied','declined') OR choice IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN data.change_work(w,task,choice,NULL,NULL);
END $$;

CREATE OR REPLACE FUNCTION data.sweep() RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE site uuid; now_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 DELETE FROM data.local_import WHERE expires_at<=now_ms;
 FOR site IN SELECT w.id FROM app.workspace w WHERE
   EXISTS (SELECT FROM data.search_evidence e WHERE e.workspace_id=w.id AND e.snapshot IS NOT NULL AND e.expires_at<=now_ms)
   OR EXISTS (SELECT FROM data.evidence e WHERE e.workspace_id=w.id AND e.audit_id IS NOT NULL AND e.expires_at<=now_ms)
   OR EXISTS (SELECT FROM data.audit_page p JOIN data.audit r ON r.workspace_id=p.workspace_id AND r.id=p.audit_id
      WHERE p.workspace_id=w.id AND data.expiry(r.checked_at)<=now_ms)
   ORDER BY w.id LIMIT 5 FOR UPDATE SKIP LOCKED LOOP
   UPDATE data.search_evidence SET snapshot=NULL WHERE workspace_id=site AND expires_at<=now_ms AND snapshot IS NOT NULL;
   PERFORM data.compact(site);
   UPDATE app.workspace SET revision=revision+1 WHERE id=site;
   PERFORM pg_notify('cf_changes','');
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION data.audit_package(uuid,uuid),data.search_binding(data.measurement_source),data.search_values(jsonb),
 data.clear_search_work(),data.work_members(uuid),data.work_team(uuid),data.search_proof(data.search_evidence,data.search_evidence),
 data.work_context(uuid,uuid),data.save_search_work(uuid,uuid,jsonb,integer),data.change_work(uuid,uuid,text,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.audit_package(uuid,uuid),data.work_team(uuid),data.work_context(uuid,uuid),
 data.save_search_work(uuid,uuid,jsonb,integer),data.change_work(uuid,uuid,text,uuid,integer) TO cf_app;
