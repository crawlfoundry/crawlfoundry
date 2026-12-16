-- Workers receive opaque routing IDs. Lock the parents before the order
-- row in the same order used for admission. No lock spans a network call.
CREATE FUNCTION jobs.lock_keyword_order(oid uuid,w uuid,team uuid,fence integer)
RETURNS jobs.keyword_order LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.keyword_order WHERE id=oid AND workspace_id=w AND organization_id=team
   AND epoch=app.config('epoch')::uuid AND accepted_at IS NOT NULL AND settled_at IS NULL;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,j.customer_id,j.actor);
 SELECT * INTO j FROM jobs.keyword_order WHERE id=oid AND workspace_id=w AND organization_id=team
   AND epoch=app.config('epoch')::uuid AND accepted_at IS NOT NULL AND settled_at IS NULL FOR UPDATE;
 IF NOT FOUND OR (fence IS NOT NULL AND (j.generation<>fence OR
    coalesce(j.lease_until,0)<=extract(epoch FROM clock_timestamp())*1000)) THEN RETURN NULL; END IF;
 RETURN j;
END $$;

CREATE FUNCTION jobs.keyword_allowed(j jobs.keyword_order) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR j.id IS NULL OR j.epoch IS DISTINCT FROM app.config('epoch')::uuid
   THEN RETURN false; END IF;
 PERFORM FROM auth.session s JOIN app.membership m ON m.user_id=s."userId" AND m.organization_id=j.organization_id
   WHERE s."userId"=j.actor AND encode(sha256(convert_to(s.id,'UTF8')),'hex')=j.session_hash
    AND s."expiresAt">clock_timestamp() AND m.active AND (m.role IN ('owner','admin') OR m.level='manage')
   FOR SHARE OF s,m;
 IF NOT FOUND THEN RETURN false; END IF;
 RETURN EXISTS(SELECT FROM app.authority(j.actor,j.workspace_id) p JOIN app.organization o ON o.id=p.org
   CROSS JOIN app.installation i WHERE p.site=j.workspace_id AND p.org=j.organization_id
    AND p.customer=j.customer_id AND p.writable AND p.stamp=j.access_stamp AND i.enabled
    AND j.modules_stamp=app.module_stamp(p.org) AND NOT 'keywords'=ANY(i.disabled_modules||o.disabled_modules))
   AND jobs.keyword_selection_valid(j);
END $$;

-- An audit-only node must leave accepted tickets for a matching worker.
-- Any worker may release an expired hold without another external effect.
CREATE FUNCTION jobs.keyword_runnable(j jobs.keyword_order,card jsonb,at_ms bigint) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN j.sent_at IS NULL THEN j.expires_at<=at_ms OR j.plan->'rates'=card
   ELSE j.sent_at+86400000<=at_ms OR (j.plan#>>'{rates,accountId}'=card->>'accountId'
     AND j.plan#>>'{rates,simulated}'=card->>'simulated') END
$$;

CREATE FUNCTION jobs.claim_keyword_order(oid uuid,w uuid,team uuid,card jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; now_ms bigint; allowed boolean; targets jsonb; domain_name text;
BEGIN
 j:=jobs.lock_keyword_order(oid,w,team,NULL);
 now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF j.id IS NULL OR jobs.keyword_runnable(j,card,now_ms) IS NOT TRUE OR j.lease_until>now_ms OR (j.state<>'queued' AND j.next_check_at>now_ms)
   THEN RETURN NULL; END IF;
 allowed:=jobs.keyword_allowed(j);
 IF allowed THEN
   SELECT domain INTO domain_name FROM app.workspace WHERE id=w;
   IF (j.sent_at IS NULL AND j.expires_at>now_ms) OR j.sent_at+86400000>now_ms THEN
   SELECT jsonb_agg(jsonb_build_object('id',k.id,'phrase',k.phrase,'market',k.market,'language',k.language,
       'device',k.device,'location',nullif(k.location,''),'engine',k.engine,'source',k.source,
       'tracked',k.tracked,'createdAt',k.created_at,'updatedAt',k.updated_at,'version',k.version,
       'topic',NULL,'lists','[]'::jsonb) ORDER BY k.id) INTO targets
   FROM data.keyword k WHERE k.workspace_id=w AND k.id IN (
     SELECT (i->>'id')::uuid FROM jsonb_array_elements(j.plan#>'{quote,items}') i);
   END IF;
 END IF;
 UPDATE jobs.keyword_order SET generation=generation+1,lease_until=now_ms+90000,
   state=CASE WHEN sent_at IS NULL THEN 'running' ELSE state END,
   next_check_at=now_ms+90000 WHERE id=oid RETURNING * INTO j;
 RETURN jsonb_build_object('plan',j.plan,'generation',j.generation,'now',now_ms,'sentAt',j.sent_at,
    'allowed',allowed,'domain',domain_name,'targets',coalesce(targets,'[]'),
    'tags',j.tags,'checks',j.checks,'receipt',j.receipt,'result',CASE WHEN allowed THEN j.result END);
END $$;

-- Record the exact opaque step IDs before contacting the service. Losing
-- the response or the process leaves a durable non-repeatable intent.
CREATE FUNCTION jobs.dispatch_keyword_order(oid uuid,w uuid,team uuid,fence integer,card jsonb,steps jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; now_ms bigint;
BEGIN
 IF fence IS NULL THEN RAISE insufficient_privilege; END IF;
 j:=jobs.lock_keyword_order(oid,w,team,fence);
 IF j.id IS NULL OR j.state<>'running' OR j.sent_at IS NOT NULL OR j.plan->'rates' IS DISTINCT FROM card
   OR NOT jobs.keyword_allowed(j) THEN RETURN NULL; END IF;
 IF jsonb_typeof(steps) IS DISTINCT FROM 'array' OR jsonb_array_length(steps) NOT BETWEEN 1 AND 100
    OR jsonb_array_length(steps)<>(SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(steps))
    OR jsonb_array_length(steps)<>(SELECT count(*) FROM jsonb_array_elements(j.plan#>'{quote,items}') i WHERE i->>'unit'=i->>'id')
    OR EXISTS(SELECT FROM jsonb_array_elements(steps) step WHERE coalesce(step->>'tag','') !~ '^[a-f0-9]{64}$'
        OR step<>jsonb_build_object('id',step->>'id','tag',step->>'tag')
        OR NOT EXISTS(SELECT FROM jsonb_array_elements(j.plan#>'{quote,items}') i
          WHERE i->>'id'=step->>'id' AND i->>'unit'=i->>'id'))
    THEN RAISE insufficient_privilege; END IF;
 now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF now_ms>=least(j.expires_at,j.lease_until,(card->>'validUntil')::bigint) THEN RETURN NULL; END IF;
 UPDATE jobs.keyword_order SET sent_at=now_ms,tags=steps,state='acceptance_unknown',next_check_at=now_ms+60000
   WHERE id=oid;
 RETURN now_ms;
END $$;

CREATE FUNCTION jobs.keyword_poll_allowed(oid uuid,w uuid,team uuid,fence integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order;
BEGIN
 IF fence IS NULL THEN RETURN false; END IF;
 j:=jobs.lock_keyword_order(oid,w,team,fence);
 RETURN j.id IS NOT NULL AND j.sent_at IS NOT NULL AND jobs.keyword_allowed(j)
   AND j.sent_at+86400000>extract(epoch FROM clock_timestamp())*1000;
END $$;

CREATE FUNCTION jobs.due_keyword_orders(card jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 DELETE FROM jobs.keyword_order WHERE id IN (SELECT id FROM jobs.keyword_order WHERE
   state='quoted' AND expires_at<=at_ms ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED);
 UPDATE jobs.keyword_order SET alerted=true WHERE id IN (SELECT id FROM jobs.keyword_order
   WHERE settled_at IS NULL AND NOT alerted AND sent_at<=at_ms-3600000 AND epoch=app.config('epoch')::uuid
   ORDER BY sent_at LIMIT 50 FOR UPDATE SKIP LOCKED);
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('v',1,'id',d.id,
   'workspaceId',d.workspace_id,'organizationId',d.organization_id)),'[]')
   FROM (SELECT id,workspace_id,organization_id FROM jobs.keyword_order j WHERE
     epoch=app.config('epoch')::uuid AND settled_at IS NULL AND next_check_at<=at_ms AND coalesce(lease_until,0)<=at_ms
     AND jobs.keyword_runnable(j,card,at_ms)
     ORDER BY next_check_at,id LIMIT 10) d);
END $$;

GRANT EXECUTE ON FUNCTION jobs.claim_keyword_order(uuid,uuid,uuid,jsonb),
 jobs.dispatch_keyword_order(uuid,uuid,uuid,integer,jsonb,jsonb),
 jobs.keyword_poll_allowed(uuid,uuid,uuid,integer),jobs.due_keyword_orders(jsonb) TO cf_worker;
