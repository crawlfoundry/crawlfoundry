-- Only a previously authorized and still current order may publish data.
-- Counts are computed from successful inserts, not from a submitted total.
CREATE FUNCTION jobs.publish_keywords(j jobs.keyword_order,rows_json jsonb,at_ms bigint)
RETURNS TABLE(delivered int,units int,reduced boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE metric text:=CASE WHEN j.plan#>>'{quote,kind}'='metrics' THEN 'metrics' ELSE 'serp' END;
BEGIN
 IF jsonb_typeof(rows_json) IS DISTINCT FROM 'array' OR jsonb_array_length(rows_json)>100
    OR jsonb_array_length(rows_json)<>(SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(rows_json))
    THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY WITH proposed AS MATERIALIZED (
   SELECT (k->>'id')::uuid AS id,(k->>'unit')::uuid AS unit,x,(x->>'observedAt')::bigint AS at_time
   FROM jsonb_array_elements(j.plan#>'{quote,items}') k JOIN jsonb_array_elements(rows_json) x ON k->>'id'=x->>'id'
   WHERE k->>'unit' IS NOT NULL AND x->>'kind'=metric AND (x->>'observedAt')::bigint BETWEEN 946684800000 AND at_ms
     AND (metric='metrics' OR x#>>'{value,depth}'=j.plan#>>'{quote,depth}')
     AND (j.plan#>>'{quote,kind}'<>'tracking' OR (x->>'observedAt')::bigint>=j.sent_at-60000)
 ), saved AS (
   INSERT INTO data.keyword_reading (workspace_id,keyword_id,kind,observed_at,source,order_id,value,depth,position,absolute,landing)
   SELECT j.workspace_id,p.id,metric,p.at_time,'provider',j.id,p.x->'value',(p.x#>>'{value,depth}')::int,
      (p.x->>'position')::int,(p.x->>'absolute')::int,p.x->>'landing'
   FROM proposed p WHERE NOT EXISTS(SELECT FROM data.keyword_reading r WHERE r.workspace_id=j.workspace_id
      AND r.keyword_id=p.id AND r.kind=metric AND r.observed_at>=p.at_time)
   RETURNING keyword_id
 ), advanced AS (
   UPDATE data.keyword k SET updated_at=greatest(at_ms,k.updated_at),version=version+1 FROM saved
    WHERE k.workspace_id=j.workspace_id AND k.id=saved.keyword_id RETURNING k.id
 )
 SELECT count(*)::int,(count(DISTINCT p.unit) FILTER (WHERE p.x->>'complete'='true'))::int,
   coalesce(bool_or((p.x->>'reduced')::boolean),false)
 FROM proposed p JOIN advanced a ON a.id=p.id;
END $$;

CREATE FUNCTION billing.settle_keyword(j jobs.keyword_order,capture integer,at_ms bigint,received boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record;
BEGIN
 IF capture IS NULL OR capture NOT BETWEEN 0 AND j.price OR (capture>0 AND NOT received)
   THEN RAISE EXCEPTION 'Invalid keyword settlement'; END IF;
 FOR h IN SELECT l.*,b.period,b.unit FROM billing.keyword_hold l JOIN billing.budget b ON b.id=l.budget
    WHERE l.order_id=j.id AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   UPDATE billing.counter SET reserved=reserved-h.amount,
    consumed=consumed+CASE WHEN h.period='parallel' THEN 0
      WHEN h.unit='jobs' AND j.sent_at IS NOT NULL THEN 1 WHEN h.unit='cents' THEN capture ELSE 0 END
    WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
   IF NOT FOUND THEN RAISE EXCEPTION 'Missing keyword hold'; END IF;
 END LOOP;
 UPDATE billing.keyword_hold SET settled=true WHERE order_id=j.id;
 UPDATE billing.wallet SET balance=balance-capture,reserved=reserved-j.price
   WHERE organization_id=j.organization_id AND reserved>=j.price;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing keyword reservation'; END IF;
 IF received THEN
   INSERT INTO billing.keyword_journal VALUES(j.id,'capture',capture,at_ms);
 END IF;
 IF capture<j.price OR NOT received THEN
   INSERT INTO billing.keyword_journal VALUES(j.id,'release',j.price-capture,at_ms);
 END IF;
END $$;

-- Every published unit must have both its ordered tag and a matching
-- supplier ticket. Overview requests can share one task across many units.
CREATE FUNCTION jobs.keyword_evidence(j jobs.keyword_order,proof jsonb,readings jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE total numeric; tickets jsonb:=proof->'tickets'; statuses jsonb:=proof->'statuses';
BEGIN
 IF jsonb_typeof(readings) IS DISTINCT FROM 'array' OR jsonb_array_length(readings)>100 THEN RETURN false; END IF;
 IF proof IS NULL THEN RETURN jsonb_array_length(readings)=0; END IF;
 IF j.sent_at IS NULL OR jsonb_typeof(statuses) IS DISTINCT FROM 'array'
    OR jsonb_typeof(tickets) IS DISTINCT FROM 'array'
    OR jsonb_array_length(statuses)<>jsonb_array_length(j.tags)
    OR jsonb_array_length(statuses)<>(SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(statuses))
    OR jsonb_array_length(tickets)<>(SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(tickets))
    OR EXISTS(SELECT FROM jsonb_array_elements(tickets) t WHERE
      coalesce(t->>'costUsd','') !~ '^[0-9]{1,18}([.][0-9]{1,18})?$'
      OR coalesce(t->>'taskId','') !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
      OR NOT EXISTS(SELECT FROM jsonb_array_elements(j.tags) step
         WHERE step->>'id'=t->>'id' AND step->>'tag'=t->>'tag'))
    OR EXISTS(SELECT FROM jsonb_array_elements(statuses) s WHERE
      coalesce(s->>'state','') NOT IN ('complete','partial','pending','empty','failed','acceptance_unknown')
      OR NOT EXISTS(SELECT FROM jsonb_array_elements(j.tags) step WHERE step->>'id'=s->>'id')
      OR (s->>'state'<>'acceptance_unknown' AND NOT EXISTS(
        SELECT FROM jsonb_array_elements(tickets) t WHERE t->>'id'=s->>'id')))
    OR EXISTS(SELECT FROM jsonb_array_elements(tickets) t GROUP BY t->>'taskId'
      HAVING count(DISTINCT t->>'tag')<>1 OR count(DISTINCT t->>'costUsd')<>1)
    OR EXISTS(SELECT FROM jsonb_array_elements(tickets) t GROUP BY t->>'tag'
      HAVING count(DISTINCT t->>'taskId')<>1)
    OR EXISTS(SELECT FROM jsonb_array_elements(readings) r WHERE NOT EXISTS(
       SELECT FROM jsonb_array_elements(j.plan#>'{quote,items}') i
       JOIN jsonb_array_elements(statuses) s ON s->>'id'=i->>'unit'
       WHERE i->>'id'=r->>'id' AND s->>'state' IN ('complete','partial')
         AND r->'complete'=to_jsonb(s->>'state'='complete')))
    THEN RETURN false; END IF;
 IF proof->>'costCents' IS NULL THEN RETURN true; END IF;
 SELECT sum(fee) INTO total FROM (SELECT max((t->>'costUsd')::numeric) AS fee
   FROM jsonb_array_elements(tickets) t GROUP BY t->>'taskId') fees;
 RETURN total=(proof->>'costUsd')::numeric AND
   ceil(total*(j.plan#>>'{rates,eurPerUsd}')::numeric*100)=(proof->>'costCents')::bigint;
END $$;

-- Pending observations stay private until a single atomic publish. An
-- uncertain POST is never repeated, even after expiry of the customer hold.
CREATE FUNCTION jobs.save_keyword_order(oid uuid,w uuid,team uuid,fence integer,action text,
  proof jsonb,progress jsonb,readings jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; at_ms bigint; age bigint; authorized boolean; amount int; received int:=0;
 units int:=0; wanted int; expected int; reduced boolean:=false; outcome text; due bigint; risk boolean;
BEGIN
 IF fence IS NULL OR action IS NULL OR action NOT IN ('ready','blocked','waiting','acceptance_unknown')
   THEN RAISE insufficient_privilege; END IF;
 j:=jobs.lock_keyword_order(oid,w,team,fence);
 IF j.id IS NULL THEN
   -- An old worker may have a verifiable invoice after the 24h release.
   -- Keep that cost for review only. Never publish or charge it here.
   IF proof->>'costCents' IS NOT NULL AND fence>0 THEN
     SELECT * INTO j FROM jobs.keyword_order WHERE id=oid AND workspace_id=w AND organization_id=team
       AND epoch=app.config('epoch')::uuid AND state='unresolved' AND generation>=fence
       AND receipt->>'costUsd' IS NULL FOR UPDATE;
     IF FOUND AND jobs.keyword_evidence(j,proof,'[]') IS TRUE
       AND (proof->'tickets') @> coalesce(j.receipt->'tickets','[]')
       THEN UPDATE jobs.keyword_order SET receipt=proof,alerted=true WHERE id=oid; END IF;
   END IF;
   RETURN NULL;
 END IF;
 IF jobs.keyword_evidence(j,proof,readings) IS NOT TRUE
    OR (j.sent_at IS NULL AND (action<>'blocked' OR proof IS NOT NULL))
    OR (j.sent_at IS NOT NULL AND action='blocked' AND proof->>'costCents' IS NULL)
    OR (action IN ('ready','waiting') AND (proof->>'costCents' IS NULL OR proof->>'costUsd' IS NULL))
    OR (j.receipt IS NOT NULL AND (proof IS NULL
      OR NOT ((proof->'tickets') @> (j.receipt->'tickets'))
      OR (j.receipt->>'costUsd' IS NOT NULL AND (
         j.receipt->>'costUsd' IS DISTINCT FROM proof->>'costUsd'
         OR j.receipt->>'costCents' IS DISTINCT FROM proof->>'costCents'
         OR j.receipt->'tickets' IS DISTINCT FROM proof->'tickets'))))
   THEN RAISE insufficient_privilege; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 age:=at_ms-j.sent_at;
 risk:=coalesce((proof->>'costCents')::bigint>j.exposure,false);
 authorized:=jobs.keyword_allowed(j);
 IF (action='acceptance_unknown' OR (action='waiting' AND authorized)) AND age<86400000 THEN
   due:=CASE WHEN action='waiting' THEN at_ms+CASE WHEN age<60000 THEN 10000 ELSE 60000 END
     WHEN age<60000 THEN j.sent_at+60000 WHEN age<300000 THEN j.sent_at+300000
     WHEN age<1800000 THEN j.sent_at+1800000 WHEN age<3600000 THEN j.sent_at+3600000
     ELSE at_ms+3600000 END;
   UPDATE jobs.keyword_order SET state=action,receipt=proof,result=CASE WHEN authorized THEN progress END,
     lease_until=NULL,checks=checks+1,next_check_at=least(due,j.sent_at+86400000),
     alerted=alerted OR risk OR age>=3600000 WHERE id=oid;
   outcome:=action;
 ELSE
   SELECT count(*) FILTER(WHERE i->>'unit' IS NOT NULL),count(DISTINCT i->>'unit') INTO wanted,expected
     FROM jsonb_array_elements(j.plan#>'{quote,items}') i;
   IF authorized AND action<>'blocked' AND j.sent_at IS NOT NULL THEN
     SELECT * INTO received,units,reduced FROM jobs.publish_keywords(j,readings,at_ms);
   END IF;
   outcome:=CASE
     WHEN action IN ('acceptance_unknown','waiting') AND age>=86400000 THEN 'unresolved'
     WHEN NOT authorized OR action='blocked' THEN 'blocked'
     WHEN received=0 THEN 'failed'
     WHEN received<>wanted OR units<>expected THEN 'partial' ELSE 'completed' END;
   amount:=(j.plan->'charges'->>units)::int;
   PERFORM billing.settle_keyword(j,amount,at_ms,received>0);
   UPDATE jobs.keyword_order SET state=outcome,receipt=proof,result=NULL,charged=amount,delivered=received,
     reduced_urls=reduced,settled_at=at_ms,lease_until=NULL,next_check_at=NULL,
     alerted=alerted OR risk OR outcome='unresolved' WHERE id=oid;
 END IF;
 IF outcome<>j.state OR outcome IN ('completed','partial','blocked','failed','unresolved') THEN
   UPDATE app.workspace SET revision=revision+1 WHERE id=w;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN outcome;
END $$;
GRANT EXECUTE ON FUNCTION jobs.save_keyword_order(uuid,uuid,uuid,integer,text,jsonb,jsonb,jsonb) TO cf_worker;

-- Purge provisional observations on a hard delete. Preserve only the
-- opaque dispatch and settlement evidence required for reconciliation.
CREATE FUNCTION jobs.erase_keyword_progress() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE jobs.keyword_order SET result=NULL WHERE workspace_id=OLD.workspace_id AND settled_at IS NULL
    AND result IS NOT NULL AND EXISTS (SELECT FROM jsonb_array_elements(plan#>'{quote,items}') i WHERE i->>'unit' IS NOT NULL AND i->>'id'=OLD.id::text);
 RETURN NULL;
END $$;
CREATE TRIGGER erase_keyword_progress AFTER DELETE ON data.keyword FOR EACH ROW EXECUTE FUNCTION jobs.erase_keyword_progress();
