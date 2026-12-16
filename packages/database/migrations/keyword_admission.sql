CREATE FUNCTION jobs.keyword_selection_valid(j jobs.keyword_order) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 -- Version protects the pre-purchase check. Once a step has been sent,
 -- recording a complementary metric or editing a list cannot revoke it.
 -- Phrase, location, engine and device are immutable for a keyword ID.
 SELECT NOT EXISTS(SELECT FROM jsonb_array_elements(j.plan#>'{quote,items}') i
  WHERE (j.sent_at IS NULL OR i->>'unit' IS NOT NULL) AND NOT EXISTS(
  SELECT FROM data.keyword k WHERE k.workspace_id=j.workspace_id AND k.id=(i->>'id')::uuid
   AND (j.sent_at IS NOT NULL OR k.version=(i->>'version')::integer) AND k.location=''
   AND (j.plan#>>'{quote,kind}'<>'tracking' OR k.tracked)))
$$;

CREATE FUNCTION jobs.accept_keywords(w uuid,oid uuid,idem uuid,confirmed jsonb,admit boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 team uuid:=app.config('org')::uuid; who text:=app.config('actor'); j jobs.keyword_order;
 prior jobs.request; b billing.budget; q jsonb; bucket text; amount integer; at_ms bigint; risk bigint;
BEGIN
 IF app.config('keyword_request') IS DISTINCT FROM idem::text OR app.config('keyword_offer') IS DISTINCT FROM oid::text
    OR oid IS NULL OR idem IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT prior FROM jobs.request r WHERE r.organization_id=team AND r.actor='user:'||who
   AND r.command='keyword.order' AND r.key=idem AND NOT r.rejected AND r.operation_id IS NULL FOR UPDATE;
 SELECT * INTO j FROM jobs.keyword_order WHERE id=oid AND workspace_id=w AND organization_id=team AND actor=who;
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 -- Locking is repeated for callers outside the TypeScript admission path.
 PERFORM billing.lock_parents(w,team,j.customer_id,who);
 PERFORM app.lock_module(w,'keywords');
 PERFORM app.lock_management(w,false);
 SELECT * INTO j FROM jobs.keyword_order WHERE id=oid FOR UPDATE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 q:=j.plan->'quote';
 IF NOT FOUND OR j.state<>'quoted' OR j.epoch<>app.config('epoch')::uuid OR j.expires_at<=at_ms
   OR j.access_stamp IS DISTINCT FROM app.config('stamp') OR j.modules_stamp IS DISTINCT FROM app.module_stamp(team)
   OR j.session_hash IS DISTINCT FROM app.session_digest() OR NOT jobs.keyword_selection_valid(j)
   OR confirmed IS DISTINCT FROM jsonb_build_object('id',j.id,'confirmed',true,
    'priceVersion',j.price_version,'maximumCents',j.price,'externalUsd',q->'externalUsd')
   THEN RETURN 'conflict'; END IF;
 -- An in-flight or unresolved effect cannot be purchased under another key.
 -- Do not let a second tab use a stale quote after the first one settled.
 IF EXISTS (
   SELECT FROM jobs.keyword_order other
   WHERE other.workspace_id=w AND other.customer_id=j.customer_id AND other.scope_key=j.scope_key AND other.id<>oid
     AND ((other.plan#>>'{quote,kind}'='metrics')=(q->>'kind'='metrics'))
     AND other.accepted_at IS NOT NULL AND (other.settled_at IS NULL OR other.state='unresolved' OR other.settled_at>=j.created_at)
     AND EXISTS(SELECT FROM jsonb_array_elements_text(j.plan->'purchases') p
       WHERE (other.plan->'purchases') ? p.value)
 ) THEN RETURN 'conflict'; END IF;
 SELECT coalesce(sum(greatest(o.exposure,(o.receipt->>'costCents')::bigint)),0) INTO risk
 FROM jobs.keyword_order o WHERE o.scope_key=j.scope_key AND o.accepted_at IS NOT NULL AND (
   o.settled_at IS NULL OR o.state='unresolved' OR o.sent_at>=at_ms-86400000);
 IF admit IS NOT TRUE OR risk+j.exposure>(j.plan#>>'{rates,riskLimitCents}')::integer
    OR EXISTS(SELECT FROM billing.wallet WHERE organization_id=team AND balance-reserved<j.price)
 THEN
   UPDATE jobs.request SET rejected=true WHERE organization_id=team AND actor='user:'||who AND command='keyword.order' AND key=idem;
   RETURN 'denied';
 END IF;
 UPDATE billing.wallet SET reserved=reserved+j.price WHERE organization_id=team AND balance-reserved>=j.price;
 IF NOT FOUND THEN RAISE serialization_failure; END IF;
 FOR b IN SELECT * FROM billing.applies(w,team,j.customer_id,who) WHERE unit<>'pages' ORDER BY id LOOP
   bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
   amount:=CASE b.unit WHEN 'cents' THEN j.price ELSE 1 END;
   UPDATE billing.counter SET reserved=reserved+amount WHERE budget=b.id AND "window"=bucket
    AND b.maximum-consumed-reserved>=amount;
   IF NOT FOUND THEN RAISE serialization_failure; END IF;
   INSERT INTO billing.keyword_hold(order_id,budget,"window",amount) VALUES(oid,b.id,bucket,amount);
 END LOOP;
 INSERT INTO billing.keyword_journal(order_id,entry,amount,created_at) VALUES (oid,'reserve',j.price,at_ms);
 UPDATE jobs.keyword_order SET accepted_at=at_ms,state='queued',next_check_at=at_ms+30000 WHERE id=oid;
 UPDATE jobs.request SET operation_id=oid WHERE organization_id=team AND actor='user:'||who AND command='keyword.order' AND key=idem;
 PERFORM app.changed(w);
 RETURN 'queued';
END $$;
GRANT EXECUTE ON FUNCTION jobs.accept_keywords(uuid,uuid,uuid,jsonb,boolean) TO cf_app;

CREATE FUNCTION jobs.check_keyword_admission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM jobs.request r JOIN billing.keyword_journal b ON b.order_id=r.operation_id
   WHERE r.operation_id=NEW.id AND r.actor='user:'||NEW.actor AND r.organization_id=NEW.organization_id
   AND r.command='keyword.order' AND NOT r.rejected AND b.entry='reserve' AND b.amount=NEW.price)
 OR NOT EXISTS(SELECT FROM pgboss.job q WHERE q.name='keyword-data-v1' AND q.id=NEW.id AND q.data=
     jsonb_build_object('v',1,'id',NEW.id,'workspaceId',NEW.workspace_id,'organizationId',NEW.organization_id))
 THEN RAISE EXCEPTION 'Unreserved keyword order' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER keyword_admission AFTER UPDATE OF accepted_at ON jobs.keyword_order DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL) EXECUTE FUNCTION jobs.check_keyword_admission();
