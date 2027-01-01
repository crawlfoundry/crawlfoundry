-- Only a person in their own session, including read-only website members.
CREATE FUNCTION app.search_person(w uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT s."userId" FROM auth.session s
 WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."expiresAt">statement_timestamp()
 AND s."userId"=app.personal_actor() AND s."userId"=app.config('actor') AND app.permits(w,false)
$$;
REVOKE ALL ON FUNCTION app.search_person(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.search_person(uuid) TO cf_app;

ALTER TABLE app.recent_search FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.recent_search TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY own_recent ON app.recent_search FOR SELECT TO cf_app USING (
 workspace_id=app.config('site')::uuid AND organization_id=app.config('org')::uuid
 AND user_id=(SELECT app.search_person(app.config('site')::uuid))
 AND opened_at>extract(epoch FROM statement_timestamp())*1000-7776000000);
GRANT SELECT(organization_id,workspace_id,user_id,kind,target,opened_at) ON app.recent_search TO cf_app;

-- Later occurrences count too. The needle never becomes a pattern.
CREATE FUNCTION app.search_start(label text,needle text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
DECLARE rest text:=lower(label COLLATE pg_unicode_fast); term text:=lower(needle COLLATE pg_unicode_fast); n integer; prior text;
BEGIN
 LOOP
   n:=strpos(rest,term);
   IF n=0 THEN RETURN false; END IF;
   IF n>1 THEN prior:=substr(rest,n-1,1); END IF;
   IF prior IS NULL OR prior COLLATE pg_unicode_fast !~ '[[:alnum:]]' THEN RETURN true; END IF;
   prior:=substr(rest,n,1);
   rest:=substr(rest,n+1);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION app.search_start(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.search_start(text,text) TO cf_app;

-- Same audit, retention and transfer checks as the content inventory.
CREATE FUNCTION data.search_pages(w uuid,q text,ids uuid[],page_no integer DEFAULT NULL)
RETURNS TABLE(id uuid,name text,title text,total integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH basis AS MATERIALIZED (
   SELECT data.content_basis(w) AS audit,coalesce(a.origin,'https://'||a.domain) AS home
   FROM app.workspace a WHERE a.id=w AND app.search_person(w) IS NOT NULL
    AND app.module_site('keywords',false)=w AND app.module_site('content',false)=w
 ), pages AS (
   SELECT p.url_id,data.page_key(u.path,h.name) AS label,p.facts->>'title' AS heading,
     -- The domain is part of every page. Only a pasted address is compared with it.
     CASE WHEN strpos(q,'/')>0 THEN coalesce('https://'||h.name,b.home)||u.path
       ELSE data.page_key(u.path,h.name) END AS address
   FROM basis b JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=b.audit
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   LEFT JOIN data.site_host h ON h.workspace_id=w AND h.id=u.host AND u.host<>0
   WHERE data.insight_visible(w,b.audit) AND (ids IS NULL OR p.url_id=ANY(ids))
 )
 SELECT url_id,label,left(heading,160),count(*) OVER ()::integer FROM pages
 WHERE ids IS NOT NULL OR strpos(lower(address COLLATE pg_unicode_fast),lower(q COLLATE pg_unicode_fast))>0
   OR strpos(lower(heading COLLATE pg_unicode_fast),lower(q COLLATE pg_unicode_fast))>0
 ORDER BY (app.search_start(address,q) OR coalesce(app.search_start(heading,q),false)) DESC,
   length(label),lower(label COLLATE pg_unicode_fast),url_id
 LIMIT CASE WHEN ids IS NOT NULL THEN 20 WHEN page_no IS NULL THEN 4 ELSE 8 END
 OFFSET CASE WHEN page_no BETWEEN 1 AND 10000 THEN (page_no-1)*8 ELSE 0 END
$$;

-- Keep each evidence reader's source, binding and transfer checks.
CREATE FUNCTION data.search_tasks(w uuid,q text,ids uuid[],titles jsonb,page_no integer DEFAULT NULL)
RETURNS TABLE(id uuid,number integer,name text,state text,total integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH allowed AS MATERIALIZED (
   SELECT a.language FROM app.workspace a WHERE a.id=w AND app.search_person(w) IS NOT NULL
    AND app.module_site('agents',false)=w
 ), candidates AS (
   SELECT p.id,p.number,p.decision,a.language,
     CASE WHEN EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=p.id) THEN 'audit'
       WHEN EXISTS(SELECT FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=p.id) THEN 'search'
       WHEN EXISTS(SELECT FROM data.data_evidence e WHERE e.workspace_id=w AND e.package_id=p.id) THEN 'data'
       WHEN data.free_task(w,p.id) THEN 'free' END AS source
   FROM allowed a JOIN data.work_package p ON p.workspace_id=w
   WHERE (ids IS NULL OR p.id=ANY(ids)) AND NOT data.withheld_work(w,p.id)
    AND NOT app.in_trash(w,'actions.task',p.id::text)
    AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint
      AND d.code='not_now' AND d.revoked_at IS NULL AND d.until>extract(epoch FROM statement_timestamp())*1000)
 ), subjects AS (
   SELECT p.id,p.number,p.decision,p.source='free' AS free,
     x.before->>'state'='expired' OR x.after->>'state'='expired' AS expired,x.after->>'outcome' AS outcome,
     coalesce(x.goal,
       coalesce(titles->p.language->>(x.before#>>'{snapshot,rule}'),x.before#>>'{snapshot,rule}')
         ||' '||(x.before#>>'{snapshot,path}'),
       x.before#>>'{snapshot,keyword}',x.before#>>'{snapshot,query}',
       x.before#>>'{snapshot,url}',x.before#>>'{snapshot,domain}','#'||p.number) AS label
   FROM candidates p CROSS JOIN LATERAL (
     SELECT b.goal,NULL::jsonb AS before,NULL::jsonb AS after
     FROM LATERAL (SELECT v.body->>'goal' AS goal FROM data.work_brief v WHERE v.workspace_id=w AND v.package_id=p.id
       ORDER BY v.version DESC LIMIT 1) b WHERE p.source='free'
     UNION ALL
     SELECT NULL,c.search->'before',c.search->'after' FROM data.work_context(w,p.id) c
       WHERE p.source='search' AND c.search IS NOT NULL
     UNION ALL
     SELECT NULL,d.item->'before',d.item->'after' FROM data.read_data_work(w,p.id) d
       WHERE p.source='data' AND d.item#>>'{before,state}'<>'withheld'
     UNION ALL
     SELECT NULL,b.proof,f.proof FROM data.read_proofs(w,p.id) b
       LEFT JOIN data.read_proofs(w,p.id) f ON NOT f.baseline
       WHERE p.source='audit' AND b.baseline AND data.audit_package(w,p.id)
   ) x
 ), chosen AS MATERIALIZED (
   SELECT s.id,s.number,s.decision,s.expired,s.outcome,s.free,s.label,count(*) OVER ()::integer AS total
   FROM subjects s
   WHERE ids IS NOT NULL OR strpos(lower(s.label COLLATE pg_unicode_fast),lower(q COLLATE pg_unicode_fast))>0
     OR strpos('#'||s.number,q)>0
   ORDER BY (app.search_start(s.label,q) OR app.search_start('#'||s.number,q)) DESC,
     length(s.label),lower(s.label COLLATE pg_unicode_fast),s.id
   LIMIT CASE WHEN ids IS NOT NULL THEN 20 WHEN page_no IS NULL THEN 4 ELSE 8 END
   OFFSET CASE WHEN page_no BETWEEN 1 AND 10000 THEN (page_no-1)*8 ELSE 0 END
 )
 SELECT c.id,c.number,c.label,CASE
   WHEN c.free THEN data.free_work(w,c.id)#>>'{0,state}'
   WHEN c.expired THEN 'expired'
   WHEN c.decision IS NULL THEN 'open' WHEN c.decision='declined' THEN 'declined'
   ELSE coalesce(nullif(c.outcome,'baseline'),'waiting') END,c.total FROM chosen c
$$;
REVOKE ALL ON FUNCTION data.search_pages(uuid,text,uuid[],integer),data.search_tasks(uuid,text,uuid[],jsonb,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.search_pages(uuid,text,uuid[],integer),data.search_tasks(uuid,text,uuid[],jsonb,integer) TO cf_app;

-- Share the same check between remembering a target and the personal extract.
CREATE FUNCTION app.search_target(w uuid,k text,t uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.search_person(w) IS NOT NULL AND CASE k
  WHEN 'keyword' THEN app.module_site('keywords',false)=w AND EXISTS(
    SELECT FROM data.keyword WHERE workspace_id=w AND id=t AND removal IS NULL)
  WHEN 'report' THEN app.module_site('reports',false)=w AND EXISTS(
    SELECT FROM data.document WHERE workspace_id=w AND kind='report' AND id=t
      AND data.document_shared(w,id,kind) AND NOT app.in_trash(w,'reports.report',id::text))
  WHEN 'page' THEN EXISTS(SELECT FROM data.search_pages(w,NULL,ARRAY[t]))
  WHEN 'task' THEN EXISTS(SELECT FROM data.search_tasks(w,NULL,ARRAY[t],NULL))
  ELSE false END
$$;
REVOKE ALL ON FUNCTION app.search_target(uuid,text,uuid) FROM PUBLIC;

CREATE FUNCTION app.personal_recent_search(w uuid)
RETURNS TABLE(organization_id uuid,workspace_id uuid,user_id text,kind text,target uuid,opened_at bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.organization_id,r.workspace_id,r.user_id,r.kind,r.target,r.opened_at
 FROM app.recent_search r WHERE r.workspace_id=w AND r.organization_id=app.config('org')::uuid
   AND r.user_id=app.search_person(w) AND r.opened_at>extract(epoch FROM statement_timestamp())*1000-7776000000
   AND app.search_target(w,r.kind,r.target) ORDER BY r.opened_at DESC LIMIT 20
$$;
REVOKE ALL ON FUNCTION app.personal_recent_search(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.personal_recent_search(uuid) TO cf_app;

CREATE FUNCTION app.change_recent_search(w uuid,remember boolean,k text,t uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.search_person(w); team uuid:=app.config('org')::uuid; moment bigint;
BEGIN
 IF who IS NULL OR remember IS NULL OR (k IS NULL)<>(t IS NULL) THEN RAISE insufficient_privilege; END IF;
 -- Serialize only this person's list, including simultaneous opens and clears.
 PERFORM pg_advisory_xact_lock(hashtext('cf.recent:'||who),hashtext(w::text));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM FROM auth.session s WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."userId"=who
   AND s."expiresAt">clock_timestamp() FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=who AND m.organization_id=team AND m.active FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.workspace a WHERE a.id=w AND a.organization_id=team FOR SHARE;
 IF NOT FOUND OR app.search_person(w) IS DISTINCT FROM who THEN RAISE insufficient_privilege; END IF;
 IF NOT remember THEN
   DELETE FROM app.recent_search r WHERE r.workspace_id=w AND r.organization_id=team AND r.user_id=who
     AND (t IS NULL OR (r.kind,r.target)=(k,t));
   RETURN true;
 END IF;
 IF t IS NULL OR app.search_target(w,k,t) IS NOT TRUE THEN RETURN false; END IF;
 SELECT greatest(floor(extract(epoch FROM clock_timestamp())*1000)::bigint,max(r.opened_at)+1)
 INTO moment FROM app.recent_search r WHERE r.workspace_id=w AND r.user_id=who AND r.organization_id=team;
 INSERT INTO app.recent_search AS r(organization_id,workspace_id,user_id,kind,target,opened_at)
 VALUES(team,w,who,k,t,moment) ON CONFLICT(workspace_id,user_id,kind,target)
 DO UPDATE SET opened_at=excluded.opened_at WHERE r.organization_id=team;
 IF NOT FOUND THEN RETURN false; END IF;
 DELETE FROM app.recent_search r WHERE r.workspace_id=w AND r.organization_id=team AND r.user_id=who
   AND (r.kind,r.target) IN (SELECT x.kind,x.target FROM app.recent_search x
     WHERE x.workspace_id=w AND x.organization_id=team AND x.user_id=who ORDER BY x.opened_at DESC OFFSET 20);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION app.change_recent_search(uuid,boolean,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.change_recent_search(uuid,boolean,text,uuid) TO cf_app;

INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person)
 SELECT max(position)+1,'app.recent_search','erase','workspace_id=$1','organization_id=$1','user_id=$1'
 FROM app.erasure_rule;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('app.forget_person(text,text)',$a$DELETE FROM app.appearance WHERE user_id=person;$a$,
    $b$DELETE FROM app.recent_search WHERE user_id=person;$b$),
   ('app.expire_exports()',$a$DELETE FROM app.export_file f WHERE f.at<=at_ms-31536000000;$a$,
    $b$DELETE FROM app.recent_search WHERE opened_at<=at_ms-7776000000;$b$)) v(name,marker,addition) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.marker||E'\n '||edit.addition);
 END LOOP;
END $$;
