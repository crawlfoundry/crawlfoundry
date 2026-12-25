-- Google index monitoring for up to 50,000 addresses of one website. Nothing runs before a
-- manager starts it. The worker reads the sitemap and has no Google login. The web server asks
-- Google and has no crawler. One row per address holds the current reading, index_change stores
-- real changes only, and no answer of Google is kept.

CREATE TABLE data.index_monitor (
 id bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 workspace_id uuid PRIMARY KEY REFERENCES app.workspace(id) ON DELETE CASCADE,
 -- Reconnecting an account replaces the ID of the source. Null once the source is disconnected.
 source uuid UNIQUE REFERENCES data.measurement_source(id) ON UPDATE CASCADE ON DELETE SET NULL,
 unbound_at bigint,
 -- Digest of the Search Console property. Websites of one property share its quota.
 property text NOT NULL,
 reason text,
 started_at bigint NOT NULL,
 -- Start of the running round and the number of complete ones.
 round_at bigint NOT NULL,
 rounds integer NOT NULL DEFAULT 0,
 list_due_at bigint NOT NULL DEFAULT 0,
 search_due_at bigint NOT NULL DEFAULT 0,
 searched_at bigint,
 -- Addresses beyond the limit in the last complete list.
 skipped integer NOT NULL DEFAULT 0,
 served_at bigint NOT NULL DEFAULT 0,
 lease uuid,
 leased_at bigint,
 CONSTRAINT index_monitor_bound CHECK (property ~ '^[0-9a-f]{64}$' AND reason IN ('user','access','property')
   AND (source IS NULL)=(unbound_at IS NOT NULL) AND (source IS NOT NULL OR reason='property')
   AND (lease IS NULL)=(leased_at IS NULL) AND rounds>=0 AND skipped>=0)
);
CREATE INDEX index_monitor_serve ON data.index_monitor(served_at) WHERE reason IS NULL;

-- state: position in data.index_states(), 0 means not checked yet.
CREATE TABLE data.index_page (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 monitor bigint NOT NULL REFERENCES data.index_monitor(id) ON DELETE CASCADE,
 due_at bigint NOT NULL,
 checked_at bigint,
 crawled_at bigint,
 -- First reading outside the index. A second one on another day confirms the loss.
 suspect_at bigint,
 modified_at bigint,
 unlisted_at bigint,
 clicks integer NOT NULL DEFAULT 0,
 impressions integer NOT NULL DEFAULT 0,
 state smallint NOT NULL DEFAULT 0,
 -- 1 new, changed, failed or to confirm, 2 with clicks, 3 rotation.
 turn smallint NOT NULL,
 -- Lists that name the address: 1 sitemap, 2 audit, 4 search data.
 origins smallint NOT NULL,
 failures smallint NOT NULL DEFAULT 0,
 path text NOT NULL,
 canonical text,
 CONSTRAINT index_page_bound CHECK (state BETWEEN 0 AND 12 AND turn BETWEEN 1 AND 3 AND origins BETWEEN 0 AND 7
   AND (origins=0)=(unlisted_at IS NOT NULL) AND (state=0)=(checked_at IS NULL) AND clicks>=0 AND impressions>=0
   AND failures BETWEEN 0 AND 100 AND octet_length(path) BETWEEN 1 AND 600 AND path ~ '^/[^?#[:space:]]*$'
   AND octet_length(canonical) BETWEEN 8 AND 1100)
) WITH (fillfactor=85);
CREATE UNIQUE INDEX index_page_path ON data.index_page(monitor,path);
CREATE INDEX index_page_due ON data.index_page(monitor,turn,due_at);
-- Empty once the first round is complete.
CREATE INDEX index_page_open ON data.index_page(monitor) WHERE state=0;

CREATE TABLE data.index_change (
 page bigint NOT NULL REFERENCES data.index_page(id) ON DELETE CASCADE,
 monitor bigint NOT NULL,
 at bigint NOT NULL,
 was smallint NOT NULL,
 now smallint NOT NULL,
 PRIMARY KEY(page,at),
 CONSTRAINT index_change_bound CHECK (was BETWEEN 1 AND 12 AND now BETWEEN 1 AND 12 AND was<>now)
);
CREATE INDEX index_change_recent ON data.index_change(monitor,at DESC);

-- One small row per website and day for the trend.
CREATE TABLE data.index_day (
 monitor bigint NOT NULL REFERENCES data.index_monitor(id) ON DELETE CASCADE,
 day date NOT NULL,
 checked integer NOT NULL DEFAULT 0,
 gained integer NOT NULL DEFAULT 0,
 dropped integer NOT NULL DEFAULT 0,
 PRIMARY KEY(monitor,day)
);

-- Requests per property and five minutes. At most 2,000 in any 24 hours satisfy the daily limit
-- whatever the time of Google's reset, which Google does not document.
CREATE TABLE data.index_quota (
 property text NOT NULL,
 slot bigint NOT NULL,
 used integer NOT NULL DEFAULT 0,
 PRIMARY KEY(property,slot),
 CONSTRAINT index_quota_bound CHECK (property ~ '^[0-9a-f]{64}$' AND used BETWEEN 0 AND 2000)
);
-- Google reported an exhausted quota although our own count still had room.
CREATE TABLE data.index_quota_stop (
 property text PRIMARY KEY,
 until bigint NOT NULL,
 strikes smallint NOT NULL DEFAULT 1
);

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['index_monitor','index_page','index_change','index_day','index_quota','index_quota_stop'] LOOP
  EXECUTE format('ALTER TABLE data.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE data.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON data.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
 END LOOP;
END $$;

-- Small helpers -----------------------------------------------------------------

CREATE FUNCTION data.index_states() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY['indexed','crawled','discovered','unknown','canonical','noindex','robots','missing','soft404','redirect','fetch','other']
$$;
CREATE FUNCTION data.index_property(target text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(target,'UTF8')),'hex')
$$;
-- The address of the website within its property. A property for http:// is asked with http://.
CREATE FUNCTION data.index_base(domain text,target text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN target LIKE 'http://%' THEN 'http://' ELSE 'https://' END||domain
$$;
CREATE FUNCTION data.index_covers(domain text,target text,path text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT starts_with(target,'sc-domain:') OR starts_with(data.index_base(domain,target)||path,target)
$$;
-- Tests pass their own time. Otherwise the clock is read here, under the locks of the caller.
CREATE FUNCTION data.index_clock(given bigint) RETURNS bigint LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(given,floor(extract(epoch FROM clock_timestamp())*1000)::bigint)
$$;
CREATE FUNCTION data.index_touch(w uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 -- The caller holds the watch. A command of a person locks the website first and the watch after it,
 -- so waiting here could end in a deadlock. Open pages still hear of the change below.
 UPDATE app.workspace SET revision=revision+1
  WHERE id=(SELECT s.id FROM app.workspace s WHERE s.id=w FOR NO KEY UPDATE SKIP LOCKED);
 PERFORM pg_notify('cf_changes','');
END $$;
-- Background steps carry no session. The service decides which role may call.
CREATE FUNCTION data.index_only(service text) RETURNS void LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>service OR app.config('credential') IS NOT NULL OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
END $$;

-- The Google account must belong to an active manager who may still write to this website
-- (app.authority also refuses closed accounts and websites). Null means the watch rests. It
-- goes on by itself once the right is back.
CREATE FUNCTION data.index_authority(source_id uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(w.access_revision,w.domain,w.id,w.organization_id,w.customer_id,s.id,
   s.target,s.fingerprint,i.epoch,g.id,g.incarnation)::text,'UTF8')),'hex')
 FROM data.measurement_source s JOIN app.workspace w ON w.id=s.workspace_id
   AND w.organization_id=s.organization_id AND w.customer_id=s.customer_id
 JOIN app.organization o ON o.id=w.organization_id CROSS JOIN app.installation i
 JOIN data.google_binding b ON b.source=s.id
 JOIN app.google_account g ON g.id=b.account AND g.organization_id=s.organization_id AND g.provider=s.provider AND g.epoch=s.epoch
 JOIN app.membership owner ON owner.organization_id=g.organization_id AND owner.user_id=g.user_id AND owner.active
   AND owner.incarnation=g.incarnation AND (owner.role IN ('owner','admin') OR owner.level='manage')
 CROSS JOIN LATERAL app.authority(g.user_id,w.id) a
 WHERE s.id=source_id AND s.feature='googleSearch' AND s.provider='gsc' AND s.epoch=i.epoch
   AND i.epoch=app.config('epoch')::uuid AND a.writable AND 'googleSearch'=ANY(app.features())
   AND NOT 'googleSearch'=ANY(i.disabled_modules||o.disabled_modules)
$$;

-- Life of a watch ---------------------------------------------------------------

-- Another property means disconnecting and connecting again. The readings of the website wait one
-- day for a manager to confirm the new property. Without that they are erased.
CREATE FUNCTION data.unbind_index_monitor() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  UPDATE data.index_monitor SET source=NULL,unbound_at=data.index_clock(NULL),reason='property',lease=NULL,leased_at=NULL
   WHERE source=OLD.id;
  RETURN OLD;
 END IF;
 IF (OLD.workspace_id,OLD.organization_id,OLD.customer_id) IS DISTINCT FROM (NEW.workspace_id,NEW.organization_id,NEW.customer_id)
 THEN DELETE FROM data.index_monitor WHERE source=OLD.id;
 ELSIF OLD.target IS DISTINCT FROM NEW.target THEN
  UPDATE data.index_monitor SET reason='property',lease=NULL,leased_at=NULL WHERE source=OLD.id;
 ELSE
  -- The account was connected again for the same property.
  UPDATE data.index_monitor SET reason=NULL,lease=NULL,leased_at=NULL WHERE source=OLD.id AND reason='access';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER unbind_index_monitor BEFORE DELETE OR UPDATE OF id,workspace_id,organization_id,customer_id,target,fingerprint
 ON data.measurement_source FOR EACH ROW EXECUTE FUNCTION data.unbind_index_monitor();
CREATE FUNCTION data.clear_workspace_index() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN DELETE FROM data.index_monitor WHERE workspace_id=OLD.id; RETURN NULL; END $$;
CREATE TRIGGER clear_workspace_index AFTER UPDATE OF organization_id,customer_id,domain ON app.workspace
 FOR EACH ROW WHEN ((OLD.organization_id,OLD.customer_id,OLD.domain)
   IS DISTINCT FROM (NEW.organization_id,NEW.customer_id,NEW.domain))
 EXECUTE FUNCTION data.clear_workspace_index();

-- 'ok', 'conflict' when the watch is not in the state the person saw.
CREATE FUNCTION data.command_index(w uuid,source_id uuid,action_name text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.measurement_source; m data.index_monitor; site text; at_ms bigint;
BEGIN
 PERFORM data.lock_source(w,'googleSearch');
 SELECT x.* INTO s FROM data.measurement_source x JOIN app.workspace a ON a.id=x.workspace_id AND a.customer_id=x.customer_id
  WHERE x.workspace_id=w AND x.id=source_id AND x.feature='googleSearch' AND x.provider='gsc'
   AND x.organization_id=app.config('org')::uuid AND x.epoch=app.config('epoch')::uuid;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT domain INTO site FROM app.workspace WHERE id=w;
 SELECT * INTO m FROM data.index_monitor WHERE workspace_id=w FOR UPDATE;
 at_ms:=data.index_clock(NULL);
 IF action_name='pause' THEN
  IF m.id IS NULL OR m.reason IS NOT NULL THEN RETURN 'conflict'; END IF;
  UPDATE data.index_monitor SET reason='user',lease=NULL,leased_at=NULL WHERE id=m.id;
 ELSIF action_name='start' THEN
  IF m.id IS NOT NULL THEN RETURN 'conflict'; END IF;
  -- Starting without a working login would only show an empty page.
  IF data.index_authority(s.id) IS NULL THEN RAISE insufficient_privilege; END IF;
  INSERT INTO data.index_monitor(workspace_id,source,property,started_at,round_at)
   VALUES(w,s.id,data.index_property(s.target),at_ms,at_ms) RETURNING * INTO m;
  -- Definite answers of earlier single checks count. The rest is asked again.
  INSERT INTO data.index_page(monitor,path,origins,unlisted_at,turn,due_at,state,checked_at,crawled_at)
  SELECT m.id,x.path,0,at_ms,3,x.checked_at+604800000,x.state,x.checked_at,(x.current->>'crawledAt')::bigint FROM (
   SELECT substr(h.url,length(data.index_base(site,s.target))+1) AS path,h.checked_at,h.current,CASE
     WHEN h.current->>'verdict'='PASS' THEN 1
     WHEN h.current->>'indexing' IN ('BLOCKED_BY_META_TAG','BLOCKED_BY_HTTP_HEADER') THEN 6
     WHEN h.current->>'robots'='DISALLOWED' THEN 7
     WHEN h.current->>'fetch'='NOT_FOUND' THEN 8
     WHEN h.current->>'fetch'='SOFT_404' THEN 9 END AS state
   FROM data.inspection_history h WHERE h.source=s.id AND starts_with(h.url,data.index_base(site,s.target)||'/')) x
  WHERE x.state IS NOT NULL AND octet_length(x.path)<=600;
 ELSIF action_name='resume' THEN
  IF m.id IS NULL OR (m.reason IS NULL AND m.source=s.id) THEN RETURN 'conflict'; END IF;
  UPDATE data.index_monitor SET source=s.id,unbound_at=NULL,property=data.index_property(s.target),reason=NULL,lease=NULL,
   leased_at=NULL,list_due_at=0,search_due_at=0 WHERE id=m.id;
  -- A narrower property cannot answer for the other folders.
  DELETE FROM data.index_page p WHERE p.monitor=m.id AND NOT data.index_covers(site,s.target,p.path);
 ELSE RAISE insufficient_privilege;
 END IF;
 PERFORM app.changed(w);
 RETURN 'ok';
END $$;

-- Quota -------------------------------------------------------------------------

CREATE FUNCTION data.index_spent(target text,at_ms bigint) RETURNS int
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 -- 288 complete slots before this one, so no request younger than 24 hours is missed.
 SELECT coalesce(sum(q.used),0)::int FROM data.index_quota q WHERE q.property=target AND q.slot>=at_ms/300000-288
$$;
-- Reserve requests before they are sent. A crash wastes at most this reservation and never overspends.
-- A manual check gets all it needs or nothing, also while the background waits after a quota answer.
-- The background leaves 25 requests, one full manual check, and spreads its work over the day:
-- 21 requests per quarter of an hour and, with the manual ones, 246 in three hours. So the background
-- makes room for people at once and a spent reserve never waits for the next day.
CREATE FUNCTION data.reserve_index_quota(target text,wanted int,manual boolean,at_ms bigint) RETURNS int
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE this_slot bigint:=at_ms/300000; spent int; recent int; busy int; granted int;
BEGIN
 IF wanted NOT BETWEEN 1 AND 25 OR manual IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('cf.index.'||target,0));
 spent:=data.index_spent(target,at_ms);
 IF manual THEN granted:=CASE WHEN spent+wanted<=2000 THEN wanted ELSE 0 END;
 ELSIF EXISTS(SELECT FROM data.index_quota_stop s WHERE s.property=target AND s.until>at_ms) THEN RETURN 0;
 ELSE
  SELECT coalesce(sum(q.used) FILTER (WHERE q.slot>this_slot-3),0),coalesce(sum(q.used),0) INTO recent,busy
   FROM data.index_quota q WHERE q.property=target AND q.slot>this_slot-36;
  granted:=least(wanted,1975-spent,21-recent,246-busy);
 END IF;
 IF granted<=0 THEN RETURN 0; END IF;
 INSERT INTO data.index_quota AS q(property,slot,used) VALUES(target,this_slot,granted)
 ON CONFLICT(property,slot) DO UPDATE SET used=q.used+granted;
 DELETE FROM data.index_quota q WHERE q.property=target AND q.slot<this_slot-576;
 RETURN granted;
END $$;

-- Readings ----------------------------------------------------------------------

-- items: [{id, state, crawledAt, canonical}]. A failed request has no state and never changes a reading.
CREATE FUNCTION data.write_index_readings(m data.index_monitor,items jsonb,at_ms bigint) RETURNS int
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE n int; g int; d int;
BEGIN
 WITH input AS MATERIALIZED (
  SELECT i.id,i.state,i."crawledAt" AS crawled,i.canonical FROM jsonb_to_recordset(items) AS i(id bigint,state smallint,"crawledAt" bigint,canonical text)
 ), old AS MATERIALIZED (
  SELECT p.id,p.state AS was,p.suspect_at,p.clicks,p.failures,i.state AS seen,i.crawled,i.canonical,
   -- Only a second reading on another day takes a page out of the index.
   CASE WHEN i.state IS NULL THEN p.state WHEN p.state=1 AND i.state>1 AND (p.suspect_at IS NULL OR p.suspect_at>at_ms-72000000)
     THEN 1 ELSE i.state END AS next
  FROM input i JOIN data.index_page p ON p.id=i.id AND p.monitor=m.id
 ), written AS (
  UPDATE data.index_page p SET state=o.next,
   checked_at=CASE WHEN o.seen IS NULL THEN p.checked_at ELSE at_ms END,
   crawled_at=CASE WHEN o.seen IS NULL THEN p.crawled_at ELSE o.crawled END,
   canonical=CASE WHEN o.seen IS NULL THEN p.canonical ELSE o.canonical END,
   suspect_at=CASE WHEN o.seen IS NULL THEN p.suspect_at WHEN o.next=1 AND o.seen>1 THEN coalesce(p.suspect_at,at_ms) END,
   failures=CASE WHEN o.seen IS NULL THEN least(o.failures+1,100) ELSE 0 END,
   -- A failed page is asked again before the others for about a day and a half. In the rotation it would
   -- wait behind every page that is due by then, on a large website for weeks.
   turn=CASE WHEN o.seen IS NULL AND (o.failures<5 OR o.suspect_at IS NOT NULL) THEN 1 WHEN o.next=1 AND o.seen>1 THEN 1 WHEN o.clicks>0 THEN 2 ELSE 3 END,
   due_at=at_ms+CASE WHEN o.seen IS NULL THEN least(3600000::bigint*(1<<least(o.failures,6)),172800000)
     WHEN o.next=1 AND o.seen>1 THEN 86400000 ELSE 604800000 END
  FROM old o WHERE p.id=o.id RETURNING p.id
 ), logged AS (
  INSERT INTO data.index_change(page,monitor,at,was,now) SELECT id,m.id,at_ms,was,next FROM old WHERE was<>0 AND next<>was RETURNING was,now
 )
 SELECT (SELECT count(*) FROM old WHERE seen IS NOT NULL),(SELECT count(*) FROM logged WHERE now=1),(SELECT count(*) FROM logged WHERE was=1)
  INTO n,g,d FROM (SELECT count(*) FROM written) w;
 INSERT INTO data.index_day AS y(monitor,day,checked,gained,dropped) VALUES(m.id,(to_timestamp(at_ms/1000) AT TIME ZONE 'UTC')::date,n,g,d)
 ON CONFLICT(monitor,day) DO UPDATE SET checked=y.checked+n,gained=y.gained+g,dropped=y.dropped+d;
 -- A page that Google cannot answer for does not hold up the first round.
 UPDATE data.index_monitor SET rounds=1,round_at=at_ms WHERE id=m.id AND rounds=0
  AND NOT EXISTS(SELECT FROM data.index_page p WHERE p.monitor=m.id AND p.state=0 AND p.failures<3);
 RETURN n;
END $$;

-- What the web server needs to open the login of one watch.
CREATE FUNCTION data.index_ticket(m data.index_monitor) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('monitor',m.id,'provider',s.provider,'target',s.target,'stamp',data.index_authority(s.id),
   'identity',jsonb_build_object('site',w.id,'org',w.organization_id,'customer',w.customer_id,'domain',w.domain,'actor',g.user_id),
   'google',jsonb_build_object('id',g.id,'sealed',g.sealed))
 FROM data.measurement_source s JOIN app.workspace w ON w.id=s.workspace_id
 JOIN data.google_binding b ON b.source=s.id JOIN app.google_account g ON g.id=b.account WHERE s.id=m.source
$$;

-- One lease per website. Websites of one property take turns by their last service.
CREATE FUNCTION data.take_index_batch(given bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=data.index_clock(given); m data.index_monitor; n int; a int; b int; c int; token uuid:=gen_random_uuid(); pages jsonb;
BEGIN
 PERFORM data.index_only('cf_app');
 -- A lost process. Its addresses stayed due.
 UPDATE data.index_monitor SET lease=NULL,leased_at=NULL WHERE leased_at<at_ms-300000;
 FOR m IN SELECT x.* FROM data.index_monitor x WHERE x.reason IS NULL AND x.lease IS NULL
    -- The first requests go to the pages with the most clicks, so wait for that list a moment.
    AND (x.searched_at IS NOT NULL OR x.started_at<at_ms-900000)
    AND EXISTS(SELECT FROM data.index_page p WHERE p.monitor=x.id AND p.turn IN (1,2,3) AND p.due_at<=at_ms)
   ORDER BY x.served_at LIMIT 50 FOR UPDATE SKIP LOCKED LOOP
  CONTINUE WHEN data.index_authority(m.source) IS NULL;
  SELECT count(*) INTO n FROM (SELECT FROM data.index_page p WHERE p.monitor=m.id AND p.turn IN (1,2,3) AND p.due_at<=at_ms LIMIT 21) d;
  n:=data.reserve_index_quota(m.property,n,false,at_ms);
  CONTINUE WHEN n=0;
  -- Half for new, changed, failed and unconfirmed pages, 30 % for pages with clicks, 20 % rotation. Unused shares go on.
  -- Random rounding keeps the shares true for small batches.
  c:=floor(n*0.2+random()); b:=least(n-c,floor(n*0.3+random())::int); a:=n-b-c;
  WITH due AS (
    (SELECT p.id,p.path,row_number() OVER (ORDER BY p.due_at)<=a AS own,1 AS t,p.due_at
      FROM data.index_page p WHERE p.monitor=m.id AND p.turn=1 AND p.due_at<=at_ms ORDER BY p.due_at LIMIT n)
    UNION ALL
    (SELECT p.id,p.path,row_number() OVER (ORDER BY p.due_at)<=b,2,p.due_at
      FROM data.index_page p WHERE p.monitor=m.id AND p.turn=2 AND p.due_at<=at_ms ORDER BY p.due_at LIMIT n)
    UNION ALL
    (SELECT p.id,p.path,row_number() OVER (ORDER BY p.due_at)<=c,3,p.due_at
      FROM data.index_page p WHERE p.monitor=m.id AND p.turn=3 AND p.due_at<=at_ms ORDER BY p.due_at LIMIT n)
  ), chosen AS (SELECT id,path FROM due ORDER BY own DESC,t,due_at LIMIT n)
  SELECT jsonb_agg(jsonb_build_object('id',id,'path',path)) INTO pages FROM chosen;
  UPDATE data.index_monitor SET lease=token,leased_at=at_ms,served_at=at_ms WHERE id=m.id;
  RETURN data.index_ticket(m)||jsonb_build_object('lease',token,'pages',pages);
 END LOOP;
 RETURN NULL;
END $$;
-- Asked before requests to Google. The lease is only known for a batch.
CREATE FUNCTION data.continue_index(monitor_id bigint,token uuid,stamp text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.index_only('cf_app');
 RETURN EXISTS(SELECT FROM data.index_monitor m WHERE m.id=monitor_id AND m.reason IS NULL
   AND (token IS NULL OR m.lease=token) AND data.index_authority(m.source)=stamp);
END $$;
CREATE FUNCTION data.finish_index_batch(monitor_id bigint,token uuid,stamp text,items jsonb,issue text,given bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint; m data.index_monitor; n int; allowed boolean;
BEGIN
 PERFORM data.index_only('cf_app');
 IF jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items)>25
   OR issue NOT IN ('quota','access','property','unavailable') THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO m FROM data.index_monitor WHERE id=monitor_id AND lease=token FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 -- A person withdrew the right while Google answered. Nothing is stored and nothing is Google's fault.
 allowed:=m.reason IS NULL AND data.index_authority(m.source) IS NOT DISTINCT FROM stamp;
 -- Read the clock under the lock. An alert that closed its period first never misses these changes.
 at_ms:=data.index_clock(given);
 IF allowed THEN
  n:=data.write_index_readings(m,items,at_ms);
  IF issue='quota' THEN
   -- Someone else used the property. Ask again after one hour, then more rarely up to six hours.
   INSERT INTO data.index_quota_stop AS s(property,until) VALUES(m.property,at_ms+3600000)
   ON CONFLICT(property) DO UPDATE SET until=at_ms+3600000*least(s.strikes+1,6),strikes=least(s.strikes+1,6);
  ELSIF n>0 THEN DELETE FROM data.index_quota_stop WHERE property=m.property;
  END IF;
 END IF;
 UPDATE data.index_monitor SET lease=NULL,leased_at=NULL,
  reason=CASE WHEN allowed AND issue IN ('access','property') THEN issue ELSE reason END WHERE id=m.id;
 IF allowed AND (n>0 OR issue IS NOT NULL) THEN PERFORM data.index_touch(m.workspace_id); END IF;
 RETURN allowed;
END $$;

-- Lists of addresses --------------------------------------------------------------

-- One freshly read list with up to 100,000 addresses. Only rows that change are written, so a daily
-- list of a quiet website costs next to nothing.
CREATE FUNCTION data.merge_index_list(m data.index_monitor,origin int,paths text[],modified bigint[],clicked int[],seen int[],
 complete boolean,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE site text; property_id text; total int; room int; fresh boolean; by_date boolean:=origin=1; left_out int;
BEGIN
 SELECT w.domain,s.target INTO STRICT site,property_id FROM app.workspace w JOIN data.measurement_source s ON s.id=m.source WHERE w.id=m.workspace_id;
 -- After the first day an unknown address is really new and goes first.
 fresh:=at_ms>m.started_at+86400000;
 -- Some websites date every page anew with each sitemap. Such dates say nothing.
 IF by_date THEN
  SELECT count(*)<=greatest(100,cardinality(paths)/10) INTO by_date FROM unnest(paths,modified) i(path,dated)
   JOIN data.index_page p ON p.monitor=m.id AND p.path=i.path WHERE p.modified_at IS NOT NULL AND i.dated>p.modified_at;
 END IF;
 UPDATE data.index_page p SET origins=p.origins|origin,unlisted_at=NULL,
  clicks=CASE WHEN origin=4 THEN i.clicked ELSE p.clicks END,
  impressions=CASE WHEN origin=4 THEN i.seen ELSE p.impressions END,
  modified_at=CASE WHEN by_date THEN coalesce(i.dated,p.modified_at) ELSE p.modified_at END,
  turn=CASE WHEN by_date AND p.state<>0 AND p.modified_at IS NOT NULL AND i.dated>p.modified_at AND i.dated>p.checked_at THEN 1
   WHEN origin=4 AND p.turn<>1 THEN CASE WHEN i.clicked>0 THEN 2 ELSE 3 END ELSE p.turn END,
  due_at=CASE WHEN by_date AND p.state<>0 AND p.modified_at IS NOT NULL AND i.dated>p.modified_at AND i.dated>p.checked_at THEN least(p.due_at,at_ms)
   -- The first round follows clicks, then impressions.
   WHEN origin=4 AND p.state=0 AND p.failures=0 THEN at_ms-least(i.clicked,1000000)*1000::bigint-least(i.seen,1000000) ELSE p.due_at END
 FROM (SELECT DISTINCT ON (u.path) u.* FROM unnest(paths,modified,clicked,seen) u(path,dated,clicked,seen) ORDER BY u.path) i
 WHERE p.monitor=m.id AND p.path=i.path AND (p.origins&origin=0
   OR (by_date AND i.dated IS DISTINCT FROM p.modified_at AND i.dated IS NOT NULL)
   OR (origin=4 AND (i.clicked,i.seen) IS DISTINCT FROM (p.clicks,p.impressions)));
 SELECT count(*) INTO total FROM data.index_page p WHERE p.monitor=m.id;
 room:=greatest(50000-total,0);
 WITH unknown AS MATERIALIZED (
  SELECT DISTINCT ON (i.path) i.* FROM unnest(paths,modified,clicked,seen) WITH ORDINALITY i(path,dated,clicked,seen,n)
  WHERE octet_length(i.path)<=600 AND i.path ~ '^/[^?#[:space:]]*$' AND data.index_covers(site,property_id,i.path)
    AND NOT EXISTS(SELECT FROM data.index_page p WHERE p.monitor=m.id AND p.path=i.path) ORDER BY i.path
 ), added AS (
  INSERT INTO data.index_page(monitor,path,origins,turn,due_at,clicks,impressions,modified_at)
  SELECT m.id,x.path,origin,CASE WHEN fresh THEN 1 WHEN x.clicked>0 THEN 2 ELSE 3 END,
   at_ms-least(coalesce(x.clicked,0),1000000)*1000::bigint-least(coalesce(x.seen,0),1000000),coalesce(x.clicked,0),coalesce(x.seen,0),x.dated
  -- A full watch only grows for pages with clicks. They push out the least important ones below.
  FROM (SELECT u.*,row_number() OVER (ORDER BY u.clicked DESC NULLS LAST,u.seen DESC NULLS LAST,u.n) AS rank FROM unknown u) x
  WHERE x.rank<=room OR x.clicked>0 RETURNING 1
 ) SELECT (SELECT count(*) FROM unknown)-(SELECT count(*) FROM added) INTO left_out;
 -- An address that left a list keeps its reading until no list names it for two refreshes.
 IF complete THEN
  UPDATE data.index_page p SET origins=p.origins& ~origin,unlisted_at=CASE WHEN p.origins=origin THEN at_ms END,
   clicks=CASE WHEN origin=4 THEN 0 ELSE p.clicks END,impressions=CASE WHEN origin=4 THEN 0 ELSE p.impressions END,
   -- An indexed page without any impression any more is worth a look now.
   turn=CASE WHEN origin=4 AND p.state=1 AND p.impressions>=10 THEN 1 WHEN origin=4 AND p.turn=2 THEN 3 ELSE p.turn END,
   due_at=CASE WHEN origin=4 AND p.state=1 AND p.impressions>=10 THEN least(p.due_at,at_ms) ELSE p.due_at END
  WHERE p.monitor=m.id AND p.origins&origin<>0 AND NOT EXISTS(SELECT FROM unnest(paths) u(path) WHERE u.path=p.path);
 END IF;
 DELETE FROM data.index_page WHERE id IN (SELECT p.id FROM data.index_page p WHERE p.monitor=m.id
  ORDER BY p.clicks DESC,p.impressions DESC,p.origins&1 DESC,p.id OFFSET 50000);
 GET DIAGNOSTICS total=ROW_COUNT;
 left_out:=left_out+total;
 UPDATE data.index_monitor SET skipped=CASE WHEN origin=1 AND complete THEN left_out ELSE greatest(skipped,left_out) END WHERE id=m.id;
END $$;

-- Search data: clicks and impressions of the last 28 days, read by the web server once a day.
CREATE FUNCTION data.take_index_search(given bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=data.index_clock(given); m data.index_monitor;
BEGIN
 PERFORM data.index_only('cf_app');
 SELECT x.* INTO m FROM data.index_monitor x WHERE x.reason IS NULL AND x.search_due_at<=at_ms
   AND data.index_authority(x.source) IS NOT NULL ORDER BY x.search_due_at LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 -- A failed or lost attempt repeats after six hours.
 UPDATE data.index_monitor SET search_due_at=at_ms+21600000 WHERE id=m.id;
 RETURN data.index_ticket(m);
END $$;
CREATE FUNCTION data.finish_index_search(monitor_id bigint,stamp text,paths text[],clicked int[],seen int[],complete boolean,given bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint; m data.index_monitor;
BEGIN
 PERFORM data.index_only('cf_app');
 IF cardinality(paths)>100000 OR cardinality(paths)<>cardinality(clicked) OR cardinality(paths)<>cardinality(seen) THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO m FROM data.index_monitor WHERE id=monitor_id AND reason IS NULL FOR UPDATE;
 IF NOT FOUND OR data.index_authority(m.source) IS DISTINCT FROM stamp THEN RETURN false; END IF;
 at_ms:=data.index_clock(given);
 PERFORM data.merge_index_list(m,4,paths,NULL,clicked,seen,complete,at_ms);
 UPDATE data.index_monitor SET searched_at=at_ms,search_due_at=at_ms+86400000 WHERE id=m.id;
 PERFORM data.index_touch(m.workspace_id);
 RETURN true;
END $$;

-- The sitemap: read by the worker once a day, like a crawl of the website the member registered.
CREATE FUNCTION data.take_index_list(given bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=data.index_clock(given); m data.index_monitor;
BEGIN
 PERFORM data.index_only('cf_worker');
 DELETE FROM data.index_monitor WHERE unbound_at<at_ms-86400000;
 SELECT x.* INTO m FROM data.index_monitor x WHERE x.reason IS NULL AND x.list_due_at<=at_ms
   AND data.index_authority(x.source) IS NOT NULL ORDER BY x.list_due_at LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE data.index_monitor SET list_due_at=at_ms+7200000 WHERE id=m.id;
 RETURN (SELECT jsonb_build_object('monitor',m.id,'organizationId',w.organization_id,'workspaceId',w.id,
   'origin','https://'||w.domain,'stamp',data.index_authority(m.source)) FROM app.workspace w WHERE w.id=m.workspace_id);
END $$;
CREATE FUNCTION data.continue_index_list(monitor_id bigint,stamp text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.index_only('cf_worker');
 RETURN EXISTS(SELECT FROM data.index_monitor m WHERE m.id=monitor_id AND m.reason IS NULL AND data.index_authority(m.source)=stamp);
END $$;
-- Without a readable sitemap paths is null and the pages of the last audit are the list.
CREATE FUNCTION data.finish_index_list(monitor_id bigint,stamp text,paths text[],modified bigint[],complete boolean,given bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint; m data.index_monitor; crawl data.audit; crawled text[];
BEGIN
 PERFORM data.index_only('cf_worker');
 IF cardinality(paths)>100000 OR cardinality(paths)<>cardinality(modified) THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO m FROM data.index_monitor WHERE id=monitor_id AND reason IS NULL FOR UPDATE;
 IF NOT FOUND OR data.index_authority(m.source) IS DISTINCT FROM stamp THEN RETURN false; END IF;
 at_ms:=data.index_clock(given);
 -- Two refreshes without any list: the address does not belong to the website any more.
 DELETE FROM data.index_page WHERE monitor=m.id AND unlisted_at<at_ms-129600000;
 IF paths IS NOT NULL THEN PERFORM data.merge_index_list(m,1,paths,modified,NULL,NULL,complete,at_ms); END IF;
 SELECT a.* INTO crawl FROM data.audit a JOIN app.workspace w ON w.id=a.workspace_id AND w.domain=a.domain
  WHERE a.workspace_id=m.workspace_id AND a.source='http' ORDER BY a.checked_at DESC LIMIT 1;
 IF FOUND THEN
  SELECT coalesce(array_agg(u.path ORDER BY p.ordinal),'{}') INTO crawled FROM data.audit_page p JOIN data.url_ref u ON u.id=p.url_id
   WHERE p.workspace_id=m.workspace_id AND p.audit_id=crawl.id AND p.status=200 AND position('?' IN u.path)=0;
  PERFORM data.merge_index_list(m,2,crawled,NULL,NULL,NULL,NOT crawl.interrupted,at_ms);
 END IF;
 -- A website that did not answer is asked again sooner.
 UPDATE data.index_monitor SET list_due_at=at_ms+CASE WHEN paths IS NULL THEN 21600000 ELSE 86400000 END WHERE id=m.id;
 -- The next round begins once every page was asked since the start of this one.
 UPDATE data.index_monitor SET rounds=rounds+1,round_at=at_ms WHERE id=m.id AND rounds>0
  AND NOT EXISTS(SELECT FROM data.index_page p WHERE p.monitor=m.id AND (p.checked_at IS NULL OR p.checked_at<=m.round_at) AND p.failures<3);
 DELETE FROM data.index_day WHERE monitor=m.id AND day<(to_timestamp(at_ms/1000) AT TIME ZONE 'UTC')::date-400;
 PERFORM data.index_touch(m.workspace_id);
 RETURN true;
END $$;

-- Checks a person asks for ----------------------------------------------------------

-- Every request to the inspection counts, also without a watch. The earlier right check
-- (data.inspection_authority) belongs to the caller's session.
CREATE FUNCTION data.reserve_index_check(w uuid,source_id uuid,stamp text,wanted int) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE target text;
BEGIN
 PERFORM data.lock_source(w,'googleSearch');
 IF stamp IS NULL OR data.inspection_authority(w,source_id) IS DISTINCT FROM stamp THEN RETURN 'gone'; END IF;
 SELECT s.target INTO STRICT target FROM data.measurement_source s WHERE s.id=source_id;
 RETURN CASE WHEN data.reserve_index_quota(data.index_property(target),wanted,true,data.index_clock(NULL))=wanted THEN 'ok' ELSE 'quota' END;
END $$;
-- items: [{path, state, crawledAt, canonical}]. Watched pages take the reading, others are only shown.
CREATE FUNCTION data.save_index_check(w uuid,source_id uuid,stamp text,items jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m data.index_monitor; known jsonb;
BEGIN
 PERFORM data.lock_source(w,'googleSearch');
 IF stamp IS NULL OR data.inspection_authority(w,source_id) IS DISTINCT FROM stamp THEN RETURN false; END IF;
 IF jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items) NOT BETWEEN 1 AND 25 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO m FROM data.index_monitor WHERE workspace_id=w AND source=source_id FOR UPDATE;
 IF NOT FOUND THEN RETURN true; END IF;
 SELECT jsonb_agg(i.value||jsonb_build_object('id',p.id)) INTO known FROM jsonb_array_elements(items) i
  JOIN data.index_page p ON p.monitor=m.id AND p.path=i.value->>'path';
 IF known IS NOT NULL THEN
  PERFORM data.write_index_readings(m,known,data.index_clock(NULL));
  PERFORM app.changed(w);
 END IF;
 RETURN true;
END $$;

-- Reading ------------------------------------------------------------------------

-- Everyone who can read the website may see the readings. Null means no access or another source.
CREATE FUNCTION data.index_reader(w uuid,source_id uuid) RETURNS data.measurement_source
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT s FROM data.measurement_source s JOIN app.workspace a ON a.id=s.workspace_id AND a.customer_id=s.customer_id
 WHERE w=app.module_site('googleSearch',false) AND s.workspace_id=w AND s.id=source_id AND s.feature='googleSearch'
   AND s.provider='gsc' AND s.organization_id=app.config('org')::uuid
$$;
-- Pages one website can expect per day. Pages with clicks come back every week, the rest shares what is left.
CREATE FUNCTION data.index_days(pages int,clicked int,sites int) RETURNS int
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT greatest(1,ceil(pages/greatest(1950.0/greatest(sites,1)-clicked/7.0,780.0/greatest(sites,1))))::int
$$;
-- The change of a page that still holds: lost, back or new in the last 28 days, or waiting for the second reading.
CREATE FUNCTION data.index_view(monitor_id bigint,at_ms bigint) RETURNS TABLE(id bigint,path text,state smallint,checked_at bigint,
 crawled_at bigint,clicks int,impressions int,kind text,was smallint,since bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH moved AS MATERIALIZED (
  SELECT DISTINCT ON (c.page) c.page,c.was,c.at FROM data.index_change c JOIN data.index_page p ON p.id=c.page
  WHERE c.monitor=monitor_id AND c.at>at_ms-2419200000 AND ((p.state=1 AND c.now=1) OR (p.state>1 AND c.was=1))
  ORDER BY c.page,c.at DESC)
 SELECT p.id,p.path,p.state,p.checked_at,p.crawled_at,p.clicks,p.impressions,
  CASE WHEN p.suspect_at IS NOT NULL THEN 'pending' WHEN v.page IS NOT NULL THEN CASE WHEN p.state=1 THEN 'gained' ELSE 'dropped' END END,
  CASE WHEN p.suspect_at IS NOT NULL THEN 1::smallint ELSE v.was END,coalesce(p.suspect_at,v.at)
 FROM data.index_page p LEFT JOIN moved v ON v.page=p.id WHERE p.monitor=monitor_id
$$;
-- These two run once per page. Without a setting of their own PostgreSQL merges them into the calling
-- query. A setting would turn that into 50,000 separate calls. All callers fix the search path.
CREATE FUNCTION data.index_matches(state smallint,checked_at bigint,path text,kind text,f jsonb,at_ms bigint) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE f->>'status' WHEN 'unchecked' THEN state=0 WHEN 'excluded' THEN state>1
     ELSE f->>'status' IS NULL OR state=array_position(data.index_states(),f->>'status') END
  AND (f->>'move' IS NULL OR kind IS NOT DISTINCT FROM f->>'move')
  AND CASE f->>'age' WHEN 'never' THEN checked_at IS NULL WHEN 'recent' THEN coalesce(checked_at>=at_ms-604800000,false)
     WHEN 'older' THEN coalesce(checked_at<at_ms-1209600000,false) ELSE true END
  AND (f->>'text' IS NULL OR position(lower(f->>'text') IN lower(path))>0)
$$;
CREATE FUNCTION data.index_row(id bigint,path text,state smallint,checked_at bigint,crawled_at bigint,clicks int,impressions int,
 kind text,was smallint,since bigint) RETURNS jsonb
LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object('id',id,'path',path,'status',(data.index_states())[state],'checkedAt',checked_at,'crawledAt',crawled_at,
  'clicks',clicks,'impressions',impressions,'move',CASE WHEN kind IS NOT NULL THEN
   jsonb_build_object('kind',kind,'was',(data.index_states())[was],'at',since) END)
$$;

CREATE FUNCTION data.index_state(w uuid,source_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.measurement_source; m data.index_monitor; at_ms bigint:=data.index_clock(NULL); known int; total int; done int;
 asked int; clicked int; sites int; days int; stopped text; statuses jsonb; moves jsonb; trend jsonb;
BEGIN
 s:=data.index_reader(w,source_id);
 IF s.id IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO m FROM data.index_monitor WHERE workspace_id=w;
 IF m.id IS NULL THEN
  -- What Google, the search data and the last audit already know. The list itself is read after the start.
  SELECT greatest(
    coalesce((SELECT max((v->>'pages')::numeric) FROM jsonb_path_query(coalesce(s.snapshot,'{}'),'$.sitemaps[*]') v
      WHERE jsonb_typeof(v->'pages')='number'),0),
    coalesce((SELECT max(r.page_count) FROM data.search_row_set r WHERE r.workspace_id=w AND r.state='active'),0),
    coalesce((SELECT a.pages_checked FROM data.audit a WHERE a.workspace_id=w AND a.source='http' ORDER BY a.checked_at DESC LIMIT 1),0)) INTO known;
  SELECT count(*)+1 INTO sites FROM data.index_monitor x WHERE x.property=data.index_property(s.target) AND x.reason IS NULL;
  RETURN jsonb_build_object('watch',NULL,'offer',jsonb_build_object('found',known,'pages',least(known,50000),
   'days',data.index_days(least(known,50000),0,sites),'limit',2000));
 END IF;
 SELECT count(*),count(*) FILTER (WHERE p.state>0),count(*) FILTER (WHERE p.checked_at>m.round_at),count(*) FILTER (WHERE p.clicks>0)
  INTO total,known,asked,clicked FROM data.index_page p WHERE p.monitor=m.id;
 done:=CASE WHEN m.rounds=0 THEN known ELSE asked END;
 SELECT greatest(count(*),1) INTO sites FROM data.index_monitor x WHERE x.property=m.property AND x.reason IS NULL;
 -- Every page rests for a week after its check, so later rounds take at least that long.
 days:=greatest(data.index_days(total,clicked,sites),CASE WHEN m.rounds=0 THEN 1 ELSE 7 END);
 stopped:=coalesce(CASE WHEN m.source IS DISTINCT FROM s.id THEN 'property' END,m.reason,
   CASE WHEN data.index_authority(s.id) IS NULL THEN 'permission' END);
 WITH grouped AS MATERIALIZED (SELECT v.state,v.kind,count(*)::int AS n FROM data.index_view(m.id,at_ms) v WHERE v.state>0 GROUP BY v.state,v.kind)
 SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('status',(data.index_states())[x.state],'count',x.n) ORDER BY x.state)
    FROM (SELECT g.state,sum(g.n) AS n FROM grouped g GROUP BY g.state) x),'[]'),
  (SELECT jsonb_object_agg(k.kind,coalesce((SELECT jsonb_agg(jsonb_build_object('status',(data.index_states())[g.state],'count',g.n) ORDER BY g.state)
    FROM grouped g WHERE g.kind=k.kind),'[]')) FROM (VALUES ('dropped'),('gained'),('pending')) k(kind)) INTO statuses,moves;
 SELECT coalesce(jsonb_agg(jsonb_build_object('day',y.day,'gained',y.gained,'dropped',y.dropped) ORDER BY y.day),'[]') INTO trend
  FROM data.index_day y WHERE y.monitor=m.id AND y.day BETWEEN (to_timestamp(at_ms/1000) AT TIME ZONE 'UTC')::date-27
   AND (to_timestamp(at_ms/1000) AT TIME ZONE 'UTC')::date;
 RETURN jsonb_build_object('offer',NULL,'watch',jsonb_build_object('pause',stopped,'pages',total,'checked',known,'skipped',m.skipped,
  'round',jsonb_build_object('first',m.rounds=0,'done',done,'days',days,
   'endsAt',CASE WHEN stopped IS NULL AND total>0 THEN greatest(at_ms+ceil(days::numeric*(total-done)/total*86400000)::bigint,
     CASE WHEN m.rounds>0 THEN m.round_at+604800000 ELSE 0 END) END),
  'quota',jsonb_build_object('used',data.index_spent(m.property,at_ms),'limit',2000),
  'statuses',statuses,'moves',moves,'days',trend));
END $$;

-- q: {filter,sort,descending,page,size}
CREATE FUNCTION data.index_pages(w uuid,source_id uuid,q jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE mid bigint; at_ms bigint:=data.index_clock(NULL); sorting text:=q->>'sort'; falling boolean:=(q->>'descending')::boolean; result jsonb;
BEGIN
 IF (data.index_reader(w,source_id)).id IS NULL THEN RETURN NULL; END IF;
 SELECT id INTO mid FROM data.index_monitor WHERE workspace_id=w;
 IF mid IS NULL THEN RETURN jsonb_build_object('total',0,'page',1,'rows','[]'::jsonb); END IF;
 WITH hits AS MATERIALIZED (
  SELECT v.* FROM data.index_view(mid,at_ms) v WHERE data.index_matches(v.state,v.checked_at,v.path,v.kind,q->'filter',at_ms)
 ), page AS (
  SELECT h.*,row_number() OVER (ORDER BY
    CASE WHEN falling THEN CASE sorting WHEN 'clicks' THEN h.clicks WHEN 'checked' THEN h.checked_at WHEN 'since' THEN h.since END END DESC NULLS LAST,
    CASE WHEN NOT falling THEN CASE sorting WHEN 'clicks' THEN h.clicks WHEN 'checked' THEN h.checked_at WHEN 'since' THEN h.since END END ASC NULLS LAST,
    CASE WHEN falling AND sorting='path' THEN h.path END DESC,CASE WHEN NOT falling AND sorting='path' THEN h.path END,
    -- Without clicks the shown impressions decide.
    CASE WHEN sorting='clicks' THEN h.impressions*(CASE WHEN falling THEN -1 ELSE 1 END) END,h.id) AS n FROM hits h
 )
 SELECT jsonb_build_object('total',(SELECT count(*) FROM hits),'page',(q->>'page')::int,'rows',coalesce((SELECT jsonb_agg(
   data.index_row(p.id,p.path,p.state,p.checked_at,p.crawled_at,p.clicks,p.impressions,p.kind,p.was,p.since) ORDER BY p.n)
  FROM page p WHERE p.n>((q->>'page')::int-1)*(q->>'size')::int AND p.n<=(q->>'page')::int*(q->>'size')::int),'[]')) INTO result;
 RETURN result;
END $$;
-- One part of an export, by ID. A check in between neither repeats nor skips a page. It ends with the
-- 1,001st match and looks up the change of each page on the way (same rule as index_view), so a part does
-- not read the changes of the whole website. Compiling the query would take longer than running it.
CREATE FUNCTION data.index_rows(w uuid,source_id uuid,filter jsonb,after_id bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET jit=off AS $$
DECLARE mid bigint; at_ms bigint:=data.index_clock(NULL); result jsonb;
BEGIN
 IF (data.index_reader(w,source_id)).id IS NULL THEN RETURN NULL; END IF;
 SELECT m.id INTO mid FROM data.index_monitor m WHERE m.workspace_id=w;
 WITH part AS (
  SELECT p.id,p.path,p.state,p.checked_at,p.crawled_at,p.clicks,p.impressions,k.kind,
   CASE WHEN p.suspect_at IS NOT NULL THEN 1::smallint ELSE v.was END AS was,coalesce(p.suspect_at,v.at) AS since
  FROM data.index_page p LEFT JOIN LATERAL (
   SELECT c.was,c.at FROM data.index_change c WHERE c.page=p.id AND c.at>at_ms-2419200000
    AND ((p.state=1 AND c.now=1) OR (p.state>1 AND c.was=1)) ORDER BY c.at DESC LIMIT 1) v ON true
  CROSS JOIN LATERAL (SELECT CASE WHEN p.suspect_at IS NOT NULL THEN 'pending'
   WHEN v.at IS NOT NULL THEN CASE WHEN p.state=1 THEN 'gained' ELSE 'dropped' END END AS kind) k
  WHERE p.monitor=mid AND p.id>after_id AND data.index_matches(p.state,p.checked_at,p.path,k.kind,filter,at_ms) ORDER BY p.id LIMIT 1001
 ), kept AS (SELECT * FROM part ORDER BY id LIMIT 1000)
 SELECT jsonb_build_object('rows',coalesce((SELECT jsonb_agg(
   data.index_row(k.id,k.path,k.state,k.checked_at,k.crawled_at,k.clicks,k.impressions,k.kind,k.was,k.since) ORDER BY k.id) FROM kept k),'[]'),
  'next',CASE WHEN (SELECT count(*) FROM part)>1000 THEN (SELECT max(id) FROM kept) END) INTO result;
 RETURN result;
END $$;
CREATE FUNCTION data.index_page_detail(w uuid,source_id uuid,page_id bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=data.index_clock(NULL); result jsonb;
BEGIN
 IF (data.index_reader(w,source_id)).id IS NULL THEN RETURN NULL; END IF;
 SELECT jsonb_build_object('row',data.index_row(v.id,v.path,v.state,v.checked_at,v.crawled_at,v.clicks,v.impressions,v.kind,v.was,v.since),
  'canonical',p.canonical,'nextAt',CASE WHEN m.reason IS NULL AND p.due_at>at_ms THEN p.due_at END,
  'history',coalesce((SELECT jsonb_agg(jsonb_build_object('at',c.at,'status',(data.index_states())[c.now]) ORDER BY c.at DESC)
   FROM (SELECT x.at,x.now FROM data.index_change x WHERE x.page=p.id ORDER BY x.at DESC LIMIT 50) c),'[]')) INTO result
 FROM data.index_monitor m JOIN data.index_page p ON p.monitor=m.id AND p.id=page_id
 CROSS JOIN LATERAL data.index_view(m.id,at_ms) v WHERE m.workspace_id=w AND v.id=p.id;
 RETURN result;
END $$;

-- Rights --------------------------------------------------------------------------

DO $$ DECLARE f regprocedure; BEGIN
 FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='data' AND p.proname IN (
  'index_states','index_property','index_base','index_covers','index_clock','index_touch','index_only','index_authority',
  'unbind_index_monitor','clear_workspace_index','command_index','index_spent','reserve_index_quota','write_index_readings','index_ticket',
  'take_index_batch','continue_index','finish_index_batch','merge_index_list','take_index_search','finish_index_search','take_index_list',
  'continue_index_list','finish_index_list','reserve_index_check','save_index_check','index_reader','index_days','index_view','index_matches',
  'index_row','index_state','index_pages','index_rows','index_page_detail') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,cf_app,cf_worker',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION data.command_index(uuid,uuid,text),data.take_index_batch(bigint),data.continue_index(bigint,uuid,text),
 data.finish_index_batch(bigint,uuid,text,jsonb,text,bigint),data.take_index_search(bigint),
 data.finish_index_search(bigint,text,text[],int[],int[],boolean,bigint),data.reserve_index_check(uuid,uuid,text,int),
 data.save_index_check(uuid,uuid,text,jsonb),data.index_state(uuid,uuid),data.index_pages(uuid,uuid,jsonb),
 data.index_rows(uuid,uuid,jsonb,bigint),data.index_page_detail(uuid,uuid,bigint) TO cf_app;
GRANT EXECUTE ON FUNCTION data.take_index_list(bigint),data.continue_index_list(bigint,text),
 data.finish_index_list(bigint,text,text[],bigint[],boolean,bigint) TO cf_worker;

-- Deleting a website or organization. The quota rows name no website and expire after two days.
DO $$ BEGIN
 IF to_regclass('app.erasure_rule') IS NULL THEN RETURN; END IF;
 INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,v.mode,v.site,NULL,NULL,'{}'::jsonb,v.note FROM (VALUES
  (1,'data.index_monitor','erase','workspace_id=$1',''),
  (2,'data.index_page','cascade',NULL,'mit data.index_monitor'),
  (3,'data.index_change','cascade',NULL,'mit data.index_page'),
  (4,'data.index_day','cascade',NULL,'mit data.index_monitor'),
  (5,'data.index_quota','shared',NULL,'Tageskontingent je Property ohne Bezug zur Website, läuft nach zwei Tagen ab'),
  (6,'data.index_quota_stop','shared',NULL,'Pause je Property ohne Bezug zur Website')) v(n,relation,mode,site,note);
END $$;
