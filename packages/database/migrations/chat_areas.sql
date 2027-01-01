-- Only site reads. The role matrix of autonomous agents stays unchanged.
DO $areas$
DECLARE edit record; source text; rel regclass;
 -- Use the same exploration rule for individual answers and bulk reads.
 imported text:=$rule$NOT EXISTS(
   SELECT FROM data.visibility_exploration e CROSS JOIN LATERAL jsonb_array_elements(e.results) item
   WHERE e.workspace_id=w AND e.saved_prompt_id=(answer->>'prompt')::uuid
     AND billing.visibility_supplied(item->>'provider') AND item->>'state'='completed'
     AND item->>'model'=answer->>'model' AND NOT EXISTS(
       SELECT FROM jsonb_array_elements(e.receipt->'items') proof
       WHERE proof->>'provider'=item->>'provider' AND proof->>'status'='completed'
        AND proof->'simulated'='true'::jsonb))$rule$;
BEGIN
 EXECUTE format('CREATE FUNCTION billing.visibility_import_allowed(w uuid,answer jsonb) RETURNS boolean
   LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS %L','SELECT '||imported);
 REVOKE ALL ON FUNCTION billing.visibility_import_allowed(uuid,jsonb) FROM PUBLIC,cf_app,cf_worker,cf_auth;
 FOR edit IN SELECT * FROM (VALUES
   ('app.own_agent_feature(text)',$a$SELECT CASE field$a$,
    $b$SELECT CASE field WHEN 'backlinks' THEN 'backlinks' WHEN 'ai_visibility' THEN 'visibility'
      WHEN 'local' THEN 'keywords' WHEN 'reports' THEN 'reports'$b$),
   ('app.chat_reader()',$a$FROM app.own_agent_rights() g JOIN app.grant_opening$a$,
    $b$FROM (
     SELECT a.area,a.capability FROM app.own_agent_rights() a
     UNION ALL
     SELECT x.area,x.area||'.'||q.name FROM (VALUES
       ('backlinks',ARRAY['overview','history','composition','domains','links','anchors','pages','changes','sources','imports','second_source']),
       ('ai_visibility',ARRAY['summary','share_of_voice','prompts','prompt','answers','answer','results','changes','measurements','citations','cited_domains']),
       ('local',ARRAY['summary','days','timeline','measurements','measurement','points','competitors',
         'businesses','profiles','profile','reviews']),
       ('reports',ARRAY['list','content'])
     ) x(area,names) CROSS JOIN LATERAL unnest(x.names) q(name)
    ) g JOIN app.grant_opening$b$),
   ('app.agent_read_scope()',$a$r.capability='keywords.compare' AND x.feature='competition'$a$,
    $b$(r.capability='keywords.compare' OR r.area='ai_visibility') AND x.feature='competition'$b$),

   -- The turn is the recipient, never the owner's connection.
   ('app.market_recipient(uuid,text)',
    $a$channel='chat' AND r.site=w AND app.grant_opens(w,'keywords')$a$,
    $b$channel='chat' AND r.site=w AND
      (app.grant_opens(w,'keywords') OR (r.area IN ('backlinks','ai_visibility','reports')
        AND app.grant_opens(w,app.own_agent_feature(r.area))))$b$),
   ('data.document_shared(uuid,uuid,text)',$a$WHEN app.current_connection() IS NULL THEN false$a$,
    $b$WHEN app.sharing_channel()='chat' THEN CASE
      WHEN label IN ('areaMeasurement','mapsMeasurement') THEN app.catalog_reader(w,'local') AND data.grid_shared(w,doc)
      WHEN label IN ('prompt','competitor') THEN app.catalog_reader(w,'ai_visibility')
      WHEN label='answer' THEN app.catalog_reader(w,'ai_visibility') AND billing.visibility_permitted(w,doc,'chat')
      ELSE false END
    WHEN app.current_connection() IS NULL THEN false$b$),

   -- Keep the account checks for both kinds of purchased answers.
   ('billing.visibility_permitted(uuid,uuid,text,uuid)',$a$IF channel IN ('api','mcp') THEN$a$,
    $b$IF channel='chat' THEN
   IF NOT (app.catalog_reader(w,'ai_visibility') OR app.catalog_reader(w,'reports'))
      OR app.market_recipient(w,channel) IS NULL OR recipient IS NOT NULL THEN RETURN false; END IF;
 ELSIF channel IN ('api','mcp') THEN$b$),
   ('billing.visibility_permitted(uuid,uuid,text,uuid)',$a$channel IN ('api','mcp') AND r.account_hash$a$,
    $b$channel IN ('api','mcp','chat') AND r.account_hash$b$),
   ('billing.visibility_permitted(uuid,uuid,text,uuid)',$a$channel IN ('api','mcp') AND EXISTS(SELECT FROM jobs.visibility_task$a$,
    $b$channel IN ('api','mcp','chat') AND EXISTS(SELECT FROM jobs.visibility_task$b$),
   ('billing.visibility_permitted(uuid,uuid,text,uuid)',imported,'billing.visibility_import_allowed(w,answer)'),
   ('data.visibility_open()',$a$way NOT IN ('api','mcp') OR app.current_connection() IS NULL$a$,
    $b$(CASE WHEN way='chat' THEN NOT app.catalog_reader(w,'ai_visibility') OR app.market_recipient(w,way) IS NULL
      ELSE way NOT IN ('api','mcp') OR app.current_connection() IS NULL END)$b$),
   ('data.visibility_open()',$a$WHEN r.id IS NULL THEN billing.visibility_permitted(w,a.answer,way)$a$,
    $b$WHEN r.id IS NULL AND way='chat' THEN EXISTS(
      SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=a.answer AND d.kind='answer'
        AND billing.visibility_import_allowed(w,d.body))
    WHEN r.id IS NULL THEN billing.visibility_permitted(w,a.answer,way)$b$),
   ('data.visibility_withheld(uuid,bigint,bigint,uuid)',$a$app.sharing_channel() IN ('api','mcp')$a$,
    $b$app.sharing_channel() IN ('api','mcp','chat')$b$),
   -- Lists of another website of the customer count only where a person may use them again here.
   ('data.market_withheld(uuid,text[])',$a$app.sharing_channel() IN ('api','mcp','chat') AND CASE$a$,
    $b$app.sharing_channel() IN ('api','mcp','chat') AND (app.sharing_channel()<>'chat' OR o.workspace_id=w
     OR o.source='library' OR billing.market_permitted(o.workspace_id,o.document_id,'reuse',w)) AND CASE$b$),

   -- The directory is called before site binding. Keep team and management reads closed.
   ('app.report_directory(uuid,uuid,jsonb,bigint,uuid,integer)',$a$IF app.reports_open(team) IS NOT TRUE THEN$a$,
    $b$IF app.channel()='chat' THEN
   IF NOT EXISTS(SELECT FROM app.chat_reader() r WHERE r.site=website AND r.org=team AND r.capability='reports.list')
   THEN RAISE insufficient_privilege; END IF;
 ELSIF app.reports_open(team) IS NOT TRUE THEN$b$),
   ('app.report_manager(uuid)',$a$ELSE app.grant_opens(w,'reports')$a$,
    $b$WHEN app.channel()='chat' THEN false ELSE app.grant_opens(w,'reports')$b$),
   ('app.report_channel(uuid,jsonb,text,uuid)',$a$AND cardinality(a.documents)>0$a$,
    $b$AND cardinality(a.documents)>0
      AND CASE WHEN $3='chat' THEN data.area_run_shared(a) IS NOT TRUE ELSE true END$b$)
 ) changes(routine,marker,replacement)
 LOOP
   source:=pg_get_functiondef(edit.routine::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.routine;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;

 FOREACH rel IN ARRAY ARRAY['data.visibility_answer'::regclass,'data.visibility_citation'::regclass,
   'data.visibility_mention'::regclass] LOOP
   EXECUTE format('ALTER POLICY chat_private ON %s USING ((SELECT app.channel())<>''chat''
     OR (workspace_id=(SELECT app.module_site(''visibility'',false)) AND answer IN (SELECT data.visibility_open())))',rel);
 END LOOP;
 ALTER POLICY chat_private ON data.visibility_recount USING ((SELECT app.channel())<>'chat'
   OR workspace_id=(SELECT app.module_site('visibility',false)));
END $areas$;
