ALTER TABLE data.audit_page ADD COLUMN content_profile text, ADD COLUMN content_score jsonb;
-- content_profile: what the audit read from the text (ContentFeatures), kept once per website.
-- content_score: the short remainder every audit keeps for its history, as an array of
--  fingerprint, language, readability index, claims, claims with a source, frequent words,
--  time of the last seen change or null, and since when the text has been as it is.

-- A recheck, a selected export, a list of addresses or an interrupted run says nothing about the
-- whole website.
CREATE FUNCTION data.subset_run(source text,coverage text,interrupted boolean,input jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coverage='partial'
  AND (interrupted OR source='export' OR coalesce(input ?| ARRAY['packageId','urls'],false))
$$;
REVOKE ALL ON FUNCTION data.subset_run(text,text,boolean,jsonb) FROM PUBLIC,cf_app,cf_worker;

-- The audit the content area works with: the newest of the whole website. A part stands in only
-- while there is nothing else, and an expired audit only names its date.
CREATE FUNCTION data.content_basis(w uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.id FROM data.audit a LEFT JOIN jobs.operation j ON j.id=a.operation_id AND j.workspace_id=w
 WHERE a.workspace_id=w AND app.module_site('content',false)=w AND data.accessible_audit(w,a.id)
 ORDER BY data.expiry(a.checked_at)<=extract(epoch FROM statement_timestamp())*1000,
  data.subset_run(a.source,a.coverage,a.interrupted,j.input),
  a.checked_at DESC NULLS LAST,a.revision DESC NULLS LAST LIMIT 1
$$;
REVOKE ALL ON FUNCTION data.content_basis(uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.content_basis(uuid) TO cf_app;

-- Publication already holds the workspace lock.
CREATE FUNCTION data.store_content_scores(op uuid,gen integer,profiles jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; r data.audit; part boolean;
BEGIN
 IF session_user<>'cf_worker' OR jobs.publishable(op) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op AND generation=gen;
 SELECT a.* INTO STRICT r FROM data.audit a JOIN app.workspace w ON w.id=a.workspace_id
 WHERE a.workspace_id=j.workspace_id AND a.id=j.result_id AND a.operation_id=op
   AND w.organization_id=j.organization_id AND w.customer_id=j.customer_id;
 IF j.input->>'mode'='export' AND NOT EXISTS(
   SELECT FROM data.local_import i WHERE i.workspace_id=r.workspace_id AND i.operation_id=op
    AND coalesce(i.result->'profiles','[]'::jsonb)=profiles)
 THEN RAISE insufficient_privilege; END IF;
 -- An interrupted run publishes its checkpoint. What it read of each page is in its journal.
 IF r.interrupted AND jsonb_array_length(profiles)=0 THEN
  WITH read AS (
   SELECT DISTINCT ON (key) c.entry#>>'{observation,path}' AS key,
     c.entry#>>'{observation,analysis,signals,profile}' AS raw
   FROM jobs.audit_crawl c WHERE c.operation_id=op AND c.workspace_id=r.workspace_id
     AND c.entry#>>'{observation,analysis,signals,profile}' IS NOT NULL ORDER BY key,c.seq DESC
  )
  SELECT coalesce(jsonb_agg(read.raw ORDER BY p.ordinal),'[]'::jsonb) INTO profiles
  FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
  LEFT JOIN data.site_host h ON h.workspace_id=u.workspace_id AND h.id=u.host
  LEFT JOIN read ON read.key=coalesce('//'||h.name,'')||u.path
  WHERE p.workspace_id=r.workspace_id AND p.audit_id=r.id;
 END IF;
 WITH fresh AS MATERIALIZED (
  SELECT p.ordinal,p.url_id,v.raw,v.raw::jsonb->'features' AS f
  FROM jsonb_array_elements_text(profiles) WITH ORDINALITY v(raw,n)
  JOIN data.audit_page p ON p.workspace_id=r.workspace_id AND p.audit_id=r.id AND p.ordinal=v.n-1
  WHERE p.status=200 AND p.facts IS NOT NULL AND octet_length(v.raw)<=5000
 ), known AS MATERIALIZED (
  -- The newest earlier reading of the same address, whatever kind of run it was.
  SELECT DISTINCT ON (o.url_id) o.url_id,o.content_score AS score
  FROM fresh f JOIN data.audit_page o ON o.workspace_id=r.workspace_id AND o.url_id=f.url_id
    AND o.audit_id<>r.id AND o.content_score IS NOT NULL
  JOIN data.audit a ON a.workspace_id=r.workspace_id AND a.id=o.audit_id
    AND (a.checked_at,a.revision)<(r.checked_at,r.revision)
  JOIN jobs.operation prev ON prev.id=a.operation_id AND prev.workspace_id=r.workspace_id
    AND prev.organization_id=j.organization_id AND prev.customer_id=j.customer_id
  ORDER BY o.url_id,a.checked_at DESC,a.revision DESC
 )
 UPDATE data.audit_page p SET content_profile=f.raw,content_score=jsonb_build_array(
   f.f->'fingerprint',f.f->'language',f.f->'lix',f.f->'claims',f.f->'cited',
   (SELECT coalesce(string_agg(t.word,' ' ORDER BY t.n),'')
    FROM jsonb_array_elements_text(f.f->'terms') WITH ORDINALITY t(word,n)),
   CASE WHEN k.score IS NULL THEN NULL WHEN k.score->0=f.f->'fingerprint' THEN k.score->6
    ELSE to_jsonb(r.checked_at) END,
   CASE WHEN k.score->0=f.f->'fingerprint' THEN k.score->7 ELSE to_jsonb(r.checked_at) END)
 FROM fresh f LEFT JOIN known k ON k.url_id=f.url_id
 WHERE p.workspace_id=r.workspace_id AND p.audit_id=r.id AND p.ordinal=f.ordinal;
 IF NOT FOUND THEN RETURN; END IF;
 -- A website keeps the large profile of its newest run, and a part of it never replaces the whole.
 part:=data.subset_run(r.source,r.coverage,r.interrupted,j.input);
 UPDATE data.audit_page p SET content_profile=NULL
 WHERE p.workspace_id=r.workspace_id AND p.content_profile IS NOT NULL AND p.audit_id IN (
   SELECT a.id FROM data.audit a LEFT JOIN jobs.operation o ON o.id=a.operation_id AND o.workspace_id=a.workspace_id
   WHERE a.workspace_id=r.workspace_id AND a.id<>r.id
     AND (NOT part OR data.subset_run(a.source,a.coverage,a.interrupted,o.input)));
END $$;
REVOKE ALL ON FUNCTION data.store_content_scores(uuid,integer,jsonb) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION data.store_content_scores(uuid,integer,jsonb) TO cf_worker;

-- The readings behind the scores: one page in every kept audit up to this one, or all pages in
-- this audit and the one before. Only one page brings its large profile along.
CREATE FUNCTION data.content_scores(w uuid,basis uuid,page uuid) RETURNS TABLE(
 audit uuid,"checkedAt" bigint,complete boolean,url uuid,score jsonb,profile jsonb,title text,types jsonb,
 headings integer,words integer,subheadings integer,incoming integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH visible AS MATERIALIZED (
  SELECT a.id,a.checked_at,a.revision,a.coverage FROM data.audit a
  JOIN data.audit b ON b.workspace_id=w AND b.id=basis
  LEFT JOIN jobs.operation j ON j.id=a.operation_id AND j.workspace_id=w
  WHERE a.workspace_id=w AND app.module_site('content',false)=w
    AND (a.id=b.id OR (a.checked_at,a.revision)<(b.checked_at,b.revision)
      AND NOT data.subset_run(a.source,a.coverage,a.interrupted,j.input))
    AND EXISTS(SELECT FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a.id
      AND p.content_score IS NOT NULL)
    AND data.insight_visible(w,a.id)
  ORDER BY a.checked_at DESC,a.revision DESC LIMIT CASE WHEN page IS NULL THEN 2 ELSE 20 END
 )
 SELECT v.id,v.checked_at,v.coverage='complete',p.url_id,p.content_score,
   CASE WHEN page IS NOT NULL THEN p.content_profile::jsonb->'features' END,
   p.facts->>'title',p.facts#>'{structured,types}',(p.facts->>'headings')::integer,
   (p.facts#>>'{content,words}')::integer,(p.facts#>>'{content,subheadings}')::integer,l.content_sources
 FROM visible v JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=v.id
 LEFT JOIN data.audit_link_page l ON l.workspace_id=w AND l.audit_id=p.audit_id AND l.ordinal=p.ordinal
 WHERE p.content_score IS NOT NULL AND (page IS NULL OR p.url_id=page)
$$;
REVOKE ALL ON FUNCTION data.content_scores(uuid,uuid,uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.content_scores(uuid,uuid,uuid) TO cf_app;

CREATE OR REPLACE FUNCTION data.stage_export(w uuid,op uuid,doc jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE OR doc IS NULL OR octet_length(doc::text)>4194304
    OR (doc - 'details' - 'coverage' - 'profiles')<>'{}'::jsonb OR doc->>'coverage' NOT IN ('complete','partial')
    OR (doc ? 'profiles' AND (jsonb_typeof(doc->'profiles')<>'array'
        OR jsonb_array_length(doc->'profiles')<>jsonb_array_length(doc#>'{details,pages}')
        OR EXISTS(SELECT FROM jsonb_array_elements(doc->'profiles') v
          WHERE jsonb_typeof(v) NOT IN ('string','null') OR octet_length(v#>>'{}')>5000)))
    OR NOT EXISTS(SELECT FROM jobs.operation j JOIN jobs.request r ON r.operation_id=j.id
       WHERE j.id=op AND j.workspace_id=w AND j.organization_id=app.config('org')::uuid
         AND j.actor=app.config('actor') AND j.status='queued' AND j.generation=0 AND j.price=0
         AND j.input->>'mode'='export' AND r.key=app.config('request')::uuid AND r.command='audit.start'
         AND j.access_revision=app.config('stamp')
         AND jsonb_array_length(doc#>'{details,pages}') BETWEEN 1 AND (j.input->>'pageLimit')::integer)
 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO data.local_import(workspace_id,operation_id,result,expires_at) VALUES(w,op,doc,now_ms+3600000);
END $$;
