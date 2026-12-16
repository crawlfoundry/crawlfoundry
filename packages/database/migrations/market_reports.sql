-- Individually purchasable domain and link modules. Each module keeps the
-- market order kind for admission, holds and receipts. Its publication uses
-- a separate document kind owned by the same feature. Paid search keywords
-- remain a domain snapshot with its own source label and reuse.
CREATE OR REPLACE FUNCTION data.document_module(label text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE label WHEN 'traffic' THEN 'monitoring' WHEN 'search' THEN 'googleSearch'
 WHEN 'competitor' THEN 'competition' WHEN 'links' THEN 'backlinks'
 WHEN 'prompt' THEN 'visibility' WHEN 'answer' THEN 'visibility'
 WHEN 'profile' THEN 'knowledge' WHEN 'note' THEN 'knowledge'
 WHEN 'report' THEN 'reports' WHEN 'review' THEN 'content'
 WHEN 'domainSnapshot' THEN 'keywords' WHEN 'marketLinks' THEN 'backlinks'
 WHEN 'areaMeasurement' THEN 'keywords'
 WHEN 'domainReport' THEN 'keywords' WHEN 'linkReport' THEN 'backlinks' END
$$;

CREATE FUNCTION jobs.market_label(plan jsonb,label text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN NOT (plan ? 'report') OR plan#>>'{report,type}'='paid' THEN label
   WHEN label='marketLinks' THEN 'linkReport' ELSE 'domainReport' END
$$;
REVOKE ALL ON FUNCTION jobs.market_label(jsonb,text) FROM PUBLIC,cf_app,cf_worker;

-- A module can only be published once by the worker for a confirmed order.
-- No save, update, restore or caller-selected UUID can create or alter one.
CREATE FUNCTION data.report_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE key text:=encode(sha256(convert_to('market-library/v1/'||NEW.fingerprint,'UTF8')),'hex');
BEGIN
 IF TG_OP<>'INSERT' OR session_user<>'cf_worker' OR NEW.body->>'delivery' IS DISTINCT FROM 'purchase'
    OR NEW.id IS DISTINCT FROM overlay(overlay(left(key,32) placing '8' from 13 for 1) placing '8' from 17 for 1)::uuid
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION data.report_guard() FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER market_report_guard BEFORE INSERT OR UPDATE ON data.document
 FOR EACH ROW WHEN (NEW.kind IN ('domainReport','linkReport'))
 EXECUTE FUNCTION data.report_guard();

-- Reuse is checked per module: quantity, origin, freshness, market, payer
-- and rival. Link modules come from the global index. Paid snapshots and
-- standard snapshots never substitute for each other.
CREATE OR REPLACE FUNCTION jobs.reusable_market(w uuid,terms jsonb) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH q AS (SELECT terms->'selection' AS s,terms->'report' AS report,(terms->>'rows')::integer AS wanted,
   jobs.market_label(terms,terms#>>'{selection,kind}') AS label)
 SELECT CASE WHEN q.report IS NULL THEN coalesce((
     SELECT d.id FROM data.document d WHERE d.workspace_id=w AND d.kind=q.s->>'kind'
       AND d.body->'domain'=q.s->'domain' AND d.body->'market'=q.s->'market'
       AND d.body->>'date' BETWEEN q.s->>'from' AND q.s->>'to'
       AND (d.body->>'delivery'='purchase' AND d.body->>'source'='Paid keywords') IS NOT TRUE
     ORDER BY d.body->>'date' DESC,d.updated_at DESC LIMIT 1),(
     SELECT d.id FROM data.document d JOIN app.workspace a ON a.id=w
     WHERE terms ? 'pricing' AND q.s->>'kind'='marketLinks'
       AND d.kind='marketLinks' AND d.workspace_id=w AND d.body->'globalLinks'='true'::jsonb
       AND d.body->'domain'=q.s->'domain'
       AND d.body->>'date' BETWEEN q.s->>'from' AND q.s->>'to'
       AND EXISTS(SELECT FROM jobs.market_order j WHERE j.workspace_id=w AND j.document_id=d.id
         AND j.organization_id=a.organization_id AND j.customer_id=a.customer_id AND j.plan ? 'pricing')
     ORDER BY d.body->>'date' DESC,d.updated_at DESC,d.id LIMIT 1))
 ELSE (
   SELECT d.id FROM data.document d JOIN app.workspace a ON a.id=w
   WHERE d.workspace_id=w AND d.kind=q.label AND d.body->>'delivery'='purchase'
     AND d.body->'domain'=q.s->'domain'
     AND (q.label='linkReport' OR d.body->'market'=q.s->'market')
     AND d.body->>'date' BETWEEN q.s->>'from' AND q.s->>'to'
     AND CASE WHEN q.label='domainSnapshot' THEN d.body->>'source'='Paid keywords'
       ELSE d.body#>'{report,type}'=q.report->'type'
         AND d.body#>'{report,rival}' IS NOT DISTINCT FROM q.report->'rival' END
     AND EXISTS(SELECT FROM jobs.market_order j WHERE j.workspace_id=w AND j.document_id=d.id
       AND j.organization_id=a.organization_id AND j.customer_id=a.customer_id
       AND j.plan->'report'=q.report AND j.plan->'simulated'=terms->'simulated'
       AND (j.plan ? 'pricing')=(terms ? 'pricing')
       AND (jsonb_array_length(CASE WHEN q.label='domainSnapshot' THEN d.body->'rows'
             ELSE d.body#>'{report,rows}' END)>=q.wanted
         OR (d.body->'partial'='false'::jsonb AND (j.plan->>'rows')::integer>=q.wanted)))
   ORDER BY d.body->>'date' DESC,d.updated_at DESC,d.id LIMIT 1) END
 FROM q
$$;

CREATE OR REPLACE FUNCTION jobs.offer_market(w uuid,terms jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s jsonb:=terms->'selection'; team uuid:=app.config('org')::uuid; who text:=app.config('actor');
 customer uuid; at_ms bigint; expiry bigint; doc uuid; pending boolean; oid uuid:=gen_random_uuid(); price integer:=0;
BEGIN
 PERFORM app.lock_module(w,data.document_module(s->>'kind'));
 PERFORM app.lock_management(w,false);
 SELECT customer_id INTO STRICT customer FROM app.workspace WHERE id=w AND organization_id=team;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 expiry:=least(at_ms+300000,(terms->>'validUntil')::bigint);
 IF expiry<=at_ms OR ((terms->>'simulated')::boolean AND NOT billing.test_profile()) THEN RETURN NULL; END IF;
 SELECT EXISTS(SELECT FROM jobs.market_order o WHERE o.workspace_id=w AND o.customer_id=customer
    AND o.purchase_key=terms->>'key' AND o.state IN ('queued','checking','unresolved')) INTO pending;
 IF NOT (terms->>'refresh')::boolean THEN doc:=jobs.reusable_market(w,terms); END IF;
 IF NOT pending AND doc IS NULL THEN
   DELETE FROM jobs.market_order WHERE workspace_id=w AND state='quoted' AND expires_at<=at_ms;
   IF (SELECT count(*) FROM jobs.market_order WHERE workspace_id=w AND actor=who AND state='quoted')>=30
     THEN RETURN NULL; END IF;
   price:=(terms->>'maximumCents')::integer;
   INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,access_stamp,
    modules_stamp,scope_key,purchase_key,plan,kind,state,price,price_version,created_at,expires_at)
   VALUES(oid,w,team,customer,app.config('epoch')::uuid,who,app.session_digest(),app.config('stamp'),
    app.module_stamp(team),terms->>'scope',terms->>'key',terms,s->>'kind','quoted',price,
    (terms->>'priceVersion')::int,at_ms,expiry);
 END IF;
 RETURN jsonb_build_object('id',oid,'domain',s->'domain','kind',s->'kind','host',terms->'host',
   'simulated',terms->'simulated','priceVersion',terms->'priceVersion','maximumCents',price,
   'expiresAt',expiry,'rows',terms->'rows','documentId',doc,'pending',pending,
   'availableCents',jobs.market_available(w,team,customer,who,terms,at_ms))
   || CASE WHEN EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=doc
     AND ((d.kind='marketLinks' AND d.body->'globalLinks'='true'::jsonb) OR d.kind='linkReport'))
     THEN '{"globalLinks":true}'::jsonb ELSE '{}'::jsonb END
   || CASE WHEN terms ? 'report' THEN jsonb_build_object('report',terms->'report') ELSE '{}'::jsonb END;
END $$;

CREATE OR REPLACE FUNCTION jobs.publish_market(j jobs.market_order,doc uuid,fingerprint text,payload jsonb,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE selection jsonb:=j.plan->'selection'; report jsonb:=j.plan->'report';
 label text:=jobs.market_label(j.plan,j.kind); module boolean; items jsonb;
BEGIN
 IF doc IS NULL OR fingerprint IS NULL OR fingerprint !~ '^[0-9a-f]{64}$' THEN RAISE insufficient_privilege; END IF;
 module:=label IN ('domainReport','linkReport');
 IF report IS NULL AND payload->>'kind' IS DISTINCT FROM j.kind THEN RAISE insufficient_privilege; END IF;
 -- Another module, rival or channel is a failed delivery, never a substitute.
 IF payload->>'kind' IS DISTINCT FROM label
    OR (module AND (payload#>'{report,type}' IS DISTINCT FROM report->'type'
      OR payload#>'{report,rival}' IS DISTINCT FROM report->'rival'))
    OR (label='domainSnapshot' AND coalesce(payload->>'source'='Paid keywords',false)
      IS DISTINCT FROM coalesce(report->>'type'='paid',false))
 THEN RETURN false; END IF;
 items:=CASE label WHEN 'marketLinks' THEN payload->'links' WHEN 'domainSnapshot' THEN payload->'rows'
   ELSE payload#>'{report,rows}' END;
 IF (payload->>'delivery'='purchase' AND selection->>'kind'=j.kind
     AND (payload ? 'globalLinks')=(label='marketLinks' AND j.plan ? 'pricing')
     AND payload->'domain'=selection->'domain' AND payload->'market'=selection->'market'
     AND payload->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND pg_input_is_valid(payload->>'date','date')
     AND payload->>'date' BETWEEN selection->>'from' AND selection->>'to'
     AND payload->>'date'<=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD')
     AND jsonb_typeof(payload->'source')='string' AND length(btrim(payload->>'source')) BETWEEN 1 AND 64
     AND CASE WHEN module THEN NOT (payload ? 'origin') ELSE payload->>'origin' IN ('history','snapshot') END
     AND jsonb_typeof(payload->'partial')='boolean'
     AND jsonb_typeof(items)='array') IS DISTINCT FROM true
   THEN RAISE insufficient_privilege; END IF;
 IF (jsonb_array_length(items)<=(j.plan->>'rows')::integer) IS NOT TRUE
   OR (NOT module AND jsonb_array_length(items)=0 AND payload->'total' IS DISTINCT FROM '0'::jsonb)
   THEN RAISE insufficient_privilege; END IF;
 -- A completed receipt remains auditable after revocation or erasure.
 -- Never restore a removed document or bill for an undeliverable result.
 IF jobs.market_allowed(j) AND NOT EXISTS(SELECT FROM app.erasure
     WHERE digest=encode(sha256(convert_to('document:'||j.workspace_id||':'||doc,'UTF8')),'hex')) THEN
   INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
   VALUES(j.workspace_id,doc,label,(payload->>'source')||' · '||(payload->>'date'),payload,at_ms,at_ms,fingerprint)
   ON CONFLICT (workspace_id,id) DO NOTHING;
   -- A paid refresh may return exactly the last publication. Reuse its immutable copy.
   IF FOUND OR EXISTS(SELECT FROM data.document d WHERE d.workspace_id=j.workspace_id AND d.id=doc
       AND d.kind=label AND d.fingerprint=$3 AND d.body=payload) THEN
     RETURN true;
   END IF;
 END IF;
 RETURN false;
END $$;

CREATE OR REPLACE FUNCTION jobs.latest_market(w uuid,label text,key_hash text,selected uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',j.id,'domain',j.plan#>>'{selection,domain}','kind',j.kind,
    'simulated',j.plan->'simulated',
    'acceptedAt',j.accepted_at,'state',j.state,'documentId',d.id,'documentDate',d.body->>'date')
    || jobs.market_charges(j)
    || CASE WHEN j.plan ? 'report' THEN jsonb_build_object('report',j.plan->'report') ELSE '{}'::jsonb END
 FROM jobs.market_order j JOIN app.workspace a ON a.id=j.workspace_id AND a.customer_id=j.customer_id
 LEFT JOIN data.document d ON d.workspace_id=w AND d.id=j.document_id AND d.kind=jobs.market_label(j.plan,j.kind)
 WHERE j.workspace_id=w AND w=app.module_site(data.document_module(label),false)
   AND j.organization_id=app.config('org')::uuid AND j.kind=label AND j.purchase_key=key_hash
   AND (j.epoch=app.config('epoch')::uuid OR j.settled_at IS NOT NULL) AND j.accepted_at IS NOT NULL AND (selected IS NULL OR selected=j.id)
   AND app.preferences(w)->>'canManage'='true'
 ORDER BY j.accepted_at DESC,j.created_at DESC LIMIT 1
$$;

-- Receipts stay listed after a tariff or module change. The module and its
-- publication are part of the same customer-visible receipt.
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
 -- A scheduled domain query keeps its series and UTC slot as one pair.
 SELECT j.id,j.kind,CASE WHEN j.state='complete' THEN 'completed' ELSE j.state END,j.accepted_at,j.actor=s.actor,
   CASE WHEN planned THEN 'schedule' ELSE 'manual' END,
   concat_ws(' ',target->>'domain',CASE j.kind
     WHEN 'domainSnapshot' THEN 'Domain-Daten Domain data Domain-Übersicht Domain overview Wettbewerb Competition'
     WHEN 'marketLinks' THEN 'Linkdaten Link data Backlinks' END,
     CASE j.plan#>>'{report,type}'
       WHEN 'totals' THEN 'Kennzahlen Totals' WHEN 'history' THEN 'Verlauf History'
       WHEN 'pages' THEN 'Top-Seiten Top pages' WHEN 'rivals' THEN 'Wettbewerber Competitors'
       WHEN 'gap' THEN 'Keyword-Lücke Keyword gap' WHEN 'paid' THEN 'Bezahlte Keywords Paid keywords'
       WHEN 'linkTotals' THEN 'Linkübersicht Link overview' WHEN 'anchors' THEN 'Ankertexte Anchors'
       WHEN 'referrers' THEN 'Verweisende Domains Referring domains'
       WHEN 'linkPages' THEN 'Verlinkte Seiten Linked pages' WHEN 'linkHistory' THEN 'Linkverlauf Link history' END,
     j.plan#>>'{report,rival}',
     CASE WHEN planned THEN 'Zeitplan Planung Geplant Schedule Scheduled Planning' END,j.series_id),
   jsonb_build_object(
     'channel','market','simulated',j.plan->'simulated','priceVersion',j.price_version,
     'sentAt',j.sent_at,'finishedAt',j.settled_at,'nextCheckAt',j.next_check_at,
     'domain',target->'domain','market',target->'market','from',target->'from','to',target->'to',
     'rows',j.plan->'rows','refresh',j.plan->'refresh','documentId',d.id)
   || jobs.market_charges(j)
   || CASE WHEN j.plan ? 'report' THEN jsonb_build_object('report',j.plan->'report') ELSE '{}'::jsonb END
   || CASE WHEN planned THEN jsonb_build_object('seriesId',j.series_id,'scheduledAt',j.scheduled_at)
        ELSE '{}'::jsonb END
 FROM scope s JOIN jobs.market_order j ON j.workspace_id=s.id AND j.organization_id=s.organization_id
   AND j.customer_id=s.customer_id AND (j.epoch=s.epoch OR j.settled_at IS NOT NULL)
 CROSS JOIN LATERAL (SELECT j.plan->'selection' AS target,
   j.series_id IS NOT NULL AND j.scheduled_at IS NOT NULL AS planned) proposal
 LEFT JOIN data.document d ON d.workspace_id=s.id AND d.id=j.document_id AND d.kind=jobs.market_label(j.plan,j.kind)
 WHERE j.accepted_at IS NOT NULL AND ((s.domains AND j.kind='domainSnapshot') OR (s.links AND j.kind='marketLinks'))
$$;
