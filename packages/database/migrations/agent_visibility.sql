-- Schedule outcomes and older run failures may use the original names.
CREATE OR REPLACE FUNCTION jobs.visible_agent_reason(why text) RETURNS text
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
   WHEN why='spending' AND app.channel() IS DISTINCT FROM 'app' THEN 'payer'
   WHEN why IN ('key_missing','key_untested','key_limit','limit','provider_access','provider_balance',
     'provider_limit','provider_quota','operator_only','wallet_in_use','rate_missing','limit_missing',
     'settings_invalid','model_price_changed','service_key','not_bound','not_paired','pairing_expired')
     AND (app.channel() IS DISTINCT FROM 'app' OR app.mail_operator() IS NULL) THEN 'payer'
   ELSE why END
$$;

DO $$
DECLARE edit record; source text;
 target_sql text:=$target$CASE WHEN e.action='operatorIssue'
   AND (app.channel() IS DISTINCT FROM 'app' OR app.mail_operator() IS NULL)
   THEN 'payer' ELSE e.target END$target$;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('jobs.work_entries(uuid)',
    $a$left(r.failure,80)$a$,
    $b$left(jobs.visible_agent_reason(r.failure),80)$b$),
   -- Hide the same details in search results and counts as in the event itself.
   ('app.activity_entries(uuid,uuid,bigint)',
    $a$g.kind,g.client,NULL::text,e.target$a$,
    $b$g.kind,g.client,NULL::text,$b$||target_sql),
   ('app.activity_days(uuid,jsonb)',
    $a$WHEN s.tag='program' THEN s.state ELSE e.target END$a$,
    $b$WHEN s.tag='program' THEN s.state ELSE $b$||target_sql||' END'),
   ('app.org_timeline(uuid,text,uuid,text,bigint,text,uuid,uuid)',
    $a$e.action,NULL::boolean,NULL::text,e.target$a$,
    $b$e.action,NULL::boolean,NULL::text,$b$||target_sql),
   ('app.org_history(uuid,integer)',
    $a$'target',e.target,$a$,
    $b$'target',$b$||target_sql||','),
   -- Match app.set_site_cap, including managers of selected websites.
   ('app.agent_overview(uuid)',
    $a$'workspaceId',c.workspace_id,'monthlyCents',c.monthly_cents)
       ORDER BY c.workspace_id)
     FROM app.agent_site_cap c WHERE me.costs AND c.organization_id=team
       AND EXISTS(SELECT FROM app.sites(c.workspace_id) s WHERE s.org=team)$a$,
    $b$'workspaceId',s.site,'monthlyCents',c.monthly_cents)
       ORDER BY s.site)
     FROM app.sites() s LEFT JOIN app.agent_site_cap c ON c.workspace_id=s.site AND c.organization_id=team
     WHERE me.person AND app.channel()='app' AND s.org=team AND s.writable
       AND (me.manages OR (SELECT app.org_info(team)->>'level')='manage')$b$),
   ('app.agent_readiness(uuid)',
    $a$'blockedBy',to_jsonb(connect_blocks)$a$,
    $b$'blockedBy',to_jsonb(ARRAY(
       SELECT jobs.visible_agent_reason(block) FROM unnest(connect_blocks) WITH ORDINALITY AS b(block,n)
       GROUP BY 1 ORDER BY min(n)))$b$),
   ('app.agent_readiness(uuid)',
    $a$'keyReady',opened,$a$,
    $b$'keyReady',CASE WHEN jobs.visible_agent_reason('service_key')='service_key' THEN opened END,$b$)
 ) changes(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
