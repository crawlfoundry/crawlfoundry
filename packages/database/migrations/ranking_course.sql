-- What the website checks saw of pages, for the view and the tool that look into a loss: every check
-- between two days that has the page, or a complete one that did not reach it, and the last one
-- before them that has it. n is the place of the page in the question. All pages are compared with
-- the addresses of the website in one pass. A connection needs the right to read the audit.
CREATE FUNCTION data.page_checks(w uuid,p_urls text[],p_from integer[],p_to integer[],p_most integer)
RETURNS TABLE(n integer,since boolean,checked_at bigint,complete boolean,rule_version integer,status integer,
 issues text[],incoming integer,title text,noindex boolean,words integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH ask AS MATERIALIZED (SELECT x.n::integer AS n,data.rank_page(x.url) AS page,
   x.a*86400000::bigint AS a,(x.b+1)*86400000::bigint AS b
  FROM unnest(p_urls[1:100],p_from,p_to) WITH ORDINALITY x(url,a,b,n)
  WHERE w=app.module_site('keywords',false) AND data.lends(w,'audit')),
 address AS MATERIALIZED (SELECT q.n,array_agg(u.id) AS ids
  FROM (SELECT u.id,data.rank_page('https://'||x.domain||u.path) AS page FROM data.url_ref u JOIN app.workspace x ON x.id=u.workspace_id
   WHERE u.workspace_id=w AND u.host=0) u JOIN ask q ON q.page=u.page GROUP BY q.n),
 audits AS MATERIALIZED (SELECT a.id,a.checked_at,a.coverage='complete' AS complete,a.rule_version FROM data.audit a
  WHERE a.workspace_id=w AND EXISTS(SELECT FROM ask) AND a.source<>'sample' AND data.accessible_audit(w,a.id)
   AND data.expiry(a.checked_at)>extract(epoch FROM statement_timestamp())*1000),
 seen AS (SELECT q.n,a.checked_at>=q.a AS since,a.checked_at,a.complete,a.rule_version,p.status,p.issues,p.incoming,
   p.facts->>'title' AS title,p.facts->'noindex' AS noindex,p.facts#>'{content,words}' AS words
  FROM ask q JOIN audits a ON a.checked_at<q.b LEFT JOIN address d ON d.n=q.n
  LEFT JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a.id AND p.url_id=ANY(d.ids)
  WHERE p.status IS NOT NULL OR (a.complete AND a.checked_at>=q.a)),
 ranked AS (SELECT s.*,row_number() OVER (PARTITION BY s.n,s.since
   ORDER BY CASE WHEN s.since THEN s.checked_at ELSE -s.checked_at END) AS place FROM seen s)
 SELECT r.n,r.since,r.checked_at,r.complete,r.rule_version,r.status,r.issues,r.incoming,r.title,
  CASE WHEN jsonb_typeof(r.noindex)='boolean' THEN r.noindex::boolean END,
  CASE WHEN jsonb_typeof(r.words)='number' THEN r.words::integer END
 FROM ranked r WHERE r.place<=CASE WHEN r.since THEN least(greatest(p_most,1),500) ELSE 1 END ORDER BY r.n,r.checked_at
$$;
REVOKE ALL ON FUNCTION data.page_checks(uuid,text[],integer[],integer[],integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.page_checks(uuid,text[],integer[],integer[],integer) TO cf_app;
-- It answers for one page and one day, which page_checks does as well.
DROP FUNCTION data.checks_around(uuid,text,integer);
