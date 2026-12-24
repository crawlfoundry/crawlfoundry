-- As data.domain_withheld for one part of a domain (market_targets.sql): lists this website
-- bought that would be free again today, if only the agreement of their account allowed to
-- show them. Names the modules and nothing of the lists, and none of another website.
CREATE FUNCTION data.target_withheld(w uuid,targets text[],part_key text) RETURNS TABLE(module text,market_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH fresh AS MATERIALIZED (
   SELECT o.module,o.market_key,o.workspace_id,o.document_id,v.organization_id,v.customer_id,
     -- An unknown answer keeps a list closed, as in the reads.
     coalesce(data.market_source(w,o),false) AS readable
   FROM data.domain_visible(w) v
   JOIN app.workspace h ON h.id=w
   JOIN data.domain_profile p ON p.organization_id=v.organization_id AND p.customer_id=v.customer_id
     AND p.domain=ANY(targets)
   JOIN data.domain_observation o ON o.profile_id=p.id AND o.target_key=part_key
   JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
   JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id AND d.kind=o.kind
   CROSS JOIN LATERAL (SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD') AS today) t
   WHERE cardinality(targets) BETWEEN 1 AND 20 AND o.kind IN ('targetReport','targetLinkReport')
     AND CASE WHEN data.domain_feature(o.module)='backlinks' THEN v.links ELSE v.words END
     AND o.source='purchase' AND o.erased_at IS NULL AND o.compacted_at IS NULL
     AND o.observed_day<=t.today AND data.domain_fresh(o.module,
       -- Own or foreign as in jobs.reusable_market.
       data.rank_is_own(data.rank_host('https://'||p.domain),data.rank_host('https://'||h.domain))
         OR data.rank_is_own(data.rank_host('https://'||h.domain),data.rank_host('https://'||p.domain)),
       o.observed_day,t.today)
 )
 SELECT DISTINCT f.module,f.market_key FROM fresh f
 WHERE f.workspace_id=w AND NOT f.readable
   AND NOT EXISTS(SELECT FROM fresh r WHERE r.module=f.module AND r.market_key=f.market_key AND r.readable)
   AND EXISTS(SELECT FROM jobs.market_order j
     WHERE j.workspace_id=f.workspace_id AND j.document_id=f.document_id
       AND j.organization_id=f.organization_id AND j.customer_id=f.customer_id)
$$;
REVOKE ALL ON FUNCTION data.target_withheld(uuid,text[],text) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.target_withheld(uuid,text[],text) TO cf_app;
