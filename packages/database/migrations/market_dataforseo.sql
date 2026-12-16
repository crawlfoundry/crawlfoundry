CREATE OR REPLACE FUNCTION data.library_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE key text:=encode(sha256(convert_to('market-library/v1/'||NEW.fingerprint,'UTF8')),'hex');
BEGIN
 IF (NEW.body ? 'globalLinks' AND (NEW.body->>'delivery'='purchase'
       AND NEW.kind='marketLinks' AND NEW.body->'globalLinks'='true'::jsonb
       AND NEW.body->'partial'='true'::jsonb AND session_user='cf_worker') IS NOT TRUE)
    OR (NEW.body->>'delivery'='library' OR
     (NEW.body->>'delivery'='purchase' AND session_user='cf_worker')) IS NOT TRUE OR
    NEW.id IS DISTINCT FROM overlay(overlay(left(key,32) placing '8' from 13 for 1) placing '8' from 17 for 1)::uuid
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE TRIGGER library_guard BEFORE INSERT ON data.document
 FOR EACH ROW WHEN (NEW.kind IN ('domainSnapshot','marketLinks') AND NEW.body ?| ARRAY['delivery','globalLinks'])
 EXECUTE FUNCTION data.library_guard();

CREATE OR REPLACE FUNCTION data.market_page(w uuid,label text,doc uuid,skip_rows integer,take_rows integer)
RETURNS TABLE(id uuid,version integer,snapshot jsonb,observed integer,items jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (label=ANY(app.market_kinds(w)) AND skip_rows BETWEEN 0 AND 999999999
    AND take_rows BETWEEN 1 AND 10) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY
 SELECT d.id,d.version,jsonb_strip_nulls(jsonb_build_object(
   'domain',d.body->'domain','date',d.body->'date','source',d.body->'source',
   'sourceVersion',d.body->'sourceVersion','origin',d.body->'origin','partial',d.body->'partial',
   'delivery',CASE WHEN d.body->>'delivery' IN ('library','purchase') THEN d.body->>'delivery' END,
   'globalLinks',d.body->'globalLinks','total',d.body->'total','depth',d.body->'depth'
 )) || jsonb_build_object('market',jsonb_build_object(
   'market',d.body#>'{market,market}','language',d.body#>'{market,language}',
   'engine',d.body#>'{market,engine}','device',d.body#>'{market,device}',
   'location',d.body#>'{market,location}')),
   jsonb_array_length(entries),
   CASE WHEN doc IS NULL THEN '[]'::jsonb ELSE (
     SELECT coalesce(jsonb_agg(CASE WHEN label='domainSnapshot' THEN
       jsonb_strip_nulls(jsonb_build_object('phrase',r->'phrase',
         'organic',data.market_hits(r->'organic'),'paid',data.market_hits(r->'paid')))
     ELSE jsonb_build_object('from',r->'from','to',r->'to','anchor',r->'anchor',
       'follow',r->'follow','first',r->'first','lost',r->'lost','status',r->'status') END
       ORDER BY n),'[]'::jsonb)
     FROM generate_series(skip_rows,least(skip_rows+take_rows,jsonb_array_length(entries))-1) n
     CROSS JOIN LATERAL (VALUES (entries->n)) row_data(r)
   ) END
 FROM data.document d CROSS JOIN LATERAL (VALUES (d.body->(CASE label WHEN 'marketLinks' THEN 'links' ELSE 'rows' END))) content(entries)
 WHERE d.workspace_id=w AND d.kind=label AND (doc IS NULL OR d.id=doc)
 ORDER BY d.body->>'date' DESC,d.updated_at DESC,d.id
 LIMIT CASE WHEN doc IS NULL THEN take_rows+1 ELSE 1 END
 OFFSET CASE WHEN doc IS NULL THEN skip_rows ELSE 0 END;
END $$;

CREATE OR REPLACE FUNCTION jobs.latest_market(w uuid,label text,key_hash text,selected uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',j.id,'domain',j.plan#>>'{selection,domain}','kind',j.kind,
    'simulated',j.plan->'simulated',
    'acceptedAt',j.accepted_at,'state',j.state,'documentId',d.id,'documentDate',d.body->>'date')
    || jobs.market_charges(j)
 FROM jobs.market_order j JOIN app.workspace a ON a.id=j.workspace_id AND a.customer_id=j.customer_id
 LEFT JOIN data.document d ON d.workspace_id=w AND d.id=j.document_id AND d.kind=j.kind
 WHERE j.workspace_id=w AND w=app.module_site(data.document_module(label),false)
   AND j.organization_id=app.config('org')::uuid AND j.kind=label AND j.purchase_key=key_hash
   AND (j.epoch=app.config('epoch')::uuid OR j.settled_at IS NOT NULL) AND j.accepted_at IS NOT NULL AND (selected IS NULL OR selected=j.id)
   AND app.preferences(w)->>'canManage'='true'
 ORDER BY j.accepted_at DESC,j.created_at DESC LIMIT 1
$$;

-- A link index has no location, language or device. Never widen the scope
-- of uploaded files, regional catalogues or archived third-party reports.
CREATE FUNCTION jobs.reusable_market(w uuid,terms jsonb) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jobs.saved_market(w,terms->'selection'),(
   SELECT d.id FROM data.document d JOIN app.workspace a ON a.id=w
   WHERE terms ? 'pricing' AND terms#>>'{selection,kind}'='marketLinks'
     AND d.kind='marketLinks' AND d.workspace_id=w AND d.body->'globalLinks'='true'::jsonb
     AND d.body->'domain'=terms#>'{selection,domain}'
     AND d.body->>'date' BETWEEN terms#>>'{selection,from}' AND terms#>>'{selection,to}'
     AND EXISTS(SELECT FROM jobs.market_order j WHERE j.workspace_id=w AND j.document_id=d.id
       AND j.organization_id=a.organization_id AND j.customer_id=a.customer_id AND j.plan ? 'pricing')
   ORDER BY d.body->>'date' DESC,d.updated_at DESC,d.id LIMIT 1))
$$;
REVOKE ALL ON FUNCTION jobs.reusable_market(uuid,jsonb) FROM PUBLIC,cf_app,cf_worker;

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
     AND d.kind='marketLinks' AND d.body->'globalLinks'='true'::jsonb)
     THEN '{"globalLinks":true}'::jsonb ELSE '{}'::jsonb END;
END $$;

CREATE OR REPLACE FUNCTION jobs.accept_market(w uuid,confirmed jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=app.config('org')::uuid; who text:=app.config('actor'); oid uuid:=(confirmed->>'id')::uuid;
 j jobs.market_order; at_ms bigint;
BEGIN
 IF app.config('market_request') IS DISTINCT FROM oid::text OR oid IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM jobs.request r WHERE r.organization_id=team AND r.actor='user:'||who AND r.command='market.order'
   AND r.key=oid AND NOT r.rejected AND r.operation_id IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.market_order WHERE id=oid AND workspace_id=w AND organization_id=team AND actor=who;
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 PERFORM billing.lock_parents(w,team,j.customer_id,who);
 PERFORM app.lock_module(w,data.document_module(j.kind));
 PERFORM app.lock_management(w,false);
 SELECT * INTO j FROM jobs.market_order WHERE id=oid FOR UPDATE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF NOT FOUND OR j.state<>'quoted' OR j.epoch<>app.config('epoch')::uuid OR j.expires_at<=at_ms
   OR (j.plan ? 'pricing' AND j.created_at/86400000<>at_ms/86400000)
   OR j.access_stamp IS DISTINCT FROM app.config('stamp') OR j.modules_stamp IS DISTINCT FROM app.module_stamp(team)
   OR j.session_hash IS DISTINCT FROM app.session_digest()
   OR confirmed IS DISTINCT FROM (jsonb_build_object('id',j.id,'confirmed',true,
      'priceVersion',j.price_version,'maximumCents',j.price) ||
      CASE WHEN j.plan ? 'pricing' THEN jsonb_build_object(
        'externalUsd',j.plan#>>'{pricing,externalUsd}') ELSE '{}'::jsonb END)
   OR EXISTS(SELECT FROM jobs.market_order o WHERE o.workspace_id=w AND o.customer_id=j.customer_id
       AND o.purchase_key=j.purchase_key AND (o.state IN ('queued','checking','unresolved') OR o.settled_at>=j.created_at))
   OR (NOT (j.plan->>'refresh')::boolean AND jobs.reusable_market(w,j.plan) IS NOT NULL)
   THEN RETURN 'conflict'; END IF;
 IF jobs.market_available(w,team,j.customer_id,who,j.plan,at_ms)<j.price OR NOT billing.market_reserve(j,at_ms) THEN
   UPDATE jobs.request SET rejected=true WHERE organization_id=team AND actor='user:'||who AND command='market.order' AND key=oid;
   RETURN 'denied';
 END IF;
 UPDATE jobs.market_order SET state='queued',accepted_at=at_ms,next_check_at=at_ms WHERE id=oid;
 UPDATE jobs.request SET operation_id=oid WHERE organization_id=team AND actor='user:'||who AND command='market.order' AND key=oid;
 RETURN 'accepted';
END $$;

CREATE OR REPLACE FUNCTION jobs.market_claim(oid uuid,profile text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.market_order; at_ms bigint; lookup boolean; deadline bigint; lease bigint;
BEGIN
 j:=jobs.lock_market_order(oid,NULL);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF j.id IS NULL OR j.lease_until>at_ms OR j.next_check_at>at_ms THEN RETURN NULL; END IF;
 lookup:=j.sent_at IS NOT NULL;
 deadline:=coalesce(j.sent_at+86400000,j.expires_at);
 IF deadline<=at_ms OR (NOT lookup AND (NOT jobs.market_allowed(j)
    OR (j.plan ? 'pricing' AND j.accepted_at/86400000<>at_ms/86400000))) THEN
   PERFORM jobs.close_market_order(j,CASE WHEN lookup THEN 'unresolved' ELSE 'failed' END,at_ms);
   RETURN NULL;
 END IF;
 IF profile IS DISTINCT FROM j.scope_key THEN
   UPDATE jobs.market_order SET next_check_at=least(deadline,at_ms+1000) WHERE id=oid;
   RETURN NULL;
 END IF;
 lease:=least(at_ms+90000,j.sent_at+86400000);
 UPDATE jobs.market_order SET state='checking',sent_at=CASE WHEN j.plan ? 'pricing' THEN sent_at ELSE coalesce(sent_at,at_ms) END,
   generation=generation+1,
   lease_until=lease,next_check_at=lease
   WHERE id=oid RETURNING * INTO j;
 RETURN jsonb_build_object('id',oid,'generation',j.generation,'plan',j.plan,'lookup',lookup,'sentAt',j.sent_at);
END $$;

-- A lease may die during the free tariff check. Persist the one-way
-- dispatch marker only when the paid transport is about to send its POST.
-- A later generation can claim an unsent lease, never an old dispatch.
CREATE OR REPLACE FUNCTION jobs.market_permitted(oid uuid,fence integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.market_order; at_ms bigint;
BEGIN
 IF fence IS NULL THEN RETURN false; END IF;
 j:=jobs.lock_market_order(oid,fence);
 IF j.id IS NULL OR NOT jobs.market_allowed(j) THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF least(j.expires_at,j.lease_until)<=at_ms THEN RETURN false; END IF;
 IF NOT (j.plan ? 'pricing') THEN RETURN fence=1; END IF;
 IF j.sent_at IS NOT NULL OR j.accepted_at/86400000<>at_ms/86400000 THEN RETURN false; END IF;
 UPDATE jobs.market_order SET sent_at=at_ms WHERE id=oid AND sent_at IS NULL;
 RETURN FOUND;
END $$;

-- Service credentials and the upstream payload are never persisted here.
-- Keep the source amount at invoice precision. Only the local risk ledger
-- rounds up to cents. A receipt without usable data still consumes that limit.
CREATE FUNCTION jobs.market_evidence(j jobs.market_order,evidence jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
DECLARE usd text:=evidence->>'externalUsd'; proof jsonb;
BEGIN
 IF jsonb_typeof(evidence->'chargedCents') IS DISTINCT FROM 'number'
    OR (evidence->>'chargedCents') !~ '^[0-9]{1,10}$'
    OR (evidence->>'chargedCents')::bigint>j.price THEN RETURN false; END IF;
 proof:=jsonb_build_object('id',j.id,'chargedCents',evidence->'chargedCents');
 IF j.plan ? 'pricing' THEN
   IF j.plan->>'simulated' IS DISTINCT FROM 'false'
      OR jsonb_typeof(evidence->'externalUsd') IS DISTINCT FROM 'string'
      OR usd !~ '^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$'
      OR pg_input_is_valid(evidence->>'taskId','uuid') IS NOT TRUE
      OR (evidence->>'taskId')::uuid::text IS DISTINCT FROM evidence->>'taskId'
      OR evidence->>'taskId'='00000000-0000-0000-0000-000000000000' THEN RETURN false; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('market-receipt:'||(evidence->>'taskId'),0));
   IF EXISTS(SELECT FROM jobs.market_order prior WHERE prior.id<>j.id
      AND prior.receipt->>'taskId'=evidence->>'taskId') THEN RETURN false; END IF;
   IF (usd::numeric<=(j.plan#>>'{pricing,externalUsd}')::numeric AND
     ceil(usd::numeric*(j.plan#>>'{pricing,eurPerUsd}')::numeric*100)=(evidence->>'chargedCents')::integer)
     IS NOT TRUE THEN RETURN false; END IF;
   proof:=proof||jsonb_build_object('externalUsd',usd,'taskId',evidence->>'taskId');
 END IF;
 RETURN evidence=proof;
END $$;

CREATE FUNCTION jobs.publish_market(j jobs.market_order,doc uuid,fingerprint text,payload jsonb,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE selection jsonb; items jsonb;
BEGIN
 IF doc IS NULL OR fingerprint IS NULL OR fingerprint !~ '^[0-9a-f]{64}$' THEN RAISE insufficient_privilege; END IF;
 selection:=j.plan->'selection';
 items:=CASE j.kind WHEN 'marketLinks' THEN payload->'links' ELSE payload->'rows' END;
 IF (payload->>'delivery'='purchase' AND payload->>'kind'=j.kind AND selection->>'kind'=j.kind
     AND (payload ? 'globalLinks')=(j.kind='marketLinks' AND j.plan ? 'pricing')
     AND payload->'domain'=selection->'domain' AND payload->'market'=selection->'market'
     AND payload->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND pg_input_is_valid(payload->>'date','date')
     AND payload->>'date' BETWEEN selection->>'from' AND selection->>'to'
     AND payload->>'date'<=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD')
     AND jsonb_typeof(payload->'source')='string' AND length(btrim(payload->>'source')) BETWEEN 1 AND 64
     AND payload->>'origin' IN ('history','snapshot') AND jsonb_typeof(payload->'partial')='boolean'
     AND jsonb_typeof(items)='array') IS DISTINCT FROM true
   THEN RAISE insufficient_privilege; END IF;
 IF (jsonb_array_length(items)<=(j.plan->>'rows')::integer) IS NOT TRUE
   OR (jsonb_array_length(items)=0 AND payload->'total' IS DISTINCT FROM '0'::jsonb)
   THEN RAISE insufficient_privilege; END IF;
 -- A completed receipt remains auditable after revocation or erasure.
 -- Never restore a removed document or bill for an undeliverable result.
 IF jobs.market_allowed(j) AND NOT EXISTS(SELECT FROM app.erasure
     WHERE digest=encode(sha256(convert_to('document:'||j.workspace_id||':'||doc,'UTF8')),'hex')) THEN
   INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
   VALUES(j.workspace_id,doc,j.kind,(payload->>'source')||' · '||(payload->>'date'),payload,at_ms,at_ms,fingerprint)
   ON CONFLICT (workspace_id,id) DO NOTHING;
   -- A paid refresh may return exactly the last publication. Reuse its immutable copy.
   IF FOUND OR EXISTS(SELECT FROM data.document d WHERE d.workspace_id=j.workspace_id AND d.id=doc
       AND d.kind=j.kind AND d.fingerprint=$3 AND d.body=payload) THEN
     RETURN true;
   END IF;
 END IF;
 RETURN false;
END $$;
REVOKE ALL ON FUNCTION jobs.market_evidence(jobs.market_order,jsonb),
 jobs.publish_market(jobs.market_order,uuid,text,jsonb,bigint) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION jobs.market_finish(oid uuid,fence integer,outcome text,evidence jsonb,doc uuid,
 fingerprint text,payload jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.market_order; at_ms bigint; capture integer;
BEGIN
 IF fence IS NULL THEN RETURN false; END IF;
 j:=jobs.lock_market_order(oid,fence);
 IF j.id IS NULL THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF j.plan ? 'pricing' AND j.sent_at IS NULL THEN
   IF outcome NOT IN ('failed','pending') OR num_nonnulls(evidence,doc,fingerprint,payload)<>0
     THEN RAISE insufficient_privilege; END IF;
   PERFORM jobs.close_market_order(j,'failed',at_ms);
   RETURN true;
 END IF;
 IF outcome='pending' THEN
   IF num_nonnulls(evidence,doc,fingerprint,payload)<>0 THEN RAISE insufficient_privilege; END IF;
   UPDATE jobs.market_order SET lease_until=NULL,next_check_at=least(
     at_ms+least(300000,1000*(1<<least(9,j.generation-1))),j.sent_at+86400000)
     WHERE id=oid;
   RETURN true;
 END IF;
 IF outcome='failed' THEN
   IF num_nonnulls(doc,fingerprint,payload)<>0 OR (j.plan ? 'pricing' AND evidence IS NULL)
      OR (evidence IS NOT NULL AND jobs.market_evidence(j,evidence) IS NOT TRUE)
   THEN RAISE insufficient_privilege; END IF;
   PERFORM jobs.close_market_order(j,'failed',at_ms,0,evidence);
   RETURN true;
 END IF;
 IF outcome IS DISTINCT FROM 'complete' OR jobs.market_evidence(j,evidence) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
 capture:=(evidence->>'chargedCents')::integer;
 IF jobs.publish_market(j,doc,fingerprint,payload,at_ms) THEN
   PERFORM jobs.close_market_order(j,'complete',at_ms,capture,evidence,doc);
 ELSE
   PERFORM jobs.close_market_order(j,'failed',at_ms,0,evidence);
 END IF;
 RETURN true;
END $$;

-- A lost Live response can be reconciled by tag but cannot be downloaded
-- again. Lease a bounded set of late receipts without reclaiming a purchase.
CREATE FUNCTION jobs.market_reviews(profile text) RETURNS TABLE(id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY WITH candidates AS (
   SELECT o.id FROM jobs.market_order o WHERE o.scope_key=profile
     AND o.state='unresolved'
     AND o.receipt IS NULL AND o.sent_at>at_ms-30::bigint*86400000
     AND coalesce(o.next_check_at,o.settled_at+3600000)<=at_ms
   ORDER BY coalesce(o.next_check_at,o.settled_at),o.id LIMIT 4 FOR UPDATE SKIP LOCKED
 )
 UPDATE jobs.market_order j SET next_check_at=at_ms+3600000 FROM candidates
 WHERE j.id=candidates.id RETURNING j.id;
END $$;
REVOKE ALL ON FUNCTION jobs.market_reviews(text) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION jobs.market_reviews(text) TO cf_worker;
