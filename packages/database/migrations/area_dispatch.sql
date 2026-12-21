-- Local tracking only uses the direct account. Save the actual profile with
-- the interactive approval. A previous amount alone cannot identify a payer.
ALTER TABLE jobs.area_schedule ADD COLUMN approved_rates jsonb;
ALTER TABLE jobs.area_schedule ADD COLUMN approved_points jsonb;
ALTER TABLE jobs.area_schedule ADD COLUMN provider_grant uuid;
UPDATE jobs.area_schedule SET state='blocked',reason='rates',next_at=NULL,version=version+1
 WHERE state='active' AND simulated IS FALSE;

-- No task delivery can authorize a second purchase. An intent without a
-- receipt permits lookup by the original tags only. Temporary results belong
-- to one keyword/device at a time and are discarded on publication.
CREATE TABLE jobs.area_run (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 schedule_id uuid NOT NULL,
 workspace_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 epoch uuid NOT NULL,
 approval_hash text NOT NULL,
 slot_at bigint NOT NULL,
 accepted_at bigint NOT NULL,
 maximum_cents int NOT NULL CHECK(maximum_cents>=0),
 cost_cents int,
 usd numeric NOT NULL DEFAULT 0,
 holds jsonb NOT NULL DEFAULT '[]',
 state text NOT NULL DEFAULT 'running' CHECK(state IN ('running','ready','partial','failed','unresolved')),
 lease uuid, lease_until bigint, next_check bigint NOT NULL,
 position_index integer NOT NULL DEFAULT 0,
 missing integer NOT NULL DEFAULT 0,
 incomplete integer NOT NULL DEFAULT 0,
 documents uuid[] NOT NULL DEFAULT '{}',
 answers jsonb NOT NULL DEFAULT '[]',
 polled jsonb NOT NULL DEFAULT '[]',
 poll_start integer NOT NULL DEFAULT 0,
 UNIQUE(schedule_id,slot_at)
);
CREATE UNIQUE INDEX one_open_area_run ON jobs.area_run(schedule_id) WHERE state='running';
CREATE INDEX area_open ON jobs.area_run(next_check) WHERE state='running';
CREATE INDEX area_spend ON jobs.area_run(accepted_at);
CREATE TABLE jobs.area_batch (
 run_id uuid NOT NULL REFERENCES jobs.area_run(id),
 first_unit integer NOT NULL,
 sent_at bigint NOT NULL,
 tags jsonb NOT NULL CHECK(jsonb_array_length(tags) BETWEEN 1 AND 100),
 tickets jsonb,
 cost_usd numeric,
 PRIMARY KEY(run_id,first_unit)
);
ALTER TABLE jobs.area_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.area_run FORCE ROW LEVEL SECURITY;
ALTER TABLE jobs.area_batch ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.area_batch FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.area_run TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON jobs.area_batch TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON jobs.area_run,jobs.area_batch FROM PUBLIC,cf_app,cf_worker;

ALTER FUNCTION jobs.change_area_schedule(uuid,jsonb,jsonb) RENAME TO edit_area_schedule;
REVOKE ALL ON FUNCTION jobs.edit_area_schedule(uuid,jsonb,jsonb) FROM PUBLIC,cf_app,cf_worker;
CREATE FUNCTION jobs.change_area_schedule(w uuid,cmd jsonb,pricing jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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
     provider_grant=(SELECT grant_id FROM app.provider_setting WHERE kind='dataforseo')
   WHERE id=(result#>>'{item,id}')::uuid AND workspace_id=w;
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION jobs.change_area_schedule(uuid,jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.change_area_schedule(uuid,jsonb,jsonb) TO cf_app;

-- Keep the existing purchase budgets shared with ordinary keyword and market
-- orders. A direct operator pays its own supplier, never the platform wallet.
ALTER FUNCTION billing.direct_remaining_workspace(uuid,uuid,uuid,bigint,bigint) RENAME TO remaining_before_area;
CREATE FUNCTION billing.direct_remaining_workspace(w uuid,team uuid,customer uuid,cap bigint,at_ms bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT greatest(0,billing.remaining_before_area(w,team,customer,cap,at_ms)
   -coalesce(sum(coalesce(cost_cents,maximum_cents)),0))::bigint
 FROM jobs.area_run WHERE workspace_id=w AND organization_id=team AND customer_id=customer
 AND (accepted_at/86400000=at_ms/86400000 OR cost_cents IS NULL)
$$;
ALTER FUNCTION billing.installation_direct_spent(bigint) RENAME TO spent_before_area;
CREATE FUNCTION billing.installation_direct_spent(from_ms bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.spent_before_area(from_ms)+coalesce(sum(coalesce(cost_cents,maximum_cents)),0)
 FROM jobs.area_run WHERE accepted_at>=from_ms OR cost_cents IS NULL
$$;
REVOKE ALL ON FUNCTION billing.direct_remaining_workspace(uuid,uuid,uuid,bigint,bigint),
 billing.installation_direct_spent(bigint) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION jobs.area_due(w uuid,team uuid) RETURNS TABLE(id uuid,workspace_id uuid,organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.id,c.workspace_id,c.organization_id FROM jobs.area_schedule c
 LEFT JOIN jobs.area_run r ON r.schedule_id=c.id AND r.state='running'
 WHERE session_user='cf_worker' AND app.ready() AND c.epoch=app.config('epoch')::uuid
   AND (w IS NULL AND team IS NULL OR c.workspace_id=w AND c.organization_id=team)
   AND c.simulated IS FALSE AND (r.id IS NOT NULL OR c.state='active')
   AND coalesce(r.lease_until,0)<=extract(epoch FROM statement_timestamp())*1000
   AND coalesce(r.next_check,c.next_at)<=extract(epoch FROM statement_timestamp())*1000
 ORDER BY coalesce(r.next_check,c.next_at),c.id LIMIT 20
$$;

CREATE FUNCTION jobs.area_lock(sid uuid,w uuid,team uuid) RETURNS jobs.area_schedule
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE c jobs.area_schedule;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO c FROM jobs.area_schedule WHERE id=sid AND workspace_id=w AND organization_id=team
   AND epoch=app.config('epoch')::uuid AND simulated IS FALSE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,c.customer_id,c.actor);
 SELECT * INTO c FROM jobs.area_schedule WHERE id=sid AND workspace_id=w AND organization_id=team
   AND epoch=app.config('epoch')::uuid AND simulated IS FALSE FOR UPDATE;
 RETURN c;
END $$;

CREATE FUNCTION jobs.area_denial(c jobs.area_schedule,card jsonb,at_ms bigint)
RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE price numeric; exposure bigint;
BEGIN
 IF c.state NOT IN ('active','complete') OR c.approval_hash IS NULL OR
   jobs.area_schedule_authorized(c.actor,c.workspace_id,c.access_stamp,c.modules_stamp,c.customer_id,c.organization_id,c.epoch)
     IS NOT TRUE THEN RETURN 'permission'; END IF;
 IF jsonb_array_length(c.approved_points) IS DISTINCT FROM c.points_count
   OR c.units_per_run<>c.points_count*jsonb_array_length(c.config->'keywords')*jsonb_array_length(c.config->'devices')
 THEN RETURN 'selection'; END IF;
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
END $$;

CREATE FUNCTION jobs.area_admit(c jobs.area_schedule,at_ms bigint) RETURNS jobs.area_run
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.area_run; b billing.budget; bucket text; reservations jsonb:='[]';
 amount int:=ceil(c.quoted_external_usd::numeric*(c.approved_rates->>'eurPerUsd')::numeric*100);
BEGIN
 IF billing.direct_remaining(c.workspace_id,c.organization_id,c.customer_id,
     (c.approved_rates->>'riskLimitCents')::bigint,at_ms)<amount THEN RETURN NULL; END IF;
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
 UPDATE jobs.area_schedule SET admitted=admitted+1,state=CASE WHEN admitted+1=maximum_runs THEN 'complete' ELSE 'active' END,
   next_at=CASE WHEN admitted+1<maximum_runs THEN jobs.campaign_after(first_at,cadence,at_ms) END,
   version=version+1,updated_at=at_ms WHERE id=c.id;
 RETURN r;
EXCEPTION WHEN check_violation THEN RETURN NULL;
END $$;

CREATE FUNCTION jobs.area_close(c jobs.area_schedule,r jobs.area_run,outcome text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE charged integer:=ceil(r.usd*(c.approved_rates->>'eurPerUsd')::numeric*100);
BEGIN
 IF outcome='unresolved' THEN charged:=NULL; END IF;
 UPDATE billing.counter x SET reserved=reserved-r.maximum_cents,
   consumed=least(2147483647,consumed::bigint+coalesce(charged,r.maximum_cents))
 FROM jsonb_array_elements(r.holds) h WHERE x.budget=(h->>'id')::uuid AND x."window"=h->>'bucket';
 UPDATE jobs.area_run SET state=outcome,cost_cents=charged,lease=NULL,lease_until=NULL,answers='[]',polled='[]'
 WHERE id=r.id AND state='running';
 UPDATE app.workspace SET revision=revision+1 WHERE id=c.workspace_id AND organization_id=c.organization_id;
 PERFORM pg_notify('cf_changes','');
END $$;

CREATE FUNCTION jobs.area_claim(sid uuid,w uuid,team uuid,token uuid,card jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c jobs.area_schedule:=jobs.area_lock(sid,w,team); r jobs.area_run; b jobs.area_batch;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); denial text;
BEGIN
 IF c.id IS NULL OR token IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO r FROM jobs.area_run WHERE schedule_id=sid AND state='running' FOR UPDATE;
 IF r.id IS NULL THEN
   IF c.state<>'active' OR c.next_at>at_ms OR c.admitted>=c.maximum_runs THEN RETURN NULL; END IF;
 ELSIF r.lease_until>at_ms OR r.next_check>at_ms THEN RETURN NULL; END IF;
 denial:=jobs.area_denial(c,card,at_ms);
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
   'units',c.units_per_run,'maximumUsd',c.quoted_external_usd);
END $$;

-- Only the current lease may create an intent, record its matching receipts
-- or append points. Repeated and stale calls return false without side effects.
CREATE FUNCTION jobs.area_step(sid uuid,w uuid,team uuid,rid uuid,token uuid,first_unit_index integer,
 action_name text,payload jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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
   IF b.run_id IS NOT NULL OR at_ms/86400000<>r.accepted_at/86400000 OR (jsonb_array_length(payload)=n) IS NOT TRUE
     OR r.usd+n*(c.approved_rates->>('serp'||(c.config->>'depth')))::numeric>c.quoted_external_usd::numeric
     OR EXISTS(SELECT FROM jsonb_array_elements_text(payload) t WHERE t IS NULL OR t !~ '^[a-f0-9]{64}$')
     OR (SELECT count(DISTINCT t) FROM jsonb_array_elements_text(payload) t)<>n THEN RETURN false; END IF;
   INSERT INTO jobs.area_batch(run_id,first_unit,sent_at,tags) VALUES(rid,r.position_index,at_ms,payload);
   RETURN true;
 END IF;
 IF action_name IS DISTINCT FROM 'advance' OR b.tickets IS NULL THEN RETURN false; END IF;
 -- GET can repeat or correct a POST price. Count each task once.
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
 UPDATE jobs.area_batch SET cost_usd=invoice WHERE run_id=rid AND first_unit=r.position_index;
 UPDATE jobs.area_run SET answers=r.answers,polled='[]',poll_start=0,documents=r.documents,missing=missing+lost,
   incomplete=incomplete+shallow,usd=usd-b.cost_usd+invoice,
   position_index=position_index+n,lease_until=NULL,lease=NULL,next_check=at_ms
   WHERE id=rid RETURNING * INTO r;
 IF r.position_index=c.units_per_run THEN
   final_state:=CASE WHEN r.missing+r.incomplete=0 THEN 'ready' WHEN r.missing=c.units_per_run THEN 'failed' ELSE 'partial' END;
   PERFORM jobs.area_close(c,r,final_state);
 END IF;
 RETURN true;
END $$;

REVOKE ALL ON FUNCTION jobs.area_due(uuid,uuid),jobs.area_lock(uuid,uuid,uuid),
 jobs.area_denial(jobs.area_schedule,jsonb,bigint),jobs.area_admit(jobs.area_schedule,bigint),
 jobs.area_close(jobs.area_schedule,jobs.area_run,text),jobs.area_claim(uuid,uuid,uuid,uuid,jsonb),
 jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.area_due(uuid,uuid),jobs.area_claim(uuid,uuid,uuid,uuid,jsonb),
 jobs.area_step(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb) TO cf_worker;
