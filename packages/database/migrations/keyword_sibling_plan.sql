-- Same result as before, but the time no longer depends on row estimates. While
-- a site grows from a few keywords to thousands, remembered plans and old
-- statistics still expect a handful of rows. PostgreSQL then compared every
-- keyword with every other one: in a nested loop, or in a merge join over market
-- and language, which nearly all keywords of a site share.
-- Siblings now meet only over the phrase. IS NOT DISTINCT FROM equals = on these
-- NOT NULL columns, but cannot become a join key of its own.
CREATE OR REPLACE FUNCTION data.keyword_source_metrics(w uuid, ids uuid[] DEFAULT NULL::uuid[], history boolean DEFAULT false)
 RETURNS TABLE(keyword_id uuid, kind text, observed_at bigint, source text, value jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET work_mem TO '64MB'
 SET enable_nestloop TO 'off'
AS $$
 WITH matches AS (
   SELECT r.keyword_id,r.keyword_id AS original,r.observed_at,r.source,r.order_id,r.value
   FROM data.keyword_reading r
   WHERE r.workspace_id=w AND r.kind='metrics' AND (ids IS NULL OR r.keyword_id=ANY(ids))
   UNION ALL
   SELECT k.id,r.keyword_id,r.observed_at,r.source,r.order_id,r.value
   FROM data.keyword_reading r
   JOIN data.keyword sibling ON sibling.workspace_id=r.workspace_id AND sibling.id=r.keyword_id
   JOIN data.keyword k ON k.workspace_id=sibling.workspace_id AND k.id<>sibling.id
     AND k.normalized=sibling.normalized AND k.market IS NOT DISTINCT FROM sibling.market
     AND k.language IS NOT DISTINCT FROM sibling.language AND k.engine IS NOT DISTINCT FROM sibling.engine
     AND k.location IS NOT DISTINCT FROM sibling.location
   WHERE r.workspace_id=w AND r.kind='metrics' AND r.source='provider' AND (ids IS NULL OR k.id=ANY(ids))
 ), available AS (
   SELECT r.keyword_id,r.observed_at,r.original,r.source,r.value,
     r.source<>'provider' OR j.state='completed' OR jobs.keyword_unit_state(j.plan,j.receipt,r.original)='complete' AS complete
   FROM matches r JOIN app.workspace a ON a.id=w AND a.organization_id=app.config('org')::uuid
   LEFT JOIN jobs.keyword_order j ON j.id=r.order_id AND j.workspace_id=w AND j.organization_id=a.organization_id
     AND j.customer_id=a.customer_id AND j.epoch=app.config('epoch')::uuid
     AND (app.config('keyword_channel')<>'cloud'
     OR billing.keyword_permitted(w,j.id,'app')) AND (SELECT billing.connect_readable(w)) AND j.scope_key=app.config('keyword_scope') AND j.plan#>>'{quote,channel}'=app.config('keyword_channel')
   WHERE w=app.module_site('keywords',false)
     AND (r.source<>'provider' OR j.state IN ('completed','partial','unresolved'))
 )
 SELECT DISTINCT ON (v.keyword_id,CASE WHEN history THEN v.observed_at END,CASE WHEN history THEN v.source END)
   v.keyword_id,'metrics',v.observed_at,v.source,v.value
 FROM available v WHERE v.original=v.keyword_id OR v.complete
 ORDER BY v.keyword_id,CASE WHEN history THEN v.observed_at END,CASE WHEN history THEN v.source END,
   v.observed_at DESC,v.complete DESC NULLS LAST,(v.source='provider') DESC,(v.original=v.keyword_id) DESC
$$;
