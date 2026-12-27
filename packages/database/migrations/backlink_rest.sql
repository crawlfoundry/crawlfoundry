-- A long list leaves in parts (docs/backlinks.md). What the lost links and the selections of single
-- links add to it leaves after them. newer: only their lists after the long one, which know better
-- whether a link stands. Otherwise every link the long list does not name itself on that day or later.
CREATE FUNCTION data.backlinks_beside(w uuid,targets text[],upto text,newer boolean)
RETURNS TABLE(workspace_id uuid,id uuid,kind text,body jsonb,updated_at bigint,
 list uuid,page integer,day text,parts integer,stored bigint,total integer,whole boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH lists AS MATERIALIZED (
   SELECT l.* FROM data.domain_lists(w,targets,ARRAY['marketLinks'],upto) l
   WHERE l.place=1 AND (l.module='links' OR l.module='lostLinks' AND l.ordinal<=10)
 ), others AS MATERIALIZED (
   SELECT s.*,false AS gone FROM data.backlink_selections(w,targets,upto) s
   UNION ALL
   SELECT d.workspace_id,d.id,d.kind,d.body,d.updated_at,l.list,l.page,l.list_day,l.parts,l.stored,l.total,l.whole,true
   FROM lists l JOIN data.document d ON d.workspace_id=l.workspace_id AND d.id=l.document_id WHERE l.module='lostLinks'
 ), named AS MATERIALIZED (
   SELECT o.workspace_id,o.id,o.day,r.item,r.n,r.item->>'from' AS source,r.item->>'to' AS goal
   FROM others o CROSS JOIN LATERAL jsonb_array_elements(data.domain_items(o.kind,o.body)) WITH ORDINALITY AS r(item,n)
 ), known AS MATERIALIZED (
   SELECT r.item->>'from' AS source,r.item->>'to' AS goal,max(l.list_day) AS day
   FROM lists l JOIN data.document d ON d.workspace_id=l.workspace_id AND d.id=l.document_id
   CROSS JOIN LATERAL jsonb_array_elements(data.domain_items(d.kind,d.body)) AS r(item)
   WHERE l.module='links' AND NOT newer GROUP BY 1,2
 ), kept AS (
   SELECT n.workspace_id,n.id,jsonb_agg(n.item ORDER BY n.n) AS items,count(*) AS held
   FROM named n LEFT JOIN known k ON k.source=n.source AND k.goal=n.goal
   WHERE CASE WHEN newer THEN n.day>coalesce((SELECT max(l.list_day) FROM lists l WHERE l.module='links'),'')
     ELSE k.day IS NULL OR k.day<n.day END
   GROUP BY 1,2
 )
 SELECT o.workspace_id,o.id,o.kind,o.body||jsonb_build_object('links',k.items,'total',k.held,'partial',false)
     ||CASE WHEN o.gone THEN '{"lostOnly":true}' ELSE '{}' END::jsonb,
   o.updated_at,o.list,o.page,o.day,o.parts,o.stored,o.total,o.whole
 FROM others o JOIN kept k ON k.workspace_id=o.workspace_id AND k.id=o.id
 ORDER BY o.day DESC,o.list,o.workspace_id,o.page,o.id
$$;
-- Which of these domains the newest list of referring domains names on any of its pages.
CREATE FUNCTION data.backlink_named(w uuid,targets text[],upto text,hosts jsonb) RETURNS TABLE(host text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT h.host FROM data.domain_lists(w,targets,ARRAY['linkReport'],upto) l
 JOIN data.document d ON d.workspace_id=l.workspace_id AND d.id=l.document_id
 CROSS JOIN LATERAL jsonb_array_elements(data.domain_items(d.kind,d.body)) AS r(item)
 JOIN jsonb_array_elements_text(hosts) AS h(host) ON h.host=r.item->>'domain'
 WHERE l.module='referrers' AND l.place=1
$$;
-- The domains a website is missing leave by the rule of its other lists (data.market_export): each of
-- these competitors has a saved comparison, and every page of the newest one may leave. A competitor
-- comes with all its names.
CREATE FUNCTION data.link_gap_export(w uuid,targets text[],rivals jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE recipient uuid; selfhost_session boolean;
BEGIN
 IF app.module_site('backlinks',false) IS DISTINCT FROM w OR w IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT s.customer_id INTO STRICT recipient FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid;
 selfhost_session:=app.service_mode()='selfhost' AND session_user='cf_app'
   AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false);
 RETURN (WITH pages AS MATERIALIZED (
     SELECT o.rival,selfhost_session OR l.source='library'
       OR billing.market_permitted(l.workspace_id,l.document_id,'export',recipient) IS TRUE AS free
     FROM data.domain_lists(w,targets,ARRAY['linkReport'],'9999-12-31') l
     JOIN data.domain_observation o ON o.profile_id=l.profile_id AND o.workspace_id=l.workspace_id
       AND o.document_id=l.document_id AND o.module=l.module
     WHERE l.module='linkGap' AND l.place=1
   )
   SELECT bool_and((SELECT bool_and(p.free) FROM pages p WHERE r.names ? p.rival) IS TRUE)
   FROM jsonb_array_elements(rivals) AS r(names)) IS TRUE;
END $$;
REVOKE ALL ON FUNCTION data.backlinks_beside(uuid,text[],text,boolean),
 data.backlink_named(uuid,text[],text,jsonb),data.link_gap_export(uuid,text[],jsonb) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.backlinks_beside(uuid,text[],text,boolean),
 data.backlink_named(uuid,text[],text,jsonb),data.link_gap_export(uuid,text[],jsonb) TO cf_app;
