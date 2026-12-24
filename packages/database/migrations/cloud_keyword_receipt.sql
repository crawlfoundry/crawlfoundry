-- A released Cloud reservation can only acquire supplier evidence, never
-- another dispatch, customer debit or delivery. Historical account approval
-- and the two immutable ledger postings survive a change of access or tariff.
CREATE FUNCTION jobs.released_cloud_metrics(j jobs.keyword_order,profile text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(session_user='cf_worker' AND app.ready() AND app.service_mode()='cloud'
   AND j.epoch::text=app.config('epoch') AND billing.cloud_installation(j.organization_id,j.epoch)
   AND j.state='unresolved' AND j.price>0 AND j.price_version>=2 AND j.charged=0 AND j.delivered=0
   AND j.result IS NULL AND j.accepted_at IS NOT NULL AND j.settled_at>=j.sent_at+86400000
   AND j.sent_at>extract(epoch FROM statement_timestamp())*1000-30::bigint*86400000
   AND j.campaign_id IS NULL AND j.automation_schedule_id IS NULL AND j.session_hash IS NOT NULL
   AND j.scope_key=profile AND j.plan->>'scope'=profile
   AND j.plan#>>'{quote,id}'=j.id::text AND j.plan#>>'{quote,workspaceId}'=j.workspace_id::text
   AND j.plan#>>'{quote,organizationId}'=j.organization_id::text
   AND j.plan#>>'{quote,kind}'='metrics' AND j.plan#>>'{quote,channel}'='cloud'
   AND j.plan#>>'{rates,channel}'='cloud' AND j.plan#>'{rates,direct}' IS NULL
   AND j.plan#>'{rates,connectTest}' IS NULL AND j.plan#>'{rates,simulated}'='false'::jsonb
   AND j.plan#>'{quote,simulated}'='false'::jsonb AND j.plan#>'{quote,externalUsd}'='null'::jsonb
   AND j.plan#>>'{rates,priceVersion}'=j.price_version::text AND j.plan#>>'{quote,priceVersion}'=j.price_version::text
   AND j.plan#>>'{quote,maximumCents}'=j.price::text AND jsonb_array_length(j.tags) BETWEEN 1 AND 100
   AND EXISTS(SELECT FROM app.workspace w WHERE w.id=j.workspace_id AND w.organization_id=j.organization_id
     AND w.customer_id=j.customer_id)
   AND EXISTS(SELECT FROM billing.cloud_approval a WHERE a.epoch=j.epoch AND a.organization_id=j.organization_id
     AND a.price_version=j.price_version AND a.account_id::text=j.plan#>>'{rates,accountId}'
     AND profile=billing.cloud_metrics_profile(a.account_id) AND a.issued_at<=j.created_at
     AND (a.revoked_at IS NULL OR a.revoked_at>=j.accepted_at))
   AND EXISTS(SELECT FROM billing.ledger_event r JOIN billing.ledger_event e ON e.link=r.id
     WHERE r.organization_id=j.organization_id AND r.source='keyword' AND r.source_id=j.id AND r.kind='reserve'
       AND r.beneficiary=j.actor AND r.at=j.accepted_at AND r.price_version=j.price_version AND r.cents=j.price
       AND e.organization_id=r.organization_id AND e.source=r.source AND e.source_id=r.source_id
       AND e.kind='return' AND e.cents=r.cents AND e.at=j.settled_at),false)
$$;

CREATE FUNCTION jobs.claim_cloud_receipt(profile text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; stamp bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.keyword_order o WHERE o.state='unresolved' AND o.scope_key=profile
   AND coalesce(o.lease_until,0)<=stamp AND jobs.released_cloud_metrics(o,profile)
   ORDER BY coalesce(o.lease_until,o.settled_at),o.id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE jobs.keyword_order SET generation=generation+1,lease_until=stamp+3600000
   WHERE id=j.id RETURNING * INTO j;
 -- Only the frozen plan with purchase fingerprints, no terms or live results.
 RETURN jsonb_build_object('plan',j.plan,'generation',j.generation,'tags',j.tags,
   'sentAt',j.sent_at,'receipt',j.receipt);
END $$;

-- A null ticket is the final authorization immediately before the read.
-- One national Labs request has one supplier ID, even for many keywords.
CREATE FUNCTION jobs.cloud_receipt(oid uuid,fence integer,profile text,ticket jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; proof jsonb; fee numeric; cents numeric;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.keyword_order WHERE id=oid AND generation=fence AND scope_key=profile;
 IF NOT FOUND OR NOT jobs.released_cloud_metrics(j,profile) THEN RETURN false; END IF;
 IF ticket IS NULL THEN RETURN j.lease_until>extract(epoch FROM clock_timestamp())*1000; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||j.workspace_id,0));
 PERFORM billing.lock_parents(j.workspace_id,j.organization_id,j.customer_id,j.actor);
 SELECT * INTO j FROM jobs.keyword_order WHERE id=oid AND generation=fence FOR UPDATE;
 IF NOT FOUND OR NOT jobs.released_cloud_metrics(j,profile)
   OR coalesce(j.lease_until,0)<=extract(epoch FROM clock_timestamp())*1000
   OR coalesce(ticket->>'costUsd','') !~ '^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$'
   OR ticket->>'taskId'='00000000-0000-0000-0000-000000000000'
   OR EXISTS(SELECT FROM jsonb_array_elements(j.tags) s WHERE s->>'tag' IS DISTINCT FROM ticket->>'tag')
   THEN RETURN false; END IF;
 fee:=(ticket->>'costUsd')::numeric;
 cents:=ceil(fee*(j.plan#>>'{rates,eurPerUsd}')::numeric*100);
 IF (fee<=(j.plan#>>'{rates,metricsBase}')::numeric+
      jsonb_array_length(j.tags)*(j.plan#>>'{rates,metricsEach}')::numeric AND cents BETWEEN 0 AND j.exposure) IS NOT TRUE
   OR (j.receipt->>'costUsd')::numeric<>fee OR (j.receipt->>'costCents')::numeric<>cents
   OR EXISTS(SELECT FROM jsonb_array_elements(j.receipt->'tickets') old
     WHERE old->>'taskId' IS DISTINCT FROM ticket->>'taskId' OR old->>'tag' IS DISTINCT FROM ticket->>'tag'
       OR (old->>'costUsd')::numeric IS DISTINCT FROM fee) THEN RETURN false; END IF;
 SELECT jsonb_build_object('costUsd',trim_scale(fee)::text,'costCents',cents,
   'tickets',jsonb_agg(jsonb_build_object('id',s->>'id','tag',s->>'tag',
     'taskId',ticket->>'taskId','costUsd',ticket->>'costUsd')),
   'statuses',jsonb_agg(jsonb_build_object('id',s->>'id','state','failed')))
 INTO proof FROM jsonb_array_elements(j.tags) s;
 IF jobs.keyword_evidence(j,proof,'[]') IS NOT TRUE THEN RETURN false; END IF;
 UPDATE jobs.keyword_order SET receipt=proof,state='failed',alerted=false,lease_until=NULL WHERE id=oid;
 UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id
   AND organization_id=j.organization_id AND customer_id=j.customer_id;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION jobs.released_cloud_metrics(jobs.keyword_order,text),jobs.claim_cloud_receipt(text),
 jobs.cloud_receipt(uuid,integer,text,jsonb) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.claim_cloud_receipt(text),jobs.cloud_receipt(uuid,integer,text,jsonb) TO cf_worker;
