-- Historical runs have no reliable customer. Never attribute them to today's customer.
ALTER TABLE jobs.visibility_batch ADD COLUMN customer_id uuid;
ALTER TABLE billing.visibility_hold ADD COLUMN captured integer, ADD COLUMN settled_at bigint,
 ADD CONSTRAINT visibility_hold_captured_check CHECK (captured BETWEEN 0 AND amount) NOT VALID;
-- @online
ALTER TABLE billing.visibility_hold VALIDATE CONSTRAINT visibility_hold_captured_check;
ALTER TABLE billing.visibility_exploration_hold ADD COLUMN captured integer, ADD COLUMN settled_at bigint,
 ADD CONSTRAINT visibility_exploration_hold_captured_check CHECK (captured BETWEEN 0 AND amount) NOT VALID;
-- @online
ALTER TABLE billing.visibility_exploration_hold VALIDATE CONSTRAINT visibility_exploration_hold_captured_check;

CREATE FUNCTION billing.answer_customer() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 SELECT customer_id INTO STRICT NEW.customer_id FROM app.workspace WHERE id=NEW.workspace_id;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION billing.answer_customer() FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER answer_customer BEFORE INSERT ON data.visibility_run
 FOR EACH ROW EXECUTE FUNCTION billing.answer_customer();
CREATE TRIGGER answer_customer BEFORE INSERT ON jobs.visibility_batch
 FOR EACH ROW EXECUTE FUNCTION billing.answer_customer();

-- An operator pays the supplier. Its price version is independent of the wallet.
CREATE OR REPLACE FUNCTION billing.visibility_reserve_budget(
 w uuid,team uuid,customer uuid,actor_id text,ref_id uuid,is_exploration boolean,max_cents integer,ver integer,at_ms bigint
) RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b billing.budget; bucket text; amount integer; exposure integer:=max_cents;
BEGIN
 IF max_cents IS NULL OR max_cents<0 THEN RETURN 'conflict'; END IF;
 IF is_exploration THEN
   SELECT max_cents+coalesce(sum((line->>'externalMaximumCents')::integer),0) INTO exposure
   FROM data.visibility_exploration e CROSS JOIN LATERAL jsonb_array_elements(e.providers) line
   WHERE e.id=ref_id AND e.workspace_id=w AND e.organization_id=team AND e.customer_id=customer
   GROUP BY e.id
   HAVING sum((line->>'maximumCents')::integer)=max_cents AND bool_and(
     (line->>'provider'='local' OR (line->>'maximumCents')::integer>0 OR
       ((line->>'externalMaximumCents')::integer>0 AND (line->>'eurPerUsd')::numeric>0)) IS TRUE);
 ELSIF max_cents=0 THEN
   -- Match usdToMaximumCents, including its 18 decimal places and minimum cent.
   SELECT CASE WHEN r.provider='local' THEN 0
     WHEN r.external_usd::numeric>=0 AND r.eur_per_usd::numeric>0
     THEN greatest(1,ceil(trunc(r.external_usd::numeric*r.eur_per_usd::numeric,18)*100)) END
   INTO exposure FROM data.visibility_run r WHERE r.id=ref_id AND r.workspace_id=w AND r.customer_id=customer;
 END IF;
 IF exposure=0 THEN RETURN 'ok'; END IF;
 IF exposure IS NULL OR exposure<0 OR ver IS NULL OR ver<=0 THEN RETURN 'conflict'; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=team AND (max_cents=0 OR price_version=ver) FOR UPDATE;
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 BEGIN
   IF max_cents>0 THEN
     IF NOT billing.wallet_reserve(team,'visibility',ref_id,actor_id,max_cents,max_cents,ver,at_ms)
       THEN RAISE SQLSTATE 'CF002'; END IF;
   END IF;
   FOR b IN SELECT x.* FROM billing.budget x JOIN billing.applies(w,team,customer,actor_id) k ON k.id=x.id
     WHERE x.unit='cents' OR (max_cents>0 AND x.unit='jobs') ORDER BY x.id FOR UPDATE OF x LOOP
     IF b.period='monthly' THEN PERFORM billing.roll_period(b.id,at_ms); END IF;
     bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
     amount:=CASE b.unit WHEN 'cents' THEN exposure ELSE 1 END;
     IF NOT billing.hold_counter(b,bucket,amount) THEN RAISE SQLSTATE 'CF001'; END IF;
     IF is_exploration THEN
       INSERT INTO billing.visibility_exploration_hold(exploration_id,budget,"window",amount) VALUES(ref_id,b.id,bucket,amount);
     ELSE
       INSERT INTO billing.visibility_hold(run_id,budget,"window",amount) VALUES(ref_id,b.id,bucket,amount);
     END IF;
   END LOOP;
   RETURN 'ok';
 EXCEPTION
   WHEN SQLSTATE 'CF001' THEN RETURN 'limit';
   WHEN SQLSTATE 'CF002' THEN RETURN 'balance';
 END;
END $$;

-- The caller holds the order. Lock counters in the admission order, including on late receipts.
CREATE FUNCTION billing.close_answer(ref_id uuid,explorer boolean,cost integer,sent boolean,at_ms bigint)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record; charge integer;
BEGIN
 FOR h IN SELECT l.*,b.period,b.unit FROM (
   SELECT budget,"window",amount FROM billing.visibility_hold WHERE NOT explorer AND run_id=ref_id AND NOT settled
   UNION ALL
   SELECT budget,"window",amount FROM billing.visibility_exploration_hold WHERE explorer AND exploration_id=ref_id AND NOT settled
 ) l JOIN billing.budget b ON b.id=l.budget ORDER BY b.id FOR UPDATE OF b LOOP
   IF h.period='monthly' THEN PERFORM billing.roll_period(h.budget,at_ms); END IF;
   charge:=CASE WHEN h.period='parallel' THEN 0 WHEN h.unit='jobs' THEN sent::integer
     ELSE least(h.amount,cost) END;
   UPDATE billing.counter SET reserved=reserved-h.amount,consumed=consumed+charge
     WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
   IF NOT FOUND THEN RAISE check_violation; END IF;
   IF explorer THEN
     UPDATE billing.visibility_exploration_hold SET settled=true,captured=charge,settled_at=at_ms
       WHERE exploration_id=ref_id AND budget=h.budget AND NOT settled;
   ELSE
     UPDATE billing.visibility_hold SET settled=true,captured=charge,settled_at=at_ms
       WHERE run_id=ref_id AND budget=h.budget AND NOT settled;
   END IF;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION billing.close_answer(uuid,boolean,integer,boolean,bigint) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION billing.visibility_settle_budget(
 ref_id uuid,is_exploration boolean,team uuid,max_cents integer,capture integer,sent boolean,at_ms bigint
) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF capture IS NULL OR capture<0 OR capture>max_cents THEN RAISE check_violation; END IF;
 IF max_cents=0 THEN RETURN; END IF;
 IF NOT billing.wallet_settle(team,'visibility',ref_id,capture,at_ms) THEN RAISE check_violation; END IF;
 -- An exploration can include both payers. Close its combined hold with the final lines.
 IF NOT is_exploration THEN PERFORM billing.close_answer(ref_id,false,capture,sent,at_ms); END IF;
END $$;

-- Only terminal updates carry charged_cents. Unknown receipts keep the original reservation.
CREATE FUNCTION billing.external_answer() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE cost integer:=0; explorer boolean:=TG_TABLE_NAME='visibility_exploration';
BEGIN
 IF NEW.sent_at IS NOT NULL THEN
   IF explorer THEN
     SELECT coalesce(sum(least((p.line->>'externalMaximumCents')::integer,
       coalesce((SELECT (proof->>'costCents')::integer FROM jsonb_array_elements(NEW.receipt->'items') proof
         WHERE proof->>'provider'=p.line->>'provider' AND proof->'settlesWithResult'='true'::jsonb),
         ceil((r.line->>'actualUsd')::numeric*(p.line->>'eurPerUsd')::numeric*100)))),0) INTO cost
     FROM jsonb_array_elements(NEW.providers) WITH ORDINALITY p(line,pos)
     JOIN jsonb_array_elements(NEW.results) WITH ORDINALITY r(line,pos) USING(pos)
     WHERE (p.line->>'externalMaximumCents')::integer>0;
   ELSE
     cost:=CASE WHEN NEW.receipt->'settlesWithResult'='true'::jsonb
       THEN (NEW.receipt->>'costCents')::integer
       ELSE ceil(NEW.actual_usd::numeric*NEW.eur_per_usd::numeric*100) END;
   END IF;
 END IF;
 PERFORM billing.close_answer(NEW.id,explorer,NEW.charged_cents+cost,NEW.sent_at IS NOT NULL,floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION billing.external_answer() FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER external_answer AFTER UPDATE OF charged_cents ON data.visibility_run
 FOR EACH ROW WHEN (NEW.maximum_cents=0 AND OLD.charged_cents IS NULL AND NEW.charged_cents IS NOT NULL)
 EXECUTE FUNCTION billing.external_answer();
CREATE TRIGGER external_answer AFTER UPDATE OF charged_cents ON data.visibility_exploration
 FOR EACH ROW WHEN (OLD.charged_cents IS NULL AND NEW.charged_cents IS NOT NULL)
 EXECUTE FUNCTION billing.external_answer();

DO $$
DECLARE change record; source text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
   ('billing.hold_visibility_batch(jobs.visibility_batch,uuid,integer,bigint)',
    $a$(SELECT w.customer_id FROM app.workspace w WHERE w.id=b.workspace_id)$a$,
    $a$b.customer_id$a$),
   ('billing.spending_month(uuid,bigint)',
    $a$SELECT r.finished_at,r.charged_cents FROM cap JOIN billing.visibility_hold h ON h.budget=cap.id
     JOIN data.visibility_run r ON r.id=h.run_id AND r.finished_at>=cap.from_ms
   UNION ALL
   SELECT e.finished_at,e.charged_cents FROM cap JOIN billing.visibility_exploration_hold h ON h.budget=cap.id
     JOIN data.visibility_exploration e ON e.id=h.exploration_id AND e.finished_at>=cap.from_ms$a$,
    $a$SELECT coalesce(h.settled_at,r.finished_at),coalesce(h.captured,r.charged_cents)
     FROM cap JOIN billing.visibility_hold h ON h.budget=cap.id AND h.settled
     JOIN data.visibility_run r ON r.id=h.run_id AND coalesce(h.settled_at,r.finished_at)>=cap.from_ms
   UNION ALL
   SELECT coalesce(h.settled_at,e.finished_at),coalesce(h.captured,e.charged_cents)
     FROM cap JOIN billing.visibility_exploration_hold h ON h.budget=cap.id AND h.settled
     JOIN data.visibility_exploration e ON e.id=h.exploration_id AND coalesce(h.settled_at,e.finished_at)>=cap.from_ms$a$),
   ('billing.day_purchases(uuid,bigint)',
    $a$ SELECT 'visibility',r.id,NULL,r.maximum_cents,coalesce(r.charged_cents,r.maximum_cents),
   EXISTS(SELECT FROM billing.visibility_hold h WHERE h.run_id=r.id AND NOT h.settled)
 FROM day JOIN data.visibility_run r ON r.maximum_cents>0 AND r.started_at>=lo AND r.started_at<hi
 WHERE EXISTS(SELECT FROM billing.visibility_hold h JOIN billing.budget b ON b.id=h.budget
   WHERE h.run_id=r.id AND b.kind='organization' AND b.subject=team::text)
 UNION ALL
 SELECT 'exploration',e.id,NULL,e.maximum_cents,coalesce(e.charged_cents,e.maximum_cents),
   EXISTS(SELECT FROM billing.visibility_exploration_hold h WHERE h.exploration_id=e.id AND NOT h.settled)
 FROM day JOIN data.visibility_exploration e ON e.organization_id=team AND e.maximum_cents>0
   AND e.created_at>=lo AND e.created_at<hi$a$,
    $a$ SELECT 'visibility',r.id,NULL,h.amount,coalesce(h.captured,r.charged_cents,h.amount),NOT h.settled
 FROM day JOIN data.visibility_run r ON r.started_at>=lo AND r.started_at<hi
 JOIN billing.visibility_hold h ON h.run_id=r.id JOIN billing.budget b ON b.id=h.budget
 WHERE b.kind='organization' AND b.subject=team::text AND b.unit='cents' AND b.period='monthly'
 UNION ALL
 SELECT 'exploration',e.id,NULL,h.amount,coalesce(h.captured,e.charged_cents,h.amount),NOT h.settled
 FROM day JOIN data.visibility_exploration e ON e.organization_id=team AND e.created_at>=lo AND e.created_at<hi
 JOIN billing.visibility_exploration_hold h ON h.exploration_id=e.id JOIN billing.budget b ON b.id=h.budget
 WHERE b.kind='organization' AND b.subject=team::text AND b.unit='cents' AND b.period='monthly'$a$)
 ) changes(fn,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(change.fn::regprocedure),E'\r\n',E'\n');
   change.marker:=replace(change.marker,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,change.marker)) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected definition of %',change.fn; END IF;
   EXECUTE replace(source,change.marker,change.replacement);
 END LOOP;
END $$;
