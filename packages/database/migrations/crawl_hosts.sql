-- Plan 13a. Site crawls across the subdomains of the website (ADR 0008).
--
-- The member's choice lives beside the job, because jobs.check_interactive_render
-- keeps the job input to its known keys. Only a free, owner-confirmed public HTML
-- crawl of links records it, inside its own admission transaction.
CREATE TABLE jobs.crawl_hosts(
 operation_id uuid PRIMARY KEY REFERENCES jobs.operation(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL
);
ALTER TABLE jobs.crawl_hosts ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.crawl_hosts FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.crawl_hosts TO cf_migrate USING (true) WITH CHECK(true);

CREATE FUNCTION jobs.include_subdomains(op uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR coalesce(current_setting('cf.public_lease',true),'')='' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.operation WHERE id=op FOR UPDATE;
 IF NOT FOUND OR app.permits(j.workspace_id,true) IS NOT TRUE OR j.organization_id::text<>app.config('org')
    OR j.actor<>app.config('actor') OR j.status<>'queued' OR j.started_at IS NOT NULL
    OR j.public_https_approval_id IS NULL OR j.https_approval_id IS NOT NULL OR j.price<>0
    OR j.input->>'mode' IS DISTINCT FROM 'http' OR j.input ?| ARRAY['render','packageId','crawl','urls']
 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO jobs.crawl_hosts(operation_id,workspace_id) VALUES (op,j.workspace_id);
END $$;
REVOKE ALL ON FUNCTION jobs.include_subdomains(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.include_subdomains(uuid) TO cf_app;

-- The leased job of the calling worker includes subdomains.
CREATE FUNCTION jobs.crawl_subdomains(op uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_worker' AND op::text=app.config('job')
   AND EXISTS(SELECT FROM jobs.crawl_hosts h WHERE h.operation_id=op)
$$;
REVOKE ALL ON FUNCTION jobs.crawl_subdomains(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.crawl_subdomains(uuid) TO cf_worker;

-- Further hosts of a workspace get a small number once. An address keeps its host
-- number, so the same path on two hosts stays two addresses and runs compare per
-- address as before. 0 is the workspace host and its www twin.
CREATE TABLE data.site_host(
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 id smallint NOT NULL CHECK (id BETWEEN 1 AND 30000),
 name text NOT NULL CHECK (length(name)<=253 AND name ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$'),
 PRIMARY KEY(workspace_id,id),
 UNIQUE(workspace_id,name)
);
ALTER TABLE data.site_host ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.site_host FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.site_host TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY visible ON data.site_host FOR SELECT TO cf_app USING (app.permits(workspace_id,false));
GRANT SELECT ON data.site_host TO cf_app;

ALTER TABLE data.url_ref ADD COLUMN host smallint NOT NULL DEFAULT 0 CHECK (host BETWEEN 0 AND 30000);
CREATE UNIQUE INDEX url_ref_host_identity ON data.url_ref(workspace_id,normalization,path,host);
ALTER TABLE data.url_ref DROP CONSTRAINT url_ref_workspace_id_normalization_path_unique;
GRANT SELECT (host) ON data.url_ref TO cf_app;

-- As audit_link_metrics.sql, plus the hosts of a crawl across subdomains. Every host
-- of the document lies below the workspace host (minus www) and only a job with the
-- recorded choice may carry hosts.
CREATE OR REPLACE FUNCTION data.persist_pages(op uuid,doc jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET enable_nestloop=off AS $$
DECLARE j jobs.operation; a data.audit; w uuid; total integer; warnings integer; base text; numbers smallint[];
BEGIN
 IF session_user<>'cf_worker' OR jobs.publishable(op) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 w:=j.workspace_id;
 SELECT * INTO STRICT a FROM data.audit WHERE id=j.result_id AND operation_id=j.id AND workspace_id=w;
 SELECT count(*),count(*) FILTER(WHERE issue->>'severity'='warning') INTO total,warnings
 FROM jsonb_array_elements(doc->'pages') page CROSS JOIN LATERAL jsonb_array_elements(page->'issues') issue;
 IF a.pages_checked<>jsonb_array_length(doc->'pages') OR a.finding_count<>total OR a.warning_count<>warnings
   OR (CASE WHEN j.input ? 'render' THEN (
        j.input->>'mode'='http' AND j.input->'render'='true'::jsonb AND j.public_https_approval_id IS NOT NULL
        AND j.owner_verified_at IS NOT NULL AND a.pages_checked BETWEEN 1 AND LEAST(10,(j.input->>'pageLimit')::integer)
        AND ((doc->>'rendering'='rendered' AND a.source='rendered' AND EXISTS(
          SELECT FROM jsonb_array_elements(doc->'pages') page WHERE page->>'status'='200'))
          OR (doc->>'rendering'='fallback' AND a.source='http' AND a.coverage='partial')))
      ELSE (NOT (doc ? 'rendering') AND a.source=j.input->>'mode') END) IS NOT TRUE
   OR a.normalization IS DISTINCT FROM (doc->>'normalization')::integer
   OR a.rule_version IS DISTINCT FROM (doc->>'ruleVersion')::integer OR jsonb_array_length(doc->'links')>250000
   THEN RAISE insufficient_privilege; END IF;
 IF doc ? 'hosts' THEN
   base:=regexp_replace((SELECT s.domain FROM app.workspace s WHERE s.id=w),'^www[.]','');
   IF NOT EXISTS(SELECT FROM jobs.crawl_hosts h WHERE h.operation_id=op) OR jsonb_typeof(doc->'hosts')<>'array'
      OR jsonb_array_length(doc->'hosts') NOT BETWEEN 1 AND 49
      OR EXISTS(SELECT FROM jsonb_array_elements_text(doc->'hosts') n(name)
        WHERE right(n.name,length(base)+1)<>'.'||base OR n.name='www.'||base)
      OR EXISTS(SELECT FROM jsonb_array_elements(doc->'pages') page WHERE page ? 'host'
        AND (page->>'host')::int NOT BETWEEN 1 AND jsonb_array_length(doc->'hosts'))
   THEN RAISE insufficient_privilege; END IF;
   PERFORM FROM app.workspace WHERE id=w FOR UPDATE;
   INSERT INTO data.site_host(workspace_id,id,name)
   SELECT w,coalesce((SELECT max(id) FROM data.site_host WHERE workspace_id=w),0)+row_number() OVER (ORDER BY n.ord),n.name
   FROM jsonb_array_elements_text(doc->'hosts') WITH ORDINALITY n(name,ord)
   WHERE NOT EXISTS(SELECT FROM data.site_host s WHERE s.workspace_id=w AND s.name=n.name);
   SELECT array_agg(s.id ORDER BY n.ord) INTO numbers
   FROM jsonb_array_elements_text(doc->'hosts') WITH ORDINALITY n(name,ord)
   JOIN data.site_host s ON s.workspace_id=w AND s.name=n.name;
 ELSIF EXISTS(SELECT FROM jsonb_array_elements(doc->'pages') page WHERE page ? 'host') THEN
   RAISE insufficient_privilege;
 END IF;
 INSERT INTO data.url_ref(workspace_id,path,normalization,host)
 SELECT w,page->>'path',a.normalization,coalesce(numbers[(page->>'host')::int],0)
 FROM jsonb_array_elements(doc->'pages') page
 ON CONFLICT(workspace_id,normalization,path,host) DO NOTHING;
 INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,outgoing,status,facts,issues,incoming)
 SELECT w,a.id,u.id,p.ord-1,(p.page->>'outgoing')::int,(p.page->>'status')::int,nullif(p.page->'facts','null'::jsonb),
   ARRAY(SELECT issue->>'rule' FROM jsonb_array_elements(p.page->'issues') issue),coalesce(i.incoming,0)
 FROM jsonb_array_elements(doc->'pages') WITH ORDINALITY p(page,ord)
 JOIN data.url_ref u ON u.workspace_id=w AND u.path=p.page->>'path' AND u.normalization=a.normalization
   AND u.host=coalesce(numbers[(p.page->>'host')::int],0)
 LEFT JOIN (
   SELECT (e->>'to')::int AS target,sum(jsonb_array_length(e->'occurrences'))::int AS incoming
   FROM jsonb_array_elements(doc->'links') e GROUP BY 1
 ) i ON i.target=p.ord-1;
 PERFORM data.store_links(w,a.id,doc->'links');
 IF j.input ? 'packageId' THEN PERFORM data.follow_up(w,(j.input->>'packageId')::uuid,a); END IF;
 PERFORM data.compact(w);
END $$;
