-- Up to five batches of a map run are open at once. Before, each one waited for the
-- answer to the previous, so a large grid could not finish within its UTC day.
ALTER TABLE jobs.area_run
 ADD COLUMN sent_index integer NOT NULL DEFAULT 0, ADD COLUMN send_after bigint,
 -- Why nothing new goes out anymore. Never taken back.
 ADD COLUMN stopped text CONSTRAINT area_run_stopped CHECK(stopped IN ('permission','rates','budget','selection','day')),
 -- First pass that found the front batch unfit, older than a day, or without its account.
 ADD COLUMN unfit_at bigint, ADD COLUMN late_at bigint, ADD COLUMN missing_at bigint;
ALTER TABLE jobs.area_batch ADD COLUMN skipped_at bigint;
UPDATE jobs.area_run r SET sent_index=greatest(r.position_index,(SELECT coalesce(max(b.first_unit+jsonb_array_length(b.tags)),0)
 FROM jobs.area_batch b WHERE b.run_id=r.id));
ALTER TABLE jobs.area_run ADD CONSTRAINT area_run_window CHECK(sent_index>=position_index);

CREATE FUNCTION jobs.area_window() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT 5 $$;

-- Number of batches of at most 100 points up to this unit. No batch spans two groups.
CREATE FUNCTION jobs.area_batches(points integer,units integer) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT units/points*((points+99)/100)+(units%points+99)/100
$$;

-- Batches of all open runs that still need passes. Runs from before a restore stay
-- open without ever being worked on, so only the current epoch counts.
CREATE FUNCTION jobs.area_waiting() RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(jobs.area_batches(c.points_count,CASE WHEN r.stopped IS NULL THEN c.units_per_run ELSE r.sent_index END)
   -jobs.area_batches(c.points_count,r.position_index)),0)::integer
 FROM jobs.area_run r JOIN jobs.area_schedule c ON c.id=r.schedule_id
 WHERE r.state='running' AND r.epoch=app.config('epoch')::uuid
$$;

-- Latest start in milliseconds of the UTC day: 45 minutes per round of open batches,
-- and 75 seconds per batch, because one pass every 15 seconds serves one run.
CREATE FUNCTION jobs.area_latest_start(points integer,units integer,others integer) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT 86100000-2700000::bigint*((own+jobs.area_window()-1)/jobs.area_window()-1)-75000::bigint*(own-1+others)
 FROM (SELECT jobs.area_batches(points,units) AS own) x
$$;
DROP FUNCTION jobs.area_fits_day(jobs.area_schedule,bigint) RESTRICT;
CREATE FUNCTION jobs.area_fits_day(c jobs.area_schedule,at_ms bigint,others integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT at_ms%86400000<=greatest(3600000,jobs.area_latest_start(c.points_count,c.units_per_run,others))
$$;

-- The preview asks with the same formula. It learns a time and a yes or no, never
-- how much others are measuring.
CREATE FUNCTION jobs.area_start(points integer,units integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000); latest bigint;
BEGIN
 IF session_user<>'cf_app' OR app.ready() IS NOT TRUE OR (points BETWEEN 1 AND 225 AND units BETWEEN points AND 12000
   AND units%points=0) IS NOT TRUE THEN RETURN NULL; END IF;
 latest:=jobs.area_latest_start(points,units,jobs.area_waiting());
 RETURN jsonb_build_object('startsAt',CASE WHEN at_ms%86400000>greatest(3600000,latest) THEN (at_ms/86400000+1)*86400000 END,
   'tight',latest<0,'batches',jobs.area_batches(points,units));
END $$;

-- Closing an order at Crawl Foundry also drops its answers. That is only safe while
-- the batch in front is the only open one and nothing new goes out.
CREATE FUNCTION jobs.area_closable(c jobs.area_schedule,r jobs.area_run) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (r.stopped IS NOT NULL OR r.sent_index=c.units_per_run)
   AND (SELECT count(*) FROM jobs.area_batch b WHERE b.run_id=r.id AND b.first_unit>=r.position_index)=1
$$;

CREATE FUNCTION jobs.area_outcome(c jobs.area_schedule,r jobs.area_run) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN r.position_index<c.units_per_run THEN CASE WHEN cardinality(r.documents)>0 THEN 'partial' ELSE 'failed' END
   WHEN r.missing+r.incomplete=0 THEN 'ready' WHEN r.missing=c.units_per_run THEN 'failed' ELSE 'partial' END
$$;

-- Nobody can collect the open batches anymore. Without a receipt they count with
-- their highest price, and a group without all its points gets no document.
CREATE FUNCTION jobs.area_clear(c jobs.area_schedule,r jobs.area_run,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE extra numeric;
BEGIN
 WITH gone AS (
   UPDATE jobs.area_batch SET skipped_at=at_ms,
     cost_usd=jsonb_array_length(tags)*(c.approved_rates->>('serp'||(c.config->>'depth')))::numeric
   WHERE run_id=r.id AND first_unit>=r.position_index AND tickets IS NULL RETURNING cost_usd
 ) SELECT coalesce(sum(cost_usd),0) INTO extra FROM gone;
 UPDATE jobs.area_run SET usd=usd+extra,missing=missing+sent_index-position_index,position_index=sent_index
   WHERE id=r.id RETURNING * INTO r;
 PERFORM jobs.area_close(c,r,CASE WHEN cardinality(r.documents)>0 THEN 'partial' ELSE 'failed' END);
 UPDATE jobs.area_schedule SET state='blocked',reason='rates',next_at=NULL,version=version+1,updated_at=at_ms
   WHERE id=c.id AND state='active';
END $$;
-- The confirmed prices of a finished batch: one per point, never above its receipt.
CREATE FUNCTION jobs.area_receipts(b jobs.area_batch,payload jsonb,n integer,unit numeric) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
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
     OR t::numeric>unit)
 THEN RETURN false; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION jobs.area_receipts(jobs.area_batch,jsonb,integer,numeric),jobs.area_window(),jobs.area_batches(integer,integer),jobs.area_waiting(),
 jobs.area_latest_start(integer,integer,integer),jobs.area_fits_day(jobs.area_schedule,bigint,integer),jobs.area_start(integer,integer),
 jobs.area_closable(jobs.area_schedule,jobs.area_run),jobs.area_outcome(jobs.area_schedule,jobs.area_run),
 jobs.area_clear(jobs.area_schedule,jobs.area_run,bigint) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.area_start(integer,integer) TO cf_app;

DO $change$
DECLARE step record; source text; sources jsonb:='{}';
BEGIN
 FOR step IN SELECT * FROM (VALUES
  ('jobs.area_claim(uuid,uuid,uuid,uuid,jsonb)',$old$denial text;$old$,
   $new$denial text; open_count int; last_sent bigint; overdue boolean; lost boolean; replaced boolean; sending boolean;$new$),
  ('jobs.area_claim(uuid,uuid,uuid,uuid,jsonb)',$old$NOT jobs.area_fits_day(c,at_ms)$old$,
   $new$NOT jobs.area_fits_day(c,at_ms,jobs.area_waiting())$new$),
  -- The decision table of one pass: wait for the account, clear, stop, close, send, collect.
  ('jobs.area_claim(uuid,uuid,uuid,uuid,jsonb)',$old$ IF r.id IS NOT NULL THEN
   SELECT * INTO b FROM jobs.area_batch WHERE run_id=r.id AND first_unit=r.position_index;
   IF r.approval_hash<>c.approval_hash THEN denial:='permission';
   ELSIF b.run_id IS NULL THEN
     IF denial IS NULL AND jobs.area_closed(c) THEN denial:='rates'; END IF;
     -- The daily allowance was reserved for one UTC day. The run ends with
     -- what it has, the schedule keeps its next date.
     IF denial IS NULL AND at_ms/86400000<>r.accepted_at/86400000 THEN
       PERFORM jobs.area_close(c,r,CASE WHEN cardinality(r.documents)>0 THEN 'partial' ELSE 'failed' END);
       RETURN NULL;
     END IF;
   -- A sent batch is collected without the approval, but only through the
   -- account that bought it. Without that account it waits for one day.
   ELSIF card->>'accountId'=c.approved_rates->>'accountId' THEN denial:=NULL;
   ELSIF at_ms-b.sent_at<86400000 THEN
     UPDATE jobs.area_run SET next_check=at_ms+60000 WHERE id=r.id;
     RETURN NULL;
   END IF;
 END IF;
 IF denial IS NOT NULL THEN
   IF r.id IS NOT NULL THEN
     PERFORM jobs.area_close(c,r,CASE WHEN b.run_id IS NOT NULL AND b.tickets IS NULL THEN 'unresolved'
       WHEN cardinality(r.documents)>0 THEN 'partial' ELSE 'failed' END);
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
$old$,
   $new$ IF r.id IS NULL THEN
   UPDATE jobs.area_schedule SET state='blocked',reason=denial,next_at=NULL,version=version+1,updated_at=at_ms
     WHERE id=sid AND state='active';
   RETURN NULL;
 END IF;
 SELECT count(*),max(sent_at) INTO open_count,last_sent FROM jobs.area_batch
   WHERE run_id=r.id AND first_unit>=r.position_index;
 SELECT * INTO b FROM jobs.area_batch WHERE run_id=r.id AND first_unit=r.position_index;
 -- Sent batches are collected without the approval, but only through the account
 -- that bought them and only for the points they were bought for.
 replaced:=(r.approval_hash<>c.approval_hash) IS TRUE;
 lost:=open_count>0 AND ((card->>'accountId'=c.approved_rates->>'accountId') IS NOT TRUE OR replaced);
 IF lost THEN r.missing_at:=coalesce(r.missing_at,at_ms);
 ELSIF r.missing_at IS NOT NULL THEN r.missing_at:=NULL; r.late_at:=NULL; END IF;
 -- Age alone gives nothing up. The hour of tries starts once a batch is a day old,
 -- so a pause of the worker costs no answer that is already paid.
 IF b.sent_at<at_ms-86400000 THEN r.late_at:=coalesce(r.late_at,at_ms); END IF;
 overdue:=coalesce(r.late_at<=at_ms-3600000,false);
 IF lost AND replaced THEN r.stopped:=coalesce(r.stopped,'permission'); END IF;
 denial:=coalesce(denial,CASE WHEN replaced THEN 'permission' END,CASE WHEN jobs.area_closed(c) THEN 'rates' END);
 IF NOT lost AND r.stopped IS NULL THEN
   -- The daily allowance was reserved for one UTC day. A new day ends the sending,
   -- the schedule keeps its next date.
   r.stopped:=coalesce(denial,CASE WHEN at_ms/86400000<>r.accepted_at/86400000 THEN 'day' END);
   IF denial IS NOT NULL THEN
     UPDATE jobs.area_schedule SET state='blocked',reason=denial,next_at=NULL,version=version+1,updated_at=at_ms
       WHERE id=sid AND state='active';
   END IF;
 END IF;
 UPDATE jobs.area_run SET stopped=r.stopped,missing_at=r.missing_at,late_at=r.late_at,
   next_check=CASE WHEN lost THEN at_ms+60000 ELSE next_check END WHERE id=r.id;
 IF overdue AND last_sent<at_ms-86400000
   AND (CASE WHEN lost THEN r.missing_at ELSE r.unfit_at END)<=at_ms-3600000 THEN
   PERFORM jobs.area_clear(c,r,at_ms);
   RETURN NULL;
 END IF;
 IF lost THEN RETURN NULL; END IF;
 IF r.stopped IS NOT NULL AND open_count=0 THEN
   PERFORM jobs.area_close(c,r,jobs.area_outcome(c,r));
   RETURN NULL;
 END IF;
 sending:=r.stopped IS NULL AND r.unfit_at IS NULL AND r.sent_index<c.units_per_run
   AND open_count<jobs.area_window() AND coalesce(r.send_after,0)<=at_ms;
 IF NOT sending AND open_count=0 THEN
   UPDATE jobs.area_run SET next_check=greatest(send_after,at_ms+1000) WHERE id=r.id;
   RETURN NULL;
 END IF;
 UPDATE jobs.area_run SET lease=token,lease_until=at_ms+120000 WHERE id=r.id;
 RETURN jsonb_build_object('run',r.id,'config',c.config,'domain',(SELECT domain FROM app.workspace WHERE id=w),
   'acceptedAt',r.accepted_at,'units',c.units_per_run,
   'maximumUsd',coalesce(c.quoted_external_usd,trim_scale(jobs.area_usd(c))::text),
   'unitUsd',c.approved_rates->>('serp'||(c.config->>'depth')))
   ||CASE WHEN sending THEN jsonb_build_object('phase','send','index',r.sent_index)
     ELSE jsonb_build_object('phase','collect','index',r.position_index,'sentAt',b.sent_at,'tickets',b.tickets,
       'tags',b.tags,'answers',r.answers,'polled',r.polled,'pollStart',r.poll_start,
       'overdue',overdue,'aged',b.sent_at<=at_ms-3600000,'closable',jobs.area_closable(c,r)) END;
$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$shallow int; final_state text; vals jsonb;$old$,
   $new$shallow int; vals jsonb;
 unit numeric; open_count int; sending boolean; front boolean; overdue boolean;$new$),
  -- A step names the batch it is about: the next one to send or one of those still open.
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$
   AND position_index=first_unit_index FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO b FROM jobs.area_batch WHERE run_id=rid AND first_unit=r.position_index;
 n:=least(100,c.points_count-r.position_index%c.points_count);
$old$,
   $new$ FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO b FROM jobs.area_batch WHERE run_id=rid AND first_unit=first_unit_index;
 SELECT count(*) INTO open_count FROM jobs.area_batch WHERE run_id=rid AND first_unit>=r.position_index;
 sending:=b.run_id IS NULL AND first_unit_index=r.sent_index AND r.sent_index<c.units_per_run;
 front:=b.run_id IS NOT NULL AND first_unit_index=r.position_index;
 IF NOT sending AND (b.run_id IS NULL OR first_unit_index<r.position_index) THEN RETURN false; END IF;
 overdue:=coalesce(r.late_at<=at_ms-3600000,false);
 unit:=(c.approved_rates->>('serp'||(c.config->>'depth')))::numeric;
 n:=least(100,c.points_count-first_unit_index%c.points_count);
$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$cost_usd=invoice WHERE run_id=rid AND first_unit=r.position_index;
   UPDATE jobs.area_run SET usd=usd+invoice WHERE id=rid;$old$,
   $new$cost_usd=invoice WHERE run_id=rid AND first_unit=first_unit_index;
   UPDATE jobs.area_run SET usd=usd+invoice,lease=NULL,lease_until=NULL,next_check=at_ms WHERE id=rid;$new$),
  -- Every step gives the lease back, except those that belong to a request on its way.
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$ IF action_name='unbought' THEN
   IF b.run_id IS NULL OR b.tickets IS NOT NULL OR NOT EXISTS(SELECT FROM billing.connect_order o
     WHERE o.id=rid AND o.source='area' AND o.state='open') THEN RETURN false; END IF;
   DELETE FROM jobs.area_batch WHERE run_id=rid AND first_unit=r.position_index;
   PERFORM jobs.area_close(c,r,CASE WHEN cardinality(r.documents)>0 THEN 'partial' ELSE 'failed' END);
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
 IF r.approval_hash<>c.approval_hash THEN RETURN false; END IF;
 IF (b.run_id IS NOT NULL AND action_name IN ('check','advance')) IS NOT TRUE
    AND jobs.area_denial(c,c.approved_rates,at_ms) IS NOT NULL THEN RETURN false; END IF;
 IF action_name='check' THEN RETURN true; END IF;
 IF action_name='resend' THEN
   RETURN b.run_id IS NOT NULL AND b.tickets IS NULL AND NOT jobs.area_closed(c)
     AND at_ms/86400000=r.accepted_at/86400000;
 END IF;
$old$,
   $new$ -- The answer to a request got lost. The receipt is looked up once the batch is in front.
 IF action_name='sent' THEN
   IF sending OR b.tickets IS NOT NULL THEN RETURN false; END IF;
   UPDATE jobs.area_run SET lease=NULL,lease_until=NULL,next_check=at_ms WHERE id=rid;
   RETURN true;
 END IF;
 IF action_name='unfit' THEN
   IF NOT front THEN RETURN false; END IF;
   UPDATE jobs.area_run SET unfit_at=coalesce(unfit_at,at_ms),lease=NULL,lease_until=NULL,next_check=at_ms+60000 WHERE id=rid;
   RETURN true;
 END IF;
 IF action_name='wait' AND sending THEN
   IF payload IS NOT NULL THEN RETURN false; END IF;
   UPDATE jobs.area_run SET send_after=at_ms+60000,next_check=CASE WHEN open_count=0 THEN at_ms+60000 ELSE at_ms END,
     lease=NULL,lease_until=NULL WHERE id=rid;
   RETURN true;
 END IF;
 IF action_name='wait' THEN
   IF NOT front OR payload IS NOT NULL AND (b.tickets IS NULL OR jsonb_array_length(payload->'polled') IS DISTINCT FROM n
     OR ((payload->>'next')::int BETWEEN 0 AND n-1) IS NOT TRUE
     OR payload->'abandoned'='true'::jsonb AND NOT overdue OR octet_length(payload::text)>1100000) THEN RETURN false; END IF;
   UPDATE jobs.area_run SET next_check=at_ms+CASE WHEN b.tickets IS NULL THEN 60000 ELSE 10000 END,
     polled=coalesce(payload->'polled',polled),poll_start=coalesce((payload->>'next')::int,0),
     unfit_at=NULL,lease=NULL,lease_until=NULL WHERE id=rid;
   RETURN true;
 END IF;
 -- Nothing new goes out anymore. What is open is still collected.
 IF action_name='stop' THEN
   IF NOT sending THEN RETURN false; END IF;
   UPDATE jobs.area_run SET stopped=coalesce(stopped,'rates'),lease=NULL,lease_until=NULL,next_check=at_ms WHERE id=rid
     RETURNING * INTO r;
   UPDATE jobs.area_schedule SET state='blocked',reason='rates',next_at=NULL,version=version+1,updated_at=at_ms
     WHERE id=sid AND state='active';
   IF open_count=0 THEN PERFORM jobs.area_close(c,r,jobs.area_outcome(c,r)); END IF;
   RETURN true;
 END IF;
 -- For a sent batch the check only confirms that this pass still holds the run.
 IF action_name='check' AND NOT sending THEN RETURN true; END IF;
 IF r.approval_hash<>c.approval_hash THEN RETURN false; END IF;
 IF action_name IN ('check','resend','intent') AND (r.stopped IS NOT NULL OR at_ms/86400000<>r.accepted_at/86400000
   OR jobs.area_denial(c,c.approved_rates,at_ms) IS NOT NULL OR jobs.area_closed(c)) THEN RETURN false; END IF;
 IF action_name='resend' THEN RETURN NOT sending AND b.tickets IS NULL; END IF;
 IF action_name IN ('check','intent') AND (NOT sending OR open_count>=jobs.area_window()) THEN RETURN false; END IF;
 IF action_name='check' THEN RETURN true; END IF;
$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$   IF jobs.area_closed(c) OR b.run_id IS NOT NULL OR at_ms/86400000<>r.accepted_at/86400000 OR (jsonb_array_length(payload)=n) IS NOT TRUE
     OR r.usd+n*(c.approved_rates->>('serp'||(c.config->>'depth')))::numeric>coalesce(c.quoted_external_usd::numeric,jobs.area_usd(c))
$old$,
   $new$   -- Batches without a receipt count with their highest price.
   IF (jsonb_array_length(payload)=n) IS NOT TRUE
     OR (SELECT coalesce(sum(coalesce(x.cost_usd,jsonb_array_length(x.tags)*unit)),0) FROM jobs.area_batch x WHERE x.run_id=rid)
       +n*unit>coalesce(c.quoted_external_usd::numeric,jobs.area_usd(c))
$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$VALUES(rid,r.position_index,at_ms,payload);$old$,
   $new$VALUES(rid,first_unit_index,at_ms,payload);
   UPDATE jobs.area_run SET sent_index=sent_index+n WHERE id=rid;$new$),
  -- A batch without a receipt no longer holds the others up. Its points stay empty.
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$ IF action_name IS DISTINCT FROM 'advance' OR b.tickets IS NULL THEN RETURN false; END IF;
$old$,
   $new$ IF NOT front THEN RETURN false; END IF;
 IF action_name='skip' AND b.tickets IS NULL THEN
   -- Only an order that Crawl Foundry closed proves that nothing was bought. A receipt
   -- that is missing from a complete list is given up after an hour, any other one when overdue.
   IF (CASE payload->>'result' WHEN 'unbought' THEN jobs.area_closable(c,r)
         AND EXISTS(SELECT FROM billing.connect_order o WHERE o.id=rid AND o.source='area')
       WHEN 'missing' THEN b.sent_at<=at_ms-3600000 WHEN 'unread' THEN overdue END) IS NOT TRUE THEN RETURN false; END IF;
   invoice:=CASE WHEN payload->>'result'='unbought' THEN 0 ELSE n*unit END;
   SELECT jsonb_agg('null'::jsonb) INTO vals FROM generate_series(1,n);
 ELSIF action_name='advance' AND b.tickets IS NOT NULL THEN
 IF payload->'abandoned'='true'::jsonb AND NOT overdue THEN RETURN false; END IF;
$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$ SELECT count(*) FILTER(WHERE p='null'::jsonb),
   count(*) FILTER(WHERE jsonb_array_length(p->'urls')<(c.config->>'depth')::int)
 INTO lost,shallow FROM jsonb_array_elements(vals) p;
$old$,
   $new$ ELSE RETURN false; END IF;
 SELECT count(*) FILTER(WHERE p='null'::jsonb),
   count(*) FILTER(WHERE jsonb_array_length(p->'urls')<(c.config->>'depth')::int)
 INTO lost,shallow FROM jsonb_array_elements(vals) p;
$new$),
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$ UPDATE jobs.area_batch SET cost_usd=invoice,confirmed_usd=payload->'confirmed' WHERE run_id=rid AND first_unit=r.position_index;
 UPDATE jobs.area_run SET answers=r.answers,polled='[]',poll_start=0,documents=r.documents,missing=missing+lost,
   incomplete=incomplete+shallow,usd=usd-b.cost_usd+invoice,
   position_index=position_index+n,lease_until=NULL,lease=NULL,next_check=at_ms
   WHERE id=rid RETURNING * INTO r;
 IF r.position_index=c.units_per_run THEN
   final_state:=CASE WHEN r.missing+r.incomplete=0 THEN 'ready' WHEN r.missing=c.units_per_run THEN 'failed' ELSE 'partial' END;
   PERFORM jobs.area_close(c,r,final_state);
 END IF;
$old$,
   $new$ UPDATE jobs.area_batch SET cost_usd=invoice,confirmed_usd=CASE WHEN action_name='advance' THEN payload->'confirmed' END,
   skipped_at=CASE WHEN action_name='skip' THEN at_ms END WHERE run_id=rid AND first_unit=r.position_index;
 UPDATE jobs.area_run SET answers=r.answers,polled='[]',poll_start=0,documents=r.documents,missing=missing+lost,
   incomplete=incomplete+shallow,usd=usd-coalesce(b.cost_usd,0)+invoice,late_at=NULL,unfit_at=NULL,
   position_index=position_index+n,lease_until=NULL,lease=NULL,next_check=at_ms
   WHERE id=rid RETURNING * INTO r;
 IF r.position_index=c.units_per_run OR r.stopped IS NOT NULL AND r.position_index=r.sent_index THEN
   PERFORM jobs.area_close(c,r,jobs.area_outcome(c,r));
 END IF;
$new$),
  -- The other runs are counted once per call, not once per schedule.
  ('jobs.area_due(uuid,uuid)',$old$AND jobs.area_fits_day(c,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)$old$,
   $new$AND jobs.area_fits_day(c,floor(extract(epoch FROM statement_timestamp())*1000)::bigint,(SELECT jobs.area_waiting()))$new$),
  -- The customer never pays for a batch without a receipt.
  ('jobs.area_delivered_usd(jobs.area_run,integer)',$old$WHERE b.run_id=r.id AND$old$,
   $new$WHERE b.run_id=r.id AND b.tickets IS NOT NULL AND$new$),
  -- A skipped batch keeps the invoice open with its highest price instead of making it invalid.
  ('jobs.area_effective_invoice(jobs.area_run)',$old$coalesce(b.confirmed_usd->>(t.n::int-1),a.cost_usd::text) AS usd,$old$,
   $new$CASE WHEN b.skipped_at IS NULL THEN coalesce(b.confirmed_usd->>(t.n::int-1),a.cost_usd::text)
       WHEN b.cost_usd=0 THEN '0' END AS usd,b.skipped_at IS NOT NULL AS skipped,$new$),
  ('jobs.area_effective_invoice(jobs.area_run)',$old$coalesce(b.confirmed_usd->>(t.n::int-1),t.item->>'costUsd')::numeric AS bound$old$,
   $new$CASE WHEN b.skipped_at IS NULL THEN coalesce(b.confirmed_usd->>(t.n::int-1),t.item->>'costUsd')::numeric ELSE b.cost_usd END AS bound$new$),
  ('jobs.area_effective_invoice(jobs.area_run)',$old$'batchUsd',total::text,'base','0')),$old$,
   $new$'batchUsd',total::text,'base','0')) FILTER(WHERE NOT skipped),$new$),
  ('jobs.area_effective_invoice(jobs.area_run)',$old$bool_and(copies=1 AND aligned AND original=exposure AND$old$,
   $new$bool_and(original=exposure AND (skipped OR copies=1 AND aligned AND$new$),
  ('jobs.area_effective_invoice(jobs.area_run)',$old$usd::numeric<=submitted)))$old$,
   $new$usd::numeric<=submitted))))$new$),
  -- An order through Crawl Foundry is closed after its run and hands out nothing anymore.
  ('jobs.lock_area_redelivery(uuid,uuid,uuid,jsonb,uuid)',$old$AND jobs.area_denial(c,card,at_ms) IS NULL$old$,
   $new$AND jobs.area_denial(c,card,at_ms) IS NULL
   AND NOT EXISTS(SELECT FROM billing.connect_order o WHERE o.id=rid)$new$),
  -- A schedule cannot be changed while its run is open. Until when is known once nothing new goes out.
  ('jobs.area_schedule_summary(jobs.area_schedule,bigint)',$old$'canResume',(c.state$old$,
   $new$'running',(SELECT jsonb_build_object('collecting',x.collecting,'until',CASE WHEN x.collecting THEN x.until END)
     FROM jobs.area_run r CROSS JOIN LATERAL (SELECT r.stopped IS NOT NULL OR r.sent_index=c.units_per_run AS collecting,
       coalesce(max(b.sent_at),r.accepted_at)+86400000+3600000*count(b.run_id) AS until
       FROM jobs.area_batch b WHERE b.run_id=r.id AND b.first_unit>=r.position_index) x
     WHERE r.schedule_id=c.id AND r.state='running'),
   'canResume',(NOT EXISTS(SELECT FROM jobs.area_run r WHERE r.schedule_id=c.id AND r.state='running') AND c.state$new$),
  ('jobs.area_schedule_summary(jobs.area_schedule,bigint)',$old$'canEdit',(c.state$old$,
   $new$'canEdit',(NOT EXISTS(SELECT FROM jobs.area_run r WHERE r.schedule_id=c.id AND r.state='running') AND c.state$new$),
  -- Kept apart so that the step stays within the size a function may have.
  ('jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)',$old$ IF b.confirmed_usd IS NOT NULL OR jsonb_array_length(payload->'confirmed') IS DISTINCT FROM n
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
$old$,
   $new$ IF NOT jobs.area_receipts(b,payload,n,unit) THEN RETURN false; END IF;
$new$)
 ) steps(target,prior,replacement) LOOP
   source:=coalesce(sources->>step.target,replace(pg_get_functiondef(step.target::regprocedure),E'\r\n',E'\n'));
   IF cardinality(string_to_array(source,step.prior))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of %: %',step.target,step.prior;
   END IF;
   sources:=sources||jsonb_build_object(step.target,replace(source,step.prior,step.replacement));
 END LOOP;
 -- Every function changes once with all of its steps. One step alone is no valid function.
 FOR source IN SELECT value FROM jsonb_each_text(sources) LOOP EXECUTE source; END LOOP;
END $change$;
