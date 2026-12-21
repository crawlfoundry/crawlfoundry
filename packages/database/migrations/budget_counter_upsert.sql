-- A reservation creates its budget counter when the window has none yet.
--
-- The default monthly limit of every organization (spend_limits.sql) has no
-- counter row until something writes one. jobs.reserve_keyword_wallet and
-- billing.reserve_audit_units only updated existing rows, so a scheduled
-- rankings run failed with serialization_failure on the first reservation of
-- an organization's month. billing.hold_counter inserts or adds in one
-- statement: concurrent first reservations meet on the primary key and the
-- second one adds under the row lock and the same limit check. A repeated
-- reservation is guarded by its hold row as before.
--
-- jobs.reserve_keyword_wallet is the purchase_jobs.sql text and
-- billing.reserve_audit_units the compute_price.sql text with the counter
-- step replaced. The keyword reservation also locks its budgets in id order
-- and rolls a finished month first, as data.admit_discovery does.
CREATE FUNCTION billing.hold_counter(b billing.budget,time_key text,amount integer) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF amount IS NULL OR amount<0 OR amount>b.maximum THEN RETURN false; END IF;
 INSERT INTO billing.counter AS c(budget,"window",reserved) VALUES(b.id,time_key,amount)
 ON CONFLICT (budget,"window") DO UPDATE SET reserved=c.reserved+amount
 WHERE b.maximum::bigint-c.consumed-c.reserved>=amount;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION billing.hold_counter(billing.budget,text,integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION jobs.reserve_keyword_wallet(j jobs.keyword_order,idem uuid,admit boolean,at_ms bigint) RETURNS text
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
 IF admit IS TRUE AND risk+j.exposure<=(j.plan#>>'{rates,riskLimitCents}')::integer THEN
   admit:=billing.keyword_reserve(j,at_ms);
 ELSE admit:=false; END IF;
 IF admit IS NOT TRUE THEN
   UPDATE jobs.request SET rejected=true WHERE organization_id=team AND actor='user:'||who AND command='keyword.order' AND key=idem;
   RETURN 'denied';
 END IF;
 FOR b IN SELECT x.* FROM billing.budget x JOIN billing.applies(w,team,j.customer_id,who) y ON y.id=x.id
     WHERE x.unit='cents' ORDER BY x.id FOR UPDATE OF x LOOP
   IF b.period='monthly' THEN PERFORM billing.roll_period(b.id,at_ms); END IF;
   bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
   amount:=CASE b.unit WHEN 'cents' THEN j.price ELSE 1 END;
   IF NOT billing.hold_counter(b,bucket,amount) THEN RAISE serialization_failure; END IF;
   INSERT INTO billing.keyword_hold(order_id,budget,"window",amount) VALUES(oid,b.id,bucket,amount);
 END LOOP;
 INSERT INTO billing.keyword_journal(order_id,entry,amount,created_at) VALUES (oid,'reserve',j.price,at_ms);
 UPDATE jobs.keyword_order SET accepted_at=at_ms,state='queued',next_check_at=at_ms+30000 WHERE id=oid;
 UPDATE jobs.request SET operation_id=oid WHERE organization_id=team AND actor='user:'||who AND command='keyword.order' AND key=idem;
 RETURN 'queued';
END $$;

CREATE OR REPLACE FUNCTION billing.reserve_audit_units(j jobs.operation) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b billing.budget; time_key text; amount integer; total integer:=j.price+coalesce(j.compute_maximum,0);
BEGIN
 FOR b IN SELECT * FROM billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) ORDER BY id LOOP
   time_key:=CASE b.period WHEN 'daily' THEN (j.created_at/86400000)::text ELSE b.period END;
   amount:=CASE b.unit WHEN 'cents' THEN total WHEN 'pages' THEN (j.input->>'pageLimit')::integer ELSE 1 END;
   IF NOT billing.hold_counter(b,time_key,amount) THEN RAISE serialization_failure; END IF;
   INSERT INTO billing.hold(workspace_id,operation_id,budget,"window",amount)
     VALUES(j.workspace_id,j.id,b.id,time_key,amount);
 END LOOP;
 INSERT INTO billing.journal(workspace_id,operation_id,entry,amount,created_at)
   VALUES(j.workspace_id,j.id,'reserve',total,j.created_at);
END $$;
