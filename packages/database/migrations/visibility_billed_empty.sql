-- Only a validated, synchronous Live reply can establish a billed result
-- without AI text. Never reinterpret legacy receipts or ID-list prices.
CREATE FUNCTION data.check_visibility_empty(ref uuid,source text,proof jsonb,
 maximum_usd text,fx text,actual text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (source IN ('google_ai_overview','google_ai_mode')
   AND proof @> '{"liveNoAnswer":true,"settlesWithResult":true,"payer":"operator","statusCode":20000,
     "missing":"ai_answer","costBasis":"reported","supplier":{"provider":"dataforseo"}}'::jsonb
   AND NOT proof ? 'settlement'
   AND proof->>'tag'=ref::text AND proof->>'requestId'=ref::text AND proof->>'provider'=source
   AND proof->>'taskId' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
   AND proof#>>'{supplier,hash}'=encode(sha256(convert_to(proof->>'taskId','UTF8')),'hex')
   AND proof#>>'{supplier,usd}'=actual AND proof->>'costUsd'=actual
   AND actual ~ '^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$'
   AND actual::numeric>0 AND actual::numeric<=maximum_usd::numeric AND fx::numeric>0
   AND proof->'costCents'=to_jsonb(ceil(actual::numeric*fx::numeric*100))
   AND EXISTS(SELECT FROM app.provider_usage u WHERE u.kind='dataforseo' AND u.id=ref
     AND u.visibility_binding IS NOT NULL AND u.maximum_cents=ceil(maximum_usd::numeric*fx::numeric*100))
 ) IS NOT TRUE THEN RAISE check_violation; END IF;
END $$;
REVOKE ALL ON FUNCTION data.check_visibility_empty(uuid,text,jsonb,text,text,text) FROM PUBLIC,cf_app,cf_worker;

-- Like a late answer this may race recovery. A terminal receipt always wins,
-- and the callback cannot replace an earlier ambiguous supplier receipt.
CREATE OR REPLACE FUNCTION data.finish_visibility(run_id uuid,configured text,result jsonb,issue text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.visibility_run; at_ms bigint; team uuid;
BEGIN
 SELECT * INTO r FROM data.visibility_run WHERE id=run_id AND profile=configured FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF result#>'{receipt,liveNoAnswer}'='true'::jsonb AND result#>'{receipt,settlesWithResult}'='true'::jsonb THEN
   IF issue IS DISTINCT FROM 'unavailable' OR result->'confirmedUnbilled' IS DISTINCT FROM 'false'::jsonb
     OR r.sent_at IS NULL OR r.receipt IS NOT NULL OR r.maximum_cents<>0
     OR (r.finished_at IS NOT NULL AND r.failure IS DISTINCT FROM 'unresolved')
     OR NOT data.lock_visibility(r.workspace_id,r.actor,r.plan IS NOT NULL)
     THEN RETURN false; END IF;
   at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   SELECT organization_id INTO STRICT team FROM app.workspace WHERE id=r.workspace_id;
   PERFORM billing.visibility_settle_budget(r.id,false,team,0,0,true,at_ms);
   UPDATE data.visibility_run SET finished_at=at_ms,failure='unavailable',charged_cents=0,
     actual_usd=result#>>'{receipt,costUsd}',receipt=result->'receipt' WHERE id=r.id;
   UPDATE app.workspace SET revision=revision+1 WHERE id=r.workspace_id;
   PERFORM pg_notify('cf_changes','');
   RETURN true;
 END IF;
 IF r.finished_at IS NULL THEN RETURN data.finish_active_visibility(run_id,configured,result,issue); END IF;
 IF r.failure IS DISTINCT FROM 'unresolved' OR r.sent_at IS NULL
   OR (issue IS NOT NULL AND (result->>'confirmedUnbilled')::boolean IS NOT TRUE)
   OR (r.plan IS NULL AND r.actor IS DISTINCT FROM app.config('actor'))
   OR NOT data.lock_visibility(r.workspace_id,r.actor,r.plan IS NOT NULL)
   THEN RETURN false; END IF;
 RETURN data.reconcile_visibility(r.workspace_id,r.id,result || jsonb_build_object(
   'status', CASE WHEN issue IS NULL THEN 'completed' ELSE 'failed' END));
END $$;

-- The existing AFTER triggers guard both normal and delayed writes. Keep the
-- no-answer exception local to a zero wallet line and its own operator hold.
CREATE OR REPLACE FUNCTION data.close_visibility_usage() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE line jsonb; proof jsonb; ref uuid; picked jsonb; empty_answer boolean;
BEGIN
 IF TG_TABLE_NAME='visibility_run' THEN
   IF NEW.provider<>'local' AND NEW.failure IS DISTINCT FROM 'unresolved' THEN
     empty_answer:=NEW.receipt->'liveNoAnswer' IS NOT DISTINCT FROM 'true'::jsonb;
     IF empty_answer THEN
       IF NEW.failure IS DISTINCT FROM 'unavailable' OR NEW.maximum_cents<>0 OR NEW.charged_cents IS DISTINCT FROM 0
         THEN RAISE check_violation; END IF;
       PERFORM data.check_visibility_empty(NEW.id,NEW.provider,NEW.receipt,NEW.external_usd,NEW.eur_per_usd,NEW.actual_usd);
     END IF;
     PERFORM data.settle_visibility_operator(NEW.id,NEW.provider,NEW.receipt,
       NEW.failure IS NULL OR NEW.failure='revoked' OR empty_answer);
   END IF;
 ELSE
   IF jsonb_array_length(NEW.results) IS DISTINCT FROM jsonb_array_length(NEW.providers)
     OR (NEW.state='unresolved') IS DISTINCT FROM (NEW.results @> '[{"state":"unresolved"}]'::jsonb)
     THEN RAISE check_violation; END IF;
   FOR line,picked IN
     SELECT actual.item,selection.item FROM jsonb_array_elements(NEW.providers) WITH ORDINALITY AS selection(item,pos)
       JOIN jsonb_array_elements(NEW.results) WITH ORDINALITY AS actual(item,pos) USING(pos)
   LOOP
     IF picked->>'provider' IS DISTINCT FROM line->>'provider'
       OR picked->'maximumCents' IS DISTINCT FROM line->'maximumCents'
       OR coalesce(line->>'state','') NOT IN ('completed','unavailable','invalid','failed','unresolved')
       THEN RAISE check_violation; END IF;
     IF line->>'state'='unresolved' OR line->>'provider'='local' THEN CONTINUE; END IF;
     ref:=data.exploration_reference(NEW.id,line->>'provider');
     proof:=(SELECT item FROM jsonb_array_elements(NEW.receipt->'items') item
       WHERE item->>'provider'=line->>'provider');
     IF proof->'settlesWithResult'='true'::jsonb AND proof->>'subRequestId' IS DISTINCT FROM ref::text
       THEN RAISE check_violation; END IF;
     empty_answer:=proof->'liveNoAnswer' IS NOT DISTINCT FROM 'true'::jsonb;
     IF empty_answer THEN
       IF (line @> '{"state":"unavailable","response":null,"maximumCents":0,"chargedCents":0}'::jsonb
          AND proof->>'status'='failed' AND NEW.state<>'completed') IS NOT TRUE THEN RAISE check_violation; END IF;
       PERFORM data.check_visibility_empty(ref,line->>'provider',proof,picked->>'maximumUsd',
         picked->>'eurPerUsd',line->>'actualUsd');
     END IF;
     PERFORM data.settle_visibility_operator(ref,line->>'provider',proof,line->>'state'='completed' OR empty_answer);
   END LOOP;
 END IF;
 RETURN NEW;
END $$;
