ALTER TABLE "jobs"."operation" ADD COLUMN "compute_lab_urls" integer;--> statement-breakpoint
CREATE INDEX "lab_charge_open" ON "billing"."lab_charge" USING btree ("created_at") WHERE "billing"."lab_charge"."settled_at" is null;--> statement-breakpoint
ALTER TABLE "jobs"."operation" ADD CONSTRAINT "op_compute_urls" CHECK ("jobs"."operation"."compute_lab_urls" is null or ("jobs"."operation"."compute_lab" is not null
          and "jobs"."operation"."compute_lab_urls" between 1 and least(100,("jobs"."operation"."input"->>'pageLimit')::integer)));
--> statement-breakpoint
-- One order, one reservation and one rounding. Existing operations keep their
-- separate maximum and settlement. Their compute_lab_urls stays NULL.
CREATE FUNCTION billing.audit_total(v integer,pages integer,rendered integer,urls integer,cap integer)
RETURNS integer LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT least(coalesce(cap,2147483647),ceil((
   greatest(pages,0)::numeric*p.pages_per_1000
   +least(greatest(rendered,0),greatest(pages,0))::numeric*(p.rendered_per_1000-p.pages_per_1000)
   +greatest(urls,0)::numeric*10*p.lighthouse_per_100)/1000))::integer
 FROM billing.compute_price p WHERE p.version=v
$$;
REVOKE ALL ON FUNCTION billing.audit_total(integer,integer,integer,integer,integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION billing.compute_cents(v integer,pages integer,rendered integer,cap integer)
RETURNS integer LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.audit_total(v,pages,rendered,0,cap)
$$;

-- Validate the exact sample and both possible renderer configurations. The
-- server knows if its renderer is enabled in auto mode. Explicit all/off binds it.
CREATE OR REPLACE FUNCTION billing.reserve(op uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; bound integer;
BEGIN
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 IF app.permits(j.workspace_id,true) IS NOT TRUE OR j.actor IS DISTINCT FROM app.config('actor') OR j.status<>'queued'
   OR j.organization_id::text IS DISTINCT FROM app.config('org')
   THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM billing.wallet WHERE organization_id=j.organization_id
   AND price=j.price AND price_version=j.price_version FOR UPDATE) THEN RAISE serialization_failure; END IF;
 IF j.price>0 THEN
   IF NOT billing.wallet_reserve(j.organization_id,'audit',j.id,j.actor,j.price,j.price,j.price_version,j.created_at)
     THEN RAISE serialization_failure; END IF;
 ELSIF j.compute_version IS NOT NULL THEN
   bound:=(j.input->>'pageLimit')::integer;
   IF NOT EXISTS(SELECT FROM billing.compute_price WHERE version=j.compute_version AND active)
     THEN RAISE serialization_failure; END IF;
   IF j.compute_lab_urls IS DISTINCT FROM least(bound,app.lab_pages(j.workspace_id))
     THEN RAISE serialization_failure; END IF;
   IF j.compute_lab IS DISTINCT FROM billing.lab_cents(j.compute_version,j.compute_lab_urls,NULL)
     OR j.compute_charged IS NOT NULL OR j.compute_maximum NOT IN (
       billing.audit_total(j.compute_version,bound,
         CASE WHEN j.input ? 'render' OR j.input->>'rendering'='all' THEN bound ELSE 0 END,j.compute_lab_urls,NULL),
       billing.audit_total(j.compute_version,bound,
         CASE WHEN j.input->>'rendering'='off' THEN 0 ELSE bound END,j.compute_lab_urls,NULL))
     THEN RAISE insufficient_privilege; END IF;
   IF NOT billing.wallet_reserve(j.organization_id,'audit',j.id,j.actor,j.compute_maximum,j.compute_maximum,
       j.compute_version,j.created_at)
     THEN RAISE serialization_failure; END IF;
 ELSIF j.input->>'mode'='http' AND EXISTS(SELECT FROM billing.compute_price WHERE active) THEN
   RAISE serialization_failure;
 END IF;
 PERFORM billing.reserve_audit_units(j);
END $$;

-- Never hold a parallel slot for a follow-up measurement. Only the monetary
-- holds wait for a possible extra charge. Period changes carry the open hold
-- and account for the capture in the month in which it actually settles.
CREATE FUNCTION billing.close_audit(j jobs.operation,capture integer,pages integer,at_ms bigint,waiting boolean)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record; sent boolean:=j.input->>'mode'='http' AND EXISTS(SELECT FROM jobs.intent i WHERE i.operation_id=j.id);
 total integer:=j.price+coalesce(j.compute_maximum,0);
BEGIN
 IF capture IS NULL OR capture NOT BETWEEN 0 AND total THEN RAISE check_violation; END IF;
 FOR h IN SELECT l.*,b.period,b.unit FROM billing.hold l JOIN billing.budget b ON b.id=l.budget
    WHERE l.operation_id=j.id AND NOT l.settled AND (NOT waiting OR b.unit<>'cents')
    ORDER BY b.id FOR UPDATE OF l,b LOOP
   IF h.period='monthly' THEN PERFORM billing.roll_period(h.budget,at_ms); END IF;
   UPDATE billing.counter SET reserved=reserved-h.amount,
    consumed=consumed+CASE WHEN h.period='parallel' THEN 0
      WHEN h.unit='jobs' AND sent THEN 1 WHEN h.unit='cents' AND j.compute_version IS NOT NULL THEN capture
      WHEN pages IS NULL THEN 0
      WHEN h.unit='cents' THEN capture WHEN h.unit='pages' THEN pages ELSE 1 END
    WHERE budget=h.budget AND "window"=h."window";
   UPDATE billing.hold SET settled=true WHERE operation_id=j.id AND budget=h.budget;
 END LOOP;
 IF waiting THEN RETURN; END IF;
 IF total>0 THEN PERFORM billing.wallet_settle(j.organization_id,'audit',j.id,capture,at_ms); END IF;
 IF pages IS NOT NULL OR (j.compute_version IS NOT NULL AND capture>0) THEN
   INSERT INTO billing.journal VALUES (j.workspace_id,j.id,'capture',capture,at_ms);
 END IF;
 IF capture<total OR (pages IS NULL AND (j.compute_version IS NULL OR capture=0)) THEN
   INSERT INTO billing.journal VALUES (j.workspace_id,j.id,'release',total-capture,at_ms);
 END IF;
END $$;
REVOKE ALL ON FUNCTION billing.close_audit(jobs.operation,integer,integer,bigint,boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION billing.settle(j jobs.operation,capture integer,pages integer,at_ms bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE used record; waiting boolean:=false;
BEGIN
 IF capture<0 OR capture>j.price THEN RAISE EXCEPTION 'Invalid settlement'; END IF;
 IF j.compute_version IS NOT NULL THEN
   SELECT * INTO STRICT used FROM billing.compute_usage(j,pages);
   capture:=billing.compute_cents(j.compute_version,used.checked,used.rendered,j.compute_maximum);
   UPDATE jobs.operation SET compute_charged=capture,compute_pages=used.checked,compute_rendered=used.rendered
     WHERE id=j.id AND compute_charged IS NULL;
   IF NOT FOUND THEN RAISE EXCEPTION 'Invalid settlement'; END IF;
   -- Only a published report can open a lab. Persist the handoff here so a
   -- worker lost before storing the static counts cannot strand the hold.
   IF pages IS NOT NULL AND j.compute_lab_urls IS NOT NULL AND j.compute_lab>0 THEN
     INSERT INTO billing.lab_charge(workspace_id,audit_id,operation_id,organization_id,actor,price_version,
       maximum_cents,created_at)
     VALUES(j.workspace_id,j.result_id,j.id,j.organization_id,j.actor,j.compute_version,j.compute_lab,at_ms);
     waiting:=billing.audit_total(j.compute_version,used.checked,used.rendered,
       least(used.checked,j.compute_lab_urls),j.compute_maximum)>capture;
   END IF;
 END IF;
 PERFORM billing.close_audit(j,capture,pages,at_ms,waiting);
END $$;

-- The order total is unknown while the monetary hold is open. A failed
-- order with a full release is a confirmed zero, not an unknown amount.
CREATE FUNCTION billing.audit_capture(op uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN b.entry='capture' THEN b.amount ELSE 0 END
 FROM billing.journal b WHERE b.operation_id=op AND b.entry IN ('capture','release')
   AND app.permits(b.workspace_id,false)
 ORDER BY (b.entry='capture') DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION billing.audit_capture(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.audit_capture(uuid) TO cf_app;

CREATE OR REPLACE FUNCTION billing.settle_lab(w uuid,audit uuid,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE c billing.lab_charge; urls integer:=0; charge integer; j jobs.operation; total integer;
BEGIN
 SELECT * INTO c FROM billing.lab_charge WHERE workspace_id=w AND audit_id=audit FOR UPDATE;
 IF NOT FOUND OR c.settled_at IS NOT NULL THEN RETURN; END IF;
 IF c.started_at IS NOT NULL THEN
   SELECT greatest(count(*)::integer-c.reused,0) INTO urls FROM data.audit_page_performance f
   WHERE f.workspace_id=w AND f.audit_id=audit AND f.lab->>'state'='measured';
 END IF;
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=c.operation_id AND workspace_id=w
   AND result_id=audit AND organization_id=c.organization_id AND compute_version=c.price_version;
 IF j.compute_lab_urls IS NULL THEN
   -- Keep already agreed contracts on their original reservation and price.
   charge:=billing.lab_cents(c.price_version,urls,c.maximum_cents);
   PERFORM billing.wallet_settle(c.organization_id,'audit',audit,charge,greatest(at_ms,c.created_at));
 ELSE
   urls:=least(urls,greatest(least(j.compute_lab_urls,j.compute_pages)-coalesce(c.reused,0),0));
   total:=billing.audit_total(c.price_version,j.compute_pages,j.compute_rendered,urls,j.compute_maximum);
   charge:=total-j.compute_charged;
   IF EXISTS(SELECT FROM billing.journal WHERE operation_id=j.id AND entry='capture') THEN
     -- The crawl already closed only if even the largest sample fit in its rounding.
     IF charge IS DISTINCT FROM 0 THEN RAISE check_violation; END IF;
   ELSE
     PERFORM billing.lock_parents(j.workspace_id,j.organization_id,j.customer_id,j.actor);
     PERFORM billing.close_audit(j,total,j.compute_pages,greatest(at_ms,c.created_at),false);
   END IF;
 END IF;
 UPDATE billing.lab_charge SET charged_cents=charge,measured=urls,settled_at=greatest(at_ms,c.created_at)
 WHERE workspace_id=w AND audit_id=audit;
END $$;

-- Keep the existing worker identity and static payload checks. Serialize the
-- first store with duplicate deliveries and the lost-handoff cleanup.
DO $change$
DECLARE fn regprocedure; source text; marker text; replacement text;
 store_fn regprocedure:='data.store_audit_performance(uuid,uuid,jsonb)'::regprocedure;
BEGIN
 FOR fn,marker,replacement IN VALUES
 (store_fn,'SELECT * INTO j FROM jobs.operation WHERE id=op;',
   'SELECT * INTO j FROM jobs.operation WHERE id=op FOR UPDATE;'),
 (store_fn,$old$lab:=(doc->'lab')::boolean;$old$,$new$lab:=(doc->'lab')::boolean;
 IF j.compute_lab_urls IS NOT NULL THEN
   n:=j.compute_lab_urls;
   IF j.compute_lab>0 THEN
     PERFORM FROM billing.lab_charge c WHERE c.operation_id=j.id AND c.workspace_id=a.workspace_id
       AND c.audit_id=a.id AND c.organization_id=j.organization_id AND c.actor=j.actor
       AND c.price_version=j.compute_version AND c.maximum_cents=j.compute_lab
       AND c.settled_at IS NULL AND c.created_at>=now_ms-21600000 FOR UPDATE;
     lab:=lab AND FOUND;
     IF NOT lab THEN PERFORM billing.settle_lab(a.workspace_id,a.id,now_ms); END IF;
   END IF;
 END IF;$new$),
 (store_fn,$old$IF coalesce(j.compute_lab,0)>0 THEN$old$,
   $new$IF j.compute_lab_urls IS NULL AND coalesce(j.compute_lab,0)>0 THEN$new$),
 ('data.expire_audit_lab()'::regprocedure,'RETURN n;',$new$FOR old IN
   SELECT c.workspace_id,c.audit_id FROM billing.lab_charge c JOIN jobs.operation j ON j.id=c.operation_id
   WHERE j.compute_lab_urls IS NOT NULL AND c.settled_at IS NULL AND c.created_at<now_ms-21600000
     AND NOT EXISTS(SELECT FROM data.audit_performance p WHERE p.workspace_id=c.workspace_id AND p.audit_id=c.audit_id)
   ORDER BY c.created_at LIMIT 1000 FOR UPDATE OF c SKIP LOCKED LOOP
   -- The worker may have committed between the initial scan and the lock.
   IF NOT EXISTS(SELECT FROM data.audit_performance p WHERE p.workspace_id=old.workspace_id AND p.audit_id=old.audit_id) THEN
     PERFORM billing.settle_lab(old.workspace_id,old.audit_id,now_ms);
     n:=n+1;
   END IF;
 END LOOP;
 RETURN n;$new$)
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected audit step in %',fn; END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
END $change$;
