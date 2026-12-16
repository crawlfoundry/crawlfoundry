ALTER TABLE jobs.market_order FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.market_order TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON jobs.market_order FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION jobs.latest_market(w uuid,label text,key_hash text,selected uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',j.id,'domain',j.plan#>>'{selection,domain}','kind',j.kind,
    'simulated',j.plan->'simulated','maximumCents',j.price,'chargedCents',CASE
      WHEN j.state='unresolved' AND j.plan->>'simulated'='false' THEN NULL
      WHEN j.plan->>'simulated'='false' THEN coalesce((j.receipt->>'chargedCents')::integer,j.charged)
      ELSE j.charged END,
    'acceptedAt',j.accepted_at,'state',j.state,'documentId',d.id)
 FROM jobs.market_order j JOIN app.workspace a ON a.id=j.workspace_id AND a.customer_id=j.customer_id
 LEFT JOIN data.document d ON d.workspace_id=w AND d.id=j.document_id AND d.kind=j.kind
 WHERE j.workspace_id=w AND w=app.module_site(data.document_module(label),false)
   AND j.organization_id=app.config('org')::uuid AND j.kind=label AND j.purchase_key=key_hash
   AND j.epoch=app.config('epoch')::uuid AND j.accepted_at IS NOT NULL AND (selected IS NULL OR selected=j.id)
   AND app.preferences(w)->>'canManage'='true'
 ORDER BY j.accepted_at DESC,j.created_at DESC LIMIT 1
$$;

CREATE FUNCTION jobs.saved_market(w uuid,s jsonb) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.id FROM data.document d WHERE d.workspace_id=w AND d.kind=s->>'kind'
   AND d.body->'domain'=s->'domain' AND d.body->'market'=s->'market'
   AND d.body->>'date' BETWEEN s->>'from' AND s->>'to'
 ORDER BY d.body->>'date' DESC,d.updated_at DESC LIMIT 1
$$;

-- Include open commitments from previous UTC days and all rates for the payer.
CREATE FUNCTION jobs.market_available(w uuid,team uuid,customer uuid,who text,terms jsonb,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT greatest(0,least(
   (terms->>'dailyBudgetCents')::bigint-coalesce((
     SELECT sum(CASE WHEN o.settled_at IS NULL THEN o.price ELSE billing.market_cost(o) END)
     FROM jobs.market_order o WHERE o.workspace_id=w AND o.organization_id=team AND o.accepted_at IS NOT NULL
       AND (o.accepted_at/86400000=at_ms/86400000 OR o.settled_at IS NULL)),0),
   CASE WHEN (terms->>'simulated')::boolean THEN (billing.reconciliation(team,at_ms)->>'availableCents')::bigint END,
   (SELECT min(CASE WHEN b.unit='cents' THEN b.maximum::bigint-coalesce(c.reserved,0)-coalesce(c.consumed,0)
      WHEN coalesce(c.reserved,0)::bigint+coalesce(c.consumed,0)>=b.maximum THEN 0 END)
    FROM billing.applies(w,team,customer,who) b LEFT JOIN billing.counter c ON c.budget=b.id
     AND c."window"=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END WHERE b.unit<>'pages')
 ))
$$;

CREATE FUNCTION jobs.offer_market(w uuid,terms jsonb) RETURNS jsonb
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
 IF NOT (terms->>'refresh')::boolean THEN doc:=jobs.saved_market(w,s); END IF;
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
   'availableCents',jobs.market_available(w,team,customer,who,terms,at_ms));
END $$;

CREATE FUNCTION jobs.lock_market_request(w uuid,oid uuid,fingerprint text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.config('actor'); team uuid:=app.config('org')::uuid; prior jobs.request; j jobs.market_order;
BEGIN
 SELECT o.* INTO j FROM jobs.market_order o JOIN app.workspace a ON a.id=w AND a.customer_id=o.customer_id
   WHERE o.id=oid AND o.workspace_id=w AND o.actor=who AND o.organization_id=team AND o.epoch=app.config('epoch')::uuid;
 IF NOT FOUND OR app.module_site(data.document_module(j.kind),true) IS DISTINCT FROM w
   OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true' OR fingerprint !~ '^[0-9a-f]{64}$' THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 INSERT INTO jobs.request(organization_id,actor,command,key,hash) VALUES(team,'user:'||who,'market.order',oid,fingerprint)
   ON CONFLICT DO NOTHING;
 SELECT * INTO STRICT prior FROM jobs.request r
   WHERE r.organization_id=team AND r.actor='user:'||who AND r.command='market.order' AND r.key=oid FOR UPDATE;
 IF prior.hash IS DISTINCT FROM fingerprint OR (prior.operation_id IS NOT NULL AND prior.operation_id<>oid)
   THEN RETURN NULL; END IF;
 PERFORM set_config('cf.market_request',oid::text,true);
 RETURN jsonb_build_object('plan',j.plan,'replay',prior.operation_id IS NOT NULL,'denied',prior.rejected);
END $$;

CREATE FUNCTION jobs.accept_market(w uuid,confirmed jsonb) RETURNS text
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
   OR j.access_stamp IS DISTINCT FROM app.config('stamp') OR j.modules_stamp IS DISTINCT FROM app.module_stamp(team)
   OR j.session_hash IS DISTINCT FROM app.session_digest()
   OR confirmed IS DISTINCT FROM jsonb_build_object('id',j.id,'confirmed',true,
      'priceVersion',j.price_version,'maximumCents',j.price)
   OR EXISTS(SELECT FROM jobs.market_order o WHERE o.workspace_id=w AND o.customer_id=j.customer_id
       AND o.purchase_key=j.purchase_key AND (o.state IN ('queued','checking','unresolved') OR o.settled_at>=j.created_at))
   OR (NOT (j.plan->>'refresh')::boolean AND jobs.saved_market(w,j.plan->'selection') IS NOT NULL)
   THEN RETURN 'conflict'; END IF;
 IF jobs.market_available(w,team,j.customer_id,who,j.plan,at_ms)<j.price OR NOT billing.market_reserve(j,at_ms) THEN
   UPDATE jobs.request SET rejected=true WHERE organization_id=team AND actor='user:'||who AND command='market.order' AND key=oid;
   RETURN 'denied';
 END IF;
 UPDATE jobs.market_order SET state='queued',accepted_at=at_ms,next_check_at=at_ms WHERE id=oid;
 UPDATE jobs.request SET operation_id=oid WHERE organization_id=team AND actor='user:'||who AND command='market.order' AND key=oid;
 RETURN 'accepted';
END $$;

REVOKE ALL ON FUNCTION jobs.saved_market(uuid,jsonb),jobs.market_available(uuid,uuid,uuid,text,jsonb,bigint)
 FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.latest_market(uuid,text,text,uuid),jobs.offer_market(uuid,jsonb),
 jobs.lock_market_request(uuid,uuid,text),jobs.accept_market(uuid,jsonb) TO cf_app;
