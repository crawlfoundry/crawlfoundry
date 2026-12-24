-- Keyword research and local rank checks paid from the balance in the Cloud.
-- Both keep our purchase price. Only the customer amount carries the markup.

-- Whether the buyer may spend this amount, without disclosing the balance.
CREATE FUNCTION billing.purchase_affordable(w uuid,maximum bigint) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(session_user='cf_app' AND app.permits(w,true) AND app.service_mode()='cloud'
   AND (billing.purchase_funds(app.config('org')::uuid,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)
     ->>'availableCents')::bigint>=maximum,false)
$$;
CREATE FUNCTION data.discovery_wallet(plan jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(plan->>'channel'='cloud' AND plan->>'meter'='dataforseo' AND app.service_mode()='cloud',false)
$$;
-- Supplier cost in euros as the customer amount, rounded up once.
CREATE FUNCTION data.discovery_cents(plan jsonb,eur numeric) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ceil(eur*(100+coalesce(billing.channel_markup(plan->>'channel'),0)))::bigint
$$;
CREATE OR REPLACE FUNCTION data.discovery_profile(expected jsonb, domain_rows integer)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT session_user IN ('cf_app','cf_worker') AND app.ready() AND CASE app.service_mode()
   WHEN 'cloud' THEN coalesce(domain_rows BETWEEN 0 AND 1000
     AND expected=jsonb_build_object('accountHash',expected->'accountHash','priceVersion',expected->'priceVersion',
       'validUntil',expected->'validUntil','eurPerUsd',expected->'eurPerUsd')
     AND (expected->>'priceVersion')::int>=2 AND (expected->>'eurPerUsd')::numeric>0
     AND (expected->>'validUntil')::bigint>floor(extract(epoch FROM statement_timestamp())*1000)
     AND billing.purchase_block('cloud','dataforseo','keywordDiscovery',expected->>'accountHash') IS NULL,false)
   ELSE app.service_mode()='selfhost'
   AND EXISTS(SELECT FROM app.provider_setting p
     WHERE p.kind='dataforseo' AND p.sealed IS NOT NULL AND p.settings->'keywords'='true'::jsonb
       AND p.valid_until>floor(extract(epoch FROM statement_timestamp())*1000)
       AND expected=jsonb_build_object('grantId',p.grant_id,'version',p.version,
         'priceVersion',p.price_version,'validUntil',p.valid_until,'eurPerUsd',p.settings->>'eurPerUsd')
       AND (domain_rows=0 OR domain_rows BETWEEN 1 AND (p.settings->>'domainRows')::int)) END
$function$;

CREATE OR REPLACE FUNCTION data.discovery_funded(t data.discovery_task)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT coalesce(t.kind IN ('metrics','related','competitor') AND t.plan->>'meter'='dataforseo'
   AND (t.plan->>'channel'='selfhost' OR data.discovery_wallet(t.plan)) AND t.plan->>'epoch'=app.config('epoch')
   AND t.plan->'priceVersion'=t.plan#>'{binding,priceVersion}'
   AND t.plan->'eurPerUsd'=t.plan#>'{binding,eurPerUsd}'
   AND data.discovery_profile(t.plan->'binding',CASE WHEN t.kind='competitor'
     THEN (t.plan#>>'{requests,0,limit}')::integer ELSE 0 END)
   AND jsonb_array_length(t.plan->'requests')=jsonb_array_length(t.plan->'maximumUsd')
   AND t.maximum_cents=ceil((SELECT sum(x::numeric) FROM jsonb_array_elements_text(t.plan->'maximumUsd') x)
     *(t.plan->>'eurPerUsd')::numeric*(100+billing.channel_markup(t.plan->>'channel')))
   AND CASE WHEN data.discovery_wallet(t.plan) THEN EXISTS(SELECT FROM billing.ledger_event r
       WHERE r.organization_id=t.organization_id AND r.kind='reserve' AND r.source='discovery' AND r.source_id=t.id
         AND r.cents=t.maximum_cents AND r.beneficiary=t.actor AND r.price_version=(t.plan->>'priceVersion')::int
         AND r.at/86400000=floor(extract(epoch FROM statement_timestamp())/86400)
         AND NOT EXISTS(SELECT FROM billing.ledger_event e WHERE e.link=r.id))
     ELSE EXISTS(SELECT FROM app.provider_usage u WHERE u.id=t.id AND u.kind='dataforseo'
     AND u.maximum_cents=t.maximum_cents AND u.cost_cents IS NULL
     AND u.created_at/86400000=floor(extract(epoch FROM statement_timestamp())/86400)) END
   AND EXISTS(SELECT FROM app.authority(t.actor,t.workspace_id) a
     WHERE a.org=t.organization_id AND a.customer=t.customer_id AND a.writable),false)
$function$;

CREATE OR REPLACE FUNCTION data.discovery_labs(task uuid, held_lease uuid, at_step integer, expected jsonb, request jsonb, maximum_usd numeric, dispatch boolean)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE t data.discovery_task; maximum numeric;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task AND lease=held_lease AND state='running' FOR UPDATE;
 IF NOT FOUND OR t.lease_until<=floor(extract(epoch FROM clock_timestamp())*1000) THEN RETURN 'lost'; END IF;
 IF dispatch AND EXISTS(SELECT FROM data.discovery_send s WHERE s.task_id=task AND (s.step=at_step OR s.state='sent'))
   THEN RETURN 'sent'; END IF;
 PERFORM FROM app.provider_setting p JOIN app.provider_usage u ON u.kind=p.kind
 WHERE p.kind='dataforseo' AND u.id=task FOR SHARE OF p,u;
 IF (NOT FOUND AND NOT data.discovery_wallet(t.plan))
   OR (data.discovery_wallet(t.plan) AND billing.purchase_lock('cloud','dataforseo','keywordDiscovery',
     expected->>'accountHash') IS NOT NULL)
   OR NOT data.discovery_funded(t) OR (at_step>=0 AND maximum_usd>0 AND
   (expected->>'validUntil')::bigint>floor(extract(epoch FROM clock_timestamp())*1000) AND
   t.plan->'binding'=expected AND t.plan->'requests'->at_step=request
   AND (t.plan->'maximumUsd'->>at_step)::numeric=maximum_usd
   AND CASE t.kind
     WHEN 'competitor' THEN at_step=0 AND request->>'product' IN ('domainSnapshot','gap')
     WHEN 'metrics' THEN request->>'product'='metrics'
     WHEN 'related' THEN request->>'product' IN ('relatedKeywords','keywordSuggestions','keywordIdeas')
     ELSE false END) IS NOT TRUE THEN RETURN 'revoked'; END IF;
 IF dispatch IS NOT TRUE THEN RETURN 'ok'; END IF;
 maximum:=ceil(maximum_usd*(t.plan->>'eurPerUsd')::numeric*10000000000)/10000000000;
 RETURN data.discovery_record_intent(task,held_lease,at_step,0,maximum);
END $function$;

CREATE OR REPLACE FUNCTION data.admit_discovery_budget(w uuid, task uuid, idem uuid, confirm_max integer, price_version integer)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE t data.discovery_task; prior data.discovery_task; team uuid:=app.config('org')::uuid; who text:=app.config('actor');
 hash text; decision text; b billing.budget; bucket text; amount integer;
 now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF w IS NULL OR task IS NULL OR idem IS NULL OR confirm_max IS NULL OR price_version IS NULL THEN RETURN 'conflict'; END IF;
 hash:=encode(sha256(convert_to(jsonb_build_array(w,task,confirm_max,price_version)::text,'UTF8')),'hex');
 SELECT * INTO prior FROM data.discovery_task WHERE workspace_id=w AND idempotency=idem FOR UPDATE;
 SELECT * INTO t FROM data.discovery_task WHERE id=task AND workspace_id=w AND organization_id=team;
 IF NOT FOUND OR t.kind='collect' THEN RETURN 'not_found'; END IF;
 PERFORM billing.lock_parents(w,team,t.customer_id,who);
 PERFORM app.lock_module(w,'keywords');
 -- A concurrent first use of the key commits while this call waits for the locks.
 IF prior.id IS NULL THEN
   SELECT * INTO prior FROM data.discovery_task WHERE workspace_id=w AND idempotency=idem FOR UPDATE;
 END IF;
 IF prior.id IS NOT NULL THEN
   RETURN CASE WHEN prior.id=task AND prior.request_hash=hash THEN 'replay' ELSE 'conflict' END;
 END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task FOR UPDATE;
 IF t.idempotency IS NOT NULL THEN RETURN 'conflict'; END IF;
 IF t.state<>'quoted' OR t.expires_at<=now_ms THEN RETURN 'expired'; END IF;
 IF t.maximum_cents<>confirm_max OR (t.plan->>'priceVersion')::int IS DISTINCT FROM price_version THEN
   RETURN 'conflict';
 END IF;
 IF data.discovery_wallet(t.plan) THEN
   IF billing.purchase_lock('cloud','dataforseo','keywordDiscovery',t.plan#>>'{binding,accountHash}') IS NOT NULL
     OR billing.book_open(team) IS NOT TRUE THEN RETURN 'channel'; END IF;
 ELSIF t.plan->>'channel' IS DISTINCT FROM 'selfhost' THEN RETURN 'channel'; END IF;
 IF data.discovery_wallet(t.plan) THEN PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE; END IF;
 BEGIN
   FOR b IN SELECT x.* FROM billing.budget x JOIN billing.applies(w,team,t.customer_id,who) k ON k.id=x.id
     WHERE x.unit<>'pages' ORDER BY x.id FOR UPDATE OF x LOOP
     IF b.period='monthly' THEN PERFORM billing.roll_period(b.id,now_ms); END IF;
     bucket:=CASE b.period WHEN 'daily' THEN (now_ms/86400000)::text ELSE b.period END;
     amount:=CASE b.unit WHEN 'cents' THEN t.maximum_cents ELSE 1 END;
     IF amount>b.maximum THEN RAISE SQLSTATE 'CF001'; END IF;
     INSERT INTO billing.counter AS c(budget,"window",reserved) VALUES(b.id,bucket,amount)
       ON CONFLICT(budget,"window") DO UPDATE SET reserved=c.reserved+amount
       WHERE c.reserved::bigint+c.consumed+amount<=b.maximum;
     IF NOT FOUND THEN RAISE SQLSTATE 'CF001'; END IF;
     INSERT INTO billing.discovery_hold(task_id,budget,"window",amount) VALUES(t.id,b.id,bucket,amount);
   END LOOP;
   IF data.discovery_wallet(t.plan) THEN
     IF billing.purchase_reserve(team,'discovery',t.id,who,t.maximum_cents,price_version,now_ms)<>'ok'
       THEN RAISE SQLSTATE 'CF001'; END IF;
   ELSIF t.plan->>'meter'='dataforseo' THEN
     decision:=app.reserve_provider_usage('dataforseo',t.id,t.maximum_cents);
     IF decision<>'ok' THEN RAISE SQLSTATE 'CF001'; END IF;
   END IF;
 EXCEPTION WHEN SQLSTATE 'CF001' THEN RETURN 'limit';
 END;
 UPDATE data.discovery_task SET state='queued',idempotency=idem,request_hash=hash,accepted_at=now_ms,actor=who
 WHERE id=t.id;
 RETURN 'ok';
END $function$;

CREATE OR REPLACE FUNCTION data.close_discovery(task uuid, outcome text, found_count integer, problem text, extra jsonb, now_ms bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE t data.discovery_task; confirmed numeric; unknown numeric; open_sends integer; total_sends integer;
 first_open bigint; charged integer; held integer; final text;
BEGIN
 SELECT * INTO STRICT t FROM data.discovery_task WHERE id=task FOR UPDATE;
 SELECT coalesce(sum(cost_eur) FILTER (WHERE state='answered'),0),coalesce(sum(maximum_eur) FILTER (WHERE state='sent'),0),
   count(*) FILTER (WHERE state='sent'),count(*),min(sent_at) FILTER (WHERE state='sent')
 INTO confirmed,unknown,open_sends,total_sends,first_open FROM data.discovery_send WHERE task_id=task;
 IF t.kind='collect' THEN charged:=NULL; held:=0;
 ELSE
   charged:=least(t.maximum_cents,data.discovery_cents(t.plan,confirmed))::integer;
   held:=least(t.maximum_cents-charged,data.discovery_cents(t.plan,unknown))::integer;
 END IF;
 final:=CASE WHEN open_sends>0 THEN 'unresolved' ELSE outcome END;
 UPDATE data.discovery_task SET state=final,charged_cents=charged,held_cents=held,
   held_until=CASE WHEN held>0 THEN first_open+86400000 END,
   found=least(5000,greatest(0,found_count)),
   issue=CASE WHEN open_sends>0 THEN 'busy' WHEN problem='provider' THEN 'busy' ELSE problem END,
   progress=progress||coalesce(extra,'{}'::jsonb)||jsonb_build_object('confirmedEur',confirmed::text,'openSends',open_sends),
   finished_at=now_ms,lease=NULL,lease_until=NULL
 WHERE id=task;
 IF t.kind<>'collect' THEN
   IF t.plan->>'meter'='dataforseo' AND NOT data.discovery_wallet(t.plan) THEN PERFORM app.settle_provider_usage(t.id,charged+held); END IF;
   PERFORM data.settle_discovery_hold(t.id,charged,total_sends>0,held>0);
 END IF;
 UPDATE data.discovery_run SET updated_at=greatest(updated_at,now_ms) WHERE workspace_id=t.workspace_id AND id=t.run_id;
 RETURN jsonb_build_object('state',final,'chargedCents',charged,'heldCents',held);
END $function$;

CREATE OR REPLACE FUNCTION data.cancel_discovery(w uuid, task uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE t data.discovery_task; team uuid:=app.config('org')::uuid; who text:=app.config('actor');
 now_ms bigint; confirmed numeric; unknown numeric; open_sends integer; total_sends integer;
 charged integer; exposure integer:=0;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task AND workspace_id=w AND organization_id=team;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF t.actor IS DISTINCT FROM who AND app.cancel_manager(team) IS NOT TRUE THEN
   RETURN jsonb_build_object('error','forbidden');
 END IF;
 -- Waits for a worker transaction that holds the lease (data.hold_discovery_lease).
 SELECT * INTO STRICT t FROM data.discovery_task WHERE id=task FOR UPDATE;
 IF t.state IN ('quoted','expired') THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF t.state IN ('queued','running') THEN
   now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   SELECT coalesce(sum(cost_eur) FILTER (WHERE state='answered'),0),coalesce(sum(maximum_eur) FILTER (WHERE state='sent'),0),
     count(*) FILTER (WHERE state='sent'),count(*)
   INTO confirmed,unknown,open_sends,total_sends FROM data.discovery_send WHERE task_id=task;
   IF t.kind='collect' THEN charged:=NULL;
   ELSE
     charged:=least(t.maximum_cents,data.discovery_cents(t.plan,confirmed))::integer;
     exposure:=least(t.maximum_cents-charged,data.discovery_cents(t.plan,unknown))::integer;
   END IF;
   UPDATE data.discovery_task SET state='cancelled',charged_cents=charged,held_cents=0,held_until=NULL,issue=NULL,
     progress=progress||jsonb_build_object('confirmedEur',confirmed::text,'openSends',open_sends),
     finished_at=now_ms,lease=NULL,lease_until=NULL,cancelled_at=now_ms,cancelled_by=who
   WHERE id=task RETURNING * INTO STRICT t;
   IF t.kind<>'collect' THEN
     IF t.plan->>'meter'='dataforseo' AND NOT data.discovery_wallet(t.plan) THEN PERFORM app.settle_provider_usage(t.id,charged+exposure); END IF;
     PERFORM data.settle_discovery_hold(t.id,charged,total_sends>0,false);
   END IF;
   UPDATE data.discovery_run SET updated_at=greatest(updated_at,now_ms) WHERE workspace_id=w AND id=t.run_id;
 END IF;
 RETURN app.cancellation('discovery',t.id,t.state,t.cancelled_at IS NOT NULL,t.charged_cents,
   CASE WHEN t.kind='collect' THEN 0 ELSE t.maximum_cents-coalesce(t.charged_cents,0)-t.held_cents END,t.held_cents);
END $function$;

CREATE OR REPLACE FUNCTION data.record_discovery_send(task uuid, held_lease uuid, at_step integer, at_part integer, cost numeric, proof jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE t data.discovery_task; s billing.discovery_proofs; now_ms bigint; archived boolean; late boolean; separate boolean;
 confirmed numeric; total numeric; charged integer; actual integer; cap integer; pending integer;
BEGIN
 IF session_user<>'cf_worker' OR (cost IS NULL AND proof IS NULL) OR cost<0 OR NOT app.ready()
   THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task FOR UPDATE;
 archived:=NOT FOUND;
 IF archived THEN
   SELECT maximum_cents INTO cap FROM billing.discovery_archive
     WHERE id=task AND state IN ('unresolved','cancelled') FOR UPDATE;
   IF NOT FOUND OR cost IS NULL THEN RETURN false; END IF;
 ELSE
   IF t.state NOT IN ('running','unresolved','cancelled') THEN RETURN false; END IF;
   cap:=t.maximum_cents;
 END IF;
 SELECT * INTO s FROM billing.discovery_proofs WHERE task_id=task AND step=at_step AND part=at_part
   AND sender_hash=sha256(convert_to(held_lease::text,'UTF8'));
 IF NOT FOUND OR (s.receipt IS NOT NULL AND s.receipt IS DISTINCT FROM proof)
   OR cost>s.maximum_eur OR cost<>round(cost,10) THEN RETURN false; END IF;
 now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 late:=archived OR t.state<>'running';
 IF cost IS NOT NULL AND (late OR s.provider='dataforseo' OR t.lease IS DISTINCT FROM held_lease OR t.lease_until<=now_ms)
   AND data.discovery_amount(s,proof,cost) IS NOT TRUE THEN RETURN false; END IF;
 IF archived THEN
   UPDATE billing.discovery_archive_line SET receipt=proof,cost_eur=cost,operator_only=true,
     sender_hash=NULL,maximum_eur=NULL,maximum_usd=NULL
   WHERE task_id=task AND step=at_step AND part=at_part AND sender_hash=s.sender_hash;
 ELSE
   separate:=late AND (t.state='cancelled' OR t.held_cents=0 OR t.held_until<=now_ms);
   UPDATE data.discovery_send SET receipt=proof,cost_eur=cost,
     answered_at=CASE WHEN cost IS NOT NULL THEN now_ms END,
     state=CASE WHEN cost IS NULL THEN 'sent' ELSE 'answered' END,
     operator_only=separate AND cost IS NOT NULL
   WHERE task_id=task AND step=at_step AND part=at_part AND sender=held_lease AND state='sent';
 END IF;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT late OR cost IS NULL THEN RETURN true; END IF;

 -- Only a fully evidenced settlement can release the last reservation.
 SELECT coalesce(sum(cost_eur) FILTER (WHERE NOT operator_only),0),sum(cost_eur),
   count(*) FILTER (WHERE sender_hash IS NOT NULL)
 INTO confirmed,total,pending FROM billing.discovery_proofs WHERE task_id=task;
 IF pending>0 THEN RETURN true; END IF;
 charged:=least(cap,data.discovery_cents(t.plan,confirmed))::integer;
 actual:=ceil(total*100)::integer;
 IF actual>cap THEN RAISE check_violation; END IF;
 IF s.provider='dataforseo' AND app.service_mode()<>'cloud' THEN
   -- The provisional operator exposure is not a wallet charge.
   UPDATE app.provider_usage SET cost_cents=actual,settled_at=now_ms
   WHERE id=task AND kind='dataforseo' AND visibility_binding IS NULL
     AND maximum_cents=cap AND cost_cents BETWEEN actual AND cap;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END IF;
 IF archived THEN RETURN true; END IF;
 IF charged<t.charged_cents OR charged>t.charged_cents+t.held_cents
   OR (separate AND charged<>t.charged_cents) THEN RAISE check_violation; END IF;
 UPDATE data.discovery_task SET charged_cents=charged,held_cents=0,held_until=NULL,
   state=CASE WHEN state='cancelled' THEN state WHEN (progress->>'delivered')::int>0 THEN 'partial' ELSE 'failed' END,
   progress=progress||jsonb_build_object('confirmedEur',confirmed::text,'openSends',0)
 WHERE id=task;
 PERFORM data.settle_discovery_hold(task,charged,true,false);
 UPDATE data.discovery_run SET updated_at=greatest(updated_at,now_ms)
   WHERE workspace_id=t.workspace_id AND id=t.run_id;
 RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION data.settle_discovery_hold(task uuid, capture integer, sent boolean, keep_money boolean)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE h record;
BEGIN
 PERFORM FROM billing.wallet w JOIN data.discovery_task t ON t.organization_id=w.organization_id
   WHERE t.id=task AND data.discovery_wallet(t.plan) FOR UPDATE OF w;
 FOR h IN SELECT l.*,b.period,b.unit FROM billing.discovery_hold l JOIN billing.budget b ON b.id=l.budget
   WHERE l.task_id=task AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   CONTINUE WHEN keep_money AND h.unit='cents';
   IF h.period='monthly' THEN PERFORM billing.roll_period(h.budget,floor(extract(epoch FROM statement_timestamp())*1000)::bigint); END IF;
   UPDATE billing.counter SET reserved=reserved-h.amount,
     consumed=consumed+CASE WHEN h.period='parallel' THEN 0 WHEN h.unit='jobs' AND sent THEN 1
       WHEN h.unit='cents' THEN least(capture,h.amount) ELSE 0 END
   WHERE budget=h.budget AND "window"=h."window" AND reserved>=h.amount;
   IF NOT FOUND THEN RAISE check_violation; END IF;
   UPDATE billing.discovery_hold SET settled=true WHERE task_id=task AND budget=h.budget;
 END LOOP;
 IF NOT keep_money THEN
   PERFORM billing.purchase_settle(t.organization_id,'discovery',t.id,capture,
     floor(extract(epoch FROM clock_timestamp())*1000)::bigint)
   FROM data.discovery_task t WHERE t.id=task AND data.discovery_wallet(t.plan) AND t.accepted_at IS NOT NULL;
 END IF;
END $function$;

-- The invoice check compares the customer amount and our own cost separately.
CREATE OR REPLACE VIEW billing.discovery_invoices WITH (security_invoker=true) AS
 SELECT d.id,d.organization_id,d.workspace_id,d.kind,d.accepted_at,d.finished_at,d.maximum_cents,
   d.charged_cents,d.held_cents,d.held_until,parts.open,
   d.finished_at IS NULL OR parts.open>0 OR (d.state='unresolved' AND NOT parts.supplement) AS pending,
   CASE WHEN d.charged_cents IS NOT NULL AND parts.open=0 THEN ceil(parts.total*100)::integer END AS operator_cents,
   d.charged_cents IS NULL OR (d.charged_cents=least(d.maximum_cents,ceil(parts.confirmed*(100+CASE WHEN app.service_mode()='cloud' AND d.kind<>'fanout'
       THEN billing.channel_markup('cloud') ELSE 0 END)))
     AND d.confirmed=parts.confirmed
     AND (d.kind='fanout' OR app.service_mode()='cloud' OR (u.id IS NOT NULL AND (u.cost_cents=ceil(100*parts.total) OR parts.open>0)))) IS TRUE AS valid,
   parts.lines
 FROM (SELECT * FROM billing.discovery_live UNION ALL SELECT * FROM billing.discovery_archive) d
 LEFT JOIN app.provider_usage u ON u.id=d.id
 CROSS JOIN LATERAL (
   SELECT count(*) FILTER (WHERE s.sender_hash IS NOT NULL OR (s.cost_eur>0 AND
       (s.receipt->>'hash' IS NULL OR s.receipt->>'usd' IS NULL OR s.receipt->>'provider'<>s.provider)))::int AS open,
     bool_or(s.operator_only) AS supplement,coalesce(sum(s.cost_eur),0) AS total,
     coalesce(sum(s.cost_eur) FILTER (WHERE NOT s.operator_only),0) AS confirmed,
     jsonb_agg(jsonb_build_object('provider',s.provider,'eur',s.cost_eur::text,'rate',s.rate,
       'hash',CASE WHEN s.receipt->>'provider'=s.provider THEN s.receipt->>'hash' END,
       'usd',CASE WHEN s.sender_hash IS NULL AND s.receipt->>'provider'=s.provider AND s.receipt->>'hash' IS NOT NULL
         THEN s.receipt->>'usd' END) ORDER BY s.step,s.part) AS lines
   FROM billing.discovery_proofs s WHERE s.task_id=d.id HAVING count(*)>0
 ) parts;

CREATE FUNCTION jobs.area_usd(c jobs.area_schedule) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (c.approved_rates->>('serp'||(c.config->>'depth')))::numeric*c.units_per_run
$$;
CREATE FUNCTION jobs.area_cents(c jobs.area_schedule,usd numeric) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ceil(usd*(c.approved_rates->>'eurPerUsd')::numeric*(100+billing.channel_markup(c.channel)))::bigint
$$;
CREATE FUNCTION jobs.area_closed(c jobs.area_schedule) RETURNS boolean
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.channel='cloud' AND billing.purchase_lock('cloud','dataforseo','area',
   billing.cloud_metrics_profile((c.approved_rates->>'accountId')::uuid)) IS NOT NULL
$$;
CREATE FUNCTION jobs.area_wallet_denial(c jobs.area_schedule,card jsonb,at_ms bigint) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN (app.service_mode()='cloud' AND c.valid_until>at_ms AND card=c.approved_rates
     AND card->>'channel'='cloud' AND card->'simulated'='false'::jsonb AND card->'direct' IS NULL
     AND card->'connectTest' IS NULL AND (card->>'priceVersion')::int=c.price_version AND c.price_version>=2
     AND (card->>'validUntil')::bigint=c.valid_until AND c.provider_grant IS NULL
     AND c.quoted_external_usd IS NULL AND c.quoted_total_external_usd IS NULL AND c.quoted_per_run_cents>0
     AND c.quoted_per_run_cents=jobs.area_cents(c,jobs.area_usd(c))
     AND c.quoted_total_cents=c.quoted_per_run_cents::bigint*c.maximum_runs) IS NOT TRUE THEN 'rates'
   WHEN c.quoted_per_run_cents>c.cap_per_run_cents OR c.quoted_total_cents>c.cap_total_cents THEN 'budget' END
$$;
CREATE OR REPLACE FUNCTION jobs.area_denial(c jobs.area_schedule, card jsonb, at_ms bigint)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE price numeric; exposure bigint;
BEGIN
 IF c.state NOT IN ('active','complete') OR c.approval_hash IS NULL OR
   jobs.area_schedule_authorized(c.actor,c.workspace_id,c.access_stamp,c.modules_stamp,c.customer_id,c.organization_id,c.epoch)
     IS NOT TRUE THEN RETURN 'permission'; END IF;
 IF jsonb_array_length(c.approved_points) IS DISTINCT FROM c.points_count
   OR c.units_per_run<>c.points_count*jsonb_array_length(c.config->'keywords')*jsonb_array_length(c.config->'devices')
 THEN RETURN 'selection'; END IF;
 IF c.channel='cloud' THEN RETURN jobs.area_wallet_denial(c,card,at_ms); END IF;
 IF c.provider_grant IS DISTINCT FROM (SELECT grant_id FROM app.provider_setting WHERE kind='dataforseo')
   OR EXISTS(SELECT FROM app.provider_setting p WHERE p.kind='dataforseo' AND
      (p.price_version<>c.price_version OR p.valid_until<>c.valid_until OR p.settings->>'keywords'<>'true'))
 THEN RETURN 'rates'; END IF;
 IF (c.channel='selfhost' AND c.valid_until>at_ms AND card=c.approved_rates
   AND card->>'channel'='selfhost' AND card->'simulated'='false'::jsonb
   AND card#>>'{direct,workspaceId}'=c.workspace_id::text AND card#>>'{direct,organizationId}'=c.organization_id::text
   AND card#>>'{direct,customerId}'=c.customer_id::text AND card#>>'{direct,grantId}' IS NOT NULL
   AND (card->>'priceVersion')::int=c.price_version AND (card->>'validUntil')::bigint=c.valid_until
   AND c.quoted_per_run_cents=0 AND c.quoted_total_cents=0) IS NOT TRUE THEN RETURN 'rates'; END IF;
 price:=(card->>('serp'||(c.config->>'depth')))::numeric*c.units_per_run;
 exposure:=ceil(price*(card->>'eurPerUsd')::numeric*100);
 IF price IS DISTINCT FROM c.quoted_external_usd::numeric
    OR price*c.maximum_runs IS DISTINCT FROM c.quoted_total_external_usd::numeric
    OR exposure IS NULL OR exposure>2147483647 THEN RETURN 'rates'; END IF;
 IF exposure>c.cap_per_run_cents OR exposure*c.maximum_runs>c.cap_total_cents THEN RETURN 'budget'; END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION jobs.area_admit(c jobs.area_schedule, at_ms bigint)
 RETURNS jobs.area_run
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE r jobs.area_run; b billing.budget; bucket text; reservations jsonb:='[]';
 amount int:=CASE WHEN c.channel='cloud' THEN c.quoted_per_run_cents
   ELSE ceil(c.quoted_external_usd::numeric*(c.approved_rates->>'eurPerUsd')::numeric*100) END;
BEGIN
 IF c.channel IS DISTINCT FROM 'cloud' AND billing.direct_remaining(c.workspace_id,c.organization_id,c.customer_id,
     (c.approved_rates->>'riskLimitCents')::bigint,at_ms)<amount THEN RETURN NULL; END IF;
 IF c.channel='cloud' THEN PERFORM FROM billing.wallet WHERE organization_id=c.organization_id FOR UPDATE; END IF;
 FOR b IN SELECT x.* FROM billing.budget x JOIN billing.applies(c.workspace_id,c.organization_id,c.customer_id,c.actor) y
     ON y.id=x.id WHERE x.unit='cents' ORDER BY x.id FOR UPDATE OF x LOOP
   IF b.period='monthly' THEN PERFORM billing.roll_period(b.id,at_ms); END IF;
   bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
   IF NOT billing.hold_counter(b,bucket,amount) THEN RAISE check_violation; END IF;
   reservations:=reservations||jsonb_build_object('id',b.id,'bucket',bucket);
 END LOOP;
 INSERT INTO jobs.area_run(schedule_id,workspace_id,organization_id,customer_id,epoch,approval_hash,
   slot_at,accepted_at,maximum_cents,holds,next_check)
 VALUES(c.id,c.workspace_id,c.organization_id,c.customer_id,c.epoch,c.approval_hash,
   c.next_at,at_ms,amount,reservations,at_ms) RETURNING * INTO r;
 IF c.channel='cloud' AND (billing.book_open(c.organization_id) IS NOT TRUE
   OR billing.purchase_reserve(c.organization_id,'area',r.id,c.actor,amount,c.price_version,at_ms)<>'ok')
   THEN RAISE check_violation; END IF;
 UPDATE jobs.area_schedule SET admitted=admitted+1,state=CASE WHEN admitted+1=maximum_runs THEN 'complete' ELSE 'active' END,
   next_at=CASE WHEN admitted+1<maximum_runs THEN jobs.campaign_after(first_at,cadence,at_ms) END,
   version=version+1,updated_at=at_ms WHERE id=c.id;
 RETURN r;
EXCEPTION WHEN check_violation THEN RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION jobs.area_claim(sid uuid, w uuid, team uuid, token uuid, card jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE c jobs.area_schedule:=jobs.area_lock(sid,w,team); r jobs.area_run; b jobs.area_batch;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); denial text;
BEGIN
 IF c.id IS NULL OR token IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO r FROM jobs.area_run WHERE schedule_id=sid AND state='running' FOR UPDATE;
 IF r.id IS NULL THEN
   IF c.state<>'active' OR c.next_at>at_ms OR c.admitted>=c.maximum_runs THEN RETURN NULL; END IF;
 ELSIF r.lease_until>at_ms OR r.next_check>at_ms THEN RETURN NULL; END IF;
 denial:=jobs.area_denial(c,card,at_ms);
 IF denial IS NULL AND r.id IS NULL AND jobs.area_closed(c) THEN denial:='rates'; END IF;
 IF denial IS NULL AND r.id IS NULL THEN
   r:=jobs.area_admit(c,at_ms);
   IF r.id IS NULL THEN denial:='budget'; END IF;
 END IF;
 IF r.id IS NOT NULL THEN
   SELECT * INTO b FROM jobs.area_batch WHERE run_id=r.id AND first_unit=r.position_index;
   -- The daily allowance was reserved for one UTC day. Existing tickets
   -- can be read later, but no new purchase may use yesterday's budget.
   IF b.run_id IS NULL AND at_ms/86400000<>r.accepted_at/86400000 THEN denial:='budget'; END IF;
   IF r.approval_hash IS DISTINCT FROM c.approval_hash THEN denial:='permission'; END IF;
 END IF;
 IF denial IS NOT NULL THEN
   IF r.id IS NOT NULL THEN
     PERFORM jobs.area_close(c,r,CASE WHEN b.run_id IS NOT NULL AND b.tickets IS NULL THEN 'unresolved' ELSE 'failed' END);
   END IF;
   UPDATE jobs.area_schedule SET state='blocked',reason=denial,next_at=NULL,version=version+1,updated_at=at_ms
     WHERE id=sid AND state='active';
   RETURN NULL;
 END IF;
 UPDATE jobs.area_run SET lease=token,lease_until=at_ms+120000 WHERE id=r.id;
 RETURN jsonb_build_object('run',r.id,'config',c.config,'domain',(SELECT domain FROM app.workspace WHERE id=w),
   'acceptedAt',r.accepted_at,'index',r.position_index,'sentAt',b.sent_at,'tickets',b.tickets,
   'answers',r.answers,'polled',r.polled,'pollStart',r.poll_start,'tags',b.tags,
   'units',c.units_per_run,'maximumUsd',coalesce(c.quoted_external_usd,trim_scale(jobs.area_usd(c))::text));
END $function$;

CREATE OR REPLACE FUNCTION jobs.area_step(sid uuid, w uuid, team uuid, rid uuid, token uuid, first_unit_index integer, action_name text, payload jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE c jobs.area_schedule:=jobs.area_lock(sid,w,team); r jobs.area_run; b jobs.area_batch;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); n int; group_index int; device_count int;
 invoice numeric; body jsonb; doc uuid; lost int; shallow int; final_state text; vals jsonb;
BEGIN
 IF c.id IS NULL THEN RETURN false; END IF;
 SELECT * INTO r FROM jobs.area_run WHERE id=rid AND schedule_id=sid AND workspace_id=w
   AND organization_id=team AND epoch=c.epoch AND state='running' AND lease=token AND lease_until>at_ms
   AND position_index=first_unit_index FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO b FROM jobs.area_batch WHERE run_id=rid AND first_unit=r.position_index;
 n:=least(100,c.points_count-r.position_index%c.points_count);
 -- Even after revocation, keeping the receipt of the original request is safe.
 IF action_name='accept' THEN
   IF b.run_id IS NULL OR b.tickets IS NOT NULL OR (jsonb_array_length(payload)=n) IS NOT TRUE
     OR EXISTS(SELECT FROM jsonb_array_elements(payload) WITH ORDINALITY t(item,i)
       WHERE (t.item->>'tag'=b.tags->>(t.i::int-1) AND pg_input_is_valid(t.item->>'taskId','uuid')
         AND (t.item->>'costUsd')::numeric BETWEEN 0 AND
           (c.approved_rates->>('serp'||(c.config->>'depth')))::numeric) IS NOT TRUE)
     OR (SELECT count(DISTINCT t->>'taskId') FROM jsonb_array_elements(payload) t)<>n THEN RETURN false; END IF;
   SELECT sum((t->>'costUsd')::numeric) INTO invoice FROM jsonb_array_elements(payload) t;
   UPDATE jobs.area_batch SET tickets=payload,cost_usd=invoice WHERE run_id=rid AND first_unit=r.position_index;
   UPDATE jobs.area_run SET usd=usd+invoice WHERE id=rid;
   RETURN true;
 END IF;
 IF action_name='wait' THEN
   IF payload IS NOT NULL AND (b.tickets IS NULL OR jsonb_array_length(payload->'polled') IS DISTINCT FROM n
     OR ((payload->>'next')::int BETWEEN 0 AND n-1) IS NOT TRUE
     OR octet_length(payload::text)>1100000) THEN RETURN false; END IF;
   UPDATE jobs.area_run SET next_check=at_ms+CASE WHEN b.tickets IS NULL THEN 60000 ELSE 10000 END,
     polled=coalesce(payload->'polled',polled),poll_start=coalesce((payload->>'next')::int,0),
     lease=NULL,lease_until=NULL WHERE id=rid;
   RETURN true;
 END IF;
 IF action_name='stop' THEN
   PERFORM jobs.area_close(c,r,CASE WHEN b.run_id IS NOT NULL AND b.tickets IS NULL THEN 'unresolved'
     WHEN cardinality(r.documents)>0 THEN 'partial' ELSE 'failed' END);
   UPDATE jobs.area_schedule SET state='blocked',reason='rates',next_at=NULL,version=version+1,updated_at=at_ms
     WHERE id=sid AND state='active';
   RETURN true;
 END IF;
 IF r.approval_hash IS DISTINCT FROM c.approval_hash OR jobs.area_denial(c,c.approved_rates,at_ms) IS NOT NULL
    THEN RETURN false; END IF;
 IF action_name='check' THEN RETURN true; END IF;
 IF action_name='intent' THEN
   IF jobs.area_closed(c) OR b.run_id IS NOT NULL OR at_ms/86400000<>r.accepted_at/86400000 OR (jsonb_array_length(payload)=n) IS NOT TRUE
     OR r.usd+n*(c.approved_rates->>('serp'||(c.config->>'depth')))::numeric>coalesce(c.quoted_external_usd::numeric,jobs.area_usd(c))
     OR EXISTS(SELECT FROM jsonb_array_elements_text(payload) t WHERE t IS NULL OR t !~ '^[a-f0-9]{64}$')
     OR (SELECT count(DISTINCT t) FROM jsonb_array_elements_text(payload) t)<>n THEN RETURN false; END IF;
   INSERT INTO jobs.area_batch(run_id,first_unit,sent_at,tags) VALUES(rid,r.position_index,at_ms,payload);
   RETURN true;
 END IF;
 IF action_name IS DISTINCT FROM 'advance' OR b.tickets IS NULL THEN RETURN false; END IF;
 IF b.confirmed_usd IS NOT NULL OR jsonb_array_length(payload->'confirmed') IS DISTINCT FROM n
    OR EXISTS(SELECT FROM jsonb_array_elements(b.tickets) WITH ORDINALITY t(item,i)
     CROSS JOIN LATERAL (SELECT payload->'confirmed'->(t.i::int-1) proof,
       payload->'costs'->>(t.i::int-1) projected) p
     WHERE (CASE WHEN proof='null'::jsonb THEN projected=t.item->>'costUsd'
       ELSE jsonb_typeof(proof)='string' AND projected=proof#>>'{}'
         AND projected~'^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$'
         AND projected::numeric>0 AND projected::numeric<=(t.item->>'costUsd')::numeric END) IS NOT TRUE)
   THEN RETURN false; END IF;
 IF (jsonb_array_length(payload->'costs')=n) IS NOT TRUE OR EXISTS(
   SELECT FROM jsonb_array_elements_text(payload->'costs') t WHERE t IS NULL OR t::numeric<0
     OR t::numeric>(c.approved_rates->>('serp'||(c.config->>'depth')))::numeric)
 THEN RETURN false; END IF;
 SELECT sum(t::numeric) INTO invoice FROM jsonb_array_elements_text(payload->'costs') t;
 vals:=payload->'points';
 IF (jsonb_array_length(vals)=n) IS NOT TRUE OR EXISTS(
   SELECT FROM jsonb_array_elements(vals) p WHERE (p='null'::jsonb OR
     (jsonb_array_length(p->'urls') BETWEEN 1 AND (c.config->>'depth')::int
       AND NOT EXISTS(SELECT FROM jsonb_array_elements_text(p->'urls') u GROUP BY u
         HAVING count(*)>1 OR u IS NULL OR length(u)>1024 OR u !~ '^https?://[a-z0-9.-]+/[^?#[:space:]]*$'))) IS NOT TRUE)
 THEN RETURN false; END IF;
 SELECT count(*) FILTER(WHERE p='null'::jsonb),
   count(*) FILTER(WHERE jsonb_array_length(p->'urls')<(c.config->>'depth')::int)
 INTO lost,shallow FROM jsonb_array_elements(vals) p;
 r.answers:=r.answers||vals;
 IF (r.position_index+n)%c.points_count=0 THEN
   group_index:=r.position_index/c.points_count;
   device_count:=jsonb_array_length(c.config->'devices');
   body:=payload->'body';
   IF (body->>'kind'='areaMeasurement' AND body->>'domain'=(SELECT domain FROM app.workspace WHERE id=w)
      AND body->'center'=c.config->'center' AND body->'radiusM'=c.config->'radiusM'
      AND body->'depth'=c.config->'depth' AND body->>'source'='Local Tracking' AND body->>'sourceVersion'='1'
      AND body->'rivals'='[]'::jsonb AND (body->>'observedAt')::bigint=r.accepted_at
      AND body->'phrase'=c.config->'keywords'->(group_index/device_count)
      AND body->'market'=jsonb_build_object('engine','google','location',c.config->'location',
          'market',c.config->'market','language',c.config->'language','device',c.config->'devices'->(group_index%device_count))
      AND jsonb_array_length(body->'points')=c.points_count AND octet_length(body::text)<=1100000
      AND NOT EXISTS(SELECT FROM jsonb_array_elements(body->'points') WITH ORDINALITY t(p,i)
        WHERE t.p-'urls' IS DISTINCT FROM c.approved_points->(t.i::int-1)
           OR t.p->'urls' IS DISTINCT FROM coalesce(r.answers->(t.i::int-1)->'urls','null'::jsonb))
      ) IS NOT TRUE THEN RETURN false; END IF;
   doc:=gen_random_uuid();
   INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
   VALUES(w,doc,'areaMeasurement',body->>'phrase',body,encode(sha256(convert_to(body::text,'UTF8')),'hex'),at_ms,at_ms);
   r.documents:=array_append(r.documents,doc);
   r.answers:='[]';
   UPDATE app.workspace SET revision=revision+1 WHERE id=w AND organization_id=team;
   PERFORM pg_notify('cf_changes','');
 END IF;
 UPDATE jobs.area_batch SET cost_usd=invoice,confirmed_usd=payload->'confirmed' WHERE run_id=rid AND first_unit=r.position_index;
 UPDATE jobs.area_run SET answers=r.answers,polled='[]',poll_start=0,documents=r.documents,missing=missing+lost,
   incomplete=incomplete+shallow,usd=usd-b.cost_usd+invoice,
   position_index=position_index+n,lease_until=NULL,lease=NULL,next_check=at_ms
   WHERE id=rid RETURNING * INTO r;
 IF r.position_index=c.units_per_run THEN
   final_state:=CASE WHEN r.missing+r.incomplete=0 THEN 'ready' WHEN r.missing=c.units_per_run THEN 'failed' ELSE 'partial' END;
   PERFORM jobs.area_close(c,r,final_state);
 END IF;
 RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION jobs.area_close(c jobs.area_schedule, r jobs.area_run, outcome text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE charged integer:=ceil(r.usd*(c.approved_rates->>'eurPerUsd')::numeric*100);
BEGIN
 IF c.channel='cloud' THEN
   -- Delivered values are paid. A failed run costs the customer nothing.
   charged:=CASE WHEN outcome IN ('ready','partial') OR (outcome='unresolved' AND cardinality(r.documents)>0)
     THEN least(r.maximum_cents,jobs.area_cents(c,r.usd)) ELSE 0 END;
   PERFORM billing.purchase_settle(c.organization_id,'area',r.id,charged,
     floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
 ELSIF outcome='unresolved' THEN charged:=NULL; END IF;
 PERFORM billing.roll_period(b.id,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)
 FROM (SELECT id FROM billing.budget WHERE period='monthly'
       AND id IN (SELECT (h->>'id')::uuid FROM jsonb_array_elements(r.holds) h)
       ORDER BY id FOR UPDATE) b;
 UPDATE billing.counter x SET reserved=reserved-r.maximum_cents,
   consumed=least(2147483647,consumed::bigint+coalesce(charged,r.maximum_cents))
 FROM jsonb_array_elements(r.holds) h WHERE x.budget=(h->>'id')::uuid AND x."window"=h->>'bucket';
 UPDATE jobs.area_run SET state=outcome,cost_cents=charged,lease=NULL,lease_until=NULL,answers='[]',polled='[]'
 WHERE id=r.id AND state='running';
 UPDATE app.workspace SET revision=revision+1 WHERE id=c.workspace_id AND organization_id=c.organization_id;
 PERFORM pg_notify('cf_changes','');
END $function$;

CREATE OR REPLACE FUNCTION jobs.apply_area_schedule(w uuid, cmd jsonb, pricing jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE result jsonb;
BEGIN
 result:=jobs.edit_area_schedule(w,cmd,pricing);
 IF result->>'removed' IS NULL THEN RETURN result; END IF;
 IF cmd->>'action' IN ('activate','resume','save','delete') AND cmd ? 'id'
    AND EXISTS(SELECT FROM jobs.area_run r WHERE r.workspace_id=w AND r.schedule_id=(cmd->>'id')::uuid
       AND r.state='running') THEN
   RAISE EXCEPTION 'Area measurement active' USING ERRCODE='CF409';
 END IF;
 IF cmd->>'action' IN ('activate','resume','save') THEN
   UPDATE jobs.area_schedule SET approved_rates=pricing->'rates',approved_points=pricing->'points',
     provider_grant=CASE WHEN app.service_mode()='selfhost' THEN
       (SELECT grant_id FROM app.provider_setting WHERE kind='dataforseo') END
   WHERE id=(result#>>'{item,id}')::uuid AND workspace_id=w;
 END IF;
 RETURN result;
END $function$;


REVOKE ALL ON FUNCTION billing.purchase_affordable(uuid,bigint),data.discovery_wallet(jsonb),
 data.discovery_cents(jsonb,numeric),jobs.area_usd(jobs.area_schedule),jobs.area_cents(jobs.area_schedule,numeric),
 jobs.area_closed(jobs.area_schedule),jobs.area_wallet_denial(jobs.area_schedule,jsonb,bigint)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.purchase_affordable(uuid,bigint) TO cf_app;

-- The spending report names research and local checks paid from the balance and
-- never shows a customer what we paid the supplier for a purchase.
DO $$
DECLARE step jsonb; source text; steps jsonb:=jsonb_build_array(
 jsonb_build_array('billing.spending_orders(uuid,bigint,bigint)',$a$AND j.plan ? 'pricing' AND$a$,
   $b$AND j.plan ? 'pricing' AND NOT billing.market_wallet(j.plan) AND$b$),
 jsonb_build_array('billing.spending_rows(uuid,text,bigint)',$a$m.source IN ('audit','visibility','agent','connect')$a$,
   $b$m.source IN ('audit','visibility','agent','connect','discovery','area')$b$));
BEGIN
 FOR step IN SELECT value FROM jsonb_array_elements(steps) LOOP
   source:=pg_get_functiondef((step->>0)::regprocedure);
   IF cardinality(string_to_array(source,step->>1))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',step->>0; END IF;
   EXECUTE replace(source,step->>1,step->>2);
 END LOOP;
END $$;
