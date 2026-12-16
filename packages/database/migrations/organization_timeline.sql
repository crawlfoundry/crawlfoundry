-- The timeline is private to administrators. It joins the identities behind
-- recorded actions, never a provider payload, credential, query or price.
-- A directory-wide list may gain or lose an organization while this read runs.
-- Compare the two module versions for this organization specifically.
CREATE FUNCTION app.org_timeline_stamp(team uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.module_stamp(team) WHERE session_user='cf_app'
   AND app.config('credential')::jsonb->>'kind'='session' AND app.org_info(team)->>'role' IN ('owner','admin')
$$;
REVOKE ALL ON FUNCTION app.org_timeline_stamp(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.org_timeline_stamp(uuid) TO cf_app;

CREATE FUNCTION app.org_timeline(team uuid,category text,requested uuid,needle text,
 anchor_at bigint,anchor_kind text,anchor_id uuid,anchor_site uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR (app.config('credential')::jsonb->>'kind') IS DISTINCT FROM 'session'
   OR coalesce(app.org_info(team)->>'role','') NOT IN ('owner','admin')
   OR category IS NULL OR category NOT IN ('all','organization','audit','work','keywords')
   OR length(needle)>100 OR num_nonnulls(anchor_at,anchor_kind,anchor_id) NOT IN (0,3)
 THEN RETURN NULL; END IF;
 needle:=casefold(normalize(needle) COLLATE pg_catalog.pg_unicode_fast);
 RETURN (WITH sites AS MATERIALIZED (
   SELECT a.site,a.customer,a.domain,
     'keywords'=ANY(app.features()) AND NOT 'keywords'=ANY(o.disabled_modules||i.disabled_modules) AS keywords
   FROM app.sites(requested) a JOIN app.organization o ON a.org=o.id CROSS JOIN app.installation i
   WHERE a.org=team AND i.enabled
 ), entries(kind,id,site,at,person,tag,flag,measurement,target) AS (
   SELECT 'organization',e.id,s.site,e.at,e.actor,e.action,NULL::boolean,NULL::text,e.target
   FROM app.organization_event e LEFT JOIN sites s ON
      (e.action IN ('addSite','assign') AND e.subject=s.site::text)
      OR (e.action IN ('releaseReport','withdrawReport') AND e.target=s.domain)
   WHERE e.organization_id=team AND category IN ('all','organization') AND (requested IS NULL OR s.site=requested)
   UNION ALL
   -- The time on a run is its recorded request time. Its state can change.
   SELECT 'audit',j.id,s.site,j.created_at,j.actor,j.status,(j.input->>'packageId') IS NOT NULL,NULL,NULL
   FROM jobs.operation j JOIN sites s ON j.workspace_id=s.site
   WHERE j.organization_id=team AND category IN ('all','audit')
   UNION ALL
   SELECT 'task',p.id,s.site,p.created_at,p.creator,NULL,NULL,NULL,NULL
   FROM data.work_package p JOIN sites s ON s.site=p.workspace_id WHERE category IN ('all','work')
   UNION ALL
   SELECT 'decision',p.id,s.site,p.decided_at,p.decided_by,p.decision,NULL,NULL,NULL
   FROM data.work_package p JOIN sites s ON s.site=p.workspace_id
   WHERE p.decision IS NOT NULL AND category IN ('all','work')
   UNION ALL
   SELECT 'keywords',k.id,s.site,k.accepted_at,k.actor,k.state,(k.plan#>>'{quote,simulated}')::boolean,
      k.plan#>>'{quote,kind}',NULL
   FROM jobs.keyword_order k JOIN sites s ON s.site=k.workspace_id AND k.customer_id=s.customer AND s.keywords
   WHERE k.organization_id=team AND k.epoch=app.config('epoch')::uuid AND k.accepted_at IS NOT NULL
     AND category IN ('all','keywords')
 ), matched AS MATERIALIZED (
   SELECT e.*,u.name FROM entries e LEFT JOIN auth."user" u ON u.id=e.person LEFT JOIN sites s ON s.site=e.site
   WHERE (u.name IS NOT NULL OR e.kind<>'organization') AND
    (needle IS NULL OR strpos(casefold(normalize(u.name) COLLATE pg_catalog.pg_unicode_fast),needle)>0 OR strpos(casefold(normalize(s.domain) COLLATE pg_catalog.pg_unicode_fast),needle)>0
     OR strpos(casefold(normalize(e.target) COLLATE pg_catalog.pg_unicode_fast),needle)>0)
 ), batch AS MATERIALIZED (
   SELECT * FROM matched m WHERE anchor_at IS NULL OR
     (m.at,m.kind COLLATE "C",m.id,m.site)<(anchor_at,anchor_kind COLLATE "C",anchor_id,anchor_site)
   ORDER BY m.at DESC,m.kind COLLATE "C" DESC,m.id DESC,m.site DESC LIMIT 41
 )
 SELECT jsonb_build_object('organizationId',team,'total',(SELECT count(*) FROM matched),
   'more',(SELECT count(*)>40 FROM batch),
   'rows',coalesce((SELECT jsonb_agg(
    jsonb_build_object('kind',b.kind,'id',b.id,'workspaceId',b.site,'at',b.at,'actor',b.name) ||
    CASE b.kind
      WHEN 'organization' THEN jsonb_build_object('action',b.tag,'target',b.target,'before',e.before,'after',e.after)
      WHEN 'audit' THEN jsonb_build_object('state',b.tag,'recheck',b.flag)
      WHEN 'decision' THEN jsonb_build_object('decision',b.tag)
      WHEN 'keywords' THEN jsonb_build_object('measurement',b.measurement,'state',b.tag,'simulated',b.flag)
      ELSE '{}'::jsonb END
    ORDER BY b.at DESC,b.kind COLLATE "C" DESC,b.id DESC,b.site DESC)
    FROM (SELECT * FROM batch ORDER BY at DESC,kind COLLATE "C" DESC,id DESC,site DESC LIMIT 40) b
    LEFT JOIN app.organization_event e ON b.kind='organization' AND e.organization_id=team AND e.id=b.id),'[]'::jsonb)));
END $$;
REVOKE ALL ON FUNCTION app.org_timeline(uuid,text,uuid,text,bigint,text,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.org_timeline(uuid,text,uuid,text,bigint,text,uuid,uuid) TO cf_app;
