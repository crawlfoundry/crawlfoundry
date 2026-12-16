-- A restored database may contain settled liabilities from an earlier epoch.
-- The operator can verify the invoice, never resume an old purchase or delivery.
CREATE FUNCTION jobs.keyword_reviewable(j jobs.keyword_order,profile text,card jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_worker' AND app.ready() AND j.state='unresolved'
   AND j.price=0 AND j.charged=0 AND j.accepted_at IS NOT NULL AND j.settled_at IS NOT NULL
   AND j.sent_at IS NOT NULL AND j.result IS NULL AND j.scope_key=profile AND j.plan->>'scope'=profile
   AND j.plan#>>'{quote,id}'=j.id::text AND j.plan#>>'{quote,workspaceId}'=j.workspace_id::text
   AND j.plan#>>'{quote,organizationId}'=j.organization_id::text
   AND card->'simulated'='false'::jsonb AND jobs.ranking_profile(card)
   AND j.plan#>'{rates,direct}'=card->'direct' AND j.plan#>>'{rates,accountId}'=card->>'accountId'
   AND jobs.keyword_direct_allowed(j.workspace_id,j.organization_id,j.customer_id,j.plan)
$$;

CREATE FUNCTION jobs.claim_keyword_review(profile text,card jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 -- One attempt per hour and order, only while task metadata is still available.
 SELECT * INTO j FROM jobs.keyword_order o WHERE o.state='unresolved' AND o.scope_key=profile
   AND o.sent_at>at_ms-30::bigint*86400000 AND coalesce(o.lease_until,0)<=at_ms
   AND jobs.keyword_reviewable(o,profile,card)
   ORDER BY coalesce(o.lease_until,o.settled_at),o.id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE jobs.keyword_order SET generation=generation+1,lease_until=at_ms+3600000
   WHERE id=j.id RETURNING * INTO j;
 RETURN jsonb_build_object('id',j.id,'generation',j.generation,'kind',j.plan#>>'{quote,kind}',
   'sentAt',j.sent_at,'tags',(SELECT jsonb_agg(DISTINCT value->>'tag') FROM jsonb_array_elements(j.tags)));
END $$;

CREATE FUNCTION jobs.keyword_review_allowed(oid uuid,fence int,profile text,card jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.keyword_order o WHERE o.id=oid AND o.generation=fence
   AND o.lease_until>extract(epoch FROM statement_timestamp())*1000 AND jobs.keyword_reviewable(o,profile,card))
$$;

CREATE FUNCTION jobs.reconcile_keywords(oid uuid,fence int,profile text,card jsonb,entries jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; fee numeric; cents numeric; proof jsonb; h record;
BEGIN
 IF NOT jobs.keyword_review_allowed(oid,fence,profile,card) THEN RETURN false; END IF;
 SELECT * INTO STRICT j FROM jobs.keyword_order WHERE id=oid;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||j.workspace_id,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(j.organization_id::text));
 PERFORM billing.lock_parents(j.workspace_id,j.organization_id,j.customer_id,j.actor);
 SELECT * INTO j FROM jobs.keyword_order WHERE id=oid AND generation=fence FOR UPDATE;
 IF NOT FOUND OR NOT jobs.keyword_review_allowed(oid,fence,profile,card) THEN RETURN false; END IF;

 -- One final invoice per distinct original tag. Several Labs units can share it.
 IF jsonb_typeof(entries) IS DISTINCT FROM 'array' OR jsonb_array_length(entries) NOT BETWEEN 1 AND 100
   OR jsonb_array_length(entries)<>(SELECT count(DISTINCT x->>'tag') FROM jsonb_array_elements(j.tags) x)
   OR jsonb_array_length(entries)<>(SELECT count(DISTINCT x->>'tag') FROM jsonb_array_elements(entries) x)
   OR jsonb_array_length(entries)<>(SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(entries) x)
   OR EXISTS(SELECT FROM jsonb_array_elements(entries) x WHERE
      coalesce(x->>'status','') NOT IN ('20000','40102','40106')
      OR coalesce(x->>'costUsd','') !~ '^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$'
      OR x->>'id'='00000000-0000-0000-0000-000000000000'
      OR NOT EXISTS(SELECT FROM jsonb_array_elements(j.tags) s WHERE s->>'tag'=x->>'tag'))
   THEN RETURN false; END IF;
 SELECT sum((x->>'costUsd')::numeric) INTO fee FROM jsonb_array_elements(entries) x;
 cents:=ceil(fee*(j.plan#>>'{rates,eurPerUsd}')::numeric*100);
 IF (fee<=(j.plan#>>'{quote,externalUsd}')::numeric AND cents BETWEEN 0 AND j.exposure) IS NOT TRUE
    OR (j.receipt->>'costUsd')::numeric<>fee OR (j.receipt->>'costCents')::numeric<>cents
    OR EXISTS(SELECT FROM jsonb_array_elements(j.receipt->'tickets') old
       WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(entries) x WHERE x->>'tag'=old->>'tag'
         AND x->>'id'=old->>'taskId' AND (x->>'costUsd')::numeric=(old->>'costUsd')::numeric))
   THEN RETURN false; END IF;

 SELECT jsonb_build_object('costUsd',trim_scale(fee)::text,'costCents',cents,
   'tickets',jsonb_agg(jsonb_build_object('id',s->>'id','tag',s->>'tag','taskId',x->>'id','costUsd',x->>'costUsd')),
   'statuses',jsonb_agg(jsonb_build_object('id',s->>'id','state',CASE
     WHEN prior->>'state' IN ('complete','partial','empty') THEN prior->>'state' ELSE 'failed' END)))
 INTO proof FROM jsonb_array_elements(j.tags) s
 JOIN jsonb_array_elements(entries) x ON x->>'tag'=s->>'tag'
 LEFT JOIN jsonb_array_elements(j.receipt->'statuses') prior ON prior->>'id'=s->>'id';
 IF jobs.keyword_evidence(j,proof,'[]') IS NOT TRUE THEN RETURN false; END IF;

 -- An unresolved order always keeps the original hold, even if a stale worker added a receipt.
 -- Correct that original day once. Never alter wallet entries, reads or settlement time.
 IF cents<j.exposure THEN
   FOR h IN SELECT l.* FROM billing.keyword_hold l JOIN billing.budget b ON b.id=l.budget
       WHERE l.order_id=oid AND b.kind='organization' AND b.subject=j.organization_id::text
         AND b.period='daily' AND b.unit='cents' ORDER BY b.id FOR UPDATE OF l,b LOOP
     IF NOT h.settled OR h.amount<>j.exposure THEN RAISE check_violation; END IF;
     UPDATE billing.counter SET consumed=consumed-h.amount+cents::integer
       WHERE budget=h.budget AND "window"=h."window" AND consumed>=h.amount;
     IF NOT FOUND THEN RAISE check_violation; END IF;
   END LOOP;
 END IF;
 UPDATE jobs.keyword_order SET state=CASE WHEN delivered>0 THEN 'partial' ELSE 'failed' END,
   receipt=proof,lease_until=NULL,alerted=false WHERE id=oid;
 UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id
   AND organization_id=j.organization_id AND customer_id=j.customer_id;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;

REVOKE ALL ON FUNCTION jobs.keyword_reviewable(jobs.keyword_order,text,jsonb),
 jobs.claim_keyword_review(text,jsonb),jobs.keyword_review_allowed(uuid,int,text,jsonb),
 jobs.reconcile_keywords(uuid,int,text,jsonb,jsonb) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.claim_keyword_review(text,jsonb),jobs.keyword_review_allowed(uuid,int,text,jsonb),
 jobs.reconcile_keywords(uuid,int,text,jsonb,jsonb) TO cf_worker;
