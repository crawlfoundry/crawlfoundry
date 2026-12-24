-- data.url_ref has its own column "host" (crawl_hosts.sql), so the parameter of
-- the same name was ambiguous and the agent tool "site_audit" failed for every
-- website with an audit. Addresses on subdomains now carry their own host.
CREATE OR REPLACE FUNCTION data.evidence_audit(w uuid,host text,target_url text,n integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE a data.audit; target_path text;
BEGIN
 SELECT * INTO a FROM data.audit x WHERE x.workspace_id=w ORDER BY x.checked_at DESC,x.revision DESC LIMIT 1;
 IF NOT FOUND THEN RETURN jsonb_build_object('kind','site_audit','audit',NULL,'findings','[]'::jsonb,'page',NULL); END IF;
 target_path:=CASE WHEN target_url IS NOT NULL THEN coalesce(nullif(regexp_replace(target_url,'^https?://[^/]+',''),''),'/') END;
 RETURN jsonb_build_object('kind','site_audit',
   'audit',jsonb_build_object('auditId',a.id,'checkedAt',a.checked_at,'coverage',a.coverage,'pagesChecked',a.pages_checked,
     'findingCount',a.finding_count,'warningCount',a.warning_count),
   'findings',coalesce((SELECT jsonb_agg(jsonb_build_object('code',f.code,'pages',f.pages,'examples',to_jsonb(f.examples))
       ORDER BY f.pages DESC,f.code)
     FROM (SELECT i.code,count(*)::integer AS pages,(array_agg(left('https://'||coalesce(h.name,evidence_audit.host)||u.path,500) ORDER BY p.ordinal))[1:3] AS examples
       FROM data.audit_page p CROSS JOIN LATERAL unnest(p.issues) i(code)
       JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
       LEFT JOIN data.site_host h ON h.workspace_id=u.workspace_id AND h.id=u.host
       WHERE p.workspace_id=w AND p.audit_id=a.id GROUP BY i.code ORDER BY count(*) DESC,i.code LIMIT n) f),'[]'::jsonb),
   'page',(SELECT jsonb_build_object('url',left('https://'||coalesce(h.name,evidence_audit.host)||u.path,1100),'status',p.status,'issues',to_jsonb(p.issues),
       'incoming',p.incoming,'outgoing',p.outgoing,'facts',CASE WHEN octet_length(p.facts::text)<=8192 THEN p.facts END)
     FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
       LEFT JOIN data.site_host h ON h.workspace_id=u.workspace_id AND h.id=u.host
     WHERE p.workspace_id=w AND p.audit_id=a.id AND u.path=target_path ORDER BY p.ordinal LIMIT 1));
END $$;
