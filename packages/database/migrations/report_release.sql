-- The application role has no direct privileges on releases. Customer sessions
-- do not acquire workspace authority or SELECT on documents through this path.
ALTER TABLE app.report_release FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.report_release TO cf_migrate USING (true) WITH CHECK (true);

CREATE FUNCTION app.report_recipients(w uuid) RETURNS TABLE(person text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT m.user_id FROM app.workspace s
 JOIN app.membership m ON m.organization_id=s.organization_id
 WHERE s.id=w AND m.active AND m.role='member' AND m.level='customer' AND NOT m.billing
   AND (m.scope='all' OR EXISTS (
     SELECT FROM app.assignment a WHERE a.organization_id=m.organization_id AND a.user_id=m.user_id
       AND ((m.scope='customer' AND a.target=s.customer_id) OR (m.scope='site' AND a.target=s.id))))
$$;

-- Deliberately omit the original source field, document metadata and all other
-- objects. Reject explicit monetary values even when embedded in edited prose.
CREATE FUNCTION app.report_projection(title text,body jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH safe AS (
   SELECT jsonb_strip_nulls(jsonb_build_object('title',title,'layout',body->>'layout','period',jsonb_build_object('from',body#>>'{period,from}','to',body#>>'{period,to}'),
     'language',coalesce(body->>'language','de'),
     'intro',body->>'intro','sections',(
        SELECT jsonb_agg(jsonb_build_object('heading',s->>'heading','text',s->>'text','date',s->>'date',
          'metrics',(SELECT jsonb_agg(jsonb_build_object('label',m->>'label','value',m->>'value',
             'previous',m->>'previous','change',CASE WHEN nullif(btrim(m->>'previous'),'') IS NOT NULL THEN m->>'change' END) ORDER BY position_no)
             FROM jsonb_array_elements(s->'metrics') WITH ORDINALITY AS metrics(m,position_no))) ORDER BY ord)
        FROM jsonb_array_elements(body->'sections') WITH ORDINALITY AS section(s,ord)))) AS value
   WHERE body->>'kind'='report' AND coalesce(body->'draft','false'::jsonb)='false'::jsonb AND jsonb_array_length(body->'sections') BETWEEN 1 AND 15
 )
 SELECT value FROM safe WHERE value::text !~* '[$€£¥₹₽₩₺₴₪฿₫₱¢₿]|(^|[^[:alpha:]])(EUR|USD|GBP|CHF|CAD|AUD|PLN|CZK|SEK|NOK|DKK|HUF|CNY|JPY|INR|NZD|BRL|ZAR|Franken|Zloty|Pfund|Francs?|Euro|Euros|Dollars?|Cents?)([^[:alpha:]]|$)'
$$;

CREATE FUNCTION app.report_state(w uuid,doc uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF w IS NULL OR app.module_site('reports',false) IS DISTINCT FROM w
     OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
 THEN RAISE insufficient_privilege; END IF;
 RETURN (
   SELECT jsonb_build_object('id',d.id,'version',d.version,'siteRevision',s.revision,
     'releasedAt',r.at,'recipients',(SELECT count(*) FROM app.report_recipients(w)),
     'eligible',app.report_projection(d.title,d.body) IS NOT NULL)
   FROM app.workspace s JOIN data.document d ON d.workspace_id=s.id AND d.id=doc AND d.kind='report'
   LEFT JOIN app.report_release r ON r.workspace_id=s.id AND r.document_id=d.id
     AND r.organization_id=s.organization_id AND r.customer_id=s.customer_id
     AND r.access_revision=s.access_revision AND r.revision=d.version AND r.epoch::text=app.config('epoch')
   WHERE s.id=w
 );
END $$;

CREATE FUNCTION app.change_report_release(w uuid,doc uuid,version_no int,site_revision int,action_name text,confirmed boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE state jsonb; team uuid:=app.config('org')::uuid; label text; who text:=app.config('actor');
 info jsonb; manager app.membership;
BEGIN
 IF confirmed IS NOT TRUE OR action_name IS NULL OR action_name NOT IN ('release','withdraw')
    OR w IS NULL OR app.module_site('reports',true) IS DISTINCT FROM w
    OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
 THEN RAISE insufficient_privilege; END IF;
 -- Match module toggles and customer assignment changes. Do not lock another
 -- tenant's organization before the initial scope and role checks above.
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 info:=app.org_info(team);
 manager:=app.lock_org(team,info->>'accessRevision',(info->>'revision')::int);
 IF manager.user_id IS NULL THEN RETURN 'conflict'; END IF;
 PERFORM app.lock_module(w,'reports');
 state:=app.report_state(w,doc);
 IF state IS NULL THEN RETURN 'not_found'; END IF;
 -- A delayed publish request cannot reactivate a later withdrawal, even when
 -- the report text itself has not changed.
 IF (state->>'version')::int IS DISTINCT FROM version_no
    OR (state->>'siteRevision')::int IS DISTINCT FROM site_revision
    OR (state->>'releasedAt' IS NULL) IS DISTINCT FROM (action_name='release')
 THEN RETURN 'conflict'; END IF;
 SELECT s.organization_id,s.domain INTO STRICT team,label FROM app.workspace s WHERE s.id=w;
 IF action_name='release' THEN
   IF state->>'eligible' IS DISTINCT FROM 'true' THEN RETURN 'invalid_request'; END IF;
   INSERT INTO app.report_release(workspace_id,document_id,organization_id,customer_id,
     access_revision,revision,actor,at,epoch)
     SELECT s.id,doc,s.organization_id,s.customer_id,s.access_revision,version_no,who,
       floor(extract(epoch FROM clock_timestamp())*1000),app.config('epoch')::uuid
     FROM app.workspace s WHERE s.id=w
   ON CONFLICT(workspace_id,document_id) DO UPDATE SET organization_id=excluded.organization_id,
     customer_id=excluded.customer_id,access_revision=excluded.access_revision,revision=excluded.revision,
     actor=excluded.actor,at=excluded.at,epoch=excluded.epoch;
 ELSE
   DELETE FROM app.report_release WHERE workspace_id=w AND document_id=doc;
 END IF;
 PERFORM app.org_event(team,CASE action_name WHEN 'release' THEN 'releaseReport' ELSE 'withdrawReport' END,
   who,doc::text,label,NULL,NULL);
 PERFORM app.changed(w);
 RETURN 'ok';
END $$;

-- The access stamp belongs to the authenticated organization, not a website.
-- Changing a report, customer, assignment, role or installation epoch ceases to
-- satisfy this join. Returning a workspace to its former customer is not a grant.
CREATE FUNCTION app.customer_reports(team uuid,page_no int,request_key text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; stamp text:=app.config('credential')::jsonb->>'expectedAccess'; result jsonb;
BEGIN
 SELECT id.actor INTO who FROM app.identity() id WHERE id.granted_site IS NULL;
 IF who IS NULL OR stamp IS NULL OR app.org_info(team)->>'accessRevision' IS DISTINCT FROM stamp
    OR NOT EXISTS(SELECT FROM app.membership m WHERE m.user_id=who AND m.organization_id=team
      AND m.active AND m.role='member' AND m.level='customer' AND NOT m.billing AND m.scope<>'none')
    OR page_no IS NULL OR page_no NOT BETWEEN 1 AND 5000
    OR (request_key IS NOT NULL AND (page_no<>1 OR request_key !~ '^[0-9a-f]{64}$'))
 THEN RAISE insufficient_privilege; END IF;

 WITH authorized AS (
   SELECT r.at,s.domain,d.title,d.body,
      encode(sha256(convert_to(jsonb_build_array(r.epoch,s.id,d.id,d.version,s.access_revision,r.at)::text,'UTF8')),'hex') AS ref
   FROM app.report_release r
   JOIN app.workspace s ON s.id=r.workspace_id AND r.organization_id=s.organization_id
     AND r.customer_id=s.customer_id AND r.access_revision=s.access_revision
   JOIN app.organization o ON o.id=s.organization_id
   JOIN data.document d ON d.workspace_id=s.id AND d.id=r.document_id AND d.kind='report' AND d.version=r.revision
   JOIN app.installation i ON i.enabled AND i.epoch=r.epoch
   WHERE r.organization_id=team AND 'reports'=ANY(app.features())
     AND NOT 'reports'=ANY(i.disabled_modules||o.disabled_modules)
     AND EXISTS(SELECT FROM app.report_recipients(s.id) p WHERE p.person=who)
 ), visible AS (
    SELECT ref,at,domain,title,body FROM authorized WHERE request_key IS NULL OR request_key=ref
    ORDER BY at DESC,ref LIMIT 26 OFFSET (page_no-1)*25
 ), selected AS (
    SELECT ref,at,domain,app.report_projection(title,body) AS content FROM visible
 )
 SELECT CASE WHEN request_key IS NULL THEN
   jsonb_build_object('items',coalesce((SELECT jsonb_agg(summary ORDER BY at DESC,ref) FROM (
     SELECT ref,at,jsonb_build_object('key',ref,'domain',domain,'title',content->>'title','period',content->'period') AS summary
     FROM selected WHERE content IS NOT NULL ORDER BY at DESC,ref LIMIT 25) entries),'[]'::jsonb),
     'more',(SELECT count(*)>25 FROM selected))
 ELSE (SELECT jsonb_build_object('key',ref,'domain',domain)||content FROM selected WHERE content IS NOT NULL)
 END INTO result;
 RETURN result;
END $$;

REVOKE ALL ON FUNCTION app.report_recipients(uuid),app.report_projection(text,jsonb),
 app.report_state(uuid,uuid),app.change_report_release(uuid,uuid,int,int,text,boolean),
 app.customer_reports(uuid,int,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_state(uuid,uuid),
 app.change_report_release(uuid,uuid,int,int,text,boolean),app.customer_reports(uuid,int,text) TO cf_app;
