-- A ranking that suddenly disappears is held back and measured once more before
-- it counts as lost (docs/rankings-read.md). A held back measurement never
-- reaches data.keyword_reading. History, daily values, totals and alerts stay as
-- they are, the customer keeps the old position with a note.
--
-- States: shallow = the list did not reach the old position, nothing is known.
-- checking = the second measurement runs. open = the next regular measurement
-- decides. refuted and confirmed end the case.
CREATE TABLE data.rank_doubt (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 keyword_id uuid NOT NULL,
 profile text NOT NULL CHECK (profile ~ '^[0-9a-f]{64}$'),
 order_id uuid NOT NULL,
 observed_at bigint NOT NULL,
 depth integer NOT NULL CHECK (depth BETWEEN 1 AND 100),
 hits integer NOT NULL CHECK (hits BETWEEN 0 AND 100),
 before_position integer NOT NULL CHECK (before_position BETWEEN 1 AND 100),
 before_at bigint NOT NULL,
 value jsonb NOT NULL,
 state text NOT NULL CHECK (state IN ('shallow','checking','open','refuted','confirmed')),
 recheck_order_id uuid,
 decided_order_id uuid,
 decided_at bigint,
 CONSTRAINT rank_doubt_decided CHECK ((state IN ('refuted','confirmed'))=(decided_at IS NOT NULL)),
 CONSTRAINT rank_doubt_checking CHECK (state<>'checking' OR recheck_order_id IS NOT NULL),
 CONSTRAINT rank_doubt_once UNIQUE (order_id,keyword_id),
 CONSTRAINT rank_doubt_keyword FOREIGN KEY (workspace_id,keyword_id)
   REFERENCES data.keyword(workspace_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX rank_doubt_open ON data.rank_doubt(workspace_id,keyword_id,profile)
 WHERE state IN ('checking','open');
CREATE INDEX rank_doubt_series ON data.rank_doubt(workspace_id,keyword_id,profile,observed_at DESC);
CREATE INDEX rank_doubt_recheck ON data.rank_doubt(recheck_order_id) WHERE recheck_order_id IS NOT NULL;
CREATE INDEX rank_doubt_decision ON data.rank_doubt(decided_order_id) WHERE decided_order_id IS NOT NULL;
ALTER TABLE data.rank_doubt ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.rank_doubt FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.rank_doubt TO cf_migrate USING (true) WITH CHECK (true);
-- The same rights as the measurements of that order.
CREATE POLICY rank_read ON data.rank_doubt FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) AND profile=(SELECT data.rank_profile())
   AND jobs.keyword_readable(workspace_id,order_id));
GRANT SELECT ON data.rank_doubt TO cf_app;

-- A second measurement names the order it verifies. UNIQUE allows one per order.
ALTER TABLE jobs.keyword_order ADD COLUMN verifies uuid UNIQUE REFERENCES jobs.keyword_order(id);

-- ---- What a measurement proves ---------------------------------------------

-- The position the customer sees: the newest one, unless a later list reached it
-- without the website or its loss is confirmed. Imported positions count too.
CREATE FUNCTION data.rank_standing(w uuid,term uuid,key_hash text,until_ms bigint)
RETURNS TABLE("position" integer,observed_at bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT p."position"::integer,p.observed_at FROM (
   SELECT x."position",x.observed_at FROM data.rank_point x
   WHERE x.workspace_id=w AND x.keyword_id=term AND x.profile IN ('',key_hash) AND x."position" IS NOT NULL
     AND x.observed_at<=until_ms
   ORDER BY x.day DESC,x.observed_at DESC,x.profile DESC LIMIT 1) p
 WHERE NOT EXISTS(SELECT FROM data.rank_point x WHERE x.workspace_id=w AND x.keyword_id=term
     AND x.profile IN ('',key_hash) AND x."position" IS NULL AND x.observed_at>p.observed_at
     AND x.observed_at<=until_ms AND x.results>=p."position")
   AND NOT EXISTS(SELECT FROM data.rank_doubt d WHERE d.workspace_id=w AND d.keyword_id=term
     AND d.profile=key_hash AND d.state='confirmed' AND d.before_at>=p.observed_at)
$$;

-- A corrected search shows another query. A place without a readable owner
-- could be the website itself. Neither can prove a loss.
CREATE FUNCTION data.rank_unclear(reading jsonb,place integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT reading ? 'searched' OR EXISTS(SELECT FROM jsonb_array_elements_text(
   CASE WHEN jsonb_typeof(reading->'unknown')='array' THEN reading->'unknown' ELSE '[]' END) u
   WHERE u.value::integer<=place)
$$;

-- Every ordered page arrived, only with fewer organic results than places. The
-- same search shows the same list again, so a second purchase would prove nothing.
CREATE FUNCTION data.rank_full_pages(reading jsonb,place integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT reading ? 'whole' AND data.rank_evidence(reading)<place AND NOT data.rank_unclear(reading,place)
$$;

-- An order never looked at places below its depth, whatever else it shows. Only a
-- list that really ended says something about them.
CREATE FUNCTION data.rank_beyond(reading jsonb,place integer,ordered integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT place>ordered AND NOT reading ? 'ended'
$$;

-- Whether the same purchase could decide the case. The paid preview counts the
-- same places, see data.rank_recheck_candidates.
CREATE FUNCTION data.rank_remeasurable(reading jsonb,place integer,ordered integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(place<=ordered AND NOT data.rank_full_pages(reading,place),false)
$$;

-- What a measurement without a position means for the known one.
CREATE FUNCTION data.rank_verdict(reading jsonb,place integer,ordered integer) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN place IS NULL THEN 'store'
   WHEN data.rank_beyond(reading,place,ordered) THEN 'shallow'
   WHEN reading ? 'searched' THEN 'shallow'
   WHEN data.rank_unclear(reading,place) OR data.rank_evidence(reading)>=place
     OR reading ?| ARRAY['ended','whole'] THEN 'doubt'
   ELSE 'shallow' END
$$;

-- Decides one row before it is stored. True: it is held back and counts as
-- delivered. running: the run of a second measurement has not ended yet.
CREATE FUNCTION jobs.withhold_ranking(j jobs.keyword_order,term uuid,seen bigint,reading jsonb,place integer,
 running boolean,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE key_hash text:=jobs.keyword_profile(j); ordered integer:=(j.plan#>>'{quote,depth}')::integer;
 d data.rank_doubt; base record; answer text; newer boolean; proven boolean;
BEGIN
 SELECT * INTO d FROM data.rank_doubt x WHERE x.workspace_id=j.workspace_id AND x.keyword_id=term
   AND x.profile=key_hash AND x.state IN ('checking','open') FOR UPDATE;
 newer:=EXISTS(SELECT FROM data.keyword_reading r WHERE r.workspace_id=j.workspace_id AND r.keyword_id=term
   AND r.kind='serp' AND r.profile=key_hash AND r.observed_at>=seen);
 proven:=d.id IS NOT NULL AND data.rank_evidence(reading)>=d.before_position
   AND NOT data.rank_unclear(reading,d.before_position);

 -- A second measurement speaks only about its own case. Whatever was decided
 -- meanwhile stays. After its run ended it may refute, never confirm: the alert
 -- of that run is already out and the next regular measurement triggers it.
 IF j.verifies IS NOT NULL THEN
   IF newer OR d.id IS NULL OR d.order_id<>j.verifies THEN RETURN true; END IF;
   IF place IS NOT NULL THEN RETURN false; END IF;
   IF proven AND running THEN
     UPDATE data.rank_doubt SET state='confirmed',decided_order_id=j.id,decided_at=at_ms WHERE id=d.id;
     RETURN false;
   END IF;
   UPDATE data.rank_doubt SET state='open' WHERE id=d.id;
   RETURN true;
 END IF;

 -- A position is always stored. data.rank_refute ends the open case.
 IF place IS NOT NULL THEN RETURN false; END IF;
 IF d.id IS NOT NULL AND seen>d.observed_at THEN
   -- A list that ended early or complete pages with few results prove little. A regular
   -- measurement confirms with them from the seventh calendar day (UTC) on, or a real
   -- loss would stay open forever.
   -- None of this counts for a position below the ordered depth.
   IF NOT data.rank_beyond(reading,d.before_position,ordered) AND (proven
       OR (reading ?| ARRAY['ended','whole'] AND NOT data.rank_unclear(reading,d.before_position)
         AND seen/86400000-d.observed_at/86400000>=7)) THEN
     UPDATE data.rank_doubt SET state='confirmed',decided_order_id=j.id,decided_at=at_ms WHERE id=d.id;
     RETURN false;
   END IF;
   answer:='shallow';
   SELECT d.before_position AS "position",d.before_at AS observed_at INTO base;
 ELSE
   SELECT s."position",s.observed_at INTO base FROM data.rank_standing(j.workspace_id,term,key_hash,seen) s;
   answer:=data.rank_verdict(reading,base."position",ordered);
   IF answer='store' THEN RETURN false; END IF;
   -- Late or already in question: worth a note, no second case.
   IF newer OR d.id IS NOT NULL THEN answer:='shallow'; END IF;
 END IF;
 INSERT INTO data.rank_doubt(workspace_id,keyword_id,profile,order_id,observed_at,depth,hits,before_position,before_at,
   value,state)
 VALUES(j.workspace_id,term,key_hash,j.id,seen,(reading->>'depth')::integer,least(100,data.rank_evidence(reading)),
   base."position",base.observed_at,reading-'page',CASE answer WHEN 'doubt' THEN 'open' ELSE 'shallow' END)
 ON CONFLICT ON CONSTRAINT rank_doubt_once DO NOTHING;
 -- The same bound as the measurements themselves.
 DELETE FROM data.rank_doubt x WHERE x.id IN (SELECT o.id FROM data.rank_doubt o
   WHERE o.workspace_id=j.workspace_id AND o.keyword_id=term AND o.profile=key_hash AND o.state NOT IN ('checking','open')
   ORDER BY o.observed_at DESC,o.id OFFSET 364);
 RETURN true;
END $$;

-- Every newer position ends the open case, bought or imported.
CREATE FUNCTION data.rank_refute() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE data.rank_doubt d SET state='refuted',decided_order_id=n.order_id,
   decided_at=floor(extract(epoch FROM clock_timestamp())*1000)::bigint
 FROM (SELECT DISTINCT ON (r.workspace_id,r.keyword_id,r.profile) r.* FROM new_rows r
   WHERE r.kind='serp' AND r."position" IS NOT NULL
   ORDER BY r.workspace_id,r.keyword_id,r.profile,r.observed_at DESC) n
 WHERE d.workspace_id=n.workspace_id AND d.keyword_id=n.keyword_id AND n.profile IN ('',d.profile)
   AND d.state IN ('checking','open') AND (n.observed_at>=d.observed_at OR n.order_id=d.recheck_order_id);
 RETURN NULL;
END $$;
CREATE TRIGGER rank_refute AFTER INSERT ON data.keyword_reading
 REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_refute();

-- A second measurement can end in many ways. What it did not decide stays open.
CREATE FUNCTION jobs.recheck_ended() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE data.rank_doubt SET state='open' WHERE recheck_order_id=NEW.id AND state='checking';
 RETURN NULL;
END $$;
CREATE TRIGGER recheck_ended AFTER UPDATE OF settled_at ON jobs.keyword_order FOR EACH ROW
 WHEN (NEW.verifies IS NOT NULL AND OLD.settled_at IS NULL AND NEW.settled_at IS NOT NULL)
 EXECUTE FUNCTION jobs.recheck_ended();

-- ---- Publishing ------------------------------------------------------------

-- The rows of a result that belong to the order and may be published.
CREATE FUNCTION jobs.keyword_proposals(j jobs.keyword_order,rows_json jsonb,at_ms bigint)
RETURNS TABLE(id uuid,unit uuid,x jsonb,at_time bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (k->>'id')::uuid,(k->>'unit')::uuid,x,(x->>'observedAt')::bigint
 FROM jsonb_array_elements(j.plan#>'{quote,items}') k JOIN jsonb_array_elements(rows_json) x ON k->>'id'=x->>'id'
 WHERE k->>'unit' IS NOT NULL AND x->>'kind'=CASE WHEN j.plan#>>'{quote,kind}'='metrics' THEN 'metrics' ELSE 'serp' END
   AND (x->>'observedAt')::bigint BETWEEN 946684800000 AND at_ms
   AND (j.plan#>>'{quote,kind}'='metrics' OR x#>>'{value,depth}'=j.plan#>>'{quote,depth}'
     OR (x->'complete'='false'::jsonb AND (x#>>'{value,depth}')::int BETWEEN 1 AND (j.plan#>>'{quote,depth}')::int-1
       AND (x#>>'{value,depth}')::int=data.rank_evidence(x->'value')))
   AND (j.plan#>>'{quote,kind}'<>'tracking' OR (x->>'observedAt')::bigint>=j.sent_at-60000)
$$;

CREATE FUNCTION jobs.withhold_keywords(j jobs.keyword_order,rows_json jsonb,at_ms bigint) RETURNS uuid[]
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE p record; held uuid[]:='{}'; running boolean:=true;
BEGIN
 IF j.plan#>>'{quote,kind}'='metrics' THEN RETURN held; END IF;
 IF j.verifies IS NOT NULL AND j.automation_schedule_id IS NOT NULL THEN
   -- Locked after the website, like jobs.review_tracking_cost. The run cannot end
   -- between this check and the confirmation.
   SELECT r.status='started' INTO running FROM jobs.automation_run r
   WHERE (r.schedule_id,r.slot_at,r.workspace_id,r.organization_id)=
     (j.automation_schedule_id,j.scheduled_at,j.workspace_id,j.organization_id) FOR NO KEY UPDATE;
   running:=coalesce(running,false);
 END IF;
 FOR p IN SELECT * FROM jobs.keyword_proposals(j,rows_json,at_ms) q ORDER BY q.id LOOP
   -- A regular row that is already outdated is dropped as before.
   CONTINUE WHEN j.verifies IS NULL AND EXISTS(SELECT FROM data.keyword_reading r WHERE r.workspace_id=j.workspace_id
     AND r.keyword_id=p.id AND r.kind='serp' AND r.profile=jobs.keyword_profile(j) AND r.observed_at>=p.at_time);
   IF jobs.withhold_ranking(j,p.id,p.at_time,p.x->'value',(p.x->>'position')::integer,running,at_ms) THEN
     held:=held||p.id;
   END IF;
 END LOOP;
 RETURN held;
END $$;

-- The keyword_partial_serp.sql text with the rows of jobs.keyword_proposals.
-- Held back rows are delivered and charged. They change no version.
CREATE OR REPLACE FUNCTION jobs.publish_keywords(j jobs.keyword_order,rows_json jsonb,at_ms bigint)
RETURNS TABLE(delivered int,units int,reduced boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE metric text:=CASE WHEN j.plan#>>'{quote,kind}'='metrics' THEN 'metrics' ELSE 'serp' END;
 profile_key text:=jobs.keyword_profile(j); held uuid[];
BEGIN
 IF jsonb_typeof(rows_json) IS DISTINCT FROM 'array' OR jsonb_array_length(rows_json)>100
    OR jsonb_array_length(rows_json)<>(SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(rows_json))
    THEN RAISE insufficient_privilege; END IF;
 held:=jobs.withhold_keywords(j,rows_json,at_ms);
 RETURN QUERY WITH proposed AS MATERIALIZED (
   SELECT q.id,q.unit,q.x,q.at_time FROM jobs.keyword_proposals(j,rows_json,at_ms) q
 ), repaired AS (
   UPDATE data.keyword_reading r SET order_id=j.id,value=p.x->'value'
   FROM proposed p,jobs.keyword_order prior
   WHERE metric='metrics' AND p.x->>'complete'='true' AND r.workspace_id=j.workspace_id AND r.keyword_id=p.id
     AND r.kind=metric AND r.observed_at=p.at_time AND r.order_id=prior.id AND r.profile=profile_key
     AND prior.workspace_id=j.workspace_id AND prior.organization_id=j.organization_id AND prior.customer_id=j.customer_id
     AND prior.epoch=j.epoch AND prior.scope_key=j.scope_key AND prior.plan#>>'{quote,channel}'=j.plan#>>'{quote,channel}'
     AND prior.state='partial' AND jobs.keyword_unit_state(prior.plan,prior.receipt,p.id)='partial'
     AND NOT EXISTS(SELECT FROM data.keyword_reading newer WHERE newer.workspace_id=r.workspace_id
       AND newer.keyword_id=p.id AND newer.kind=metric AND newer.profile=profile_key AND newer.observed_at>p.at_time)
   RETURNING r.keyword_id
 ), inserted AS (
   INSERT INTO data.keyword_reading (workspace_id,keyword_id,kind,observed_at,source,order_id,value,depth,position,absolute,landing)
   SELECT j.workspace_id,p.id,metric,p.at_time,'provider',j.id,p.x->'value',(p.x#>>'{value,depth}')::int,
      (p.x->>'position')::int,(p.x->>'absolute')::int,p.x->>'landing'
   FROM proposed p WHERE p.id<>ALL(held) AND NOT EXISTS(SELECT FROM data.keyword_reading r
      WHERE r.workspace_id=j.workspace_id AND r.keyword_id=p.id AND r.kind=metric AND r.profile=profile_key
        AND r.observed_at>=p.at_time)
   RETURNING keyword_id
 ), saved AS (
   SELECT keyword_id FROM inserted UNION ALL SELECT keyword_id FROM repaired
 ), advanced AS (
   UPDATE data.keyword k SET updated_at=greatest(at_ms,k.updated_at),version=version+1 FROM saved
    WHERE k.workspace_id=j.workspace_id AND k.id=saved.keyword_id RETURNING k.id
 ), arrived AS (
   SELECT a.id FROM advanced a UNION SELECT h FROM unnest(held) h
 )
 SELECT count(*)::int,(count(DISTINCT p.unit) FILTER (WHERE p.x->>'complete'='true'))::int,
   coalesce(bool_or((p.x->>'reduced')::boolean),false)
 FROM proposed p JOIN arrived a ON a.id=p.id;
END $$;

-- ---- The second measurement ------------------------------------------------

-- Keywords whose shown position lies within the depth of a new measurement and
-- is not in question already. Only they can need a second one. The paid
-- preview names their number. scope and channel come from the price card of the
-- server, also before the first purchase, when no profile is bound to a session yet.
-- The answer holds nothing but IDs of the website's own keywords.
CREATE FUNCTION data.rank_recheck_candidates(w uuid,ids uuid[],scope text,channel text,result_depth integer)
RETURNS TABLE(id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT k.id FROM app.workspace a
 CROSS JOIN LATERAL (SELECT encode(sha256(convert_to(jsonb_build_array(a.organization_id,a.customer_id,
   app.config('epoch')::uuid,scope,channel)::text,'UTF8')),'hex') AS key_hash) p
 JOIN data.keyword k ON k.workspace_id=a.id AND k.id=ANY(ids)
 CROSS JOIN LATERAL data.rank_standing(a.id,k.id,p.key_hash,9223372036854775807) s
 WHERE a.id=w AND CASE session_user
     WHEN 'cf_app' THEN w=app.module_site('keywords',false) AND a.organization_id::text=app.config('org')
     WHEN 'cf_worker' THEN app.ready() ELSE false END
   AND s."position"<=result_depth
   AND NOT EXISTS(SELECT FROM data.rank_doubt d WHERE d.workspace_id=w AND d.keyword_id=k.id
     AND d.profile=p.key_hash AND d.state IN ('checking','open'))
$$;

-- What a scheduled second measurement costs its run: the reserved price until it
-- ends, then the charge. On the operator's own account the commitment.
CREATE FUNCTION jobs.recheck_cost(j jobs.keyword_order) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN j.plan#>>'{quote,channel}'='selfhost' THEN billing.keyword_commitment(j)
   WHEN j.settled_at IS NULL THEN j.price ELSE coalesce(j.charged,0) END::bigint
$$;

-- A second measurement that must not block the next purchase of its keywords:
-- it stays unclear, or its scheduled run is over.
CREATE FUNCTION jobs.recheck_released(j jobs.keyword_order) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT j.verifies IS NOT NULL AND (j.state='unresolved' OR (j.automation_schedule_id IS NOT NULL
   AND NOT EXISTS(SELECT FROM jobs.automation_run r WHERE r.schedule_id=j.automation_schedule_id
     AND r.slot_at=j.scheduled_at AND r.workspace_id=j.workspace_id AND r.organization_id=j.organization_id
     AND r.status='started')))
$$;

-- The buyer confirmed the first order including its second measurement. This is
-- the only consent a second measurement has, so every point is compared.
CREATE FUNCTION jobs.recheck_covered(j jobs.keyword_order) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.keyword_order o CROSS JOIN LATERAL (SELECT o.plan#>'{quote,recheck}' AS share) r
  WHERE o.id=j.verifies AND o.verifies IS NULL AND o.state IN ('completed','partial') AND o.settled_at IS NOT NULL
   AND jsonb_typeof(r.share)='object' AND j.plan#>'{quote,recheck}' IS NULL AND j.plan#>'{quote,protect}'='true'::jsonb
   AND (o.actor,o.workspace_id,o.organization_id,o.customer_id,o.epoch,o.scope_key,o.price_version,o.access_stamp,o.modules_stamp)
     =(j.actor,j.workspace_id,j.organization_id,j.customer_id,j.epoch,j.scope_key,j.price_version,j.access_stamp,j.modules_stamp)
   AND (o.session_hash,o.automation_schedule_id,o.scheduled_at)
     IS NOT DISTINCT FROM (j.session_hash,j.automation_schedule_id,j.scheduled_at)
   AND o.campaign_id IS NULL AND j.campaign_id IS NULL
   AND o.plan#>>'{quote,kind}'=j.plan#>>'{quote,kind}' AND o.plan#>>'{quote,kind}' IN ('serp','tracking')
   AND o.plan#>>'{quote,depth}'=j.plan#>>'{quote,depth}' AND o.plan#>>'{quote,channel}'=j.plan#>>'{quote,channel}'
   AND jsonb_array_length(j.plan->'purchases') BETWEEN 1 AND (r.share->>'quantity')::integer
   AND o.plan->'purchases' @> (j.plan->'purchases')
   AND NOT EXISTS(SELECT FROM jsonb_array_elements(j.plan#>'{quote,items}') i WHERE i->>'unit' IS NULL
     OR NOT EXISTS(SELECT FROM data.rank_doubt d WHERE d.workspace_id=j.workspace_id AND d.order_id=o.id
       AND d.keyword_id=(i->>'id')::uuid AND d.state='open'
       AND data.rank_remeasurable(d.value,d.before_position,(o.plan#>>'{quote,depth}')::integer)))
   AND j.price<=(r.share->>'maximumCents')::integer AND j.price<=o.price-coalesce(o.charged,0)
   AND j.exposure<=(r.share->>'exposureCents')::integer
   AND (j.price>0 OR j.exposure<=o.exposure-billing.keyword_commitment(o)))
$$;

-- The keywords of a just settled order that need a second measurement, the best
-- old position first. The caller still holds the locks of the settlement.
CREATE FUNCTION jobs.recheck_targets(oid uuid,w uuid,team uuid,fence integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',k.id,'phrase',k.phrase,'market',k.market,
     'language',k.language,'device',k.device,'location',nullif(k.location,''),'engine',k.engine,'source',k.source,
     'tracked',k.tracked,'createdAt',k.created_at,'updatedAt',k.updated_at,'version',k.version,
     'topic',NULL,'lists','[]'::jsonb) ORDER BY d.before_position,k.id),'[]')
   FROM jobs.keyword_order j JOIN data.rank_doubt d ON d.order_id=j.id AND d.workspace_id=j.workspace_id AND d.state='open'
     AND data.rank_remeasurable(d.value,d.before_position,(j.plan#>>'{quote,depth}')::integer)
   JOIN data.keyword k ON k.workspace_id=d.workspace_id AND k.id=d.keyword_id
   WHERE j.id=oid AND j.workspace_id=w AND j.organization_id=team AND j.epoch=app.config('epoch')::uuid
     AND j.generation=fence AND j.verifies IS NULL AND j.state IN ('completed','partial') AND j.settled_at IS NOT NULL
     AND j.plan#>'{quote,recheck}' IS NOT NULL AND (j.plan#>>'{quote,kind}'<>'tracking' OR k.tracked));
END $$;

-- Buys the second measurement in the transaction that settled the first one. The
-- caller adds the queue entry. Every refusal rolls all of it back and leaves
-- the case open.
CREATE FUNCTION jobs.spawn_recheck(oid uuid,w uuid,team uuid,fence integer,terms jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.keyword_order; j jobs.keyword_order; q jsonb:=terms->'quote'; at_ms bigint; decision text;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO o FROM jobs.keyword_order WHERE id=oid AND workspace_id=w AND organization_id=team
   AND epoch=app.config('epoch')::uuid AND generation=fence AND verifies IS NULL FOR UPDATE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF NOT FOUND OR (q->>'workspaceId'=w::text AND q->>'organizationId'=team::text
     AND (terms#>>'{rates,validUntil}')::bigint>at_ms AND (q->>'expiresAt')::bigint>at_ms) IS NOT TRUE
   -- A schedule carries its own consent. By hand the ended access of the buyer counts
   -- from the first order on.
   OR (o.automation_schedule_id IS NULL AND jobs.buyer_signed_off(o.actor,o.session_hash,o.accepted_at))
 THEN RAISE EXCEPTION 'Second measurement refused' USING ERRCODE='CF0RS'; END IF;
 PERFORM set_config('cf.actor',o.actor,true),set_config('cf.org',team::text,true),set_config('cf.site',w::text,true);
 INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,access_stamp,
   modules_stamp,scope_key,plan,state,price,price_version,exposure,created_at,expires_at,automation_schedule_id,
   scheduled_at,verifies)
 VALUES((q->>'id')::uuid,w,team,o.customer_id,o.epoch,o.actor,o.session_hash,o.access_stamp,o.modules_stamp,
   terms->>'scope',terms,'quoted',(q->>'maximumCents')::integer,(q->>'priceVersion')::integer,
   (terms->>'exposureCents')::integer,at_ms,(q->>'expiresAt')::bigint,o.automation_schedule_id,o.scheduled_at,o.id)
 RETURNING * INTO j;
 -- The stamps are those of the first order, so a change of rights in between shows.
 IF jobs.recheck_covered(j) IS NOT TRUE OR jobs.keyword_access_valid(j) IS NOT TRUE
   THEN RAISE EXCEPTION 'Second measurement refused' USING ERRCODE='CF0RS'; END IF;
 INSERT INTO jobs.request(organization_id,actor,command,key,hash)
 VALUES(team,'user:'||o.actor,'keyword.order',j.id,
   encode(sha256(convert_to(jsonb_build_array('recheck',o.id,j.id)::text,'UTF8')),'hex'));
 decision:=jobs.reserve_keywords(j,j.id,true,at_ms);
 IF decision IS DISTINCT FROM 'queued' THEN
   RAISE EXCEPTION 'Second measurement refused' USING ERRCODE='CF0RS'; END IF;
 UPDATE data.rank_doubt d SET state='checking',recheck_order_id=j.id
 WHERE d.workspace_id=w AND d.order_id=o.id AND d.state='open'
   AND d.keyword_id IN (SELECT (i->>'id')::uuid FROM jsonb_array_elements(q->'items') i);
END $$;

-- ---- Amounts ---------------------------------------------------------------

-- What the last 24 hours put at risk. An order that held money for a second
-- measurement counts with its real costs once it ended.
CREATE FUNCTION billing.keyword_risk(scope text,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(CASE WHEN o.settled_at IS NOT NULL AND o.state<>'unresolved' AND o.plan#>'{quote,recheck}' IS NOT NULL
     THEN billing.keyword_commitment(o) ELSE greatest(o.exposure,(o.receipt->>'costCents')::bigint) END),0)::bigint
 FROM jobs.keyword_order o WHERE o.scope_key=scope AND o.accepted_at IS NOT NULL
   AND (o.settled_at IS NULL OR o.state='unresolved' OR o.sent_at>=at_ms-86400000)
$$;

-- The part of an open Connect order that is held for its second measurement. The
-- own account counted it, Connect records it with the second order only.
CREATE FUNCTION billing.recheck_withheld(oid uuid,taken integer) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT least((j.plan#>>'{quote,recheck,exposureCents}')::bigint,
     greatest(0,billing.keyword_commitment(j)-taken))
   FROM jobs.keyword_order j WHERE j.id=oid AND j.plan#>'{quote,recheck}' IS NOT NULL
     AND (j.settled_at IS NULL OR j.state='unresolved')),0)::bigint
$$;

-- A finished run books the difference when its second measurement settles later.
CREATE FUNCTION jobs.review_recheck_cost() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.automation_run; delta bigint:=jobs.recheck_cost(NEW)-jobs.recheck_cost(OLD);
BEGIN
 IF delta=0 THEN RETURN NULL; END IF;
 SELECT * INTO r FROM jobs.automation_run
 WHERE (schedule_id,slot_at,workspace_id,organization_id)=
   (NEW.automation_schedule_id,NEW.scheduled_at,NEW.workspace_id,NEW.organization_id) FOR UPDATE;
 IF r.status IN ('completed','failed') THEN
   UPDATE jobs.automation_run SET cost_cents=greatest(0,coalesce(r.cost_cents,0)+delta),
     summary=CASE WHEN r.summary ? 'priceCents'
       THEN jsonb_set(r.summary,'{priceCents}',to_jsonb(greatest(0,coalesce(r.cost_cents,0)+delta))) ELSE r.summary END
   WHERE id=r.id;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER review_recheck_cost AFTER UPDATE OF state,receipt,settled_at,charged ON jobs.keyword_order
 FOR EACH ROW WHEN (NEW.verifies IS NOT NULL AND NEW.automation_schedule_id IS NOT NULL AND OLD.accepted_at IS NOT NULL)
 EXECUTE FUNCTION jobs.review_recheck_cost();
DROP TRIGGER review_tracking_cost ON jobs.keyword_order;
CREATE TRIGGER review_tracking_cost AFTER UPDATE OF state,receipt ON jobs.keyword_order
 FOR EACH ROW WHEN (OLD.automation_schedule_id IS NOT NULL AND OLD.verifies IS NULL AND OLD.state='unresolved'
   AND OLD.plan#>>'{quote,channel}'='selfhost') EXECUTE FUNCTION jobs.review_tracking_cost();

-- ---- Late delivery ---------------------------------------------------------

-- A late list names every place up to its depth, read or unknown, in order.
CREATE FUNCTION data.rank_listing_sound(reading jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.rank_evidence(reading)=(reading->>'depth')::integer
  AND NOT EXISTS(SELECT FROM jsonb_array_elements(reading->'results') e
    WHERE jsonb_typeof(e->'organic') IS DISTINCT FROM 'number' OR data.rank_host(e->>'url') IS NULL
      OR e->>'url' !~ '^https?://[^/@:?#]+([/:?#]|$)')
  AND (SELECT array_agg(p.place ORDER BY p.place) FROM (
      SELECT (e->>'organic')::integer AS place FROM jsonb_array_elements(reading->'results') e
      UNION ALL SELECT u.value::integer FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(reading->'unknown')='array' THEN reading->'unknown' ELSE '[]' END) u) p)
    =ARRAY(SELECT generate_series(1,(reading->>'depth')::integer))
  AND NOT EXISTS(SELECT FROM (SELECT (e->>'organic')::integer AS place,lag((e->>'organic')::integer) OVER (ORDER BY n) AS prior
      FROM jsonb_array_elements(reading->'results') WITH ORDINALITY t(e,n)) o WHERE o.place<=o.prior)
$$;

-- The rows of a late delivery that belong to the order, with the own result.
CREATE FUNCTION jobs.redelivery_proposals(j jobs.keyword_order,items jsonb,at_ms bigint)
RETURNS TABLE(id uuid,observed bigint,reading jsonb,"position" integer,absolute integer,landing text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (x->>'id')::uuid,(x->>'observedAt')::bigint,x->'value',(hit.e->>'organic')::int,(hit.e->>'absolute')::int,
   CASE WHEN hit.e->'cut' IS DISTINCT FROM 'true'::jsonb THEN hit.e->>'url' END
 FROM jsonb_array_elements(items) x
 JOIN jsonb_array_elements(j.receipt->'tickets') t ON t=x->'ticket' AND x->>'id'=t->>'id'
 JOIN jsonb_array_elements(j.plan#>'{quote,items}') i ON i->>'id'=t->>'id' AND i->>'unit'=t->>'id'
 JOIN app.workspace a ON a.id=j.workspace_id
 LEFT JOIN LATERAL (
   SELECT e FROM jsonb_array_elements(x#>'{value,results}') e
   WHERE data.rank_is_own(lower(substring(e->>'url' FROM '^https?://([^/:?#]+)')),a.domain)
   ORDER BY (e->>'organic')::int LIMIT 1
 ) hit ON true
 WHERE j.state IN ('partial','failed')
  AND jobs.keyword_unit_state(j.plan,j.receipt,(t->>'id')::uuid) IN ('failed','partial')
  AND (t->>'costUsd')::numeric>0 AND x->>'kind'='serp'
  AND (x->>'observedAt')::bigint BETWEEN j.sent_at-60000 AND least(j.settled_at+60000,at_ms)
  AND NOT (x->'value' ? 'ended')
  AND (x#>>'{value,depth}')::int BETWEEN 1 AND (j.plan#>>'{quote,depth}')::int
  AND data.rank_listing_sound(x->'value')
  AND NOT EXISTS(SELECT FROM data.keyword_reading r
    WHERE r.workspace_id=j.workspace_id AND r.keyword_id=(x->>'id')::uuid AND r.kind='serp' AND r.profile=jobs.keyword_profile(j)
      AND (r.order_id=j.id OR r.observed_at=(x->>'observedAt')::bigint
        OR r.observed_at<(x->>'observedAt')::bigint-34560000000))
  AND NOT EXISTS(SELECT FROM data.rank_doubt d WHERE d.order_id=j.id AND d.keyword_id=(x->>'id')::uuid)
  AND NOT EXISTS(SELECT FROM data.keyword_reading r
    WHERE r.workspace_id=j.workspace_id AND r.keyword_id=(x->>'id')::uuid AND r.kind='serp'
      AND r.profile=jobs.keyword_profile(j) OFFSET 364)
$$;

-- The keyword_redelivery.sql text. A late result asks the same question as a
-- timely one. It never buys a second measurement.
CREATE OR REPLACE FUNCTION jobs.save_redelivery(oid uuid,w uuid,team uuid,profile text,card jsonb,fence int,items jsonb,proof jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; at_ms bigint; saved int:=0; partials int:=0; adjusted int:=0; p record; running boolean:=true;
BEGIN
 IF fence IS NULL OR jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items)>100
    OR jsonb_typeof(proof) IS DISTINCT FROM 'array' OR jsonb_array_length(proof)>100
    OR jsonb_array_length(items)<>(SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(items))
    THEN RAISE insufficient_privilege; END IF;
 j:=jobs.lock_redelivery(oid,w,team,profile,card,fence);
 IF j.id IS NULL THEN RETURN NULL; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF jsonb_array_length(proof)>0 THEN
   adjusted:=jobs.record_keyword_adjustments(j,proof,at_ms);
 END IF;
 PERFORM FROM data.keyword WHERE workspace_id=w AND id IN (
    SELECT (value->>'id')::uuid FROM jsonb_array_elements(items)) ORDER BY id FOR UPDATE;
 FOR p IN SELECT * FROM jobs.redelivery_proposals(j,items,at_ms) q ORDER BY q.id LOOP
   IF NOT jobs.withhold_ranking(j,p.id,p.observed,p.reading,p."position",running,at_ms) THEN
     INSERT INTO data.keyword_reading (workspace_id,keyword_id,kind,observed_at,source,order_id,value,depth,position,absolute,landing)
     VALUES (w,p.id,'serp',p.observed,'provider',oid,p.reading,(p.reading->>'depth')::int,p."position",p.absolute,p.landing)
     ON CONFLICT DO NOTHING;
     CONTINUE WHEN NOT FOUND;
     UPDATE data.keyword SET updated_at=greatest(at_ms,updated_at),version=version+1 WHERE workspace_id=w AND id=p.id;
   END IF;
   saved:=saved+1;
   IF (p.reading->>'depth')::int<(j.plan#>>'{quote,depth}')::int THEN partials:=partials+1; END IF;
 END LOOP;
 UPDATE jobs.keyword_order SET lease_until=NULL WHERE id=oid;
 IF saved>0 THEN
   INSERT INTO app.system_event(at,event,target) VALUES(at_ms,'keyword_redelivered',oid);
   UPDATE app.workspace SET revision=revision+1 WHERE id=w;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN jsonb_build_object('saved',saved,'partial',partials,'adjusted',adjusted);
END $$;

-- ---- Existing readers and guards -------------------------------------------
-- Every marker must match exactly once or the migration rolls back.
-- The rankings of one report edition. Only app.report_edition_parts calls it, after its
-- own checks. The function stands alone because a body may hold 10,000 characters.
CREATE FUNCTION data.report_rankings(w uuid,recipient uuid,lo bigint,hi bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('tracked',count(*),'measured',count(coalesce(p.observed_at,q.observed_at)),
   'top',count(*) FILTER(WHERE coalesce(p.position,q.position)<=10),'unconfirmed',count(q.observed_at),
   'from',min(coalesce(p.observed_at,q.observed_at)),'to',max(coalesce(p.observed_at,q.observed_at)))
 FROM data.keyword k LEFT JOIN LATERAL (
   SELECT x.observed_at,x.position FROM data.keyword_reading x
   WHERE x.workspace_id=w AND x.keyword_id=k.id AND x.kind='serp'
     AND (x.source<>'provider' OR billing.keyword_permitted(w,x.order_id,'report',recipient))
     AND x.observed_at>=lo AND x.observed_at<hi
   ORDER BY x.observed_at DESC,(x.source='provider') DESC LIMIT 1) p ON true
 LEFT JOIN LATERAL (
   SELECT held.observed_at,held.before_position AS position FROM data.rank_doubt held
   WHERE held.workspace_id=w AND held.keyword_id=k.id AND held.observed_at>=lo AND held.observed_at<hi
     AND (held.state IN ('checking','open') OR (held.state IN ('refuted','confirmed') AND held.decided_at>=hi))
     AND billing.keyword_permitted(w,held.order_id,'report',recipient)
   ORDER BY held.observed_at DESC LIMIT 1) q ON true
 WHERE k.workspace_id=w AND k.tracked
$$;

DO $change$
DECLARE r record; definition text; marker text;
BEGIN
 -- All changes of a function are collected first. A half changed SQL function would
 -- already be refused when it is created.
 FOR r IN SELECT signature,array_agg(id ORDER BY id) AS ids,array_agg(prior ORDER BY id) AS priors,
   array_agg(replacement ORDER BY id) AS replacements FROM (VALUES
   -- The first order must not use up the money held for the second one.
   (1,'jobs.save_keyword_order(uuid,uuid,uuid,integer,text,jsonb,jsonb,jsonb)',
    $old$risk:=coalesce((proof->>'costCents')::bigint>j.exposure,false);$old$,
    $new$risk:=coalesce((proof->>'costCents')::bigint>j.exposure-coalesce((j.plan#>>'{quote,recheck,exposureCents}')::bigint,0),false);$new$),
   (2,'jobs.reconcile_keywords(uuid,integer,text,jsonb,jsonb)',
    $old$(fee<=(j.plan#>>'{quote,externalUsd}')::numeric AND cents BETWEEN 0 AND j.exposure)$old$,
    $new$(fee<=(j.plan#>>'{quote,externalUsd}')::numeric-coalesce((j.plan#>>'{quote,recheck,externalUsd}')::numeric,0)
     AND cents BETWEEN 0 AND j.exposure-coalesce((j.plan#>>'{quote,recheck,exposureCents}')::integer,0))$new$),
   (3,'billing.record_connect_order()','cents:=NEW.exposure;',
    $new$cents:=NEW.exposure-coalesce((NEW.plan#>>'{quote,recheck,exposureCents}')::bigint,0);$new$),
   (4,'billing.installation_direct_spent(bigint)','sum(coalesce(charged,maximum)) FROM billing.connect_order',
    $new$sum(coalesce(charged,maximum)+CASE WHEN source='keyword'
    THEN billing.recheck_withheld(id,coalesce(charged,maximum)) ELSE 0 END) FROM billing.connect_order$new$),

   -- The worker may reserve a second measurement the buyer confirmed.
   (5,'billing.keyword_reserve_direct(jobs.keyword_order,bigint)',
    $old$WHEN 'cf_worker' THEN j.automation_schedule_id IS NOT NULL AND j.workspace_id::text=app.config('site')$old$,
    $new$WHEN 'cf_worker' THEN j.workspace_id::text=app.config('site')
       AND CASE WHEN j.verifies IS NULL THEN j.automation_schedule_id IS NOT NULL ELSE jobs.recheck_covered(j) END$new$),

   -- The guard against buying a keyword twice, in its three places.
   (6,'jobs.reserve_keyword_wallet(jobs.keyword_order,uuid,boolean,bigint)','AND other.id<>oid',
    'AND other.id<>oid
     AND other.id IS DISTINCT FROM j.verifies AND NOT jobs.recheck_released(other)'),
   (7,'jobs.reserve_keyword_wallet(jobs.keyword_order,uuid,boolean,bigint)',
    $old$ SELECT coalesce(sum(greatest(o.exposure,(o.receipt->>'costCents')::bigint)),0) INTO risk
 FROM jobs.keyword_order o WHERE o.scope_key=j.scope_key AND o.accepted_at IS NOT NULL AND (
   o.settled_at IS NULL OR o.state='unresolved' OR o.sent_at>=at_ms-86400000);$old$,
    $new$ risk:=billing.keyword_risk(j.scope_key,at_ms);$new$),
   (8,'jobs.keyword_base_availability(uuid,uuid[])','AND o.scope_key=profile AND o.id<>t.id',
    'AND o.scope_key=profile AND o.id<>t.id AND NOT jobs.recheck_released(o)'),
   (9,'jobs.keyword_base_availability(uuid,uuid[])',
    $old$ SELECT coalesce(sum(greatest(o.exposure,(o.receipt->>'costCents')::bigint)),0) INTO exposure
 FROM jobs.keyword_order o WHERE o.scope_key=profile AND o.accepted_at IS NOT NULL
   AND (o.settled_at IS NULL OR o.state='unresolved' OR o.sent_at>=at_ms-86400000);$old$,
    $new$ exposure:=billing.keyword_risk(profile,at_ms);$new$),
   (10,'jobs.keyword_pending(uuid,text,boolean,text[])','AND jobs.keyword_blocks(j,candidate)',
    'AND jobs.keyword_blocks(j,candidate) AND NOT jobs.recheck_released(j)'),
   -- A released second measurement may still advance a keyword of a waiting order.
   (11,'jobs.keyword_selection_valid(jobs.keyword_order)',
    $old$AND (r.kind='metrics')<>(j.plan#>>'{quote,kind}'='metrics')$old$,
    $new$AND ((r.kind='metrics')<>(j.plan#>>'{quote,kind}'='metrics') OR other.verifies IS NOT NULL)$new$),

   -- A complete measurement that missed only the old position is not sold again
   -- on the same day. A case in question may be measured again.
   (12,'jobs.keyword_source_measurements(uuid,uuid[],text,text,text,integer)','FROM data.keyword_matches r',
    $new$FROM (SELECT m.workspace_id,m.keyword_id,m.original,m.kind,m.observed_at,m.source,m.order_id,m.depth
     FROM data.keyword_matches m UNION ALL
     SELECT d.workspace_id,d.keyword_id,d.keyword_id,'serp',d.observed_at,'provider',d.order_id,d.depth
     FROM data.rank_doubt d WHERE d.state='shallow' AND NOT EXISTS(SELECT FROM data.rank_doubt x
       WHERE x.workspace_id=d.workspace_id AND x.keyword_id=d.keyword_id AND x.profile=d.profile
         AND x.state IN ('checking','open'))) r$new$),

   -- Held back rows are delivered. Nothing is fetched or offered for sale again.
   (13,'jobs.claim_redelivery(uuid,uuid,uuid,text,jsonb,boolean)',
    $old$AND r.order_id=oid AND r.kind='serp');$old$,
    $new$AND r.order_id=oid AND r.kind='serp')
     AND NOT EXISTS(SELECT FROM data.rank_doubt d WHERE d.workspace_id=w AND d.keyword_id=(t->>'id')::uuid
       AND (d.order_id=oid OR (d.recheck_order_id=oid AND d.state IN ('refuted','confirmed'))));$new$),
   (14,'data.rank_order_missing(uuid,uuid)',
    $old$AND (r.order_id=o OR r.observed_at>=coalesce(j.sent_at,j.accepted_at)))$old$,
    $new$AND (r.order_id=o OR r.observed_at>=coalesce(j.sent_at,j.accepted_at)))
     AND NOT EXISTS(SELECT FROM data.rank_doubt d WHERE d.workspace_id=w AND d.keyword_id=(i->>'id')::uuid
       AND (d.order_id=o OR d.observed_at>=coalesce(j.sent_at,j.accepted_at) OR (d.recheck_order_id=o
         AND (d.state IN ('refuted','confirmed')
           OR jobs.keyword_unit_state(j.plan,j.receipt,d.keyword_id)='complete'))))$new$),
   (15,'data.rank_order_keywords(uuid,uuid)',$old$CASE WHEN r.observed_at IS NOT NULL THEN 'delivered'$old$,
    $new$CASE WHEN r.observed_at IS NOT NULL OR d.observed_at IS NOT NULL THEN 'delivered'$new$),
   (16,'data.rank_order_keywords(uuid,uuid)',
    $old$'position',r."position",'depth',r.depth,'measuredAt',r.observed_at) ORDER BY k.normalized,k.id)$old$,
    $new$'position',r."position",'depth',coalesce(r.depth,d.depth),'measuredAt',coalesce(r.observed_at,d.observed_at))
     ||CASE WHEN r.observed_at IS NULL AND d.state<>'shallow' THEN '{"unconfirmed":true}'::jsonb ELSE '{}'::jsonb END
     ORDER BY k.normalized,k.id)$new$),
   (17,'data.rank_order_keywords(uuid,uuid)','ORDER BY x.order_id=o DESC,x.observed_at LIMIT 1) r ON true',
    $new$ORDER BY x.order_id=o DESC,x.observed_at LIMIT 1) r ON true
   LEFT JOIN LATERAL (SELECT y.observed_at,y.depth,y.state FROM data.rank_doubt y
     WHERE y.workspace_id=w AND y.keyword_id=k.id AND y.profile=data.rank_profile()
       AND (y.order_id=o OR y.recheck_order_id=o)
     ORDER BY y.order_id=o DESC LIMIT 1) d ON true$new$),
   -- A second measurement is never the order that left a keyword missing.
   (29,'jobs.ranking_gaps(uuid,bigint)','WHERE (j).settled_at IS NOT NULL AND',
    'WHERE (j).verifies IS NULL AND (j).settled_at IS NOT NULL AND'),
   (30,'jobs.ranking_gaps(uuid,bigint)',
    $old$AND r.kind='serp' AND (r.order_id=(n.j).id OR r.observed_at>=(n.j).accepted_at))$old$,
    $new$AND r.kind='serp' AND (r.order_id=(n.j).id OR r.observed_at>=(n.j).accepted_at))
     AND NOT EXISTS(SELECT FROM data.rank_doubt d WHERE d.workspace_id=w AND d.keyword_id=k.id
       AND (d.order_id=(n.j).id OR d.observed_at>=(n.j).accepted_at))$new$),

   -- The run waits for its second measurement, at most six hours, and never fails
   -- because of it. Its costs count from the start.
   (18,'jobs.complete_automation_runs(bigint)',
    $old$count(*) FILTER (WHERE x.state NOT IN ('completed','partial','blocked','failed','unresolved','cancelled')) AS open$old$,
    $new$count(*) FILTER (WHERE x.state NOT IN ('completed','partial','blocked','failed','unresolved','cancelled')
          AND (x.verifies IS NULL OR x.accepted_at>at_ms-21600000)) AS open$new$),
   (19,'jobs.complete_automation_runs(bigint)',
    $old$count(*) FILTER (WHERE x.state NOT IN ('completed','partial')) AS bad$old$,
    $new$count(*) FILTER (WHERE x.verifies IS NULL AND x.state NOT IN ('completed','partial')) AS bad$new$),
   (20,'jobs.complete_automation_runs(bigint)',
    $old$FILTER (WHERE x.state NOT IN ('completed','partial')))[1] AS reason$old$,
    $new$FILTER (WHERE x.verifies IS NULL AND x.state NOT IN ('completed','partial')))[1] AS reason$new$),
   (21,'jobs.complete_automation_runs(bigint)','ELSE x.charged END',
    'WHEN x.verifies IS NOT NULL THEN jobs.recheck_cost(x) ELSE x.charged END'),
   (22,'jobs.complete_automation_runs(bigint)',
    'coalesce(sum(x.delivered),0)::integer AS delivered,count(*)::integer AS parts',
    'coalesce(sum(x.delivered) FILTER (WHERE x.verifies IS NULL),0)::integer AS delivered,
        (count(*) FILTER (WHERE x.verifies IS NULL))::integer AS parts'),

   -- An alert compares a confirmed loss with the position that was lost, even when
   -- the list was short or the schedule has no older value of its own.
   (23,'jobs.automation_alert_facts(uuid)','INTO whole,depth_asked
   FROM jobs.keyword_order o WHERE o.automation_schedule_id=r.schedule_id',
    'INTO whole,depth_asked
   FROM jobs.keyword_order o WHERE o.verifies IS NULL AND o.automation_schedule_id=r.schedule_id'),
   (24,'jobs.automation_alert_facts(uuid)','WHERE o.automation_schedule_id=e.schedule_id',
    'WHERE o.verifies IS NULL AND o.automation_schedule_id=e.schedule_id'),
   (25,'jobs.automation_alert_facts(uuid)','AND m.depth=depth_asked',
    'AND (m.depth=depth_asked OR EXISTS(SELECT FROM data.rank_doubt d WHERE d.decided_order_id=o.id
        AND d.workspace_id=m.workspace_id AND d.keyword_id=m.keyword_id))'),
   (26,'jobs.automation_alert_facts(uuid)',
    $old$SELECT DISTINCT ON (m.keyword_id,m.profile) * FROM measured m WHERE m.slot<r.slot_at
     ORDER BY m.keyword_id,m.profile,m.slot DESC$old$,
    $new$SELECT DISTINCT ON (v.keyword_id,v.profile) v.slot,v.keyword_id,v.profile,v.pos FROM (
       SELECT m.slot,m.keyword_id,m.profile,m.pos,1 AS choice FROM measured m WHERE m.slot<r.slot_at
       UNION ALL
       SELECT d.before_at,d.keyword_id,d.profile,d.before_position,0
       FROM jobs.keyword_order o JOIN data.rank_doubt d ON d.decided_order_id=o.id AND d.workspace_id=o.workspace_id
       WHERE d.state='confirmed' AND o.automation_schedule_id=r.schedule_id AND o.scheduled_at=r.slot_at
         AND o.workspace_id=r.workspace_id AND o.organization_id=r.organization_id) v
     ORDER BY v.keyword_id,v.profile,v.choice,v.slot DESC$new$),

   -- Reports keep the old position of a held back loss and count it.
   (27,'app.report_edition_parts(uuid)',
    $old$THEN (
    SELECT jsonb_build_object('tracked',count(*),'measured',count(p.observed_at),
      'top',count(*) FILTER(WHERE p.position<=10),'from',min(p.observed_at),'to',max(p.observed_at))
    FROM data.keyword k LEFT JOIN LATERAL (
      SELECT x.observed_at,x.position FROM data.keyword_reading x
      WHERE x.workspace_id=s.id AND x.keyword_id=k.id AND x.kind='serp' AND (x.source<>'provider' OR billing.keyword_permitted(s.id,x.order_id,'report',s.customer_id))
       AND x.observed_at>=lo AND x.observed_at<hi
      ORDER BY x.observed_at DESC,(x.source='provider') DESC LIMIT 1) p ON true
    WHERE k.workspace_id=s.id AND k.tracked) END,$old$,
    'THEN data.report_rankings(s.id,s.customer_id,lo,hi) END,')
 ) changes(id,signature,prior,replacement) GROUP BY signature ORDER BY min(id) LOOP
   definition:=replace(pg_get_functiondef(r.signature::regprocedure),E'\r\n',E'\n');
   FOR n IN 1..cardinality(r.ids) LOOP
     marker:=replace(r.priors[n],E'\r\n',E'\n');
     IF cardinality(string_to_array(definition,marker))<>2 THEN
       RAISE EXCEPTION 'Unexpected ranking marker % in %',r.ids[n],r.signature;
     END IF;
     definition:=replace(definition,marker,replace(r.replacements[n],E'\r\n',E'\n'));
   END LOOP;
   EXECUTE definition;
 END LOOP;
END $change$;

REVOKE ALL ON FUNCTION data.report_rankings(uuid,uuid,bigint,bigint),data.rank_standing(uuid,uuid,text,bigint),data.rank_unclear(jsonb,integer),
 data.rank_full_pages(jsonb,integer),data.rank_beyond(jsonb,integer,integer),
 data.rank_remeasurable(jsonb,integer,integer),data.rank_verdict(jsonb,integer,integer),jobs.withhold_ranking(jobs.keyword_order,uuid,bigint,jsonb,integer,boolean,bigint),
 data.rank_refute(),jobs.recheck_ended(),jobs.keyword_proposals(jobs.keyword_order,jsonb,bigint),
 jobs.withhold_keywords(jobs.keyword_order,jsonb,bigint),data.rank_recheck_candidates(uuid,uuid[],text,text,integer),
 jobs.recheck_cost(jobs.keyword_order),jobs.recheck_released(jobs.keyword_order),jobs.recheck_covered(jobs.keyword_order),
 jobs.recheck_targets(uuid,uuid,uuid,integer),jobs.spawn_recheck(uuid,uuid,uuid,integer,jsonb),
 billing.keyword_risk(text,bigint),billing.recheck_withheld(uuid,integer),jobs.review_recheck_cost(),
 data.rank_listing_sound(jsonb),jobs.redelivery_proposals(jobs.keyword_order,jsonb,bigint)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.rank_recheck_candidates(uuid,uuid[],text,text,integer) TO cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.recheck_targets(uuid,uuid,uuid,integer),
 jobs.spawn_recheck(uuid,uuid,uuid,integer,jsonb) TO cf_worker;
