-- One binding per provider profile and website. Prices, actor/session digests,
-- tags and provider evidence remain outside the public order projection.
CREATE FUNCTION jobs.keyword_summary(j jobs.keyword_order) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',j.id,'workspaceId',j.workspace_id,'organizationId',j.organization_id,
   'kind',q->>'kind','depth',q->'depth','channel',q->>'channel','simulated',q->'simulated',
   'priceVersion',j.price_version,'state',j.state,'requested',jsonb_array_length(q->'items'),
   'cached',(SELECT count(*) FROM jsonb_array_elements(q->'items') x WHERE x->>'unit' IS NULL),
   'delivered',j.delivered,'maximumCents',j.price,'chargedCents',j.charged,'createdAt',j.accepted_at,
   'finishedAt',j.settled_at,'nextCheckAt',j.next_check_at,'reducedUrls',j.reduced_urls)
 FROM (SELECT j.plan->'quote' AS q) details
$$;

CREATE FUNCTION jobs.keyword_history(w uuid,selected uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jobs.keyword_summary(row_data) ORDER BY row_data.accepted_at DESC,row_data.id),'[]')
 FROM (
   SELECT j.* FROM jobs.keyword_order j JOIN app.workspace a ON a.id=j.workspace_id
   WHERE j.workspace_id=w AND w=app.module_site('keywords',false) AND j.organization_id=app.config('org')::uuid
   AND j.customer_id=a.customer_id AND j.accepted_at IS NOT NULL AND j.epoch=app.config('epoch')::uuid
   AND (selected IS NULL OR selected=j.id) AND app.preferences(w)->>'canManage'='true'
   ORDER BY j.accepted_at DESC,j.id LIMIT 30
 ) row_data
$$;

CREATE FUNCTION jobs.keyword_measurements(w uuid,ids uuid[],scope text,channel text,metric text,result_depth integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',item.keyword_id,'at',item.at)),'[]')
 FROM (
  SELECT r.keyword_id,max(r.observed_at) AS at FROM data.keyword_reading r
  JOIN jobs.keyword_order j ON j.id=r.order_id AND j.workspace_id=w
  JOIN app.workspace a ON a.id=w AND a.customer_id=j.customer_id
  WHERE r.workspace_id=w AND w=app.module_site('keywords',true) AND j.organization_id=app.config('org')::uuid
  AND j.scope_key=scope AND j.plan#>>'{quote,channel}'=channel AND j.state IN ('completed','partial') AND j.epoch=app.config('epoch')::uuid
  AND r.keyword_id=ANY(ids) AND cardinality(ids)<=100 AND r.source='provider' AND r.kind=metric
  AND (metric='metrics' OR r.depth>=result_depth) GROUP BY r.keyword_id
 ) item
$$;

CREATE FUNCTION jobs.offer_keywords(w uuid,terms jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE q jsonb:=terms->'quote'; team uuid:=app.config('org')::uuid;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); who text:=app.config('actor');
BEGIN
 PERFORM app.lock_module(w,'keywords');
 PERFORM app.lock_management(w,false);
 IF q->>'workspaceId' IS DISTINCT FROM w::text OR q->>'organizationId' IS DISTINCT FROM team::text
    OR jsonb_array_length(q->'items') NOT BETWEEN 1 AND 100
    OR (q->>'expiresAt')::bigint NOT BETWEEN at_ms+1 AND at_ms+300000
    OR abs((q->>'createdAt')::bigint-at_ms)>30000
    OR (terms->>'exposureCents')::integer<1
    OR q->>'priceVersion' IS DISTINCT FROM terms#>>'{rates,priceVersion}'
    OR EXISTS(SELECT FROM jsonb_array_elements(q->'items') i WHERE NOT EXISTS(
      SELECT FROM data.keyword k WHERE k.workspace_id=w AND k.id=(i->>'id')::uuid AND k.version=(i->>'version')::integer
       AND k.location='' AND (q->>'kind'<>'tracking' OR k.tracked)))
 THEN RAISE insufficient_privilege; END IF;
 DELETE FROM jobs.keyword_order WHERE workspace_id=w AND state='quoted' AND expires_at<=at_ms;
 IF (SELECT count(*) FROM jobs.keyword_order WHERE workspace_id=w AND actor=who AND state='quoted')>=30
 THEN RETURN false; END IF;
 INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,access_stamp,
   modules_stamp,scope_key,plan,state,price,price_version,exposure,created_at,expires_at)
 SELECT (q->>'id')::uuid,w,team,a.customer_id,app.config('epoch')::uuid,who,app.session_digest(),
   app.config('stamp'),app.module_stamp(team),terms->>'scope',terms,'quoted',(q->>'maximumCents')::int,
   (q->>'priceVersion')::int,(terms->>'exposureCents')::int,(q->>'createdAt')::bigint,(q->>'expiresAt')::bigint
 FROM app.workspace a WHERE a.id=w AND a.organization_id=team;
 RETURN FOUND;
END $$;

-- First lock the idempotency key and the shared scope of configuration.
-- Parent, wallet and counter locks follow in billing.admission_state.
CREATE FUNCTION jobs.lock_keyword_request(w uuid,oid uuid,idem uuid,fingerprint text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.config('actor'); team uuid:=app.config('org')::uuid; prior jobs.request; j jobs.keyword_order;
BEGIN
 IF app.module_site('keywords',true) IS DISTINCT FROM w OR w IS NULL OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
   OR fingerprint !~ '^[0-9a-f]{64}$' THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 INSERT INTO jobs.request(organization_id,actor,command,key,hash) VALUES(team,'user:'||who,'keyword.order',idem,fingerprint)
   ON CONFLICT DO NOTHING;
 SELECT * INTO STRICT prior FROM jobs.request r
   WHERE r.organization_id=team AND r.actor='user:'||who AND r.command='keyword.order' AND r.key=idem FOR UPDATE;
 IF prior.hash IS DISTINCT FROM fingerprint OR (prior.operation_id IS NOT NULL AND prior.operation_id<>oid)
   THEN RETURN NULL; END IF;
 IF prior.rejected THEN RETURN jsonb_build_object('state','denied'); END IF;
 SELECT * INTO j FROM jobs.keyword_order o WHERE o.id=oid AND o.workspace_id=w AND o.actor=who AND o.organization_id=team
   AND o.epoch=app.config('epoch')::uuid AND EXISTS(SELECT FROM app.workspace a WHERE a.id=w AND a.customer_id=o.customer_id);
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF prior.operation_id IS NOT NULL THEN RETURN jsonb_build_object('state','replay'); END IF;
 IF j.state<>'quoted' OR j.session_hash IS DISTINCT FROM app.session_digest()
   OR j.access_stamp IS DISTINCT FROM app.config('stamp') OR j.modules_stamp IS DISTINCT FROM app.module_stamp(team)
   THEN RETURN NULL; END IF;
 PERFORM set_config('cf.keyword_request',idem::text,true);
 PERFORM set_config('cf.keyword_offer',oid::text,true);
 PERFORM pg_advisory_xact_lock(hashtext('cf.keyword.purchase'),hashtext(j.scope_key));
 RETURN jsonb_build_object('state','pending','plan',j.plan);
END $$;

GRANT EXECUTE ON FUNCTION jobs.keyword_history(uuid,uuid),jobs.keyword_measurements(uuid,uuid[],text,text,text,integer),
 jobs.offer_keywords(uuid,jsonb),jobs.lock_keyword_request(uuid,uuid,uuid,text) TO cf_app;
