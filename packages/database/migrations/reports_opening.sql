-- Reports for connections (docs/adr/0020-agent-access.md). '' opens files and the trash.
-- A new report reads rankings and answers of AI systems with the queries of those pages. Which
-- source a connection may use at all is decided for each area in app.report_readings.
INSERT INTO app.grant_opening(area,need,feature) VALUES
 ('reports','read','reports'),('reports','read',''),('reports','read','keywords'),('reports','read','visibility'),
 ('reports','write','reports'),('reports','write',''),
 ('reports','delete','reports'),('reports','delete','');

-- Whoever manages the reports of a website: a person with that role, or a connection with a right
-- for reports. Only owners open connections, and every call checks the right again.
CREATE OR REPLACE FUNCTION app.report_manager(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE WHEN app.channel()='app' THEN app.preferences(w)->>'canManage'='true'
   ELSE app.grant_opens(w,'reports') AND app.site_open(w,false) END,false) $$;

-- The purchased data behind a section. '' stands for none, NULL for a section that could hold any.
CREATE FUNCTION data.report_group(section jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
  WHEN c IN ('rankShare','movers','newLost','nearFirst','cannibal','serpFeatures','rankings','competition') THEN 'rankings'
  WHEN c='rivals' THEN 'rivals'
  WHEN c IN ('links','backlinks') THEN CASE section->>'links' WHEN 'own' THEN 'links' WHEN 'bought' THEN 'boughtLinks' ELSE 'unknownLinks' END
  WHEN c IN ('ai','visibility') THEN 'visibility'
  WHEN c='local' THEN 'local'
  WHEN c IN ('search','searchPages','visitors','vitals','health','audit','work') THEN ''
  -- A section somebody wrote. Its source is the label rpOwnText of report-text.ts.
  WHEN c IS NULL AND NOT section ?| ARRAY['metrics','table','chart'] AND section->>'source' IN ('Eigener Text','Own text') THEN ''
 END FROM (SELECT coalesce(section->>'chapter',section->>'part') AS c) x $$;

-- Whether the bought link lists in a report may leave with it. Only the server writes the origin of
-- a section (report-origin.ts). Bought ones show the lists of their period. Without an origin the
-- section may show any list, so all of them have to be covered.
CREATE FUNCTION data.report_links_covered(w uuid,body jsonb,channel text,recipient uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM jsonb_array_elements(body->'sections') s
  CROSS JOIN LATERAL data.report_link_pages(w,
    CASE WHEN s->>'links'='bought' THEN body#>>'{period,from}' ELSE '0001-01-01' END,
    CASE WHEN s->>'links'='bought' THEN greatest(s->>'date',body#>>'{period,to}') ELSE '9999-12-31' END) o
  WHERE (s->>'links'='bought' OR ((s->>'chapter'='links' OR s->>'part' IN ('links','backlinks')) AND s->>'links' IS DISTINCT FROM 'own'))
   AND o.source='purchase' AND billing.market_permitted(w,o.document_id,channel,recipient) IS NOT TRUE) $$;

-- What of a period stays in the app on the way of this connection. The same rule as for a link
-- to a client (app.report_channel), asked for each kind of purchased data on its own.
CREATE FUNCTION data.report_withheld(w uuid,period jsonb) RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE own text:=app.config('credential'); shut text[];
BEGIN
 IF app.channel()='app' THEN RETURN '{}'; END IF;
 -- Looking is reading, also while a link is created.
 PERFORM set_config('cf.credential',(own::jsonb||'{"right":"read"}'::jsonb)::text,true);
 shut:=ARRAY(SELECT g.name FROM (VALUES ('rankings','rankShare',NULL),('rivals','rivals',NULL),('links','links','own'),
   ('boughtLinks','links','bought'),('unknownLinks','links',NULL),('visibility','ai',NULL),('local','local',NULL)) g(name,chapter,links)
  WHERE app.report_channel(w,jsonb_build_object('period',period,'sections',
    jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('chapter',g.chapter,'links',g.links)))),app.channel(),NULL) IS NOT TRUE);
 PERFORM set_config('cf.credential',own,true);
 RETURN shut;
END $$;

-- A report as this connection may see it. A section with withheld data keeps its place, its
-- heading and its chapter. With `compact` it is left out.
CREATE FUNCTION data.report_shown(w uuid,body jsonb,compact boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT body||jsonb_build_object('sections',coalesce((SELECT jsonb_agg(CASE WHEN x.free THEN x.s ELSE
     jsonb_strip_nulls(jsonb_build_object('heading',x.s->'heading','chapter',x.s->'chapter','part',x.s->'part','date',x.s->'date'))
      ||'{"withheld":true}'::jsonb END ORDER BY x.ord) FROM (
   SELECT e.s,e.ord,CASE data.report_group(e.s) WHEN '' THEN true ELSE coalesce(NOT data.report_group(e.s)=ANY(h.shut),h.shut='{}') END AS free
   FROM jsonb_array_elements(body->'sections') WITH ORDINALITY e(s,ord)) x WHERE x.free OR NOT compact),'[]'::jsonb))
 FROM (SELECT data.report_withheld(w,body->'period') AS shut) h $$;

CREATE FUNCTION app.report_view(w uuid,doc uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',d.id,'number',d.number,'version',d.version,'title',d.title,'createdAt',d.created_at,'updatedAt',d.updated_at,
   'body',data.report_shown(w,d.body,false))
 FROM data.document d WHERE w=app.module_site('reports',false) AND d.workspace_id=w AND d.id=doc AND d.kind='report'
  AND NOT app.in_trash(w,'reports.report',d.id::text) $$;
-- The stored report for the server, which changes or copies it. Its answer to a connection is
-- always app.report_view.
CREATE FUNCTION app.report_source(w uuid,doc uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',d.id,'version',d.version,'title',d.title,'createdAt',d.created_at,'updatedAt',d.updated_at,'body',d.body)
 FROM data.document d WHERE w=app.module_site('reports',true) AND d.workspace_id=w AND d.id=doc AND d.kind='report'
  AND NOT app.in_trash(w,'reports.report',d.id::text) $$;
-- Whether a connection may get the address of the whole report into its hands. NULL: whoever
-- asks sees no such report.
CREATE FUNCTION app.report_shareable(w uuid,doc uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT bool_and(app.channel()='app' OR NOT s ? 'withheld')
 FROM jsonb_array_elements(app.report_view(w,doc)#>'{body,sections}') s $$;
REVOKE ALL ON FUNCTION data.report_group(jsonb),data.report_links_covered(uuid,jsonb,text,uuid),data.report_withheld(uuid,jsonb),data.report_shown(uuid,jsonb,boolean),
 app.report_view(uuid,uuid),app.report_source(uuid,uuid),app.report_shareable(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.report_view(uuid,uuid),app.report_source(uuid,uuid),app.report_shareable(uuid,uuid) TO cf_app;

-- The figures of a new report. A connection needs the right for each area it takes them from.
-- Purchased data that may not leave on its way is left out as a whole, so no chapter shows only
-- a part of its figures.
CREATE OR REPLACE FUNCTION app.report_readings(w uuid,first date,last date,rival uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE way text:=app.channel(); active text[]; shut jsonb; found jsonb;
BEGIN
 IF w IS NULL OR w IS DISTINCT FROM app.module_site('reports',false) THEN RAISE insufficient_privilege; END IF;
 IF (last-first BETWEEN 0 AND 540) IS NOT TRUE THEN RAISE invalid_parameter_value; END IF;
 IF way='app' THEN
   RETURN data.report_readings(w,first,last,rival,way,ARRAY(SELECT f FROM unnest(app.features()) f WHERE app.module_site(f,false)=w));
 END IF;
 active:=app.report_modules(app.config('org')::uuid);
 SELECT coalesce(jsonb_object_agg(g.name,CASE WHEN g.barred THEN 'no_right' ELSE 'not_shared' END),'{}'::jsonb) INTO shut
 FROM (SELECT v.name,EXISTS(SELECT FROM unnest(v.areas) a WHERE app.grant_allows(w,a,'read') IS NOT TRUE) AS barred
   FROM (VALUES ('googleSearch',ARRAY['search_console']),('rankings',ARRAY['rankings']),('visitors',ARRAY['visitors']),
     ('audit',ARRAY['audit']),('rivals',ARRAY['competitors','rankings']),('links',ARRAY['backlinks']),
     ('visibility',ARRAY['ai_visibility']),('local',ARRAY['local']),('work',ARRAY['actions'])) v(name,areas)) g
 WHERE g.barred OR g.name=ANY(data.report_withheld(w,jsonb_build_object('from',first::text,'to',last::text)));
 found:=data.report_readings(w,first,last,rival,way,ARRAY(SELECT f FROM unnest(active) f
   WHERE NOT (f='googleSearch' AND shut ? 'googleSearch') AND NOT (f='monitoring' AND shut ? 'visitors')));
 RETURN found||jsonb_build_object('modules',to_jsonb(active),'withheld',shut)
  ||CASE WHEN shut ? 'audit' THEN '{"audit":null}'::jsonb ELSE '{}'::jsonb END
  ||CASE WHEN shut ? 'rankings' THEN '{"keywords":null}'::jsonb ELSE '{}'::jsonb END
  ||CASE WHEN shut ? 'rivals' THEN '{"rival":null}'::jsonb ELSE '{}'::jsonb END
  ||CASE WHEN shut ? 'links' THEN '{"links":null,"linkLists":null}'::jsonb ELSE '{}'::jsonb END
  ||CASE WHEN shut ? 'visibility' THEN '{"visibility":null}'::jsonb ELSE '{}'::jsonb END
  ||CASE WHEN shut ? 'local' THEN '{"areas":[]}'::jsonb ELSE '{}'::jsonb END
  ||CASE WHEN shut ? 'work' THEN '{"work":[],"impact":[]}'::jsonb ELSE '{}'::jsonb END;
END $$;

DO $$
DECLARE source text; r record; edit text[];
BEGIN
 FOR r IN SELECT v.routine,array_agg(ARRAY[v.old_text,v.new_text]) AS edits FROM (VALUES
  -- A report leaves with the bought link lists it shows only where the agreement covers each of them.
  ('app.report_channel(uuid,jsonb,text,uuid)','
 RETURN true;','
 IF data.report_links_covered(w,body,channel,recipient) IS NOT TRUE THEN RETURN false; END IF;
 RETURN true;'),
  ('app.create_report_link(uuid,uuid,text,text,text,bigint)','app.preferences(w)->>''canManage'' IS DISTINCT FROM ''true''','app.report_manager(w) IS NOT TRUE'),
  ('app.report_links(uuid,uuid)','app.preferences(w)->>''canManage'' IS DISTINCT FROM ''true''','app.report_manager(w) IS NOT TRUE'),
  ('app.revoke_report_link(uuid,text)','app.preferences(w)->>''canManage'' IS DISTINCT FROM ''true''','app.report_manager(w) IS NOT TRUE'),
  ('app.record_report_delivery(uuid,uuid,uuid,text,text,jsonb)','app.preferences(w)->>''canManage'' IS DISTINCT FROM ''true''','app.report_manager(w) IS NOT TRUE'),
  ('app.save_report_brand(uuid,text,integer,jsonb,text,text)','app.preferences(w)->>''canManage'' IS DISTINCT FROM ''true''','app.report_manager(w) IS NOT TRUE'),
  -- What clients answer goes to an address a person knows, like the reports themselves.
  ('app.save_report_brand(uuid,text,integer,jsonb,text,text)','RETURN app.put_report_brand(',
   'IF app.channel()<>''app'' AND reply IS NOT NULL AND NOT EXISTS(SELECT FROM app.workspace s WHERE s.id=w
   AND (app.report_recipient_allowed(w,s.organization_id,reply) OR EXISTS(SELECT FROM app.report_brand b
     WHERE b.organization_id=s.organization_id AND coalesce(b.workspace_id,w)=w AND lower(b.reply_to)=lower(reply))))
 THEN RETURN ''unknown_reply''; END IF;
 RETURN app.put_report_brand('),
  ('app.save_report_plan(uuid,uuid,integer,jsonb,text,text)','app.preferences(w)->>''canManage'' IS DISTINCT FROM ''true''','app.report_manager(w) IS NOT TRUE'),
  ('app.report_state(uuid,uuid)','app.preferences(w)->>''canManage'' IS DISTINCT FROM ''true''','app.report_manager(w) IS NOT TRUE'),
  ('app.report_activity(uuid,uuid[])','app.preferences(w)->>''canManage'' IS DISTINCT FROM ''true''','app.report_manager(w) IS NOT TRUE'),
  ('app.report_brand_view(uuid)','app.preferences(w)->>''canManage''=''true''','app.report_manager(w)'),
  ('app.report_plan_view(uuid,uuid)','app.preferences(w)->>''canManage''=''true''','app.report_manager(w)'),
  ('data.report_listing(uuid,uuid[])','app.preferences(w)->>''canManage''=''true''','app.report_manager(w)'),
  -- Only a person shows a report to the accounts of a client. A connection may end that.
  ('app.change_report_release(uuid,uuid,integer,integer,text,boolean)','app.preferences(w)->>''canManage'' IS DISTINCT FROM ''true''
',
   'app.report_manager(w) IS NOT TRUE OR (action_name=''release'' AND app.channel()<>''app'')
'),
  -- Only a person allows an address or refuses it. Taking a permission away is open to both.
  ('app.decide_report_recipient(uuid,text,text)','OR NOT EXISTS(SELECT FROM app.identity() p WHERE p.granted_site IS NULL)',
   'OR (decision IS DISTINCT FROM ''remove'' AND NOT EXISTS(SELECT FROM app.identity() p WHERE p.granted_site IS NULL))'),
  -- The same mail never leaves twice. Its ID follows from what was confirmed.
  -- A program that could take away a refusal would ask again until somebody gives in.
  ('app.decide_report_recipient(uuid,text,text)','AND r.organization_id=team AND r.key=lower(addressee);
 ELSE','AND r.organization_id=team AND r.key=lower(addressee)
   AND (r.state<>''denied'' OR EXISTS(SELECT FROM app.identity() p WHERE p.granted_site IS NULL));
 ELSE'),
  ('app.record_report_delivery(uuid,uuid,uuid,text,text,jsonb)','app.config(''actor''),app.slug_now());',
   'app.config(''actor''),app.slug_now()) ON CONFLICT(id) DO NOTHING;
 IF NOT FOUND THEN RETURN ''conflict''; END IF;'),
  ('app.plan_report_send(uuid,uuid,uuid,jsonb,text,text,text,bigint)','at_ms,app.config(''epoch'')::uuid);',
   'at_ms,app.config(''epoch'')::uuid) ON CONFLICT(id) DO NOTHING;
 IF NOT FOUND THEN RETURN ''conflict''; END IF;'),
  ('app.report_directory(uuid,uuid,jsonb,bigint,uuid,integer)','AND (before_at IS NULL OR',
   'AND (wanted->>''theme'' IS NULL OR coalesce(d.body->>''theme'',''seo'')=wanted->>''theme'')
   AND (wanted->>''from'' IS NULL OR d.body#>>''{period,to}''>=wanted->>''from'')
   AND (wanted->>''to'' IS NULL OR d.body#>>''{period,from}''<=wanted->>''to'')
   AND (before_at IS NULL OR'),
  ('app.reports_open(uuid)','''reports''=ANY(app.features())','''reports''=ANY(app.features()) AND (app.channel()=''app'' OR app.grant_opens_team(team,''reports''))'),
  ('app.report_template_access(uuid,boolean)','WHERE p.granted_site IS NULL AND',
   'WHERE (p.granted_site IS NULL OR app.config(''credential'')::jsonb->>''right'' IN (''write'',''delete'')) AND'),
  ('app.report_file(uuid,uuid)','''allowed'',data.market_export(w,jsonb_build_object(''kind'',''report'',''id'',d.id,''revision'',d.version))',
   '''allowed'',CASE WHEN app.channel()=''app'' THEN data.market_export(w,jsonb_build_object(''kind'',''report'',''id'',d.id,''revision'',d.version))
     ELSE jsonb_array_length(p.body->''sections'')>0 END'),
  ('app.report_file(uuid,uuid)','app.report_projection(d.title,d.body))','app.report_projection(d.title,p.body))'),
  ('app.report_file(uuid,uuid)','d.kind=''report''
','d.kind=''report''
  CROSS JOIN LATERAL (SELECT CASE WHEN app.channel()=''app'' THEN d.body ELSE data.report_shown(w,d.body,true) END AS body) p
')
  ) v(routine,old_text,new_text) GROUP BY v.routine LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   FOREACH edit SLICE 1 IN ARRAY r.edits LOOP
    IF cardinality(string_to_array(source,edit[1]))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',r.routine,left(edit[1],60); END IF;
    source:=replace(source,edit[1],edit[2]);
   END LOOP;
   EXECUTE source;
 END LOOP;
 -- Templates belong to the organization, and so does their trash. market_opening.sql opens it for
 -- the checks of links in the same words.
 source:=pg_get_functiondef('app.trash_allows(uuid,uuid,app.trash_kind,boolean)'::regprocedure);
 IF position('app.grant_opens_team(team,k.feature)' IN source)=0 THEN
   IF cardinality(string_to_array(source,'WHERE p.granted_site IS NULL AND m.organization_id=team'))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of app.trash_allows'; END IF;
   EXECUTE replace(source,'WHERE p.granted_site IS NULL AND m.organization_id=team',
     'WHERE (p.granted_site IS NULL OR (app.grant_opens_team(team,k.feature)
      AND app.config(''credential'')::jsonb->>''right'' IN (''delete'',''write'')
      AND app.config(''credential'')::jsonb->>''area''=split_part(k.kind,''.'',1)))
    AND m.organization_id=team');
 END IF;
END $$;
