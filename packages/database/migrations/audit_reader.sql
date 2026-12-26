-- Rows of one window of the audit readers. The app keeps its twenty rows. Programs
-- choose the size for one transaction (cf.window), up to 500 rows.
CREATE FUNCTION data.window_size() RETURNS integer LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT least(500,greatest(1,coalesce(app.config('window')::integer,20)))
$$;
REVOKE ALL ON FUNCTION data.window_size() FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $change$
DECLARE step record; source text;
BEGIN
 FOR step IN SELECT * FROM (VALUES
  ('data.inventory_window(uuid,uuid,uuid,text,text,boolean,integer,text,text,text,text,boolean,text)',
   'LIMIT 20 OFFSET (page_number-1)*20','LIMIT data.window_size() OFFSET (page_number-1)*data.window_size()'),
  ('data.audit_link_rows(uuid,uuid,uuid,text,text,text,integer,text,boolean)',
   'LIMIT 20 OFFSET (page_number-1)*20','LIMIT data.window_size() OFFSET (page_number-1)*data.window_size()'),
  ('data.insight_links(uuid,uuid,uuid,text,text,text,integer,text)',
   'wanted integer := 20;','wanted integer := data.window_size();'),
  ('data.insight_links(uuid,uuid,uuid,text,text,text,integer,text)',
   'skip := (page_number-1)*20;','skip := (page_number-1)*data.window_size();'),
  ('data.insight_link_changes(uuid,uuid,uuid,text,integer,text)',
   'LIMIT 20 OFFSET (page_number-1)*20','LIMIT data.window_size() OFFSET (page_number-1)*data.window_size()'),
  ('data.insight_rule_pages(uuid,uuid,uuid,text,text,integer)',
   'OFFSET (page_number-1)*20 LIMIT 20','OFFSET (page_number-1)*data.window_size() LIMIT data.window_size()')
 ) steps(target,prior,replacement) LOOP
   source:=pg_get_functiondef(step.target::regprocedure);
   IF cardinality(string_to_array(source,step.prior))<>2
   THEN RAISE EXCEPTION 'Unexpected definition of %',step.target; END IF;
   EXECUTE replace(source,step.prior,step.replacement);
 END LOOP;
END $change$;

-- Every anchor text of a run with its links kept, most used first, with up to three
-- of the pages it leads to. NULL for a run the reader may not see or without links.
CREATE FUNCTION data.insight_anchors(w uuid,a uuid,target uuid,needle text,page_number int) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
DECLARE selected int; size int:=data.window_size();
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF page_number IS NULL OR page_number NOT BETWEEN 1 AND 10000 OR length(needle)>64
 THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM data.audit_link_run l WHERE l.workspace_id=w AND l.audit_id=a AND l.links_removed_at IS NOT NULL)
 THEN RETURN NULL; END IF;
 IF target IS NOT NULL THEN
   SELECT p.ordinal INTO selected FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=target;
   IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 RETURN (WITH labels AS MATERIALIZED (
   SELECT occ.anchor COLLATE "C" AS label,count(*) AS occurrences,count(DISTINCT e.src) AS sources,
     array_agg(DISTINCT e.dst) AS targets
   FROM data.graph e CROSS JOIN LATERAL (
     SELECT e.anchor UNION ALL SELECT x->>'anchor' FROM jsonb_array_elements(e.extra) x) occ
   WHERE e.workspace_id=w AND e.audit_id=a AND (selected IS NULL OR e.dst=selected) AND occ.anchor<>''
     AND (needle IS NULL OR strpos(lower((occ.anchor) COLLATE pg_catalog.pg_unicode_fast),lower((needle) COLLATE pg_catalog.pg_unicode_fast))>0)
   GROUP BY 1
 ), portion AS (
   SELECT l.*,row_number() OVER (ORDER BY l.occurrences DESC,l.label) AS pos FROM labels l
   ORDER BY pos LIMIT size OFFSET (page_number-1)*size
 )
 SELECT jsonb_build_object('total',(SELECT count(*) FROM labels),
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('text',s.label,'occurrences',s.occurrences,'sources',s.sources,
     'targets',cardinality(s.targets),'examples',(SELECT jsonb_agg(jsonb_build_object('urlId',p.url_id,'path',u.path) ORDER BY p.ordinal)
       FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
       WHERE p.workspace_id=w AND p.audit_id=a AND p.ordinal=ANY(s.targets[1:3]))) ORDER BY s.pos) FROM portion s),'[]'::jsonb)));
END $$;
REVOKE ALL ON FUNCTION data.insight_anchors(uuid,uuid,uuid,text,int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.insight_anchors(uuid,uuid,uuid,text,int) TO cf_app;

-- The affected pages of one rule with their proof, optionally below one folder.
-- Pages in crawl order. NULL for a run the reader may not see.
CREATE FUNCTION data.finding_window(w uuid,a uuid,wanted text,folder text,page_number int) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
DECLARE size int:=data.window_size();
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF page_number IS NULL OR page_number NOT BETWEEN 1 AND 10000 OR wanted IS NULL OR length(folder)>600
 THEN RAISE insufficient_privilege; END IF;
 RETURN (WITH affected AS MATERIALIZED (
   SELECT p.ordinal,p.url_id FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   WHERE p.workspace_id=w AND p.audit_id=a AND p.issues @> ARRAY[wanted] AND (folder IS NULL OR starts_with(u.path,folder))
 ), portion AS (
   SELECT * FROM affected ORDER BY ordinal LIMIT size OFFSET (page_number-1)*size
 )
 SELECT jsonb_build_object('total',(SELECT count(*) FROM affected),
   'rows',coalesce((SELECT jsonb_agg(data.observation(w,a,s.url_id,wanted) ORDER BY s.ordinal) FROM portion s),'[]'::jsonb)));
END $$;
REVOKE ALL ON FUNCTION data.finding_window(uuid,uuid,text,text,int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.finding_window(uuid,uuid,text,text,int) TO cf_app;

-- A broken link and the page it leads to are one fault with two findings. For an error page the pages
-- that link to it, for any other page the error pages it links to, the first "most" by address.
CREATE FUNCTION data.broken_links(w uuid,a uuid,chosen uuid[],most int) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF most IS NULL OR most NOT BETWEEN 1 AND 50 OR chosen IS NULL OR cardinality(chosen)>500 THEN RAISE insufficient_privilege; END IF;
 RETURN (WITH places AS MATERIALIZED (
   SELECT p.ordinal,p.url_id,p.status>=400 AS broken FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a AND p.url_id=ANY(chosen)
 ), pairs AS (
   SELECT c.url_id,e.src AS other,min(e.anchor COLLATE "C") AS anchor FROM places c
   JOIN data.graph e ON e.workspace_id=w AND e.audit_id=a AND e.dst=c.ordinal AND e.src<>e.dst WHERE c.broken GROUP BY 1,2
   UNION ALL
   SELECT c.url_id,e.dst,min(e.anchor COLLATE "C") FROM places c
   JOIN data.graph e ON e.workspace_id=w AND e.audit_id=a AND e.src=c.ordinal
   JOIN data.audit_page t ON t.workspace_id=w AND t.audit_id=a AND t.ordinal=e.dst AND t.status>=400 WHERE NOT c.broken GROUP BY 1,2
 ), named AS (
   SELECT x.url_id,x.anchor,p.url_id AS other,p.status,u.path,coalesce('https://'||h.name,s.origin,'https://'||s.domain)||u.path AS url,
     row_number() OVER (PARTITION BY x.url_id ORDER BY u.path COLLATE "C",p.ordinal) AS pos
   FROM pairs x JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=x.other
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id JOIN app.workspace s ON s.id=w
   LEFT JOIN data.site_host h ON h.workspace_id=w AND h.id=u.host
 ) SELECT coalesce(jsonb_object_agg(r.url_id,r.found),'{}') FROM (
   SELECT n.url_id,jsonb_build_object('total',count(*),'pages',jsonb_agg(jsonb_build_object('urlId',n.other,'path',n.path,'url',n.url,
     'status',n.status,'anchor',n.anchor) ORDER BY n.pos) FILTER (WHERE n.pos<=most)) AS found FROM named n GROUP BY n.url_id) r);
END $$;
REVOKE ALL ON FUNCTION data.broken_links(uuid,uuid,uuid[],int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.broken_links(uuid,uuid,uuid[],int) TO cf_app;

-- Links of some linking pages like the list above groups them, only those of one relation.
-- Weak links need the stored figures of the run.
CREATE FUNCTION data.link_groups(w uuid,a uuid,area text,relation text,first int,past int)
RETURNS TABLE(src int,dst int,placement text,anchor text,flags smallint,status int,amount int)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
DECLARE parsed boolean; served boolean;
BEGIN
 SELECT rule_version>=3,source<>'export' INTO parsed,served FROM data.audit WHERE workspace_id=w AND id=a;
 RETURN QUERY WITH grouped AS MATERIALIZED (
   SELECT e.src,e.dst,e.placement,occ.anchor,CASE WHEN served THEN occ.requested END AS requested,occ.flags,
     parsed AND coalesce(occ.empty_anchor,false) AS empty_anchor,count(*)::int AS amount
   FROM data.graph e CROSS JOIN LATERAL (
     SELECT e.flags,e.anchor,e.requested,e.empty_anchor
     UNION ALL SELECT (x->>'flags')::smallint,x->>'anchor',x->>'requested',(x->>'emptyAnchor')::boolean
     FROM jsonb_array_elements(e.extra) x) occ
   WHERE e.workspace_id=w AND e.audit_id=a AND (first IS NULL OR e.src>=first) AND (past IS NULL OR e.src<past)
     AND (area IS NULL OR e.placement=area)
   GROUP BY 1,2,3,4,5,6,7
 ), targets AS MATERIALIZED (
   SELECT p.ordinal,CASE WHEN served THEN p.status END::int AS status,parsed AND (p.facts->>'noindex')::boolean AS noindex,
     p.facts#>>'{technical,canonical}' IN ('internal','external') AS canonical,
     m.sources=1 AND p.ordinal<>0 AND p.status=200 AS single_source
   FROM data.audit_page p
   LEFT JOIN data.audit_link_page m ON m.workspace_id=w AND m.audit_id=a AND m.ordinal=p.ordinal
   WHERE p.workspace_id=w AND p.audit_id=a
 )
 SELECT g.src,g.dst,g.placement,g.anchor,g.flags,t.status,g.amount
 FROM grouped g JOIN targets t ON t.ordinal=g.dst
 WHERE CASE relation WHEN 'all' THEN true WHEN 'broken' THEN t.status>=400 WHEN 'redirect' THEN g.requested IS NOT NULL
   WHEN 'nofollow' THEN (g.flags&1)=1 WHEN 'sponsored' THEN (g.flags&2)=2 WHEN 'ugc' THEN (g.flags&4)=4
   WHEN 'noindex' THEN t.noindex WHEN 'canonical' THEN t.canonical WHEN 'empty' THEN g.empty_anchor
   WHEN 'weak' THEN t.single_source AND g.src<>g.dst ELSE false END;
END $$;

-- Every link of a run for files, fifty linking pages at a time in crawl order.
CREATE FUNCTION data.links_from(w uuid,a uuid,start int,area text,relation text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET plan_cache_mode=force_custom_plan AS $$
DECLARE past int:=start+50;
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF start IS NULL OR start<0 OR area NOT IN ('content','navigation','footer') OR relation IS NULL
   OR relation NOT IN ('all','broken','redirect','nofollow','noindex','canonical','empty','sponsored','ugc')
 THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object(
   'next',(SELECT past WHERE EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a AND p.ordinal>=past)),
   'rows',coalesce(jsonb_agg(jsonb_build_object('source',s.path,'target',t.path,'anchor',g.anchor,'placement',g.placement,
     'flags',g.flags,'status',g.status,'count',g.amount) ORDER BY g.src,g.dst,g.placement,g.anchor COLLATE "C",g.flags),'[]'::jsonb))
 FROM data.link_groups(w,a,area,relation,start,past) g
 JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=g.src
 JOIN data.audit_page q ON q.workspace_id=w AND q.audit_id=a AND q.ordinal=g.dst
 JOIN data.url_ref s ON s.workspace_id=w AND s.id=p.url_id
 JOIN data.url_ref t ON t.workspace_id=w AND t.id=q.url_id);
END $$;

-- Where a later window of the link list starts: the linking page and how many of its links
-- come before. The list read every link of all earlier pages only to skip them.
CREATE FUNCTION data.link_start(w uuid,a uuid,area text,relation text,skip int,OUT path text,OUT rest int)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.path,(skip-(c.reached-c.n))::int FROM (
   SELECT u.path,sum(g.n) AS n,sum(sum(g.n)) OVER (ORDER BY u.path COLLATE "C") AS reached
   FROM (SELECT src,count(*) AS n FROM data.link_groups(w,a,area,relation,NULL,NULL) GROUP BY src) g
   JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=g.src
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   GROUP BY u.path
 ) c WHERE c.reached>skip ORDER BY c.path COLLATE "C" LIMIT 1
$$;
DO $change$
DECLARE step record; source text;
 target constant regprocedure:='data.insight_links(uuid,uuid,uuid,text,text,text,integer,text)';
BEGIN
 source:=pg_get_functiondef(target);
 FOR step IN SELECT * FROM (VALUES
  ('size integer; s record;','size integer; s record; start text;'),
  ('FOR s IN',$new$IF skip>0 THEN
   SELECT l.path,l.rest INTO start,skip FROM data.link_start(w,a,area,relation,skip) l;
   -- No page has this bit, so a window past the end stays empty.
   IF start IS NULL THEN bit := 0; END IF;
 END IF;
 FOR s IN$new$),
  ('AND (m.relations&bit)<>0','AND (m.relations&bit)<>0 AND (start IS NULL OR u.path COLLATE "C">=start)')
 ) steps(prior,replacement) LOOP
   IF cardinality(string_to_array(source,step.prior))<>2
   THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   source:=replace(source,step.prior,step.replacement);
 END LOOP;
 EXECUTE source;
END $change$;

-- Row security asks for the rights of the reader again for every page and address. These
-- reads of a whole run ask once.
CREATE FUNCTION data.audit_tree(w uuid,a uuid,folder text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF folder IS NULL OR length(folder)>2100 THEN RAISE insufficient_privilege; END IF;
 RETURN (WITH below AS MATERIALIZED (
   SELECT substr(u.path,length(folder)+1) AS rest,cardinality(p.issues) AS issues,p.status
   FROM data.audit_page p
   JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
   WHERE p.workspace_id=w AND p.audit_id=a
     AND left(u.path,length(folder))=folder COLLATE "C"
 ), branches AS (
   SELECT CASE WHEN strpos(rest,'/')>0 THEN split_part(rest,'/',1)||'/' END AS segment,
     count(*)::int AS pages,count(*) FILTER(WHERE issues>0)::int AS affected,
     coalesce(sum(issues),0)::int AS issues,count(*) FILTER(WHERE status>=400)::int AS errors
   FROM below GROUP BY 1
 ), ranked AS (
   SELECT b.*,count(*) OVER () AS listed FROM branches b
   ORDER BY b.segment IS NULL DESC,b.pages DESC,b.segment COLLATE "C" LIMIT 200
 )
 SELECT jsonb_build_object(
   'pages',(SELECT count(*)::int FROM below),
   'affected',(SELECT count(*) FILTER(WHERE issues>0)::int FROM below),
   'issues',(SELECT coalesce(sum(issues),0)::int FROM below),
   'errors',(SELECT count(*) FILTER(WHERE status>=400)::int FROM below),
   'more',coalesce((SELECT max(listed)>200 FROM ranked),false),
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('segment',r.segment,'pages',r.pages,
     'affected',r.affected,'issues',r.issues,'errors',r.errors)
     ORDER BY r.segment IS NULL DESC,r.pages DESC,r.segment COLLATE "C") FROM ranked r),'[]'::jsonb)
 ));
END $$;
CREATE FUNCTION data.common_pages(w uuid,before uuid,after uuid) RETURNS TABLE(before_issues text[],after_issues text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,before) IS NOT TRUE OR data.insight_visible(w,after) IS NOT TRUE THEN RETURN; END IF;
 RETURN QUERY SELECT e.issues,l.issues
 FROM data.audit_page e JOIN data.audit_page l ON l.workspace_id=w AND l.audit_id=after AND l.url_id=e.url_id
 WHERE e.workspace_id=w AND e.audit_id=before;
END $$;
CREATE FUNCTION data.audit_addresses(w uuid,a uuid,ordinals int[]) RETURNS TABLE(ordinal int,url_id uuid,path text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN; END IF;
 IF cardinality(ordinals)>2000 THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY SELECT p.ordinal,p.url_id,u.path FROM data.audit_page p
 JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
 WHERE p.workspace_id=w AND p.audit_id=a AND p.ordinal=ANY(ordinals);
END $$;
REVOKE ALL ON FUNCTION data.link_groups(uuid,uuid,text,text,int,int),data.link_start(uuid,uuid,text,text,int) FROM PUBLIC;
REVOKE ALL ON FUNCTION data.links_from(uuid,uuid,int,text,text),data.audit_tree(uuid,uuid,text),
 data.common_pages(uuid,uuid,uuid),data.audit_addresses(uuid,uuid,int[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.links_from(uuid,uuid,int,text,text),data.audit_tree(uuid,uuid,text),
 data.common_pages(uuid,uuid,uuid),data.audit_addresses(uuid,uuid,int[]) TO cf_app;
