-- The same scoped rows serve the list and the detail view. A supplier charge
-- survives a failed or revoked delivery. Keep estimates separate from evidence.
-- One customer-visible projection for the receipt and the list. An unresolved
-- amount is still held by billing.market_cost, but is not a proven charge.
CREATE FUNCTION jobs.market_charges(j jobs.market_order) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('maximumCents',j.price,'chargedCents',amount)
   || CASE WHEN j.plan->>'simulated'='false' AND j.plan#>>'{pricing,externalUsd}' IS NOT NULL
      THEN jsonb_build_object(
        'externalUsd',j.plan#>>'{pricing,externalUsd}',
        'actualUsd',CASE WHEN j.state='failed' AND j.sent_at IS NULL THEN '0' ELSE j.receipt->>'externalUsd' END,
        'budget',jsonb_build_object('maximumCents',j.price,'usedCents',amount,'eurPerUsd',j.plan#>>'{pricing,eurPerUsd}'))
      ELSE '{}'::jsonb END
 FROM (SELECT CASE WHEN j.state='unresolved' AND j.plan->>'simulated'='false' THEN NULL
                   ELSE billing.market_cost(j) END AS amount) invoice
$$;
REVOKE ALL ON FUNCTION jobs.market_charges(jobs.market_order) FROM PUBLIC;

CREATE OR REPLACE FUNCTION jobs.purchase_entries(w uuid,selected uuid,lookup boolean)
RETURNS TABLE(operation_id uuid,kind text,status text,created_at bigint,mine boolean,origin text,terms text,detail jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH scope AS MATERIALIZED (
   SELECT a.id,a.organization_id,a.customer_id,app.config('actor') AS actor,app.config('epoch')::uuid AS epoch,
     app.module_site('keywords',false)=w AS keywords,
     app.module_site(data.document_module('domainSnapshot'),false)=w AS domains,
     app.module_site(data.document_module('marketLinks'),false)=w AS links
   FROM app.workspace a
   WHERE a.id=w AND a.organization_id=app.config('org')::uuid
     AND session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.preferences(w)->>'canManage'='true'
 )
 SELECT j.id,q->>'kind',j.state,j.accepted_at,j.actor=s.actor,
   CASE WHEN j.campaign_id IS NULL THEN 'manual' ELSE 'schedule' END,
   concat_ws(' ','Keywords',CASE q->>'kind'
     WHEN 'metrics' THEN 'Keyword-Kenndaten Keyword metrics Keyword-Daten'
     WHEN 'serp' THEN 'Suchergebnisse Search results SERP'
     WHEN 'tracking' THEN 'Ranking messen Rankings Tracking' END,
     CASE WHEN j.campaign_id IS NOT NULL THEN 'Zeitplan Schedule' END,j.campaign_id,targets.phrases),
   jsonb_build_object(
     'targets',CASE WHEN j.id=selected THEN coalesce(targets.items,'[]'::jsonb) END,
     'channel',q->'channel','simulated',q->'simulated','priceVersion',j.price_version,
     'maximumCents',j.price,'chargedCents',j.charged,'sentAt',j.sent_at,
     'finishedAt',j.settled_at,'nextCheckAt',j.next_check_at,
     'depth',q->'depth','requested',jsonb_array_length(q->'items'),
     'cached',(SELECT count(*) FROM jsonb_array_elements(q->'items') i WHERE i->>'unit' IS NULL),
     'delivered',j.delivered,'campaignId',j.campaign_id,'scheduledAt',j.scheduled_at)
   || coalesce(jobs.keyword_external_charges(j),'{"externalUsd":null,"actualUsd":null}'::jsonb)
 FROM scope s JOIN jobs.keyword_order j ON j.workspace_id=s.id AND j.organization_id=s.organization_id
   AND j.customer_id=s.customer_id AND (j.epoch=s.epoch OR j.settled_at IS NOT NULL)
 CROSS JOIN LATERAL (SELECT j.plan->'quote' AS q) proposal
 -- Only resolve current keyword names for search or a single requested receipt.
 -- Deleted terms stay deleted and order history never contains a saved phrase.
 LEFT JOIN LATERAL (
   SELECT string_agg(k.phrase,' ') AS phrases,
     jsonb_agg(jsonb_build_object('id',k.id,'phrase',k.phrase,'market',k.market,
        'language',k.language,'device',k.device) ORDER BY i.n) FILTER (WHERE j.id=selected) AS items
   FROM jsonb_array_elements(q->'items') WITH ORDINALITY i(item,n)
   JOIN data.keyword k ON k.workspace_id=s.id AND k.id=(i.item->>'id')::uuid
   WHERE lookup OR j.id=selected
 ) targets ON true
 WHERE s.keywords AND (selected IS NULL OR selected=j.id) AND j.accepted_at IS NOT NULL AND j.state<>'quoted' AND q->>'kind' IN ('metrics','serp','tracking')
 UNION ALL
 SELECT j.id,j.kind,CASE WHEN j.state='complete' THEN 'completed' ELSE j.state END,j.accepted_at,j.actor=s.actor,'manual',
   concat_ws(' ',target->>'domain',CASE j.kind
     WHEN 'domainSnapshot' THEN 'Domain-Daten Domain data Domain-Übersicht Domain overview Wettbewerb Competition'
     WHEN 'marketLinks' THEN 'Linkdaten Link data Backlinks' END),
   jsonb_build_object(
     'channel','market','simulated',j.plan->'simulated','priceVersion',j.price_version,
     'sentAt',j.sent_at,'finishedAt',j.settled_at,'nextCheckAt',j.next_check_at,
     'domain',target->'domain','market',target->'market','from',target->'from','to',target->'to',
     'rows',j.plan->'rows','refresh',j.plan->'refresh','documentId',d.id)
   || jobs.market_charges(j)
 FROM scope s JOIN jobs.market_order j ON j.workspace_id=s.id AND j.organization_id=s.organization_id
   AND j.customer_id=s.customer_id AND (j.epoch=s.epoch OR j.settled_at IS NOT NULL)
 CROSS JOIN LATERAL (SELECT j.plan->'selection' AS target) proposal
 LEFT JOIN data.document d ON d.workspace_id=s.id AND d.id=j.document_id AND d.kind=j.kind
 WHERE j.accepted_at IS NOT NULL AND ((s.domains AND j.kind='domainSnapshot') OR (s.links AND j.kind='marketLinks'))
$$;
