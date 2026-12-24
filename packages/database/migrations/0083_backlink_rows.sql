ALTER TABLE "jobs"."market_order" ADD CONSTRAINT "market_backlink_rows" CHECK (not ("jobs"."market_order"."receipt" ? 'backlinkRows') or (
          "jobs"."market_order"."kind"='marketLinks' and "jobs"."market_order"."state" in ('complete','failed') and "jobs"."market_order"."sent_at" is not null
          and "jobs"."market_order"."plan" ? 'pricing' and not ("jobs"."market_order"."plan" ? 'report') and "jobs"."market_order"."plan"->'simulated'='false'::jsonb
          and jsonb_typeof("jobs"."market_order"."receipt"->'backlinkRows')='object') is true);
--> statement-breakpoint
-- The counts are part of the original receipt, not the public document.
-- Reuse the locked order, supplier task, price and duplicate checks of the
-- previous overload. Missing counts remain unknown on old or lost responses.
CREATE FUNCTION jobs.market_evidence(j jobs.market_order,evidence jsonb,payload jsonb) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jsonb:=evidence->'backlinkRows'; received integer; valid integer; indexed bigint;
 direct_links boolean:=j.kind='marketLinks' AND j.plan ? 'pricing' AND NOT (j.plan ? 'report');
BEGIN
 IF r IS NULL THEN
   RETURN (NOT direct_links OR payload IS NULL) AND jobs.market_evidence(j,evidence);
 END IF;
 IF NOT direct_links OR j.sent_at IS NULL OR (r->>'index' ~ '^[0-9]{1,16}$'
   AND r->>'received' ~ '^[0-9]{1,4}$' AND r->>'valid' ~ '^[0-9]{1,4}$') IS NOT TRUE
 THEN RETURN false; END IF;
 indexed:=(r->>'index')::bigint;
 received:=(r->>'received')::int;
 valid:=(r->>'valid')::int;
 IF r<>jsonb_build_object('index',indexed,'received',received,'valid',valid)
   OR indexed>9007199254740991 OR received>indexed OR valid>received OR (received=0 AND indexed<>0)
   OR (received<=(j.plan->>'rows')::int AND received<=1000) IS NOT TRUE
 THEN RETURN false; END IF;
 IF payload IS NULL THEN
   -- Cost-only recovery after a lost response cannot supply any counts.
   -- A failed Live result (e.g. oversized) can still have valid rows.
   IF j.state='unresolved' THEN RETURN false; END IF;
 ELSIF payload->>'kind' IS DISTINCT FROM 'marketLinks' OR payload->'total' IS DISTINCT FROM r->'index'
   OR jsonb_typeof(payload->'links') IS DISTINCT FROM 'array'
 THEN RETURN false;
 ELSIF jsonb_array_length(payload->'links')<>valid
 THEN RETURN false; END IF;
 RETURN jobs.market_evidence(j,evidence-'backlinkRows');
END $$;
REVOKE ALL ON FUNCTION jobs.market_evidence(jobs.market_order,jsonb,jsonb) FROM PUBLIC,cf_app,cf_worker;

-- Keep the existing generation, post-restore and monthly settlement guards.
DO $change$
DECLARE fn regprocedure; copies integer; source text; old_call text:='jobs.market_evidence(j,evidence)';
BEGIN
 FOR fn,copies IN VALUES
 ('jobs.market_finish(uuid,integer,text,jsonb,uuid,text,jsonb)'::regprocedure,2),
 ('jobs.market_reconcile(uuid,text,jsonb,uuid,text,jsonb)'::regprocedure,1)
 LOOP
   source:=pg_get_functiondef(fn);
   IF cardinality(string_to_array(source,old_call))<>copies+1 THEN
     RAISE EXCEPTION 'Unexpected market receipt step in %',fn;
   END IF;
   EXECUTE replace(source,old_call,'jobs.market_evidence(j,evidence,payload)');
 END LOOP;
END $change$;
