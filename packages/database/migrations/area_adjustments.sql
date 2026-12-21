-- A submitted price bounds the risk. Confirmations are individual GET
-- amounts, including explicit nulls for missing final evidence. Existing
-- batches have no such list. Never reconstruct one from an aggregate.
ALTER TABLE jobs.area_batch ADD COLUMN confirmed_usd jsonb;
CREATE TABLE jobs.area_adjustment (
 run_id uuid NOT NULL, first_unit int NOT NULL, task_id uuid NOT NULL,
 cost_usd numeric NOT NULL CHECK(cost_usd>0), checked_at bigint NOT NULL,
 PRIMARY KEY(run_id,task_id),
 FOREIGN KEY(run_id,first_unit) REFERENCES jobs.area_batch(run_id,first_unit) ON DELETE CASCADE
);
ALTER TABLE jobs.area_adjustment ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.area_adjustment FORCE ROW LEVEL SECURITY;
CREATE POLICY inspect ON jobs.area_adjustment FOR SELECT TO cf_migrate USING (true);
CREATE POLICY append ON jobs.area_adjustment FOR INSERT TO cf_migrate WITH CHECK (true);
REVOKE ALL ON jobs.area_adjustment FROM PUBLIC,cf_app,cf_worker;

-- Keep the existing purchase, lease, document and risk budget checks. The
-- originally accepted cost remains the conservative bound on a timeout.
DO $$
DECLARE fn regprocedure; marker text; replacement text; source text;
 step regprocedure:='jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)';
 access_fn regprocedure:='jobs.lock_area_redelivery(uuid,uuid,uuid,jsonb,uuid)';
BEGIN
 FOR fn,marker,replacement IN VALUES
  (step,$a$-- GET can repeat or correct a POST price. Count each task once.$a$,
   $b$IF b.confirmed_usd IS NOT NULL OR jsonb_array_length(payload->'confirmed') IS DISTINCT FROM n
    OR EXISTS(SELECT FROM jsonb_array_elements(b.tickets) WITH ORDINALITY t(item,i)
     CROSS JOIN LATERAL (SELECT payload->'confirmed'->(t.i::int-1) proof,
       payload->'costs'->>(t.i::int-1) projected) p
     WHERE (CASE WHEN proof='null'::jsonb THEN projected=t.item->>'costUsd'
       ELSE jsonb_typeof(proof)='string' AND projected=proof#>>'{}'
         AND projected~'^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$'
         AND projected::numeric>0 AND projected::numeric<=(t.item->>'costUsd')::numeric END) IS NOT TRUE)
   THEN RETURN false; END IF;$b$),
  (step,'UPDATE jobs.area_batch SET cost_usd=invoice WHERE',
   $b$UPDATE jobs.area_batch SET cost_usd=invoice,confirmed_usd=payload->'confirmed' WHERE$b$),
  (access_fn,$a$state IN ('partial','failed') AND missing>0$a$,$b$state IN ('partial','failed','ready')$b$),
  (access_fn,$a$r.state IN ('partial','failed') AND r.missing>0$a$,$b$r.state IN ('partial','failed','ready')$b$)
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected area guard in %',fn; END IF;
   EXECUTE replace(source,marker,replacement);
 END LOOP;
END $$;

-- The original index, unique provider task and position-specific tag must
-- still agree. A price-only check never authorizes replacing a measurement.
CREATE OR REPLACE FUNCTION jobs.missing_area_points(r jobs.area_run) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH slots AS MATERIALIZED (
   SELECT d.id,(g.n::int-1)*c.points_count+p.n::int-1 AS idx,p.value->'urls'<>'null'::jsonb AS price_only
   FROM jobs.area_schedule c CROSS JOIN LATERAL unnest(r.documents) WITH ORDINALITY g(id,n)
   JOIN data.document d ON d.workspace_id=r.workspace_id AND d.id=g.id
   CROSS JOIN LATERAL jsonb_array_elements(d.body->'points') WITH ORDINALITY p(value,n)
   WHERE c.id=r.schedule_id AND d.kind='areaMeasurement' AND d.body->>'source'='Local Tracking'
     AND d.fingerprint=encode(sha256(convert_to(d.body::text,'UTF8')),'hex')
     AND d.body->>'domain'=(SELECT domain FROM app.workspace WHERE id=r.workspace_id)
     AND (d.body->>'observedAt')::bigint=r.accepted_at AND d.body->'depth'=c.config->'depth'
     AND d.body->'phrase'=c.config->'keywords'->((g.n::int-1)/jsonb_array_length(c.config->'devices'))
     AND d.body#>'{market,device}'=c.config->'devices'->((g.n::int-1)%jsonb_array_length(c.config->'devices'))
     AND p.value-'urls'=c.approved_points->(p.n::int-1)
 ), tickets AS (
   SELECT b.first_unit+t.n::int-1 AS idx,b.sent_at,t.item,b.tags->>(t.n::int-1) AS tag,
     coalesce(b.confirmed_usd->>(t.n::int-1),a.cost_usd::text) confirmed,
     b.cost_usd=sum(coalesce(b.confirmed_usd->>(t.n::int-1),t.item->>'costUsd')::numeric)
        OVER (PARTITION BY b.first_unit) AS priced,
     count(*) OVER (PARTITION BY (t.item->>'taskId')::uuid) AS copies,
     count(*) OVER (PARTITION BY t.item->>'tag') AS uses
   FROM jobs.area_batch b CROSS JOIN LATERAL jsonb_array_elements(b.tickets) WITH ORDINALITY t(item,n)
   LEFT JOIN jobs.area_adjustment a ON a.run_id=b.run_id AND a.first_unit=b.first_unit AND a.task_id=(t.item->>'taskId')::uuid
   WHERE b.run_id=r.id
 ), eligible AS (
   SELECT t.idx,s.id,t.sent_at,t.item,s.price_only,t.confirmed FROM tickets t JOIN slots s USING(idx)
   WHERE t.idx BETWEEN 0 AND r.position_index-1 AND t.copies=1 AND t.uses=1 AND t.priced
     AND (NOT s.price_only OR (s.price_only AND t.confirmed IS NULL))
     AND t.tag=t.item->>'tag' AND (t.item->>'costUsd')::numeric>0
     AND t.sent_at BETWEEN r.accepted_at AND floor(extract(epoch FROM statement_timestamp())*1000)
   ORDER BY s.price_only,t.idx LIMIT 100
 )
 SELECT jsonb_agg(jsonb_build_object('index',idx,'document',id,'sentAt',sent_at,'ticket',item,
   'priceOnly',price_only,'confirmedUsd',confirmed) ORDER BY price_only,idx) FROM eligible
$$;

-- Keep the existing, tightly constrained document writer private. Validate
-- both kinds of evidence under one lock before attempting either write.
ALTER FUNCTION jobs.save_area_redelivery(uuid,uuid,uuid,jsonb,uuid,jsonb) RENAME TO save_area_points;
REVOKE ALL ON FUNCTION jobs.save_area_points(uuid,uuid,uuid,jsonb,uuid,jsonb) FROM PUBLIC,cf_worker,cf_app;
CREATE FUNCTION jobs.save_area_redelivery(rid uuid,w uuid,team uuid,card jsonb,token uuid,items jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.area_run; eligible jsonb; results jsonb; at_ms bigint;
BEGIN
 IF token IS NULL OR jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items)>100
 THEN RETURN false; END IF;
 r:=jobs.lock_area_redelivery(rid,w,team,card,token);
 IF r.id IS NULL THEN RETURN false; END IF;
 PERFORM FROM data.document WHERE workspace_id=w AND id=ANY(r.documents) ORDER BY id FOR UPDATE;
 eligible:=jobs.missing_area_points(r);
 IF jsonb_array_length(items)<>(SELECT count(DISTINCT x->>'index') FROM jsonb_array_elements(items) x)
 OR EXISTS(SELECT FROM jsonb_array_elements(items) x WHERE (
   EXISTS(SELECT FROM jsonb_array_elements(eligible) p WHERE p=x-ARRAY['urls','finalUsd'])
   AND (x ? 'urls' OR x ? 'finalUsd') AND (NOT (x ? 'urls') OR x->'priceOnly'='false')
   AND (NOT (x ? 'finalUsd') OR (x->'confirmedUsd'='null' AND jsonb_typeof(x->'finalUsd')='string'
     AND x->>'finalUsd'~'^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$' AND (x->>'finalUsd')::numeric>0
     AND (x->>'finalUsd')::numeric<=(x#>>'{ticket,costUsd}')::numeric))) IS NOT TRUE)
 THEN RETURN false; END IF;
 SELECT coalesce(jsonb_agg(x-'finalUsd'),'[]') INTO results FROM jsonb_array_elements(items) x WHERE x ? 'urls';
 IF NOT jobs.save_area_points(rid,w,team,card,token,results) THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 INSERT INTO jobs.area_adjustment(run_id,first_unit,task_id,cost_usd,checked_at)
 SELECT rid,b.first_unit,(x#>>'{ticket,taskId}')::uuid,(x->>'finalUsd')::numeric,at_ms
 FROM jsonb_array_elements(items) x JOIN jobs.area_batch b ON b.run_id=rid
   AND b.tickets->((x->>'index')::int-b.first_unit)=x->'ticket' AND b.first_unit<=(x->>'index')::int
 WHERE x ? 'finalUsd';
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION jobs.save_area_redelivery(uuid,uuid,uuid,jsonb,uuid,jsonb) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION jobs.save_area_redelivery(uuid,uuid,uuid,jsonb,uuid,jsonb) TO cf_worker;

-- No batch or order total is final while any ticket lacks a positive GET.
-- Rebuild the conversion once for the entire order, never per ticket.
CREATE FUNCTION jobs.area_effective_invoice(r jobs.area_run)
RETURNS TABLE(lines jsonb,total_usd numeric,valid boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH tickets AS (
   SELECT b.first_unit,t.item->>'taskId' AS task_id,
     coalesce(b.confirmed_usd->>(t.n::int-1),a.cost_usd::text) AS usd,
     b.tags->>(t.n::int-1)=t.item->>'tag' AS aligned,(t.item->>'costUsd')::numeric AS submitted,
     b.cost_usd AS original,coalesce(b.confirmed_usd->>(t.n::int-1),t.item->>'costUsd')::numeric AS bound,
     count(*) OVER (PARTITION BY (t.item->>'taskId')::uuid) AS copies
   FROM jobs.area_batch b LEFT JOIN LATERAL jsonb_array_elements(b.tickets) WITH ORDINALITY t(item,n) ON true
   LEFT JOIN jobs.area_adjustment a ON a.run_id=b.run_id AND a.first_unit=b.first_unit AND a.task_id=(t.item->>'taskId')::uuid
   WHERE b.run_id=r.id
 ), amounts AS (
   SELECT *,CASE WHEN bool_and(usd IS NOT NULL) OVER batch THEN sum(usd::numeric) OVER batch END AS total,
     sum(bound) OVER batch AS exposure FROM tickets WINDOW batch AS (PARTITION BY first_unit)
 )
 SELECT jsonb_agg(jsonb_build_object('provider','dataforseo','external',task_id,'usd',usd,
   'batch',first_unit,'batchUsd',total::text,'base','0')),
   CASE WHEN bool_and(usd IS NOT NULL) AND r.state NOT IN ('running','unresolved') THEN sum(usd::numeric) END,
   bool_and(copies=1 AND aligned AND original=exposure AND (usd IS NULL OR (usd::numeric>0 AND usd::numeric<=submitted)))
     AND sum(bound)=r.usd FROM amounts
$$;
REVOKE ALL ON FUNCTION jobs.area_effective_invoice(jobs.area_run) FROM PUBLIC,cf_app,cf_worker;
