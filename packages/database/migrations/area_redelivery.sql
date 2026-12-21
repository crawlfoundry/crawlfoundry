-- A settled, fully dispatched run can reuse its lease for a read-only supplier
-- lookup. Its original mandate, prices and point selection must still match.
CREATE FUNCTION jobs.lock_area_redelivery(rid uuid,w uuid,team uuid,card jsonb,fence uuid)
RETURNS jobs.area_run LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.area_run; c jobs.area_schedule; sid uuid; at_ms bigint;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF app.service_mode() IS DISTINCT FROM 'selfhost' THEN RETURN NULL; END IF;
 SELECT schedule_id INTO sid FROM jobs.area_run WHERE id=rid AND workspace_id=w AND organization_id=team
   AND state IN ('partial','failed') AND missing>0 AND epoch=app.config('epoch')::uuid;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||w,0));
 c:=jobs.area_lock(sid,w,team);
 IF c.id IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO r FROM jobs.area_run WHERE id=rid AND schedule_id=sid AND workspace_id=w
   AND organization_id=team AND customer_id=c.customer_id AND epoch=c.epoch FOR UPDATE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF (r.state IN ('partial','failed') AND r.missing>0 AND r.approval_hash=c.approval_hash
   AND r.position_index=c.units_per_run AND cardinality(r.documents)*c.points_count=c.units_per_run
   AND r.accepted_at>at_ms-30::bigint*86400000 AND r.accepted_at<=at_ms
   AND r.cost_cents BETWEEN 1 AND r.maximum_cents AND r.usd>0 AND r.usd<=c.quoted_external_usd::numeric
   AND r.cost_cents=ceil(r.usd*(card->>'eurPerUsd')::numeric*100)
   AND r.usd=(SELECT sum(cost_usd) FROM jobs.area_batch WHERE run_id=rid)
   AND jobs.area_denial(c,card,at_ms) IS NULL
   AND CASE WHEN fence IS NULL THEN coalesce(r.lease_until,0)<=at_ms
       ELSE r.lease=fence AND r.lease_until>at_ms END) IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN r;
END $$;

-- Only null slots in the original documents. Unit indices span all device and
-- phrase groups, even when a grid was split over multiple batches of 100.
CREATE FUNCTION jobs.missing_area_points(r jobs.area_run) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH slots AS MATERIALIZED (
   SELECT d.id,(g.n::int-1)*c.points_count+p.n::int-1 AS idx
   FROM jobs.area_schedule c CROSS JOIN LATERAL unnest(r.documents) WITH ORDINALITY g(id,n)
   JOIN data.document d ON d.workspace_id=r.workspace_id AND d.id=g.id
   CROSS JOIN LATERAL jsonb_array_elements(d.body->'points') WITH ORDINALITY p(value,n)
   WHERE c.id=r.schedule_id AND d.kind='areaMeasurement' AND d.body->>'source'='Local Tracking'
     AND d.fingerprint=encode(sha256(convert_to(d.body::text,'UTF8')),'hex')
     AND d.body->>'domain'=(SELECT domain FROM app.workspace WHERE id=r.workspace_id)
     AND (d.body->>'observedAt')::bigint=r.accepted_at AND d.body->'depth'=c.config->'depth'
     AND d.body->'phrase'=c.config->'keywords'->((g.n::int-1)/jsonb_array_length(c.config->'devices'))
     AND d.body#>'{market,device}'=c.config->'devices'->((g.n::int-1)%jsonb_array_length(c.config->'devices'))
     AND p.value-'urls'=c.approved_points->(p.n::int-1) AND p.value->'urls'='null'::jsonb
 ), tickets AS (
   SELECT b.first_unit+t.n::int-1 AS idx,b.sent_at,t.item,b.tags->>(t.n::int-1) AS tag,
     b.cost_usd=sum((t.item->>'costUsd')::numeric) OVER (PARTITION BY b.first_unit) AS priced,
     count(*) OVER (PARTITION BY (t.item->>'taskId')::uuid) AS copies,
     count(*) OVER (PARTITION BY t.item->>'tag') AS uses
   FROM jobs.area_batch b CROSS JOIN LATERAL jsonb_array_elements(b.tickets) WITH ORDINALITY t(item,n)
   WHERE b.run_id=r.id
 ), eligible AS (
   SELECT t.idx,s.id,t.sent_at,t.item FROM tickets t JOIN slots s USING(idx)
   WHERE t.idx BETWEEN 0 AND r.position_index-1 AND t.copies=1 AND t.uses=1 AND t.priced
     AND t.tag=t.item->>'tag' AND (t.item->>'costUsd')::numeric>0
     AND t.sent_at BETWEEN r.accepted_at AND floor(extract(epoch FROM statement_timestamp())*1000)
   ORDER BY t.idx LIMIT 100
 )
 SELECT jsonb_agg(jsonb_build_object('index',idx,'document',id,'sentAt',sent_at,'ticket',item) ORDER BY idx)
 FROM eligible
$$;

CREATE FUNCTION jobs.claim_area_redelivery(rid uuid,w uuid,team uuid,card jsonb,token uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.area_run; points jsonb;
BEGIN
 r:=jobs.lock_area_redelivery(rid,w,team,card,NULL);
 IF r.id IS NULL OR token IS NULL THEN RETURN NULL; END IF;
 points:=jobs.missing_area_points(r);
 IF points IS NULL THEN RETURN NULL; END IF;
 UPDATE jobs.area_run SET lease=token,lease_until=floor(extract(epoch FROM clock_timestamp())*1000)+300000
 WHERE id=rid;
 RETURN jsonb_build_object('points',points,'missing',r.missing,
   'config',(SELECT config FROM jobs.area_schedule WHERE id=r.schedule_id));
END $$;

CREATE FUNCTION jobs.area_redelivery_allowed(rid uuid,w uuid,team uuid,card jsonb,token uuid,point jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.area_run;
BEGIN
 IF token IS NULL THEN RETURN false; END IF;
 r:=jobs.lock_area_redelivery(rid,w,team,card,token);
 RETURN r.id IS NOT NULL AND EXISTS(SELECT FROM jsonb_array_elements(jobs.missing_area_points(r)) x WHERE x=point);
END $$;

CREATE FUNCTION jobs.save_area_redelivery(rid uuid,w uuid,team uuid,card jsonb,token uuid,items jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.area_run; c jobs.area_schedule; eligible jsonb; doc data.document; updated_body jsonb;
 n int; shallow int; at_ms bigint;
BEGIN
 IF token IS NULL OR jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items)>100
 THEN RETURN false; END IF;
 r:=jobs.lock_area_redelivery(rid,w,team,card,token);
 IF r.id IS NULL THEN RETURN false; END IF;
 n:=jsonb_array_length(items);
 IF n=0 THEN
   UPDATE jobs.area_run SET lease=NULL,lease_until=NULL WHERE id=rid;
   RETURN true;
 END IF;
 SELECT * INTO c FROM jobs.area_schedule WHERE id=r.schedule_id;
 PERFORM FROM data.document WHERE workspace_id=w AND id=ANY(r.documents) ORDER BY id FOR UPDATE;
 eligible:=jobs.missing_area_points(r);
 IF n>r.missing OR n<>(SELECT count(DISTINCT x->>'index') FROM jsonb_array_elements(items) x)
    OR EXISTS(SELECT FROM jsonb_array_elements(items) x WHERE
      (EXISTS(SELECT FROM jsonb_array_elements(eligible) p WHERE p=x-'urls')
       AND jsonb_array_length(x->'urls') BETWEEN 1 AND (c.config->>'depth')::int
       AND NOT EXISTS(SELECT FROM jsonb_array_elements_text(x->'urls') u GROUP BY u
         HAVING count(*)>1 OR u IS NULL OR length(u)>1024 OR u !~ '^https?://[a-z0-9.-]+/[^?#[:space:]]*$')
      ) IS NOT TRUE)
 THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 FOR doc IN SELECT d.* FROM data.document d WHERE d.workspace_id=w AND d.id IN
   (SELECT (x->>'document')::uuid FROM jsonb_array_elements(items) x)
 LOOP
   SELECT jsonb_set(doc.body,'{points}',jsonb_agg(
      CASE WHEN x IS NULL THEN t.p ELSE jsonb_set(t.p,'{urls}',x->'urls') END ORDER BY t.i)) INTO updated_body
   FROM jsonb_array_elements(doc.body->'points') WITH ORDINALITY t(p,i)
   LEFT JOIN jsonb_array_elements(items) x ON x->>'document'=doc.id::text
     AND (x->>'index')::int%c.points_count=t.i-1;
   IF octet_length(updated_body::text)>1100000 THEN RAISE insufficient_privilege; END IF;
   UPDATE data.document SET body=updated_body,fingerprint=encode(sha256(convert_to(updated_body::text,'UTF8')),'hex'),
     updated_at=at_ms,version=version+1 WHERE workspace_id=w AND id=doc.id;
 END LOOP;
 SELECT count(*) INTO shallow FROM jsonb_array_elements(items) x
   WHERE jsonb_array_length(x->'urls')<(c.config->>'depth')::int;
 UPDATE jobs.area_run SET missing=missing-n,incomplete=incomplete+shallow,
   state=CASE WHEN missing=n AND incomplete+shallow=0 THEN 'ready' ELSE 'partial' END,
   lease=NULL,lease_until=NULL WHERE id=rid;
 INSERT INTO app.system_event(at,event,target) VALUES(at_ms,'area_redelivered',rid);
 UPDATE app.workspace SET revision=revision+1 WHERE id=w AND organization_id=team;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;

REVOKE ALL ON FUNCTION jobs.lock_area_redelivery(uuid,uuid,uuid,jsonb,uuid),jobs.missing_area_points(jobs.area_run),
 jobs.claim_area_redelivery(uuid,uuid,uuid,jsonb,uuid),jobs.area_redelivery_allowed(uuid,uuid,uuid,jsonb,uuid,jsonb),
 jobs.save_area_redelivery(uuid,uuid,uuid,jsonb,uuid,jsonb) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.claim_area_redelivery(uuid,uuid,uuid,jsonb,uuid),
 jobs.area_redelivery_allowed(uuid,uuid,uuid,jsonb,uuid,jsonb),jobs.save_area_redelivery(uuid,uuid,uuid,jsonb,uuid,jsonb)
 TO cf_worker;
