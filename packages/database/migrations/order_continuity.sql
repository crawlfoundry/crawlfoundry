-- Accepted orders and started crawls survive a busy supplier and a restart.
-- An order keeps its approved price. Only the time to send it grows.

-- 1. A quote lasts five minutes. An accepted order may wait a day for its turn,
-- since the supplier allows only a few account checks per minute. Every
-- admission passes here: a person, an agent and a schedule.
CREATE FUNCTION jobs.market_dispatch_window() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 NEW.expires_at:=greatest(NEW.expires_at,
   least(NEW.accepted_at+86400000,(NEW.plan->>'validUntil')::bigint));
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION jobs.market_dispatch_window() FROM PUBLIC;
CREATE TRIGGER market_dispatch_window BEFORE UPDATE OF accepted_at ON jobs.market_order
 FOR EACH ROW WHEN (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL)
 EXECUTE FUNCTION jobs.market_dispatch_window();

-- 2. Three more reasons, so no failure stays without one.
-- expired: not sent in time. revoked: access, module or session ended before
-- the dispatch or the storage. undelivered: answered, but the report was not stored.
ALTER TABLE jobs.market_order DROP CONSTRAINT market_failure;
ALTER TABLE jobs.market_order ADD CONSTRAINT market_failure CHECK (failure IS NULL OR (state='failed' AND failure IN
  ('unfunded','rejected','unreadable','oversized','late','tariff','balance','rates','account','busy',
   'expired','revoked','undelivered')));

CREATE OR REPLACE FUNCTION jobs.market_claim(oid uuid,profile text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.market_order; at_ms bigint; lookup boolean; deadline bigint; lease bigint; today date; ends date;
BEGIN
 j:=jobs.lock_market_order(oid,NULL);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF j.id IS NULL OR j.lease_until>at_ms OR j.next_check_at>at_ms THEN RETURN NULL; END IF;
 lookup:=j.sent_at IS NOT NULL;
 deadline:=jobs.market_deadline(j.sent_at,j.expires_at);
 IF deadline<=at_ms OR (NOT lookup AND NOT jobs.market_allowed(j)) THEN
   PERFORM jobs.close_market_order(j,CASE WHEN lookup THEN 'unresolved' ELSE 'failed' END,at_ms);
   IF NOT lookup THEN
     UPDATE jobs.market_order SET failure=CASE WHEN deadline<=at_ms THEN 'expired' ELSE 'revoked' END WHERE id=oid;
   END IF;
   RETURN NULL;
 END IF;
 IF profile IS DISTINCT FROM j.scope_key THEN
   UPDATE jobs.market_order SET next_check_at=least(deadline,at_ms+1000) WHERE id=oid;
   RETURN NULL;
 END IF;
 -- An unsent order that waited past midnight (UTC) reads the day it is sent.
 -- Its period moves along, the approved report, rows and price stay.
 IF NOT lookup AND j.plan ? 'pricing' THEN
   today:=(to_timestamp(at_ms/1000.0) AT TIME ZONE 'UTC')::date;
   ends:=(j.plan#>>'{selection,to}')::date;
   IF ends<today THEN
     UPDATE jobs.market_order SET plan=jsonb_set(jsonb_set(plan,
       '{selection,from}',to_jsonb(to_char((plan#>>'{selection,from}')::date+(today-ends),'YYYY-MM-DD'))),
       '{selection,to}',to_jsonb(to_char(today,'YYYY-MM-DD'))) WHERE id=oid;
   END IF;
 END IF;
 lease:=least(at_ms+90000,j.sent_at+86400000);
 UPDATE jobs.market_order SET state='checking',sent_at=CASE WHEN j.plan ? 'pricing' THEN sent_at ELSE coalesce(sent_at,at_ms) END,
   generation=generation+1,
   lease_until=lease,next_check_at=lease
   WHERE id=oid RETURNING * INTO j;
 RETURN jsonb_build_object('id',oid,'generation',j.generation,'plan',j.plan,'lookup',lookup,'sentAt',j.sent_at);
END $$;

-- The period of the plan, not the day of the approval, decides whether an
-- answer of today can still be stored.
DO $permitted$
DECLARE definition text:=pg_get_functiondef('jobs.market_permitted(uuid,integer)'::regprocedure);
 prior text:='j.accepted_at/86400000<>at_ms/86400000';
BEGIN
 IF position(prior IN definition)=0 THEN RAISE EXCEPTION 'Unexpected market permission'; END IF;
 EXECUTE replace(definition,prior,
   'j.plan#>>''{selection,to}''<to_char(to_timestamp(at_ms/1000.0) AT TIME ZONE ''UTC'',''YYYY-MM-DD'')');
END $permitted$;

-- An unsent order whose worker gave up its turn goes back into the queue.
-- Nothing was bought. Its deadline still ends it with a reason.
DO $finish$
DECLARE definition text:=pg_get_functiondef('jobs.market_finish(uuid,integer,text,jsonb,uuid,text,jsonb)'::regprocedure);
 unsent text:=$t$     THEN RAISE insufficient_privilege; END IF;
   PERFORM jobs.close_market_order(j,'failed',at_ms);
   RETURN true;$t$;
 refused text:=$t$   PERFORM jobs.close_market_order(j,'failed',at_ms,0,evidence);
 END IF;
 RETURN true;$t$;
BEGIN
 IF position(unsent IN definition)=0 OR position(refused IN definition)=0
   THEN RAISE EXCEPTION 'Unexpected market settlement'; END IF;
 definition:=replace(definition,unsent,$t$     THEN RAISE insufficient_privilege; END IF;
   IF outcome='pending' THEN
     UPDATE jobs.market_order SET state='queued',lease_until=NULL,
       next_check_at=least(at_ms+least(60000,1000*(1<<least(6,j.generation-1))),expires_at) WHERE id=oid;
     RETURN true;
   END IF;
   PERFORM jobs.close_market_order(j,'failed',at_ms);
   RETURN true;$t$);
 EXECUTE replace(definition,refused,$t$   PERFORM jobs.close_market_order(j,'failed',at_ms,0,evidence);
   UPDATE jobs.market_order SET failure=CASE WHEN jobs.market_allowed(j) THEN 'undelivered' ELSE 'revoked' END
     WHERE id=oid;
 END IF;
 RETURN true;$t$);
END $finish$;

DO $reconcile$
DECLARE definition text:=pg_get_functiondef('jobs.market_reconcile(uuid,text,jsonb,uuid,text,jsonb)'::regprocedure);
 prior text:=$t$   receipt=evidence,next_check_at=NULL,$t$;
BEGIN
 IF position(prior IN definition)=0 THEN RAISE EXCEPTION 'Unexpected market reconciliation'; END IF;
 EXECUTE replace(definition,prior,$t$   failure=CASE WHEN payload IS NOT NULL AND NOT delivered
     THEN CASE WHEN jobs.market_allowed(j) THEN 'undelivered' ELSE 'revoked' END END,
   receipt=evidence,next_check_at=NULL,$t$);
END $reconcile$;

-- 3. The order list names the stored reason of a market order.
DO $entries$
DECLARE definition text:=pg_get_functiondef('jobs.purchase_entries(uuid,uuid,boolean)'::regprocedure);
 prior text:=$t$'refresh',j.plan->'refresh','documentId',d.id)$t$;
BEGIN
 IF position(prior IN definition)=0 THEN RAISE EXCEPTION 'Unexpected purchase entries'; END IF;
 EXECUTE replace(definition,prior,$t$'refresh',j.plan->'refresh','documentId',d.id,'failure',j.failure)$t$);
END $entries$;

-- 4. A site crawl waits while only the fetch service is missing, for example
-- right after a restart. Any other lost permission ends it as before.
CREATE FUNCTION jobs.crawl_waiting(op uuid,fence integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 PERFORM jobs.bind(op,fence);
 RETURN NOT app.site_crawl_online() AND EXISTS(SELECT FROM jobs.operation j
   JOIN app.public_https_approval g ON g.id=j.public_https_approval_id
   WHERE j.id=op AND jobs.progress_eligible(j) AND j.cancel_requested_at IS NULL
     AND g.source_id IS NULL AND g.file_digest IS NULL AND g.revoked_at IS NULL
     AND g.expires_at>extract(epoch FROM clock_timestamp())*1000);
END $$;
REVOKE ALL ON FUNCTION jobs.crawl_waiting(uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.crawl_waiting(uuid,integer) TO cf_worker;

-- A lost crawl without any stored page starts again under the same effect, at
-- most three times. With stored pages it continues after them, as before.
DO $resume$
DECLARE definition text:=pg_get_functiondef('jobs.resume_crawl(uuid,integer,uuid)'::regprocedure);
 prior text:=$t$    OR NOT EXISTS(SELECT FROM jobs.audit_crawl c WHERE c.operation_id=op AND c.workspace_id=j.workspace_id
      AND c.effect_id=effect)
 THEN RETURN false; END IF;$t$;
BEGIN
 IF position(prior IN definition)=0 THEN RAISE EXCEPTION 'Unexpected crawl resumption'; END IF;
 EXECUTE replace(definition,prior,$t$ THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT FROM jobs.audit_crawl c WHERE c.operation_id=op AND c.workspace_id=j.workspace_id
      AND c.effect_id=effect) THEN
   UPDATE jobs.intent SET attempts=attempts+1 WHERE operation_id=op AND effect_id=effect AND attempts<=3;
   IF NOT FOUND THEN RETURN false; END IF;
 END IF;$t$);
 -- A continued crawl no longer shows why it waited.
 prior:=$t$SET status='running' WHERE id=op$t$;
 definition:=pg_get_functiondef('jobs.resume_crawl(uuid,integer,uuid)'::regprocedure);
 IF position(prior IN definition)=0 THEN RAISE EXCEPTION 'Unexpected crawl resumption'; END IF;
 EXECUTE replace(definition,prior,$t$SET status='running',reason=NULL WHERE id=op$t$);
END $resume$;

-- 5. Keywords of a settled ranking order that still have no result since it was
-- accepted. A keyword the supplier answered without results is not missing.
CREATE FUNCTION jobs.ranking_gaps(w uuid,since bigint)
RETURNS TABLE(operation_id uuid,accepted_at bigint,kind text,depth integer,running boolean,
  charged integer,external text,items jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH scope AS MATERIALIZED (
   SELECT a.id,a.organization_id,a.customer_id,app.config('epoch')::uuid AS epoch
   FROM app.workspace a
   WHERE a.id=w AND a.organization_id=app.config('org')::uuid
     AND session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.preferences(w)->>'canManage'='true' AND app.module_site('keywords',false)=w
 ), ordered AS MATERIALIZED (
   SELECT j,(i->>'id')::uuid AS keyword_id
   FROM scope s JOIN jobs.keyword_order j ON j.workspace_id=s.id AND j.organization_id=s.organization_id
     AND j.customer_id=s.customer_id AND (j.epoch=s.epoch OR j.settled_at IS NOT NULL) AND j.accepted_at>=since
   CROSS JOIN LATERAL jsonb_array_elements(j.plan#>'{quote,items}') i
   WHERE j.plan#>>'{quote,kind}' IN ('serp','tracking') AND i->>'unit' IS NOT NULL
 ), newest AS (
   SELECT DISTINCT ON (keyword_id) j,keyword_id FROM ordered
   WHERE (j).settled_at IS NOT NULL AND (j).state IN ('partial','failed')
   ORDER BY keyword_id,(j).accepted_at DESC,(j).id
 ), missing AS (
   SELECT n.j,k.id,k.phrase,k.version,k.tracked,
     EXISTS(SELECT FROM ordered o WHERE o.keyword_id=k.id AND (o.j).settled_at IS NULL) AS running
   FROM newest n JOIN data.keyword k ON k.workspace_id=w AND k.id=n.keyword_id
   WHERE NOT EXISTS(SELECT FROM data.keyword_reading r WHERE r.workspace_id=w AND r.keyword_id=k.id
       AND r.kind='serp' AND (r.order_id=(n.j).id OR r.observed_at>=(n.j).accepted_at))
     AND NOT EXISTS(SELECT FROM jsonb_array_elements(coalesce((n.j).receipt->'statuses','[]')) x
       WHERE x->>'id'=k.id::text AND x->>'state'='empty')
 )
 SELECT (j).id,(j).accepted_at,(j).plan#>>'{quote,kind}',((j).plan#>>'{quote,depth}')::integer,running,
   -- A direct account is billed by the supplier. Without its receipt the cost is open.
   CASE WHEN (j).plan#>>'{quote,channel}'<>'selfhost' THEN (j).charged END,
   CASE WHEN (j).plan#>>'{quote,channel}'='selfhost'
     THEN CASE WHEN (j).sent_at IS NULL THEN '0' ELSE (j).receipt->>'costUsd' END END,
   jsonb_agg(jsonb_build_object('id',id,'version',version,'phrase',phrase,'tracked',tracked) ORDER BY phrase,id)
 FROM missing GROUP BY j,running
$$;
REVOKE ALL ON FUNCTION jobs.ranking_gaps(uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.ranking_gaps(uuid,bigint) TO cf_app;
