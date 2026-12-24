-- compute_price.sql with measured: how many keywords of a running order were already
-- checked. delivered stays 0 until the order settles, so it never showed progress.
CREATE OR REPLACE FUNCTION jobs.keyword_summary(j jobs.keyword_order) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',j.id,'workspaceId',j.workspace_id,'organizationId',j.organization_id,
   'kind',q->>'kind','depth',q->'depth','channel',q->>'channel','simulated',q->'simulated',
   'priceVersion',j.price_version,'state',j.state,'requested',jsonb_array_length(q->'items'),
   'cached',(SELECT count(*) FROM jsonb_array_elements(q->'items') x WHERE x->>'unit' IS NULL),
   'delivered',j.delivered,'maximumCents',j.price,'chargedCents',j.charged,'createdAt',j.accepted_at,
   'finishedAt',j.settled_at,'nextCheckAt',j.next_check_at,'reducedUrls',j.reduced_urls,
   'canCancel',jobs.purchase_cancellable(j.organization_id,j.actor,j.accepted_at,j.sent_at,j.settled_at))
   || coalesce(jobs.keyword_external_charges(j),'{}'::jsonb)
   || CASE WHEN j.settled_at IS NULL THEN jsonb_build_object('measured',
     (SELECT count(*) FROM jsonb_array_elements(q->'items') x WHERE x->>'unit' IS NULL
       OR EXISTS(SELECT FROM jsonb_array_elements(coalesce(j.receipt->'statuses','[]')) s
         WHERE s->>'id'=x->>'unit' AND s->>'state' NOT IN ('pending','acceptance_unknown'))))
     ELSE '{}'::jsonb END
 FROM (SELECT j.plan->'quote' AS q) details
$$;
