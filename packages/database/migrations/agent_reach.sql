-- Checks that ended at a session in the browser now follow the opened pairs of
-- app.grant_opening. Without a row there nothing changes for a connection.
-- An organization behind a call that names no website.
CREATE FUNCTION app.grant_opens_team(team uuid,module text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM (SELECT app.config('credential')::jsonb AS v) c
   JOIN app.identity() i ON i.granted_site=app.grant_marker() AND i.granted_org=team
   JOIN app.access_grant g ON i.binding='grant:'||g.id::text
   JOIN app.grant_right r ON r.grant_id=g.id AND r.area=c.v->>'area' AND r.need=c.v->>'right'
   JOIN app.grant_opening o ON o.area=r.area AND o.need=r.need AND (module IS NULL OR o.feature=module)
   WHERE c.v->>'kind' IN ('api','mcp')) $$;
DO $$
DECLARE source text; r record; found integer:=0;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('data.check_member(uuid,text,boolean)','p.granted_site IS NULL AND p.binding=''user:''||p.actor AND i.enabled',
   '((p.granted_site IS NULL AND p.binding=''user:''||p.actor) OR (app.grant_opens_team(team,CASE kind WHEN ''links'' THEN ''backlinks'' ELSE ''visibility'' END)
     AND (NOT writing OR app.config(''credential'')::jsonb->>''right''<>''read''))) AND i.enabled'),
  ('data.check_site(uuid,uuid,boolean)','a.binding=''user:''||a.actor','(a.binding=''user:''||a.actor OR app.grant_opens(a.site,NULL))'),
  ('data.domain_visible(uuid)','app.config(''credential'')::jsonb->>''kind''=''session''','app.person_or_grant(w)'),
  ('data.insight_visible(uuid,uuid)','app.config(''credential'')::jsonb->>''kind''=''session''','app.person_or_grant(w)')
  ) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
 -- A check without a website names no customer, so it stays with people. The
 -- rule may already live under another name.
 FOR r IN SELECT p.oid FROM pg_proc p WHERE p.pronamespace='data'::regnamespace AND p.proname IN ('check_visible','check_readable')
   AND strpos(p.prosrc,'ELSE m.role IN (''owner'',''admin'') OR m.scope=''all'' OR m.user_id=c.actor END')>0 LOOP
   source:=pg_get_functiondef(r.oid);
   EXECUTE replace(source,'ELSE m.role IN (''owner'',''admin'') OR m.scope=''all'' OR m.user_id=c.actor END',
     'ELSE app.channel()=''app'' AND (m.role IN (''owner'',''admin'') OR m.scope=''all'' OR m.user_id=c.actor) END');
   found:=found+1;
 END LOOP;
 IF found<>1 THEN RAISE EXCEPTION 'Unexpected definition of data.check_visible'; END IF;
END $$;
REVOKE ALL ON FUNCTION app.grant_opens_team(uuid,text) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.grant_opens_team(uuid,text) TO cf_app;
