-- One version for every part of a list, including the lists read beside it.
CREATE FUNCTION data.backlink_version(w uuid,team uuid,targets text[],upto text,view_name text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(coalesce(string_agg(
   concat_ws('/',l.workspace_id,l.module,l.list,l.page,l.document_id,d.version,d.updated_at),
   ',' ORDER BY l.workspace_id,l.module,l.list,l.page,l.document_id),''),'UTF8')),'hex')
 FROM data.domain_lists(w,targets,ARRAY['marketLinks','linkReport'],upto) l
 JOIN data.document d ON d.workspace_id=l.workspace_id AND d.id=l.document_id
 WHERE w=app.module_site('backlinks',false) AND team=app.config('org')::uuid
   AND l.place<=4 AND CASE
     WHEN view_name='anchors' THEN l.module='anchors'
     WHEN view_name='pages' THEN l.module IN ('linkPages','links')
     ELSE l.module IN ('links','lostLinks','bestLinks','sourceLinks') OR (view_name='domains' AND l.module='referrers')
   END
$$;
REVOKE ALL ON FUNCTION data.backlink_version(uuid,uuid,text[],text,text) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.backlink_version(uuid,uuid,text[],text,text) TO cf_app;

-- Keep the source private, like team_access in the SQL-only file store.
ALTER TABLE app.export_file ADD COLUMN supplier_list text;
CREATE FUNCTION data.supplier_link_id(l data.supplier_links) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(concat_ws('/',l.workspace_id,l.domain,l.part,l.purchase,l.observed_at),'UTF8')),'hex')
$$;

CREATE FUNCTION app.supplier_link_file(w uuid,fmt text,filename text,source_id text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE made uuid;
BEGIN
 IF source_id IS NULL OR source_id !~ '^[0-9a-f]{64}$' THEN RAISE insufficient_privilege; END IF;
 made:=app.export_open(w,NULL,'backlinks.second_source',fmt,filename);
 UPDATE app.export_file SET supplier_list=source_id WHERE id=made AND workspace_id=w;
 RETURN made;
END $$;

-- Recheck the account of the saved list even when the file is opened later.
CREATE FUNCTION app.link_file_allowed(f app.export_file) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN f.kind<>'backlinks.second_source' THEN true ELSE EXISTS(
   SELECT FROM data.supplier_links l WHERE l.workspace_id=f.workspace_id AND l.first_row=0
     AND l.workspace_id=app.module_site('backlinks',false) AND l.organization_id=app.config('org')::uuid
     AND data.supplier_link_id(l)=f.supplier_list
     AND app.service_mode()='selfhost'
     -- A browser can open a program's file. Its original approval must still hold.
     AND (app.channel()<>'app' OR f.binding='user:'||f.actor OR EXISTS(
       SELECT FROM app.access_grant g
       JOIN app.grant_right r ON r.grant_id=g.id AND r.area='backlinks' AND r.need='read'
       JOIN app.grant_site s ON s.grant_id=g.id AND s.workspace_id=f.workspace_id
       WHERE g.id=app.bound_grant(f.binding) AND g.user_id=f.actor AND g.organization_id=l.organization_id
         AND app.live_grant(g) AND app.grant_owner(g)
         AND billing.agreement_covers('selfhost',l.supplier,l.account_hash,'marketLinks',g.kind)))
     AND billing.supplier_released(l.supplier,coalesce(l.account_hash,''),'marketLinks')) END
$$;
REVOKE ALL ON FUNCTION data.supplier_link_id(data.supplier_links),app.supplier_link_file(uuid,text,text,text),
 app.link_file_allowed(app.export_file) FROM PUBLIC,cf_worker,cf_app,cf_auth;
GRANT EXECUTE ON FUNCTION data.supplier_link_id(data.supplier_links),app.supplier_link_file(uuid,text,text,text) TO cf_app;

DO $$
DECLARE r record; source text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('app.export_close(uuid,integer)','x.id=file AND x.binding=p.binding','app.link_file_allowed(x)'),
   ('app.export_find(uuid,uuid,uuid)','f.id=file AND f.rows IS NOT NULL','app.link_file_allowed(f)')
 ) edits(fn,marker,guard) LOOP
   source:=pg_get_functiondef(r.fn::regprocedure);
   IF cardinality(string_to_array(source,r.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.fn; END IF;
   EXECUTE replace(source,r.marker,r.marker||' AND '||r.guard);
 END LOOP;
END $$;
