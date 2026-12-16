-- Manual orders and scheduled runs share this projection. An estimate is
-- never evidence of a charge. Keep supplier tickets and account details private.
CREATE FUNCTION jobs.keyword_external_charges(j jobs.keyword_order) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'externalUsd', j.plan#>>'{quote,externalUsd}',
   'actualUsd', CASE WHEN direct AND stopped THEN '0' ELSE j.receipt->>'costUsd' END)
   || CASE WHEN direct THEN jsonb_build_object('budget',jsonb_build_object(
     'maximumCents',j.exposure,'eurPerUsd',j.plan#>>'{rates,eurPerUsd}',
     'usedCents',CASE WHEN stopped THEN 0 WHEN j.state='unresolved' THEN NULL ELSE (j.receipt->>'costCents')::bigint END))
     ELSE '{}'::jsonb END
 FROM (SELECT j.plan#>'{rates,direct}' IS NOT NULL AS direct,
   j.sent_at IS NULL AND j.settled_at IS NOT NULL AS stopped) dispatch
 WHERE j.plan#>>'{quote,channel}'='selfhost'
$$;
REVOKE ALL ON FUNCTION jobs.keyword_external_charges(jobs.keyword_order) FROM PUBLIC;

CREATE OR REPLACE FUNCTION jobs.keyword_summary(j jobs.keyword_order) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',j.id,'workspaceId',j.workspace_id,'organizationId',j.organization_id,
   'kind',q->>'kind','depth',q->'depth','channel',q->>'channel','simulated',q->'simulated',
   'priceVersion',j.price_version,'state',j.state,'requested',jsonb_array_length(q->'items'),
   'cached',(SELECT count(*) FROM jsonb_array_elements(q->'items') x WHERE x->>'unit' IS NULL),
   'delivered',j.delivered,'maximumCents',j.price,'chargedCents',j.charged,'createdAt',j.accepted_at,
   'finishedAt',j.settled_at,'nextCheckAt',j.next_check_at,'reducedUrls',j.reduced_urls)
   || coalesce(jobs.keyword_external_charges(j),'{}'::jsonb)
 FROM (SELECT j.plan->'quote' AS q) details
$$;
