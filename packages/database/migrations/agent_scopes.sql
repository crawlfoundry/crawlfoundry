-- Places where a connection reached further than its areas, found in a review.

-- Entries and files of an area belong to its right. Without this a program that only
-- reads the list of websites could list the trash or export files of any area.
CREATE FUNCTION app.reaches_area(w uuid,kind text,wanted text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.channel()='app' OR app.grant_allows(w,CASE split_part(kind,'.',1) WHEN 'behavior' THEN 'visitors' ELSE split_part(kind,'.',1) END,wanted) $$;
-- The area a program works in, for functions that several areas could reach.
CREATE FUNCTION app.acts_in(w uuid,field text,VARIADIC needs text[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.channel()='app' OR coalesce(c.v->>'area'=field AND c.v->>'right'=ANY(needs) AND app.grant_allows(w,field,c.v->>'right'),false)
 FROM (SELECT app.config('credential')::jsonb AS v) c $$;
REVOKE ALL ON FUNCTION app.reaches_area(uuid,text,text),app.acts_in(uuid,text,text[]) FROM PUBLIC,cf_app,cf_worker;

DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('app.trash_allows(uuid,uuid,app.trash_kind,boolean)','team IS NULL AND k.level=''site'' AND app.permits(w,writing)',
   'team IS NULL AND k.level=''site'' AND app.permits(w,writing)
   AND app.reaches_area(w,k.kind,CASE WHEN writing THEN app.config(''credential'')::jsonb->>''right'' ELSE ''read'' END)'),
  ('app.export_open(uuid,uuid,text,text,text)','ELSE team IS NULL AND app.permits(w,false) END',
   'ELSE team IS NULL AND app.permits(w,false) AND app.reaches_area(w,kind_name,''read'') END'),
  -- A file of an AI check belongs to its area too, although other areas read the same module.
  ('app.export_open(uuid,uuid,text,text,text)','app.grant_opens_team(team,''visibility'')','app.grant_opens_team(team,''visibility'') AND app.grant_reads_kind(kind_name)'),
  ('app.export_find(uuid,uuid,uuid)','app.grant_opens_team(team,''visibility'')','app.grant_opens_team(team,''visibility'') AND app.grant_reads_kind(f.kind)'),
  -- A connection of one client learns nothing about the things of another one. Templates are for all.
  ('app.trash_seen(uuid,uuid,text[],text,uuid)','AND (step IS NULL OR e.step_id=step)',
   'AND (step IS NULL OR e.step_id=step)
   AND (w IS NOT NULL OR app.channel()=''app'' OR e.kind=''reports.template'' OR EXISTS(
    SELECT FROM app.trash_kind k WHERE k.kind=e.kind AND app.trash_call(k.find,e.owner,e.item) IS NOT NULL))'),
  -- Outside the app the values of another website stay there, whether bought or imported.
  ('data.market_entities(uuid,uuid)','o.erased_at IS NULL AND o.source=''purchase''',
   'o.erased_at IS NULL AND (o.source=''purchase'' OR app.channel()<>''app'')'),
  -- The archive of rankings mixes the readings of all orders of a profile. One that
  -- must not leave the app keeps the whole archive there.
  ('billing.ranking_profile_allowed(uuid)','RETURN EXISTS(SELECT FROM jobs.keyword_order j WHERE j.id IN (SELECT jobs.shared_keyword_orders(w))
     AND j.plan#>>''{quote,kind}'' IN (''serp'',''tracking''));',
   'RETURN coalesce((SELECT bool_and(j.id=ANY(ARRAY(SELECT jobs.shared_keyword_orders(w)))) FROM jobs.keyword_order j
     WHERE j.workspace_id=w AND j.accepted_at IS NOT NULL AND j.delivered>0 AND j.plan#>>''{quote,kind}'' IN (''serp'',''tracking'')
       AND jobs.keyword_source_readable(w,j.id)),false);'),
  -- Checks of a domain belong to an organization. A program names one of its websites,
  -- otherwise nobody could tell for which customer it asks.
  ('jobs.quote_check(uuid,jsonb,jsonb)','IF who IS NULL OR (w IS NOT NULL AND',
   'IF who IS NULL OR (w IS NULL AND app.channel()<>''app'') OR (w IS NOT NULL AND'),
  ('data.start_check(uuid,jsonb)','IF m.user_id IS NULL THEN',
   'IF m.user_id IS NULL OR (input->>''site'' IS NULL AND app.channel()<>''app'') THEN'),
  ('app.rename_workspace_slug(uuid,text)','OR NOT app.permits(w,true)','OR app.permits(w,true) IS NOT TRUE OR app.acts_in(w,''sites'',''write'') IS NOT TRUE'),
  ('app.set_lab_pages(uuid,integer)','PERFORM data.lock_site(w);',
   'PERFORM data.lock_site(w);
 IF app.acts_in(w,''audit'',''write'') IS NOT TRUE THEN RAISE insufficient_privilege; END IF;'),
  ('data.save_audit_exception(uuid,jsonb)','IF NOT data.right_among(''write'') THEN','IF app.acts_in(w,''audit'',''write'') IS NOT TRUE THEN'),
  ('data.change_audit_exception(uuid,uuid,jsonb)','IF NOT data.right_among(''write'') THEN','IF app.acts_in(w,''audit'',''write'') IS NOT TRUE THEN'),
  ('app.save_audit_preferences(uuid,integer,jsonb)','data.right_among(''write'',''delete'')','app.acts_in(w,''audit'',''write'',''delete'')'),
  -- A bought schedule is created with the right to buy, inside its purchase.
  ('jobs.create_automation_schedule(uuid,jsonb,bigint,integer,jsonb,bigint,bigint)','app.person_or_grant(w) IS NOT TRUE',
   'app.acts_in(w,''automation'',''write'',''buy'') IS NOT TRUE'),
  ('jobs.update_automation_schedule(uuid,uuid,jsonb,bigint,integer,boolean,jsonb,bigint,bigint)','app.person_or_grant(w) IS NOT TRUE',
   'app.acts_in(w,''automation'',''write'',''delete'',''buy'') IS NOT TRUE'),
  ('jobs.set_automation_state(uuid,uuid,text,bigint,bigint,bigint)','app.person_or_grant(w) IS NOT TRUE',
   'app.acts_in(w,''automation'',''write'') IS NOT TRUE'),
  ('app.save_automation_rules(uuid,uuid,jsonb)','app.person_or_grant(w) IS NOT TRUE',
   'app.acts_in(w,''automation'',''write'',''delete'') IS NOT TRUE'),
  ('app.mark_automation_notifications_read(uuid,uuid[])','app.person_or_grant(w) IS NOT TRUE','app.acts_in(w,''sites'',''write'') IS NOT TRUE')
  ) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;

-- The terms show the balance and whether this account may buy, so they need the website too.
DROP FUNCTION jobs.check_terms(uuid,text,text,text);
CREATE FUNCTION jobs.check_terms(team uuid,wanted text,way text,scope text,w uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE buys boolean:=(data.check_member(team,wanted,true)).user_id IS NOT NULL;
BEGIN
 IF (data.check_member(team,wanted,false)).user_id IS NULL
   OR (app.channel()<>'app' AND (w IS NULL OR data.check_site(team,w,false) IS NULL)) THEN RAISE insufficient_privilege; END IF;
 buys:=buys AND (app.channel()='app' OR app.buying_connection() IS NOT NULL);
 RETURN jsonb_build_object('mayBuy',buys,
   'availableCents',CASE WHEN way<>'selfhost' AND (buys OR app.channel()='app') THEN
     coalesce((billing.purchase_funds(team,floor(extract(epoch FROM clock_timestamp())*1000)::bigint)->>'availableCents')::bigint,0) END,
   'blocked',billing.purchase_block(way,'dataforseo',billing.check_product(wanted),scope));
END $$;
REVOKE ALL ON FUNCTION jobs.check_terms(uuid,text,text,text,uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.check_terms(uuid,text,text,text,uuid) TO cf_app;
