-- A lookup and a saved keyword can be measured at the same time. Check only the actual order.
DO $$
DECLARE
 source text:=pg_get_functiondef('data.brief_withheld(data.content_brief)'::regprocedure);
 first_marker text:='SELECT EXISTS(SELECT FROM data.keyword k';
 last_marker text:='INTO known;';
BEGIN
 IF cardinality(string_to_array(source,first_marker))<>2 OR cardinality(string_to_array(source,last_marker))<>2
 THEN RAISE EXCEPTION 'Unexpected definition of data.brief_withheld'; END IF;
 source:=replace(source,last_marker,last_marker||' END IF;');
 EXECUTE replace(source,first_marker,$proof$
     IF p.kind='serp' AND b.body#>>'{results,source}'='serp_lookup' THEN
       SELECT EXISTS(SELECT FROM data.serp_lookup l
         WHERE b.workspace_id=app.module_site('keywords',false) AND l.workspace_id=b.workspace_id
           AND l.kind='page' AND l.id=(b.body#>>'{results,lookupId}')::uuid
           AND l.normalized=lower(btrim(regexp_replace(normalize(b.keyword,NFKC),'[[:space:]]+',' ','g')) COLLATE pg_catalog.pg_unicode_fast)
           AND l.measured_at=p.at AND l.market=b.body#>>'{market,market}'
           AND l.language=b.body#>>'{market,language}' AND l.device=b.body#>>'{market,device}'
           AND l.location=coalesce(b.body#>>'{market,location}','')
           AND NOT app.in_trash(b.workspace_id,'research.serp',l.id::text)
           AND EXISTS(SELECT FROM (SELECT id,workspace_id,kind FROM billing.discovery_live
                       UNION ALL SELECT id,workspace_id,kind FROM billing.discovery_archive) d
                      WHERE d.id=l.order_id AND d.workspace_id=l.workspace_id AND d.kind='serps')
           AND NOT l.order_id=ANY(data.withheld_serps())) INTO known;
     ELSE
     $proof$||first_marker);
END $$;

-- Pick the latest visible version per topic and address before counting and paging.
CREATE FUNCTION data.list_briefs(w uuid,term text,size integer,skip integer,latest boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH visible AS (
   SELECT b.id,b.keyword,b.url,b.created_at,jsonb_array_length(b.body->'open') AS points,
     lower(btrim(regexp_replace(normalize(b.keyword,NFKC),'[[:space:]]+',' ','g')) COLLATE pg_catalog.pg_unicode_fast) AS topic
   FROM data.content_brief b
   WHERE w=app.module_site('content',false) AND b.workspace_id=w
     AND NOT b.id::text=ANY(app.trashed(w,'content.brief'))
     AND (term IS NULL OR strpos(lower(b.keyword COLLATE pg_catalog.pg_unicode_fast),
                                 lower(term COLLATE pg_catalog.pg_unicode_fast))>0)
 ), known AS MATERIALIZED (
   SELECT DISTINCT ON (topic,url,CASE WHEN NOT latest THEN id END) *
   FROM visible ORDER BY topic,url,CASE WHEN NOT latest THEN id END,created_at DESC,id
 )
 SELECT jsonb_build_object('total',(SELECT count(*) FROM known),'items',coalesce((
   SELECT jsonb_agg(jsonb_build_object('briefId',k.id,'workspaceId',w,'keyword',k.keyword,
     'url',k.url,'createdAt',k.created_at,'open',k.points) ORDER BY k.created_at DESC,k.id)
   FROM (SELECT * FROM known ORDER BY created_at DESC,id LIMIT least(size,5000) OFFSET skip) k
 ),'[]'::jsonb))
$$;
REVOKE ALL ON FUNCTION data.list_briefs(uuid,text,integer,integer,boolean) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.list_briefs(uuid,text,integer,integer,boolean) TO cf_app;
CREATE OR REPLACE FUNCTION data.list_briefs(w uuid,term text,size integer,skip integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.list_briefs(w,term,size,skip,false)
$$;

-- A lost save response can be retried only for this exact snapshot.
DO $$
DECLARE
 source text:=pg_get_functiondef('data.save_brief(uuid,uuid,text,text,jsonb)'::regprocedure);
 marker text:='IF EXISTS(SELECT FROM data.content_brief b WHERE b.id=brief)';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of data.save_brief'; END IF;
 EXECUTE replace(source,marker,$retry$
 IF EXISTS(SELECT FROM data.content_brief b WHERE b.workspace_id=w AND b.id=brief
           AND b.body=content AND NOT app.in_trash(w,'content.brief',b.id::text)) THEN RETURN 'saved'; END IF;
 $retry$||marker);
END $$;
