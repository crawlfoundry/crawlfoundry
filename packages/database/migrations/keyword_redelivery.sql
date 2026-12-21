-- The supplier retains accepted standard tasks for 30 days. This is a separate
-- read-only transport after settlement. No new job, quota, price or ledger entry.
-- Only interactive purchases with their original, still-valid mandate qualify.
CREATE FUNCTION jobs.lock_redelivery(oid uuid,w uuid,team uuid,profile text,card jsonb,fence int)
RETURNS jobs.keyword_order LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; at_ms bigint;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.keyword_order WHERE id=oid AND workspace_id=w AND organization_id=team
   AND state IN ('partial','failed','completed') AND settled_at IS NOT NULL AND epoch=app.config('epoch')::uuid;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||w,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,j.customer_id,j.actor);
 SELECT * INTO j FROM jobs.keyword_order WHERE id=oid AND workspace_id=w AND organization_id=team
   AND epoch=app.config('epoch')::uuid FOR UPDATE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF (j.state IN ('partial','failed','completed') AND NOT j.alerted AND j.settled_at IS NOT NULL
   AND j.grant_id IS NULL AND j.session_hash IS NOT NULL AND j.accepted_at IS NOT NULL
   AND j.sent_at>at_ms-30::bigint*86400000 AND j.sent_at<=at_ms AND j.result IS NULL
   AND j.price=0 AND j.charged=0 AND j.scope_key=profile AND j.plan->>'scope'=profile
   AND j.plan#>>'{quote,id}'=oid::text AND j.plan#>>'{quote,workspaceId}'=w::text
   AND j.plan#>>'{quote,organizationId}'=team::text AND j.plan#>>'{quote,kind}' IN ('tracking','serp')
   AND card->'simulated'='false'::jsonb AND jobs.ranking_profile(card)
   AND j.plan#>'{rates,direct}'=card->'direct' AND j.plan#>>'{rates,accountId}'=card->>'accountId'
   AND (card->>'validUntil')::bigint>at_ms AND jobs.keyword_direct_allowed(w,team,j.customer_id,j.plan)
   AND (j.receipt->>'costCents')::int BETWEEN 1 AND j.exposure
   AND EXISTS(SELECT FROM billing.keyword_journal WHERE order_id=oid AND amount=0
     AND entry=CASE WHEN j.state='failed' THEN 'release' ELSE 'capture' END)
   AND CASE WHEN fence IS NULL THEN coalesce(j.lease_until,0)<=at_ms
       ELSE j.generation=fence AND j.lease_until>at_ms END
   AND jobs.keyword_evidence(j,j.receipt,'[]') AND jobs.keyword_allowed(j)) IS NOT TRUE
   THEN RETURN NULL; END IF;
 RETURN j;
END $$;

CREATE FUNCTION jobs.claim_redelivery(oid uuid,w uuid,team uuid,profile text,card jsonb,review boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; targets jsonb; missing jsonb; at_ms bigint;
BEGIN
 j:=jobs.lock_redelivery(oid,w,team,profile,card,NULL);
 IF j.id IS NULL THEN RETURN NULL; END IF;
 SELECT jsonb_agg(t->>'id' ORDER BY t->>'id') INTO missing FROM jsonb_array_elements(j.receipt->'tickets') t
   WHERE jobs.keyword_unit_state(j.plan,j.receipt,(t->>'id')::uuid) IN ('failed','partial')
     AND (t->>'costUsd')::numeric>0 AND NOT EXISTS(SELECT FROM data.keyword_reading r
       WHERE r.workspace_id=w AND r.keyword_id=(t->>'id')::uuid AND r.order_id=oid AND r.kind='serp');
 IF missing IS NULL AND review IS NOT TRUE THEN RETURN NULL; END IF;
 missing:=coalesce(missing,'[]'::jsonb);
 SELECT jsonb_agg(jsonb_build_object('id',k.id,'phrase',k.phrase,'market',k.market,'language',k.language,
       'device',k.device,'location',nullif(k.location,''),'engine',k.engine,'source',k.source,
       'tracked',k.tracked,'createdAt',k.created_at,'updatedAt',k.updated_at,'version',k.version,
       'topic',NULL,'lists','[]'::jsonb) ORDER BY k.id) INTO targets
   FROM data.keyword k WHERE k.workspace_id=w AND k.id IN (
     SELECT (i->>'id')::uuid FROM jsonb_array_elements(j.plan#>'{quote,items}') i WHERE i->>'unit' IS NOT NULL);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 UPDATE jobs.keyword_order SET generation=generation+1,lease_until=at_ms+300000 WHERE id=oid RETURNING * INTO j;
 RETURN jsonb_build_object('plan',j.plan,'generation',j.generation,'now',at_ms,'sentAt',j.sent_at,
    'domain',(SELECT domain FROM app.workspace WHERE id=w),'targets',targets,'missing',missing,
    'tags',j.tags,'receipt',j.receipt,
    'adjusted',coalesce((SELECT jsonb_object_agg(a.keyword_id,a.cost_usd::text)
       FROM jobs.keyword_adjustment a WHERE a.order_id=oid),'{}'));
END $$;

CREATE FUNCTION jobs.redelivery_allowed(oid uuid,w uuid,team uuid,profile text,card jsonb,fence int)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 RETURN fence IS NOT NULL AND (jobs.lock_redelivery(oid,w,team,profile,card,fence)).id IS NOT NULL;
END $$;

-- An older reading is historical. It must not replace the current one, evict
-- retained data, or invent an unobserved rank at the originally requested depth.
CREATE FUNCTION jobs.save_redelivery(oid uuid,w uuid,team uuid,profile text,card jsonb,fence int,items jsonb,proof jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; at_ms bigint; key_hash text; saved int; partials int; adjusted int:=0;
BEGIN
 IF fence IS NULL OR jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items)>100
    OR jsonb_typeof(proof) IS DISTINCT FROM 'array' OR jsonb_array_length(proof)>100
    OR jsonb_array_length(items)<>(SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(items))
    THEN RAISE insufficient_privilege; END IF;
 j:=jobs.lock_redelivery(oid,w,team,profile,card,fence);
 IF j.id IS NULL THEN RETURN NULL; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 key_hash:=jobs.keyword_profile(j);
 IF jsonb_array_length(proof)>0 THEN
   adjusted:=jobs.record_keyword_adjustments(j,proof,at_ms);
 END IF;
 PERFORM FROM data.keyword WHERE workspace_id=w AND id IN (
    SELECT (value->>'id')::uuid FROM jsonb_array_elements(items)) ORDER BY id FOR UPDATE;
 WITH proposed AS MATERIALIZED (
   SELECT (x->>'id')::uuid AS id,(x->>'observedAt')::bigint AS observed,x->'value' AS reading
   FROM jsonb_array_elements(items) x
   JOIN jsonb_array_elements(j.receipt->'tickets') t ON t=x->'ticket' AND x->>'id'=t->>'id'
   JOIN jsonb_array_elements(j.plan#>'{quote,items}') i ON i->>'id'=t->>'id' AND i->>'unit'=t->>'id'
   WHERE j.state IN ('partial','failed')
    AND jobs.keyword_unit_state(j.plan,j.receipt,(t->>'id')::uuid) IN ('failed','partial')
    AND (t->>'costUsd')::numeric>0 AND x->>'kind'='serp'
    AND (x->>'observedAt')::bigint BETWEEN j.sent_at-60000 AND least(j.settled_at+60000,at_ms)
    AND NOT (x->'value' ? 'ended')
    AND (x#>>'{value,depth}')::int BETWEEN 1 AND (j.plan#>>'{quote,depth}')::int
    AND jsonb_array_length(x#>'{value,results}')=(x#>>'{value,depth}')::int
    AND NOT EXISTS(SELECT FROM jsonb_array_elements(x#>'{value,results}') WITH ORDINALITY AS r(e,n)
      WHERE (r.e->>'organic')::int IS DISTINCT FROM r.n OR data.rank_host(r.e->>'url') IS NULL
        OR r.e->>'url' !~ '^https?://[^/@:?#]+([/:?#]|$)')
 ), inserted AS (
   INSERT INTO data.keyword_reading (workspace_id,keyword_id,kind,observed_at,source,order_id,value,depth,position,absolute,landing)
   SELECT w,p.id,'serp',p.observed,'provider',oid,p.reading,(p.reading->>'depth')::int,
     (hit.e->>'organic')::int,(hit.e->>'absolute')::int,hit.e->>'url'
   FROM proposed p JOIN app.workspace a ON a.id=w
   LEFT JOIN LATERAL (
     SELECT e FROM jsonb_array_elements(p.reading->'results') e
     WHERE data.rank_is_own(lower(substring(e->>'url' FROM '^https?://([^/:?#]+)')),a.domain)
     ORDER BY (e->>'organic')::int LIMIT 1
   ) hit ON true
   WHERE NOT EXISTS(SELECT FROM data.keyword_reading r
     WHERE r.workspace_id=w AND r.keyword_id=p.id AND r.kind='serp' AND r.profile=key_hash
       AND (r.order_id=oid OR r.observed_at=p.observed OR r.observed_at<p.observed-34560000000))
     AND NOT EXISTS(SELECT FROM data.keyword_reading r
       WHERE r.workspace_id=w AND r.keyword_id=p.id AND r.kind='serp' AND r.profile=key_hash OFFSET 364)
   ON CONFLICT DO NOTHING
   RETURNING keyword_id,depth
 ), updated AS (
   UPDATE data.keyword k SET updated_at=greatest(at_ms,k.updated_at),version=version+1 FROM inserted
     WHERE k.workspace_id=w AND k.id=inserted.keyword_id RETURNING inserted.depth
 )
 SELECT count(*),count(*) FILTER(WHERE depth<(j.plan#>>'{quote,depth}')::int)
   INTO saved,partials FROM updated;
 UPDATE jobs.keyword_order SET lease_until=NULL WHERE id=oid;
 IF saved>0 THEN
   INSERT INTO app.system_event(at,event,target) VALUES(at_ms,'keyword_redelivered',oid);
   UPDATE app.workspace SET revision=revision+1 WHERE id=w;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN jsonb_build_object('saved',saved,'partial',partials,'adjusted',adjusted);
END $$;

-- A fully rejected initial delivery keeps its original billing status. Expose
-- only post-settlement recoveries through the same module and profile guard.
CREATE OR REPLACE FUNCTION jobs.keyword_readable(w uuid,oid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.keyword_order j
   JOIN app.workspace a ON a.id=w AND a.customer_id=j.customer_id AND a.organization_id=j.organization_id
   WHERE j.id=oid AND j.workspace_id=w AND w=app.module_site('keywords',false)
     AND j.organization_id=app.config('org')::uuid AND j.epoch=app.config('epoch')::uuid
     AND j.scope_key=app.config('keyword_scope') AND j.plan#>>'{quote,channel}'=app.config('keyword_channel')
     AND (j.state IN ('completed','partial','unresolved') OR
        (j.state='failed' AND EXISTS(SELECT FROM app.system_event e WHERE e.event='keyword_redelivered' AND e.target=oid))))
$$;

REVOKE ALL ON FUNCTION jobs.lock_redelivery(uuid,uuid,uuid,text,jsonb,int),
 jobs.claim_redelivery(uuid,uuid,uuid,text,jsonb,boolean),jobs.redelivery_allowed(uuid,uuid,uuid,text,jsonb,int),
 jobs.save_redelivery(uuid,uuid,uuid,text,jsonb,int,jsonb,jsonb) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.claim_redelivery(uuid,uuid,uuid,text,jsonb,boolean),
 jobs.redelivery_allowed(uuid,uuid,uuid,text,jsonb,int),
 jobs.save_redelivery(uuid,uuid,uuid,text,jsonb,int,jsonb,jsonb) TO cf_worker;

-- A fully recovered SERP counts for subsequent offers. Partial prefixes never do.
CREATE OR REPLACE FUNCTION jobs.keyword_measurements(w uuid,ids uuid[],scope text,channel text,metric text,result_depth integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',item.keyword_id,'at',item.at)),'[]')
 FROM (
   SELECT r.keyword_id,max(r.observed_at) AS at FROM data.keyword_matches r
   JOIN jobs.keyword_order j ON j.id=r.order_id AND j.workspace_id=w
   JOIN app.workspace a ON a.id=w AND a.customer_id=j.customer_id AND a.organization_id=j.organization_id
   WHERE r.workspace_id=w AND w=app.module_site('keywords',true) AND j.organization_id=app.config('org')::uuid
     AND j.scope_key=scope AND j.plan#>>'{quote,channel}'=channel AND j.epoch=app.config('epoch')::uuid
     AND scope=app.config('keyword_scope') AND channel=app.config('keyword_channel')
     AND r.keyword_id=ANY(ids) AND cardinality(ids)<=100 AND r.source='provider' AND r.kind=metric
     AND (metric='metrics' OR r.depth>=result_depth)
     AND (j.state='completed' OR (j.state IN ('partial','unresolved')
       AND jobs.keyword_unit_state(j.plan,j.receipt,r.original)='complete')
       OR (metric='serp' AND j.state IN ('failed','partial')
         AND r.depth=(j.plan#>>'{quote,depth}')::int
         AND EXISTS(SELECT FROM app.system_event e WHERE e.event='keyword_redelivered' AND e.target=j.id)))
   GROUP BY r.keyword_id
 ) item
$$;
