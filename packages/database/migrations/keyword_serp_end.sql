-- The end of a search result list (docs/providers.md, "End of the result list").
-- A deep search that ends early is settled by the provider at the pages it
-- crawled. The worker books that lower amount as the actual cost: a stored
-- ticket may keep its task and only lower its cost, never raise it. Every
-- other receipt rule is unchanged, keyword_evidence checks the new total.
CREATE FUNCTION jobs.keyword_settled(stored jsonb,proof jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_typeof(proof)='array' AND NOT EXISTS(
   SELECT FROM jsonb_array_elements(coalesce(stored,'[]')) s WHERE NOT EXISTS(
     SELECT FROM jsonb_array_elements(proof) p
     WHERE p->>'id'=s->>'id' AND p->>'tag'=s->>'tag' AND p->>'taskId'=s->>'taskId'
       AND coalesce(p->>'costUsd','') ~ '^[0-9]{1,18}([.][0-9]{1,18})?$'
       AND (p->>'costUsd')::numeric<=(s->>'costUsd')::numeric))
$$;
REVOKE ALL ON FUNCTION jobs.keyword_settled(jsonb,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION jobs.save_keyword_order(oid uuid,w uuid,team uuid,fence integer,action text,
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
      OR NOT jobs.keyword_settled(j.receipt->'tickets',proof->'tickets')
      OR (j.receipt->>'costUsd' IS NOT NULL AND (proof->>'costUsd' IS NULL
         OR (proof->>'costUsd')::numeric>(j.receipt->>'costUsd')::numeric
         OR jsonb_array_length(proof->'tickets')<>jsonb_array_length(j.receipt->'tickets')))))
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
