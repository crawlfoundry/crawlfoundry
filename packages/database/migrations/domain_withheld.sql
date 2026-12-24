-- Link lists this website bought or took over that it could use again today for free, if
-- only the agreement of their account allowed to show them. Reading stays closed, so this
-- names the modules and nothing of the lists. A list of another website, customer or
-- organization is never named, nor one without the receipt of its purchase.
CREATE FUNCTION data.domain_withheld(w uuid,targets text[]) RETURNS TABLE(module text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH fresh AS MATERIALIZED (
   SELECT o.module,o.workspace_id,o.document_id,o.delivery,v.organization_id,v.customer_id,
     -- An unknown answer keeps a list closed, as in the reads.
     coalesce(data.market_source(w,o),false) AS readable
   FROM data.domain_visible(w) v
   JOIN data.domain_profile p ON p.organization_id=v.organization_id AND p.customer_id=v.customer_id
     AND p.domain=ANY(targets)
   JOIN data.domain_observation o ON o.profile_id=p.id
   JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
   JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id AND d.kind=o.kind
   CROSS JOIN LATERAL (SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD') AS today) t
   WHERE v.links AND cardinality(targets) BETWEEN 1 AND 20 AND o.kind IN ('marketLinks','linkReport')
     -- As in jobs.reusable_market, without the number of rows a purchase asks for.
     AND o.source='purchase' AND o.erased_at IS NULL AND o.compacted_at IS NULL AND coalesce(o.page,1)=1
     AND o.market_key='global' AND o.rival IS NULL AND o.domains IS NULL
     AND o.observed_day<=t.today AND data.domain_fresh(o.module,false,o.observed_day,t.today)
 )
 SELECT DISTINCT f.module FROM fresh f
 WHERE f.workspace_id=w AND NOT f.readable
   AND NOT EXISTS(SELECT FROM fresh r WHERE r.module=f.module AND r.readable)
   AND CASE WHEN f.delivery IS NOT NULL THEN EXISTS(SELECT FROM jobs.check_adoption a
       WHERE a.workspace_id=f.workspace_id AND a.document_id=f.document_id
         AND a.organization_id=f.organization_id AND a.customer_id=f.customer_id)
     ELSE EXISTS(SELECT FROM jobs.market_order j
       WHERE j.workspace_id=f.workspace_id AND j.document_id=f.document_id
         AND j.organization_id=f.organization_id AND j.customer_id=f.customer_id) END
$$;
REVOKE ALL ON FUNCTION data.domain_withheld(uuid,text[]) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.domain_withheld(uuid,text[]) TO cf_app;
