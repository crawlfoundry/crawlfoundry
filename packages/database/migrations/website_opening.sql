-- Site Audit, Search Console and visitors for connections (ADR 0020). '' opens what has no
-- module: stored audits, settings, files and the trash.
INSERT INTO app.grant_opening(area,need,feature)
SELECT a.area,n.need,f.feature
FROM (VALUES ('audit',ARRAY['']),('search_console',ARRAY['googleSearch','']),('visitors',ARRAY['monitoring',''])) a(area,features)
CROSS JOIN LATERAL unnest(a.features) f(feature)
CROSS JOIN (VALUES ('read'),('write'),('run'),('delete')) n(need);

-- A person is checked by role. A connection also needs one of these rights.
CREATE FUNCTION data.right_among(VARIADIC wanted text[]) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.channel()='app' OR coalesce(app.config('credential')::jsonb->>'right'=ANY(wanted),false) $$;
-- Free crawls of the own website: whoever may edit it, or a connection with the right to start.
CREATE FUNCTION data.may_crawl(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.channel()='app' OR (app.config('credential')::jsonb->>'area'='audit' AND data.right_among('run')
   AND app.person_or_grant(w)),false) $$;
-- Stopping is part of starting. The common list of runs belongs to the automation area.
CREATE FUNCTION data.may_stop_crawl(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.channel()<>'app' AND app.config('credential')::jsonb->>'area' IN ('audit','automation')
   AND data.right_among('run') AND app.person_or_grant(w),false) $$;
-- What people typed into Google. Other areas open the module too, so its own right decides.
CREATE FUNCTION data.may_read_search(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.channel()='app' OR app.grant_allows(w,'search_console','read'),false) $$;
REVOKE ALL ON FUNCTION data.right_among(text[]),data.may_crawl(uuid),
 data.may_stop_crawl(uuid),data.may_read_search(uuid) FROM PUBLIC,cf_app,cf_worker;
-- jobs.check_interactive_render runs as the caller.
GRANT EXECUTE ON FUNCTION data.may_crawl(uuid) TO cf_app;

DO $$
DECLARE source text; r record; edit text[];
 person text:='app.config(''credential'')::jsonb->>''kind''=''session''';
 no_person text:='app.config(''credential'')::jsonb->>''kind'' IS DISTINCT FROM ''session''';
 manager text:='app.preferences(w)->>''canManage''=''true''';
BEGIN
 FOR r IN SELECT v.routine,array_agg(ARRAY[v.old_text,v.new_text]) AS edits FROM (VALUES
  -- Reading a run, its course and its settings.
  ('data.received_audits(uuid)',person,'app.person_or_grant(w)'),
  ('data.crawl_durations(uuid,uuid[])',person,'app.person_or_grant(w)'),
  ('jobs.crawl_live(uuid,uuid)',person,'app.person_or_grant(w)'),
  ('app.read_audit_preferences(uuid)',no_person,'app.person_or_grant(w) IS NOT TRUE'),
  ('app.read_audit_preferences(uuid)','(app.preferences(w)->>''canManage'')::boolean','app.may_manage(w)'),
  ('app.save_audit_preferences(uuid,integer,jsonb)','PERFORM app.lock_management(w,false);',
   'IF app.channel()=''app'' THEN PERFORM app.lock_management(w,false);
 ELSIF data.right_among(''write'',''delete'') AND app.may_manage(w) THEN PERFORM data.lock_site(w);
 ELSE RAISE insufficient_privilege; END IF;'),
  -- The crawl defaults of the website, not its name or market.
  ('app.save_preferences(uuid,integer,text,text,text,integer,jsonb)','PERFORM app.lock_management(w,false);',
   'IF app.channel()=''app'' THEN PERFORM app.lock_management(w,false);
 ELSIF app.config(''credential'')::jsonb->>''area''=''audit'' AND data.right_among(''write'') AND app.may_manage(w) THEN PERFORM data.lock_site(w);
 ELSE RAISE insufficient_privilege; END IF;'),
  -- Starting a crawl. A connection never starts one that costs money this way.
  ('app.claim_site_crawl(uuid,uuid)',no_person,'data.may_crawl(w) IS NOT TRUE'),
  ('app.pending_public_https(uuid,uuid)',person,'data.may_crawl(w)'),
  ('jobs.replay_import(uuid,uuid,text)','app.config(''credential'')::jsonb->>''kind''<>''session''','data.may_crawl(w) IS NOT TRUE'),
  ('jobs.include_subdomains(uuid)',no_person,'data.may_crawl(app.config(''site'')::uuid) IS NOT TRUE'),
  ('jobs.check_interactive_render()','session_user=''cf_app'' AND '||person,
   'session_user=''cf_app'' AND data.may_crawl(NEW.workspace_id) AND (app.channel()=''app'' OR NEW.compute_version IS NULL)'),
  ('jobs.cancel_audit(uuid,uuid)','manager:=app.cancel_manager(team) IS TRUE;','manager:=app.cancel_manager(team) IS TRUE OR data.may_stop_crawl(w);'),
  ('jobs.cancel_audit(uuid,uuid)','NOT (app.cancel_manager(j.organization_id) IS TRUE OR','NOT (app.cancel_manager(j.organization_id) IS TRUE OR data.may_stop_crawl(w) OR'),
  -- Queries and pages from Search Console, in its own area and as a part of others. The
  -- area itself also needs the state of its source to change or to read it.
  ('data.list_search_rows(uuid,date,date,integer,text,text,text,text,text,text,text,text,integer,integer)',no_person,'data.may_read_search(w) IS NOT TRUE'),
  ('data.source_status(uuid,text)','w=app.module_site(f,false) AND',
   'w=app.module_site(f,false) AND (f<>''googleSearch'' OR app.config(''credential'')::jsonb->>''area''=''search_console'' OR data.may_read_search(w)) AND'),
  -- Connected sources. lock_module already holds the connection and the website.
  ('data.lock_source(uuid,text)','PERFORM app.lock_management(w,false);',
   'IF app.channel()=''app'' THEN PERFORM app.lock_management(w,false); END IF;'),
  ('data.attach_source(uuid,text,uuid,text,text,text,text,text)','PERFORM data.lock_source(w,f);',
   'PERFORM data.lock_source(w,f);
 IF NOT data.right_among(''write'') THEN RAISE insufficient_privilege; END IF;'),
  ('data.set_daily(uuid,text,uuid,uuid,boolean)','PERFORM data.lock_source(w,f);',
   'PERFORM data.lock_source(w,f);
 IF NOT data.right_among(''write'') THEN RAISE insufficient_privilege; END IF;'),
  ('data.command_index(uuid,uuid,text)','PERFORM data.lock_source(w,''googleSearch'');',
   'PERFORM data.lock_source(w,''googleSearch'');
 IF NOT data.right_among(''write'') THEN RAISE insufficient_privilege; END IF;'),
  ('data.detach_source(uuid,text,uuid)','PERFORM app.lock_management(w,false);',
   'IF app.channel()=''app'' THEN PERFORM app.lock_management(w,false);
 ELSIF data.right_among(''delete'') THEN PERFORM data.lock_source(w,f);
 ELSE RAISE insufficient_privilege; END IF;'),
  ('data.period_management(data.measurement_source)','app.preferences(s.workspace_id)->>''canManage''=''true''','app.may_manage(s.workspace_id)'),
  ('data.daily_status(uuid,text,uuid)',manager,'app.may_manage(w)'),
  ('app.google_source(uuid,text,uuid)',manager,'app.may_manage(w)'),
  ('app.google_accounts(uuid,text)',manager,'app.may_manage(w)'),
  -- A connection with the right to read sees who is there now.
  ('data.visitor_ticket(uuid,text,uuid)','app.module_site(f,true)','app.module_site(f,app.channel()=''app'')'),
  -- Exceptions in the trash cover nothing.
  ('data.save_audit_exception(uuid,jsonb)','PERFORM data.lock_site(w);',
   'PERFORM data.lock_site(w);
 IF NOT data.right_among(''write'') THEN RAISE insufficient_privilege; END IF;
 -- A new exception takes the place of one in the trash.
 WITH gone AS (DELETE FROM data.audit_exception e USING app.trash_entry t WHERE e.workspace_id=w AND e.rule=doc->>''rule''
   AND e.scope=doc->>''scope'' AND e.path IS NOT DISTINCT FROM doc->>''path''
   AND t.owner=w AND t.kind=''audit.exception'' AND t.item=e.id::text RETURNING t.id)
 DELETE FROM app.trash_entry t USING gone WHERE t.id=gone.id;'),
  ('data.save_audit_exception(uuid,jsonb)','WHERE e.workspace_id=w)>500','WHERE e.workspace_id=w AND NOT app.in_trash(w,''audit.exception'',e.id::text))>500'),
  ('data.change_audit_exception(uuid,uuid,jsonb)','PERFORM data.lock_site(w);',
   'PERFORM data.lock_site(w);
 IF NOT data.right_among(''write'') THEN RAISE insufficient_privilege; END IF;'),
  ('data.change_audit_exception(uuid,uuid,jsonb)','AND e.id=entry','AND e.id=entry AND NOT app.in_trash(w,''audit.exception'',e.id::text)'),
  ('data.audit_exceptions(uuid)','WHERE e.workspace_id=w),','WHERE e.workspace_id=w AND e.id::text<>ALL((SELECT app.trashed(w,''audit.exception''))::text[])),'),
  ('data.excepted_findings(uuid,uuid)','WHERE e.workspace_id=w AND (','WHERE e.workspace_id=w AND e.id::text<>ALL((SELECT app.trashed(w,''audit.exception''))::text[]) AND (')
  ) v(routine,old_text,new_text) GROUP BY v.routine LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   FOREACH edit SLICE 1 IN ARRAY r.edits LOOP
     IF cardinality(string_to_array(source,edit[1]))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',r.routine,left(edit[1],60); END IF;
     source:=replace(source,edit[1],edit[2]);
   END LOOP;
   EXECUTE source;
 END LOOP;

 -- The log of a run, also for one kind of answer.
 source:=pg_get_functiondef('data.crawl_log(uuid,uuid,boolean,bigint,integer,integer)'::regprocedure);
 FOREACH edit SLICE 1 IN ARRAY ARRAY[
  ['after_ord integer, size integer)','after_ord integer, size integer, lowest integer, highest integer)'],
  ['WHERE p.workspace_id=w AND p.audit_id=a AND (after_key IS NULL','WHERE p.workspace_id=w AND p.audit_id=a AND p.status BETWEEN lowest AND highest AND (after_key IS NULL'],
  ['''total'',n,','''total'',CASE WHEN lowest<=100 AND highest>=599 THEN n ELSE (SELECT count(*) FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a AND p.status BETWEEN lowest AND highest) END,']] LOOP
   IF cardinality(string_to_array(source,edit[1]))<>2 THEN RAISE EXCEPTION 'Unexpected definition of the log: %',left(edit[1],60); END IF;
   source:=replace(source,edit[1],edit[2]);
 END LOOP;
 DROP FUNCTION data.crawl_log(uuid,uuid,boolean,bigint,integer,integer);
 EXECUTE source;
END $$;
REVOKE ALL ON FUNCTION data.crawl_log(uuid,uuid,boolean,bigint,integer,integer,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.crawl_log(uuid,uuid,boolean,bigint,integer,integer,integer,integer) TO cf_app;
DROP FUNCTION data.remove_audit_exception(uuid,uuid);

-- What new crawls start with, and the fields the same record holds beside them.
CREATE FUNCTION data.crawl_settings(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('revision',x.preferences_revision,'name',x.display_name,'market',x.market,'language',x.language,
   'pageLimit',x.page_limit,'crawl',x.crawl)
 FROM app.workspace x WHERE x.id=w AND app.permits(w,false) AND app.person_or_grant(w) $$;
-- Every page of the later run whose findings differ from the earlier one, over the rules both checked.
CREATE FUNCTION data.changed_pages(w uuid,earlier uuid,later uuid)
RETURNS TABLE(url_id uuid,path text,fresh text[],gone text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
#variable_conflict use_column
BEGIN
 IF data.insight_visible(w,earlier) IS NOT TRUE OR data.insight_visible(w,later) IS NOT TRUE THEN RETURN; END IF;
 IF (SELECT count(DISTINCT r.normalization)=1 AND count(r.normalization)=2 FROM data.audit r
     WHERE r.workspace_id=w AND r.id IN (earlier,later)) IS NOT TRUE THEN RETURN; END IF;
 RETURN QUERY
 WITH alike AS MATERIALIZED (
   SELECT coalesce(array_agg(k.rule),'{}') AS rules FROM (SELECT DISTINCT unnest(p.issues) AS rule FROM data.audit_page p
     WHERE p.workspace_id=w AND p.audit_id IN (earlier,later)) k WHERE data.rule_versions_match(w,earlier,later,k.rule)
 ), pairs AS (
   SELECT l.url_id AS id,
     ARRAY(SELECT i FROM unnest(l.issues) i WHERE i=ANY(a.rules) AND i<>ALL(coalesce(e.issues,'{}'))) AS came,
     ARRAY(SELECT i FROM unnest(e.issues) i WHERE i=ANY(a.rules) AND i<>ALL(l.issues) AND NOT data.rule_left_scope(i,l.facts)) AS went
   FROM alike a CROSS JOIN data.audit_page l
   LEFT JOIN data.audit_page e ON e.workspace_id=w AND e.audit_id=earlier AND e.url_id=l.url_id
   WHERE l.workspace_id=w AND l.audit_id=later AND l.issues IS DISTINCT FROM e.issues
 )
 SELECT u.id,u.path,p.came,p.went FROM pairs p JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.id
 WHERE p.came<>'{}' OR p.went<>'{}' ORDER BY u.path,u.id;
END $$;
REVOKE ALL ON FUNCTION data.crawl_settings(uuid),data.changed_pages(uuid,uuid,uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.crawl_settings(uuid),data.changed_pages(uuid,uuid,uuid) TO cf_app;

-- Exceptions of the Site Audit go into the trash.
CREATE FUNCTION data.trash_find_exception(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT e.rule||coalesce(' '||e.path,'') FROM data.audit_exception e WHERE e.workspace_id=w AND e.id::text=item
   AND (data.right_among('delete') OR (data.right_among('write') AND app.in_trash(w,'audit.exception',item))) $$;
CREATE FUNCTION data.trash_restore_exception(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN (SELECT count(*) FROM data.audit_exception e
   WHERE e.workspace_id=w AND NOT app.in_trash(w,'audit.exception',e.id::text))>500 THEN 'limit_reached' END $$;
CREATE FUNCTION data.trash_erase_exception(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.audit_exception e WHERE e.workspace_id=w AND e.id::text=item $$;
REVOKE ALL ON FUNCTION data.trash_find_exception(uuid,text),data.trash_restore_exception(uuid,text),
 data.trash_erase_exception(uuid,text) FROM PUBLIC,cf_app,cf_worker;
INSERT INTO app.trash_kind(kind,level,feature,find,erase,restore) VALUES
 ('audit.exception','site',NULL,'data.trash_find_exception','data.trash_erase_exception','data.trash_restore_exception');
