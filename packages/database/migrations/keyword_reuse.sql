-- Data dates are not globally unique. Preserve old purchases and give each
-- private profile its own timeline. Manual/file readings keep the empty key.
CREATE FUNCTION jobs.keyword_profile(j jobs.keyword_order) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(j.organization_id,j.customer_id,j.epoch,
   j.scope_key,j.plan#>>'{quote,channel}')::text,'UTF8')),'hex')
$$;
UPDATE data.keyword_reading r SET profile=jobs.keyword_profile(j)
 FROM jobs.keyword_order j WHERE j.id=r.order_id AND j.workspace_id=r.workspace_id AND r.profile='';

CREATE OR REPLACE FUNCTION data.prune_readings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE oldest bigint;
BEGIN
 IF NEW.source='provider' THEN
   SELECT jobs.keyword_profile(j) INTO STRICT NEW.profile FROM jobs.keyword_order j
     WHERE j.id=NEW.order_id AND j.workspace_id=NEW.workspace_id;
 END IF;
 SELECT observed_at INTO oldest FROM data.keyword_reading WHERE workspace_id=NEW.workspace_id
  AND keyword_id=NEW.keyword_id AND kind=NEW.kind AND profile=NEW.profile ORDER BY observed_at DESC
  OFFSET CASE WHEN NEW.kind='metrics' THEN 23 ELSE 364 END LIMIT 1;
 IF FOUND THEN
   IF NEW.observed_at<=oldest THEN RAISE insufficient_privilege; END IF;
   DELETE FROM data.keyword_reading WHERE workspace_id=NEW.workspace_id
     AND keyword_id=NEW.keyword_id AND kind=NEW.kind AND profile=NEW.profile AND observed_at=oldest;
 END IF;
 RETURN NEW;
END $$;

-- The receipt records one status per paid unit, even if several saved
-- keywords received the same device-independent overview.
CREATE FUNCTION jobs.keyword_unit_state(plan jsonb,receipt jsonb,term uuid) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT s->>'state' FROM jsonb_array_elements(plan#>'{quote,items}') i
 JOIN jsonb_array_elements(receipt->'statuses') s ON s->>'id'=i->>'unit'
 WHERE i->>'id'=term::text
$$;

-- A tariff can expire without revoking access. A disabled or different
-- supplier profile cannot read past results, including the raw SERP table.
CREATE FUNCTION jobs.keyword_readable(w uuid,oid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.keyword_order j
   JOIN app.workspace a ON a.id=w AND a.customer_id=j.customer_id AND a.organization_id=j.organization_id
   WHERE j.id=oid AND j.workspace_id=w AND w=app.module_site('keywords',false)
     AND j.organization_id=app.config('org')::uuid AND j.epoch=app.config('epoch')::uuid
     AND j.scope_key=app.config('keyword_scope') AND j.plan#>>'{quote,channel}'=app.config('keyword_channel')
     AND j.state IN ('completed','partial','unresolved'))
$$;
GRANT EXECUTE ON FUNCTION jobs.keyword_readable(uuid,uuid) TO cf_app;
CREATE POLICY reading_profile ON data.keyword_reading AS RESTRICTIVE FOR SELECT TO cf_app
 USING (source<>'provider' OR jobs.keyword_readable(workspace_id,order_id));

-- Only a supplier overview can be shared across devices. Keep this matching
-- rule private and use it in both the offer and the authorized read.
CREATE VIEW data.keyword_matches WITH (security_invoker=true) AS
 SELECT k.workspace_id,k.id AS keyword_id,r.keyword_id AS original,r.kind,r.observed_at,r.source,r.order_id,r.value,r.depth
 FROM data.keyword k JOIN data.keyword sibling ON sibling.workspace_id=k.workspace_id
   AND sibling.normalized=k.normalized AND sibling.market=k.market AND sibling.language=k.language
   AND sibling.engine=k.engine AND sibling.location=k.location
 JOIN data.keyword_reading r ON r.workspace_id=sibling.workspace_id AND r.keyword_id=sibling.id
   AND (sibling.id=k.id OR (r.kind='metrics' AND r.source='provider'));

-- Resolve the entire selection in one pass. Library lists need just the
-- latest value per term. The detail page also requests earlier observations.
CREATE FUNCTION data.keyword_metrics(w uuid,ids uuid[] DEFAULT NULL,history boolean DEFAULT false)
RETURNS TABLE(keyword_id uuid,kind text,observed_at bigint,source text,value jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH available AS (
   SELECT r.keyword_id,r.observed_at,r.original,r.source,r.value,
     r.source<>'provider' OR j.state='completed' OR jobs.keyword_unit_state(j.plan,j.receipt,r.original)='complete' AS complete
   FROM data.keyword_matches r JOIN app.workspace a ON a.id=w AND a.organization_id=app.config('org')::uuid
   LEFT JOIN jobs.keyword_order j ON j.id=r.order_id AND j.workspace_id=w AND j.organization_id=a.organization_id
     AND j.customer_id=a.customer_id AND j.epoch=app.config('epoch')::uuid
     AND j.scope_key=app.config('keyword_scope') AND j.plan#>>'{quote,channel}'=app.config('keyword_channel')
   WHERE w=app.module_site('keywords',false) AND r.workspace_id=w AND r.kind='metrics'
     AND (ids IS NULL OR r.keyword_id=ANY(ids))
     AND (r.source<>'provider' OR j.state IN ('completed','partial','unresolved'))
 )
 SELECT DISTINCT ON (v.keyword_id,CASE WHEN history THEN v.observed_at END,CASE WHEN history THEN v.source END)
   v.keyword_id,'metrics',v.observed_at,v.source,v.value
 FROM available v WHERE v.original=v.keyword_id OR v.complete
 ORDER BY v.keyword_id,CASE WHEN history THEN v.observed_at END,CASE WHEN history THEN v.source END,
   v.observed_at DESC,v.complete DESC NULLS LAST,(v.source='provider') DESC,(v.original=v.keyword_id) DESC
$$;
GRANT EXECUTE ON FUNCTION data.keyword_metrics(uuid,uuid[],boolean) TO cf_app;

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
       AND jobs.keyword_unit_state(j.plan,j.receipt,r.original)='complete'))
   GROUP BY r.keyword_id
 ) item
$$;

-- The purchase keys follow the canonical units in quote order. After the
-- reconciliation deadline, leave only unresolved units fenced. Missing
-- proof cannot be interpreted as a rejection by the supplier.
CREATE FUNCTION jobs.keyword_blocks(j jobs.keyword_order,candidate text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (j.plan->'purchases') ? candidate AND (j.state<>'unresolved' OR NOT EXISTS(
   SELECT FROM (
     SELECT item->>'id' AS id,row_number() OVER (ORDER BY n) AS pos
     FROM jsonb_array_elements(j.plan#>'{quote,items}') WITH ORDINALITY AS items(item,n)
     WHERE item->>'unit'=item->>'id'
   ) unit JOIN jsonb_array_elements(j.receipt->'statuses') status ON status->>'id'=unit.id
   WHERE j.plan->'purchases'->>((unit.pos-1)::integer)=candidate
     AND status->>'state' IN ('complete','partial','empty','failed')
 ))
$$;

-- Match the admission guard across channels on the same supplier account.
-- Pending keys convey no result, purchase date or access to another channel.
CREATE FUNCTION jobs.keyword_pending(w uuid,scope text,metrics boolean,keys text[]) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(
   SELECT DISTINCT candidate FROM unnest(keys) candidate
   WHERE cardinality(keys)<=100 AND w=app.module_site('keywords',true) AND app.preferences(w)->>'canManage'='true'
     AND EXISTS(
       SELECT FROM jobs.keyword_order j JOIN app.workspace a ON a.id=j.workspace_id AND a.customer_id=j.customer_id
       WHERE j.workspace_id=w AND j.organization_id=app.config('org')::uuid AND j.scope_key=scope
         AND scope=app.config('keyword_scope')
         AND (j.plan#>>'{quote,kind}'='metrics')=metrics
         AND j.accepted_at IS NOT NULL AND (j.settled_at IS NULL OR j.state='unresolved')
         AND jobs.keyword_blocks(j,candidate)
     )
 )
$$;
GRANT EXECUTE ON FUNCTION jobs.keyword_pending(uuid,text,boolean,text[]) TO cf_app;

-- Keep the optimistic version guard through confirmation. A queued order
-- can subsequently see a higher version only for independently purchased
-- observations of the other kind. Deletion or stopping tracking still revokes.
CREATE OR REPLACE FUNCTION jobs.keyword_selection_valid(j jobs.keyword_order) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM jsonb_array_elements(j.plan#>'{quote,items}') i
  WHERE (j.sent_at IS NULL OR i->>'unit' IS NOT NULL) AND NOT EXISTS(
  SELECT FROM data.keyword k WHERE k.workspace_id=j.workspace_id AND k.id=(i->>'id')::uuid
   AND k.location='' AND (j.plan#>>'{quote,kind}'<>'tracking' OR k.tracked)
   AND (j.sent_at IS NOT NULL OR k.version=(i->>'version')::integer OR (
     j.accepted_at IS NOT NULL AND k.version=(i->>'version')::integer+(
       SELECT count(*) FROM data.keyword_reading r JOIN jobs.keyword_order other ON other.id=r.order_id
       WHERE r.workspace_id=j.workspace_id AND r.keyword_id=k.id AND other.workspace_id=j.workspace_id
         AND other.organization_id=j.organization_id AND other.customer_id=j.customer_id AND other.epoch=j.epoch
         AND other.settled_at>=j.accepted_at AND (r.kind='metrics')<>(j.plan#>>'{quote,kind}'='metrics')
     )
   ))))
$$;

CREATE OR REPLACE FUNCTION jobs.accept_keywords(w uuid,oid uuid,idem uuid,confirmed jsonb,admit boolean) RETURNS text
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
       WHERE jobs.keyword_blocks(other,p.value))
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

-- A corrected response may keep its original data date. Replace only the
-- same account's partial metric at that instant. Never overwrite an import,
-- a complete result, a later observation or another customer's evidence.
CREATE OR REPLACE FUNCTION jobs.publish_keywords(j jobs.keyword_order,rows_json jsonb,at_ms bigint)
RETURNS TABLE(delivered int,units int,reduced boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE metric text:=CASE WHEN j.plan#>>'{quote,kind}'='metrics' THEN 'metrics' ELSE 'serp' END;
 profile_key text:=jobs.keyword_profile(j);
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
 ), repaired AS (
   UPDATE data.keyword_reading r SET order_id=j.id,value=p.x->'value'
   FROM proposed p,jobs.keyword_order prior
   WHERE metric='metrics' AND p.x->>'complete'='true' AND r.workspace_id=j.workspace_id AND r.keyword_id=p.id
     AND r.kind=metric AND r.observed_at=p.at_time AND r.order_id=prior.id AND r.profile=profile_key
     AND prior.workspace_id=j.workspace_id AND prior.organization_id=j.organization_id AND prior.customer_id=j.customer_id
     AND prior.epoch=j.epoch AND prior.scope_key=j.scope_key AND prior.plan#>>'{quote,channel}'=j.plan#>>'{quote,channel}'
     AND prior.state='partial' AND jobs.keyword_unit_state(prior.plan,prior.receipt,p.id)='partial'
     AND NOT EXISTS(SELECT FROM data.keyword_reading newer WHERE newer.workspace_id=r.workspace_id
       AND newer.keyword_id=p.id AND newer.kind=metric AND newer.profile=profile_key AND newer.observed_at>p.at_time)
   RETURNING r.keyword_id
 ), inserted AS (
   INSERT INTO data.keyword_reading (workspace_id,keyword_id,kind,observed_at,source,order_id,value,depth,position,absolute,landing)
   SELECT j.workspace_id,p.id,metric,p.at_time,'provider',j.id,p.x->'value',(p.x#>>'{value,depth}')::int,
      (p.x->>'position')::int,(p.x->>'absolute')::int,p.x->>'landing'
   FROM proposed p WHERE NOT EXISTS(SELECT FROM data.keyword_reading r WHERE r.workspace_id=j.workspace_id
      AND r.keyword_id=p.id AND r.kind=metric AND r.profile=profile_key AND r.observed_at>=p.at_time)
   RETURNING keyword_id
 ), saved AS (
   SELECT keyword_id FROM inserted UNION ALL SELECT keyword_id FROM repaired
 ), advanced AS (
   UPDATE data.keyword k SET updated_at=greatest(at_ms,k.updated_at),version=version+1 FROM saved
    WHERE k.workspace_id=j.workspace_id AND k.id=saved.keyword_id RETURNING k.id
 )
 SELECT count(*)::int,(count(DISTINCT p.unit) FILTER (WHERE p.x->>'complete'='true'))::int,
   coalesce(bool_or((p.x->>'reduced')::boolean),false)
 FROM proposed p JOIN advanced a ON a.id=p.id;
END $$;
