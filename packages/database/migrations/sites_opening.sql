-- Websites for programs: one's own client, new websites, names and what is new.
INSERT INTO app.grant_opening(area,need,feature) VALUES('sites','write',''),('automation','read','');

-- What a program may know about a website before it asks the areas.
CREATE FUNCTION app.site_card(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'modules',ARRAY(SELECT f FROM unnest(app.features()) f WHERE NOT f=ANY(i.disabled_modules||o.disabled_modules)),
   'sources',ARRAY(SELECT DISTINCT m.provider FROM data.measurement_source m WHERE m.workspace_id=w AND m.sealed IS NOT NULL ORDER BY 1),
   'project',(SELECT r.owner||'/'||r.repo FROM app.repository_connection r WHERE r.workspace_id=w AND r.enabled),
   'hidden',s.overview_hidden)
 FROM app.workspace s JOIN app.organization o ON o.id=s.organization_id CROSS JOIN app.installation i
 WHERE s.id=w AND session_user='cf_app' AND app.permits(w,false) $$;

-- The connection behind a change of websites and clients. The person behind it manages the
-- organization, as the same command in the app asks for.
CREATE FUNCTION app.lock_site_manager() RETURNS app.access_grant
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant; v jsonb:=app.config('credential')::jsonb;
BEGIN
 SELECT x.* INTO g FROM app.identity() i JOIN app.access_grant x ON i.binding='grant:'||x.id::text WHERE i.granted_site=app.grant_marker();
 IF session_user<>'cf_app' OR g.id IS NULL OR v->>'area' IS DISTINCT FROM 'sites' OR v->>'right' IS DISTINCT FROM 'write'
    OR app.grant_opens_team(g.organization_id,'') IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.organization WHERE id=g.organization_id FOR UPDATE;
 PERFORM FROM app.membership m WHERE m.user_id=g.user_id AND m.organization_id=g.organization_id AND m.active
   AND m.role IN ('owner','admin') FOR UPDATE;
 IF NOT FOUND OR app.organization_closure(g.organization_id) IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.access_grant x WHERE x.id=g.id AND NOT x.revoked AND x.expires_at>clock_timestamp() FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN g;
END $$;

-- The new website belongs to the client of the connection. The connection itself reaches it only
-- after its owner has added it.
CREATE FUNCTION app.connection_add_site(host text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant; site app.workspace; named boolean; empty uuid;
BEGIN
 IF app.export_host(host) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 -- The same first lock as app.organization_command.
 PERFORM FROM billing.wallet b JOIN app.identity() i ON i.granted_site=app.grant_marker() AND b.organization_id=i.granted_org
  WHERE b.price=0 FOR UPDATE OF b;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','conflict'); END IF;
 g:=app.lock_site_manager();
 SELECT c.name IS NOT NULL INTO named FROM app.customer c WHERE c.id=g.customer_id;
 SELECT * INTO site FROM app.workspace w WHERE w.organization_id=g.organization_id AND w.domain=host;
 IF site.id IS NOT NULL THEN
  -- Asking twice changes nothing. A website of another client stays unnamed.
  IF site.customer_id<>g.customer_id OR app.closure_state(site.id) IS NOT NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 ELSE
  IF (SELECT count(*) FROM app.workspace w WHERE w.organization_id=g.organization_id AND app.closure_state(w.id) IS NULL)>=100
   THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
  site.id:=app.make_org_site(g.organization_id,host);
  IF named THEN
   SELECT customer_id INTO empty FROM app.workspace WHERE id=site.id;
   PERFORM set_config('cf.moving_site',site.id::text,true);
   UPDATE app.workspace SET customer_id=g.customer_id WHERE id=site.id;
   PERFORM set_config('cf.moving_site','',true);
   DELETE FROM app.customer WHERE id=empty;
  END IF;
  INSERT INTO app.system_event(at,event,actor,target) VALUES(floor(extract(epoch FROM clock_timestamp())*1000),'site_created',g.user_id,site.id);
  PERFORM app.org_event(g.organization_id,'addSite',g.user_id,site.id::text,host,NULL,NULL);
 END IF;
 RETURN jsonb_build_object('id',site.id,'domain',host,'connected',EXISTS(SELECT FROM app.grant_site t WHERE t.grant_id=g.id AND t.workspace_id=site.id));
END $$;

-- Without an ID the client of the connection. NULL: not this one, or a website without a client,
-- which gets one in the app.
CREATE FUNCTION app.connection_rename_customer(client uuid,label text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant:=app.lock_site_manager(); before text;
BEGIN
 IF label IS NULL OR label<>btrim(label) OR length(label) NOT BETWEEN 1 AND 120 OR label~'[[:cntrl:]]' THEN RAISE insufficient_privilege; END IF;
 client:=coalesce(client,g.customer_id);
 IF client<>g.customer_id THEN RETURN NULL; END IF;
 SELECT c.name INTO before FROM app.customer c WHERE c.id=client AND c.name IS NOT NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF before<>label THEN
  UPDATE app.customer SET name=label WHERE id=client;
  PERFORM app.org_event(g.organization_id,'renameCustomer',g.user_id,client::text,label,before,label);
 END IF;
 RETURN client;
END $$;

-- Name and hidden cards, as app.save_preferences and app.arrange_overview keep them.
CREATE FUNCTION app.connection_change_site(w uuid,cmd jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant; site app.workspace; label text:=cmd->>'name'; cards text[];
BEGIN
 SELECT x.* INTO g FROM app.identity() i JOIN app.access_grant x ON i.binding='grant:'||x.id::text WHERE i.granted_site=app.grant_marker();
 IF session_user<>'cf_app' OR g.id IS NULL OR app.permits(w,true) IS NOT TRUE OR app.grant_allows(w,'sites','write') IS NOT TRUE
    OR (label IS NOT NULL AND (label<>btrim(label) OR length(label) NOT BETWEEN 1 AND 100 OR label~'[[:cntrl:]]'))
 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=g.user_id AND m.organization_id=g.organization_id AND m.active
   AND (m.role IN ('owner','admin') OR m.level='manage') FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO site FROM app.workspace WHERE id=w FOR UPDATE;
 cards:=CASE WHEN cmd ? 'hidden' THEN ARRAY(SELECT DISTINCT x FROM jsonb_array_elements_text(cmd->'hidden') x ORDER BY x) ELSE site.overview_hidden END;
 label:=CASE WHEN cmd ? 'name' THEN label ELSE site.display_name END;
 IF label IS DISTINCT FROM site.display_name OR cards IS DISTINCT FROM site.overview_hidden THEN
  UPDATE app.workspace SET display_name=label,overview_hidden=cards,
    preferences_revision=preferences_revision+(label IS DISTINCT FROM site.display_name)::integer,revision=revision+1 WHERE id=w;
  PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN jsonb_build_object('id',w,'domain',site.domain,'name',label,'hidden',cards);
END $$;

DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  -- Messages of schedules, read and marked in the name of the person behind the connection.
  ('app.automation_notifications(uuid,boolean)','app.config(''credential'')::jsonb->>''kind'' IS DISTINCT FROM ''session''','app.person_or_grant(w) IS NOT TRUE'),
  ('app.mark_automation_notifications_read(uuid,uuid[])','app.config(''credential'')::jsonb->>''kind'' IS DISTINCT FROM ''session''','app.person_or_grant(w) IS NOT TRUE'),
  -- Requests about its own websites and client, and those the person sent for more budget.
  ('app.reader_requests(uuid)','app.org_info(team) IS NOT NULL','(app.org_info(team) IS NOT NULL OR (app.grant_opens_team(team,'''') AND CASE r.kind
   WHEN ''spending'' THEN r.requester_id=m.user_id WHEN ''all'' THEN false
   ELSE EXISTS(SELECT FROM app.sites(NULL) x WHERE r.target_id IN (x.site,x.customer)) END))'),
  -- Whether the person behind a connection decides, not the connection.
  ('app.site_approvals(uuid)','EXISTS(SELECT FROM app.sites(w) s WHERE s.writable)','EXISTS(SELECT FROM app.identity() i
   CROSS JOIN LATERAL app.authority(i.actor,w) a WHERE a.writable)'),
  -- A proposed profile belongs to the knowledge of the website.
  ('app.site_approvals(uuid)','app.module_site(''knowledge'',false)=w','(app.module_site(''knowledge'',false)=w
   OR (app.grant_allows(w,''knowledge'',''read'') AND app.site_card(w)->''modules'' ? ''knowledge''))')
  ) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION app.site_card(uuid),app.lock_site_manager(),app.connection_add_site(text),
 app.connection_rename_customer(uuid,text),app.connection_change_site(uuid,jsonb) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.site_card(uuid),app.connection_add_site(text),
 app.connection_rename_customer(uuid,text),app.connection_change_site(uuid,jsonb) TO cf_app;
