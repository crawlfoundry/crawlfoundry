-- A single check and a campaign slot must have identical risk, duplicate,
-- wallet and reservation rules. The two callers bind different consents.
CREATE FUNCTION jobs.reserve_keywords(j jobs.keyword_order,idem uuid,admit boolean,at_ms bigint) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 team uuid:=j.organization_id; who text:=j.actor; w uuid:=j.workspace_id; oid uuid:=j.id;
 b billing.budget; q jsonb:=j.plan->'quote'; bucket text; amount integer; risk bigint;
BEGIN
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
 RETURN 'queued';
END $$;

CREATE OR REPLACE FUNCTION jobs.accept_keywords(w uuid,oid uuid,idem uuid,confirmed jsonb,admit boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 team uuid:=app.config('org')::uuid; who text:=app.config('actor'); j jobs.keyword_order;
 prior jobs.request; q jsonb; at_ms bigint; decision text;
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
 decision:=jobs.reserve_keywords(j,idem,admit,at_ms);
 IF decision='queued' THEN PERFORM app.changed(w); END IF;
 RETURN decision;
END $$;

-- Walk the same counter windows, in the same lock order, without conferring a
-- browser identity on the timer. Every slot sees the then-current allowances.
CREATE FUNCTION jobs.campaign_budget(j jobs.keyword_order,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b billing.budget; c billing.counter; bucket text; amount integer;
BEGIN
 FOR b IN SELECT x.* FROM billing.budget x
   JOIN billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) k ON k.id=x.id
   WHERE x.unit<>'pages' ORDER BY x.id FOR UPDATE OF x LOOP
   bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
   amount:=CASE b.unit WHEN 'cents' THEN j.price ELSE 1 END;
   INSERT INTO billing.counter(budget,"window") VALUES(b.id,bucket) ON CONFLICT DO NOTHING;
   SELECT * INTO STRICT c FROM billing.counter WHERE budget=b.id AND "window"=bucket FOR UPDATE;
   IF b.maximum-c.reserved-c.consumed<amount THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
END $$;

-- Existing access checks still apply to interactive orders. A campaign only
-- grants the specific actor a bounded series, revocable even after admission.
CREATE OR REPLACE FUNCTION jobs.keyword_allowed(j jobs.keyword_order) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c jobs.rank_campaign;
BEGIN
 IF session_user<>'cf_worker' OR j.id IS NULL OR j.epoch IS DISTINCT FROM app.config('epoch')::uuid
   THEN RETURN false; END IF;
 IF j.campaign_id IS NOT NULL THEN
   -- Pause/end withdraw consent for dispatches. A previously sent request
   -- may still collect its receipt, but only with the original live rights.
   SELECT * INTO c FROM jobs.rank_campaign WHERE id=j.campaign_id
     AND ((consent=j.campaign_consent AND state IN ('active','complete'))
       OR (j.sent_at IS NOT NULL AND reason IS DISTINCT FROM 'selection'))
     AND workspace_id=j.workspace_id AND actor=j.actor
     AND organization_id=j.organization_id AND customer_id=j.customer_id AND epoch=j.epoch
     AND access_stamp=j.access_stamp AND modules_stamp=j.modules_stamp
     AND plan->'rates'=j.plan->'rates' AND plan->>'scope'=j.scope_key AND plan->'purchases'=j.plan->'purchases'
     FOR SHARE;
   RETURN FOUND AND jobs.campaign_valid(c) AND jobs.trackable(c.workspace_id,c.plan)
     AND jobs.keyword_selection_valid(j);
 END IF;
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

-- Every execution gets a fresh opaque order ID and a fresh immutable quote.
-- Keep the originally approved selection and price, read current row versions.
CREATE FUNCTION jobs.queue_campaign(c jobs.rank_campaign,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 oid uuid:=gen_random_uuid(); terms jsonb; q jsonb; items jsonb; j jobs.keyword_order; decision text;
BEGIN
 SELECT jsonb_agg(jsonb_build_object('id',k.id,'unit',k.id,'version',k.version,'measuredAt',NULL)
   ORDER BY ord) INTO items FROM jsonb_array_elements(c.plan#>'{quote,items}') WITH ORDINALITY t(i,ord)
   JOIN data.keyword k ON k.workspace_id=c.workspace_id AND k.id=(t.i->>'id')::uuid;
 IF jsonb_array_length(items) IS DISTINCT FROM jsonb_array_length(c.plan#>'{quote,items}') THEN
   RETURN to_jsonb('selection'::text); END IF;
 q:=(c.plan->'quote')||jsonb_build_object('id',oid,'createdAt',at_ms,'items',items,
     'expiresAt',least((c.plan#>>'{rates,validUntil}')::bigint,at_ms+300000));
 terms:=jsonb_set(c.plan-'market','{quote}',q);
 INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,
   access_stamp,modules_stamp,scope_key,plan,state,price,price_version,exposure,created_at,expires_at,
   campaign_id,campaign_consent,scheduled_at)
 VALUES(oid,c.workspace_id,c.organization_id,c.customer_id,c.epoch,c.actor,
   c.access_stamp,c.modules_stamp,terms->>'scope',terms,'quoted',(q->>'maximumCents')::int,
   (q->>'priceVersion')::int,(terms->>'exposureCents')::int,at_ms,(q->>'expiresAt')::bigint,
   c.id,c.consent,c.next_at) RETURNING * INTO j;
 INSERT INTO jobs.request(organization_id,actor,command,key,hash)
 VALUES(c.organization_id,'user:'||c.actor,'keyword.order',oid,
   encode(sha256(convert_to(jsonb_build_array(c.approval_hash,c.next_at,oid)::text,'UTF8')),'hex'));
 decision:=jobs.reserve_keywords(j,oid,jobs.campaign_budget(j,at_ms),at_ms);
 IF decision<>'queued' THEN
   DELETE FROM jobs.request WHERE organization_id=c.organization_id AND actor='user:'||c.actor
     AND command='keyword.order' AND key=oid AND operation_id IS NULL;
   DELETE FROM jobs.keyword_order WHERE id=oid AND state='quoted';
   RETURN to_jsonb(CASE WHEN decision='denied' THEN 'budget' ELSE 'overlap' END);
 END IF;
 RETURN jsonb_build_object('v',1,'id',oid,'organizationId',c.organization_id,'workspaceId',c.workspace_id);
END $$;

-- The server owns this entry point. Admission, hold, queue row and advancement
-- of the campaign commit together. Never catch up a backlog after downtime.
CREATE FUNCTION jobs.next_campaign(card jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c jobs.rank_campaign; at_ms bigint; result jsonb; failure text;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR app.ready() IS NOT TRUE
   OR card->'simulated' IS DISTINCT FROM 'true'::jsonb THEN RAISE insufficient_privilege; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtext('cf.rank.timer')) THEN RETURN NULL; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 -- A status poll can still complete after a restart. Never revoke an
 -- accepted order to make room for a later slot of the same campaign.
 SELECT * INTO c FROM jobs.rank_campaign r WHERE r.next_at<=at_ms AND r.epoch=app.config('epoch')::uuid
   AND NOT EXISTS(SELECT FROM jobs.keyword_order j WHERE j.campaign_id=r.id AND j.settled_at IS NULL)
   ORDER BY r.next_at,r.id LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(c.organization_id::text));
 PERFORM pg_advisory_xact_lock(hashtext('cf.keyword.purchase'),hashtext(c.plan->>'scope'));
 PERFORM billing.lock_parents(c.workspace_id,c.organization_id,c.customer_id,c.actor);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT r.* INTO c FROM jobs.rank_campaign r WHERE r.id=c.id AND r.state='active' AND r.next_at<=at_ms
   AND r.epoch=app.config('epoch')::uuid FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF jobs.campaign_valid(c) IS NOT TRUE THEN failure:='permission';
 ELSIF c.plan->'rates' IS DISTINCT FROM card OR at_ms>=(card->>'validUntil')::bigint THEN failure:='rates';
 ELSIF NOT jobs.trackable(c.workspace_id,c.plan) THEN failure:='selection';
 ELSE
   -- Five minutes of scheduling tolerance. Skip expired slots outright.
   -- If the current slot is still open, record that date, not the oldest
   -- overdue timestamp. A restart cannot create two adjacent purchases.
   c.next_at:=greatest(c.next_at,jobs.campaign_after(c.first_at,c.cadence,at_ms-300001));
   IF c.next_at>at_ms THEN
     UPDATE jobs.rank_campaign SET next_at=c.next_at,version=version+1 WHERE id=c.id;
     UPDATE app.workspace SET revision=revision+1 WHERE id=c.workspace_id;
     PERFORM pg_notify('cf_changes','');
     RETURN 'false'::jsonb;
   END IF;
   result:=jobs.queue_campaign(c,at_ms);
   IF jsonb_typeof(result)='string' THEN failure:=result#>>'{}'; END IF;
 END IF;
 IF failure IS NOT NULL THEN
   UPDATE jobs.rank_campaign SET state='blocked',reason=failure,next_at=NULL,
     consent=gen_random_uuid(),version=version+1 WHERE id=c.id;
   result:='false'::jsonb;
 ELSE
   UPDATE jobs.rank_campaign SET admitted=admitted+1,version=version+1,
     state=CASE WHEN admitted+1=maximum_runs THEN 'complete' ELSE 'active' END,
     next_at=CASE WHEN admitted+1<maximum_runs THEN jobs.campaign_after(first_at,cadence,at_ms) END
     WHERE id=c.id;
 END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=c.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN result;
END $$;
GRANT EXECUTE ON FUNCTION jobs.next_campaign(jsonb) TO cf_app;
