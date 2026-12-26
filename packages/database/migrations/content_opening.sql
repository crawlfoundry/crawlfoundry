-- Content and knowledge for connections (ADR 0020). Each part of an answer that belongs
-- to another area is read with the right for that area (packages/core/src/content.ts).
-- '' opens what has no module: the stored audit behind the inventory, files and the trash.
INSERT INTO app.grant_opening(area,need,feature) VALUES
 ('content','read','content'),('content','read',''),
 ('content','write','content'),('content','write',''),
 ('content','delete','content'),('content','delete',''),
 ('knowledge','read',''),('knowledge','write',''),
 ('knowledge','delete','knowledge'),('knowledge','delete','');

-- A page may also be ordered by a connection. The worker asks for the same right again
-- before every request, so an ended connection stops at once.
ALTER TABLE jobs.company_page ADD COLUMN grant_id uuid REFERENCES app.access_grant(id) ON DELETE CASCADE;
CREATE FUNCTION app.connection_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT substr(i.binding,7)::uuid FROM app.identity() i WHERE i.granted_site=app.grant_marker() AND i.binding LIKE 'grant:%' $$;
-- Only owners open a connection, and its right is checked with every call.
CREATE FUNCTION app.may_manage(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE WHEN app.channel()='app' THEN app.preferences(w)->>'canManage'='true'
   ELSE app.site_open(w,false) AND app.person_or_grant(w) END,false) $$;
CREATE FUNCTION jobs.page_grant(p jobs.company_page) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.access_grant g
   JOIN app.grant_site t ON t.grant_id=g.id AND t.workspace_id=p.workspace_id
   JOIN app.grant_right r ON r.grant_id=g.id AND r.area=jobs.page_module(p.purpose) AND r.need='write'
   WHERE g.id=p.grant_id AND g.user_id=p.actor AND g.organization_id=p.organization_id AND g.epoch=p.epoch
     AND NOT g.revoked AND g.expires_at>clock_timestamp() AND app.grant_owner(g)) $$;
REVOKE ALL ON FUNCTION app.connection_id(),app.may_manage(uuid),jobs.page_grant(jobs.company_page) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.may_manage(uuid) TO cf_app;

-- What a stored briefing may show here, by part. The app shows all of it. Everybody else
-- needs the right of the area a part came from, and purchased parts also need an
-- agreement for this way out that covers their own order. Without that order: no proof.
CREATE FUNCTION data.brief_withheld(b data.content_brief) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE own text:=app.config('credential'); parts jsonb:='{}'; p record; known boolean;
BEGIN
 IF app.channel()='app' THEN RETURN parts; END IF;
 FOR p IN SELECT v.name,v.area,v.kind,(b.body#>>ARRAY[v.name,'purchased'])::boolean AS purchased,(b.body#>>ARRAY[v.name,'at'])::bigint AS at
   FROM (VALUES ('intent','keywords','metrics'),('results','keywords','serp'),('questions','keywords','serp'),
     ('facts','knowledge',NULL),('overlaps','search_console',NULL)) v(name,area,kind)
   WHERE coalesce(b.body->v.name,'null'::jsonb) NOT IN ('null'::jsonb,'[]'::jsonb) LOOP
   IF app.grant_allows(b.workspace_id,p.area,'read') IS NOT TRUE THEN
     parts:=parts||jsonb_build_object(p.name,'no_right');
   ELSIF p.purchased THEN
     -- The order is asked for in the area it belongs to.
     PERFORM set_config('cf.credential',(own::jsonb||jsonb_build_object('area',p.area,'right','read'))::text,true);
     SELECT EXISTS(SELECT FROM data.keyword k JOIN data.keyword_reading r ON r.workspace_id=k.workspace_id AND r.keyword_id=k.id
       WHERE k.workspace_id=b.workspace_id AND k.phrase=b.keyword AND k.market=b.body#>>'{market,market}'
         AND k.language=b.body#>>'{market,language}' AND k.device=b.body#>>'{market,device}'
         AND k.location=coalesce(b.body#>>'{market,location}','') AND r.kind=p.kind AND r.source='provider'
         AND r.observed_at=p.at AND jobs.keyword_readable(b.workspace_id,r.order_id)) INTO known;
     PERFORM set_config('cf.credential',own,true);
     IF NOT known THEN parts:=parts||jsonb_build_object(p.name,'not_shared'); END IF;
   END IF;
 END LOOP;
 RETURN parts;
END $$;
CREATE FUNCTION data.read_brief(w uuid,brief uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('briefId',b.id,'workspaceId',b.workspace_id,'createdAt',b.created_at,'withheld',h.parts,
  'body',b.body||coalesce((SELECT jsonb_object_agg(e.key,CASE WHEN e.key IN ('facts','overlaps') THEN '[]'::jsonb ELSE 'null'::jsonb END)
      FROM jsonb_each(h.parts) e),'{}'::jsonb)
    ||CASE WHEN h.parts ? 'results' THEN '{"related":[]}'::jsonb ELSE '{}'::jsonb END)
 FROM data.content_brief b CROSS JOIN LATERAL (SELECT data.brief_withheld(b) AS parts) h
 WHERE w=app.module_site('content',false) AND b.workspace_id=w AND b.id=brief AND NOT app.in_trash(w,'content.brief',b.id::text) $$;
CREATE FUNCTION data.list_briefs(w uuid,term text,size integer,skip integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH known AS MATERIALIZED (SELECT b.id,b.keyword,b.url,b.created_at,b.body->'open' AS points FROM data.content_brief b
   WHERE w=app.module_site('content',false) AND b.workspace_id=w AND NOT b.id::text=ANY(app.trashed(w,'content.brief'))
     AND (term IS NULL OR strpos(lower((b.keyword) COLLATE pg_catalog.pg_unicode_fast),lower((term) COLLATE pg_catalog.pg_unicode_fast))>0))
 SELECT jsonb_build_object('total',(SELECT count(*) FROM known),'items',coalesce((SELECT jsonb_agg(jsonb_build_object('briefId',k.id,
    'workspaceId',w,'keyword',k.keyword,'url',k.url,'createdAt',k.created_at,'open',jsonb_array_length(k.points)) ORDER BY k.created_at DESC,k.id)
   FROM (SELECT * FROM known ORDER BY created_at DESC,id LIMIT least(size,5000) OFFSET skip) k),'[]'::jsonb)) $$;
REVOKE SELECT ON data.content_brief FROM cf_app;
REVOKE ALL ON FUNCTION data.brief_withheld(data.content_brief),data.read_brief(uuid,uuid),data.list_briefs(uuid,text,integer,integer) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.read_brief(uuid,uuid),data.list_briefs(uuid,text,integer,integer) TO cf_app;

DO $$
DECLARE source text; r record; edit text[];
BEGIN
 FOR r IN SELECT v.routine,array_agg(ARRAY[v.old_text,v.new_text]) AS edits FROM (VALUES
  ('jobs.request_page(uuid,uuid,text,text,text)','known.purpose<>reason
','known.purpose<>reason
     OR known.grant_id IS DISTINCT FROM app.connection_id()
'),
  ('jobs.request_page(uuid,uuid,text,text,text)','purpose,origin,path,state,created_at,expires_at)','purpose,origin,path,state,created_at,expires_at,grant_id)'),
  ('jobs.request_page(uuid,uuid,text,text,text)','app.config(''actor''),app.session_digest(),',
   'app.config(''actor''),coalesce(app.session_digest(),encode(sha256(convert_to(app.connection_id()::text,''UTF8'')),''hex'')),'),
  ('jobs.request_page(uuid,uuid,text,text,text)','now_ms,now_ms+120000)','now_ms,now_ms+120000,app.connection_id())'),
  ('jobs.read_company_page(uuid,uuid)','p.actor=app.config(''actor'')','p.actor=app.config(''actor'') AND p.grant_id IS NOT DISTINCT FROM app.connection_id()'),
  ('jobs.company_page_allowed(jobs.company_page)',' PERFORM FROM auth.session s JOIN',' IF p.grant_id IS NOT NULL THEN
   PERFORM FROM app.access_grant g JOIN app.membership m ON m.user_id=g.user_id AND m.organization_id=g.organization_id
   WHERE g.id=p.grant_id AND m.active AND jobs.page_grant(p) FOR SHARE OF g,m;
 ELSE
  PERFORM FROM auth.session s JOIN'),
  ('jobs.company_page_allowed(jobs.company_page)','FOR SHARE OF s,m;','FOR SHARE OF s,m;
 END IF;'),
  -- A note in the trash still exists, so no other kind was deleted under its ID.
  ('data.erase_document(uuid,uuid,text,integer)',' IF NOT EXISTS(SELECT FROM data.document WHERE workspace_id=w AND id=doc AND kind=label)',
   ' IF app.in_trash(w,''knowledge.document'',doc::text) THEN RETURN ''conflict''; END IF;
 IF NOT EXISTS(SELECT FROM data.document WHERE workspace_id=w AND id=doc AND kind=label)'),
  ('data.trash_find_document(uuid,text)','app.preferences(w)->''canManage''=''true''::jsonb','app.may_manage(w)'),
  ('data.profile_state(uuid)','app.preferences(w)->''canManage''','app.may_manage(w)'),
  ('data.save_document(uuid,uuid,text,text,jsonb,integer,text)','app.preferences(w)->>''canManage'' IS DISTINCT FROM ''true''','app.may_manage(w) IS NOT TRUE'),
  -- A proposal needs no agents. Only the tasks around it belong to them.
  ('data.company_overview(uuid)','DECLARE stamp text;','DECLARE stamp text; team boolean;'),
  ('data.company_overview(uuid)','PERFORM data.agent_team(w,false);','team:=app.module_site(''agents'',false) IS NOT DISTINCT FROM w;'),
  ('data.company_overview(uuid)','WHERE p.workspace_id=w AND p.fingerprint LIKE ''company:profile%''','WHERE team AND p.workspace_id=w AND p.fingerprint LIKE ''company:profile%'''),
  ('data.company_overview(uuid)','WHERE p.workspace_id=w AND p.decision IS NULL AND r.company_stamp','WHERE team AND p.workspace_id=w AND p.decision IS NULL AND r.company_stamp')
  ) v(routine,old_text,new_text) GROUP BY v.routine LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   FOREACH edit SLICE 1 IN ARRAY r.edits LOOP
    IF cardinality(string_to_array(source,edit[1]))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',r.routine,left(edit[1],60); END IF;
    source:=replace(source,edit[1],edit[2]);
   END LOOP;
   EXECUTE source;
 END LOOP;
END $$;

-- The app deletes a note like a connection does: into the trash, only in the version the
-- person saw. Deleting it twice answers the same receipt, also after the 30 days.
CREATE FUNCTION data.trash_note(w uuid,doc uuid,expected integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE stored integer; entry jsonb;
BEGIN
 PERFORM app.lock_module(w,'knowledge');
 SELECT version INTO stored FROM data.document WHERE workspace_id=w AND id=doc AND kind='note' FOR UPDATE;
 IF NOT FOUND THEN RETURN data.erase_document(w,doc,'note',expected); END IF;
 IF stored<>expected THEN RETURN 'conflict'; END IF;
 entry:=app.trash_put(w,NULL,'knowledge.document',doc::text);
 RETURN coalesce(entry->>'error',encode(sha256(convert_to('trash:'||(entry->>'id'),'UTF8')),'hex'));
END $$;
REVOKE ALL ON FUNCTION data.trash_note(uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.trash_note(uuid,uuid,integer) TO cf_app;
