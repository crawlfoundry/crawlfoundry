-- Bing and the loading times of Chrome users are read by themselves (docs/public/bing.md,
-- docs/public/site-audit.md). Both run in the server, which alone holds the keys, and without a
-- person. Every start is counted before anything is sent, so a lost process ends with a reason too.

-- When this installation works on a website without a person: not on an archived one or one that
-- is about to move, and not for a module that is switched off. No feature: no module decides.
CREATE FUNCTION data.runs_alone(w uuid,feature text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.workspace s JOIN app.organization o ON o.id=s.organization_id CROSS JOIN app.installation i
  WHERE s.id=w AND i.enabled AND app.closure_state(w) IS NULL AND NOT app.transfer_pending(w)
   AND (feature IS NULL OR (feature=ANY(app.features()) AND NOT feature=ANY(i.disabled_modules||o.disabled_modules)))) $$;
-- A failure that may pass by itself is asked again after ten minutes and after an hour. NULL: the
-- reason stands, and the next day begins anew.
CREATE FUNCTION data.fetch_pause(why text,attempts integer) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN why IN ('unavailable','quota') THEN CASE attempts WHEN 1 THEN 600000 WHEN 2 THEN 3600000 END END $$;

-- Bing --------------------------------------------------------------------------------
-- NULL as due: nothing helps but a new sign-in.
ALTER TABLE data.bing_site ADD COLUMN due_at bigint CHECK (due_at>0),
 ADD COLUMN attempts smallint NOT NULL DEFAULT 0 CONSTRAINT bing_site_attempts CHECK (attempts BETWEEN 0 AND 3);
UPDATE data.bing_site SET due_at=coalesce(fetched_at,linked_at)+86400000 WHERE failure IS DISTINCT FROM 'access';
CREATE INDEX bing_site_due ON data.bing_site(due_at);

-- The sign-in this website reads with, as long as its owner may still lend it.
CREATE FUNCTION data.bing_background(w uuid) RETURNS TABLE(id uuid,sealed text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.id,a.sealed FROM data.bing_site b JOIN app.workspace s ON s.id=b.workspace_id
 JOIN app.google_account a ON a.id=b.account AND a.organization_id=s.organization_id AND a.provider='bing' AND a.epoch=app.config('epoch')::uuid
 JOIN app.membership o ON o.organization_id=a.organization_id AND o.user_id=a.user_id AND o.active AND o.incarnation=a.incarnation
   AND (o.role IN ('owner','admin') OR o.level='manage')
 WHERE b.workspace_id=w AND data.runs_alone(w,'googleSearch')
   AND (a.shared OR EXISTS(SELECT FROM app.authority(a.user_id,w) x WHERE x.writable)) $$;
-- Stores one answer for people and for the timer. again: how long until the next attempt of the
-- same day. Until then no reason is stored. Keeps 16 months, like the reports of Search Console.
CREATE FUNCTION data.keep_bing(w uuid,token uuid,days jsonb,weeks jsonb,linked jsonb,why text,again bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 UPDATE data.bing_site b SET lease=NULL,links=coalesce(linked,b.links),
   fetched_at=CASE WHEN why IS NULL THEN at_ms ELSE b.fetched_at END,
   failure=CASE WHEN again IS NULL THEN why ELSE b.failure END,
   attempts=CASE WHEN again IS NULL THEN 0 ELSE b.attempts END,
   due_at=CASE WHEN again IS NOT NULL THEN at_ms+again WHEN why='access' THEN NULL ELSE at_ms+86400000 END
 WHERE b.workspace_id=w AND b.lease=token;
 IF NOT FOUND THEN RETURN false; END IF;
 IF why IS NOT NULL THEN RETURN true; END IF;
 INSERT INTO data.bing_day AS d(workspace_id,day,clicks,impressions,indexed,links,crawled,errors,blocked)
 SELECT w,v.day,v.clicks,v.impressions,v.indexed,v.links,v.crawled,v.errors,v.blocked
 FROM jsonb_to_recordset(days) v(day date,clicks integer,impressions integer,indexed bigint,links bigint,crawled integer,errors integer,blocked integer)
 ON CONFLICT(workspace_id,day) DO UPDATE SET clicks=coalesce(excluded.clicks,d.clicks),impressions=coalesce(excluded.impressions,d.impressions),
  indexed=coalesce(excluded.indexed,d.indexed),links=coalesce(excluded.links,d.links),crawled=coalesce(excluded.crawled,d.crawled),
  errors=coalesce(excluded.errors,d.errors),blocked=coalesce(excluded.blocked,d.blocked);
 -- A week that Bing delivers again replaces the stored one as a whole.
 DELETE FROM data.bing_row r USING (SELECT DISTINCT v.kind,v.week FROM jsonb_to_recordset(weeks) v(kind text,week date)) n
 WHERE r.workspace_id=w AND r.kind=n.kind AND r.week=n.week;
 INSERT INTO data.bing_row(workspace_id,kind,week,name,clicks,impressions,position)
 SELECT w,v.kind,v.week,v.name,v.clicks,v.impressions,v.position
 FROM jsonb_to_recordset(weeks) v(kind text,week date,name text,clicks integer,impressions integer,position real);
 DELETE FROM data.bing_day d WHERE d.workspace_id=w AND d.day<current_date-488;
 DELETE FROM data.bing_row r WHERE r.workspace_id=w AND r.week<current_date-488;
 RETURN true;
END $$;
CREATE OR REPLACE FUNCTION data.close_bing(w uuid,token uuid,days jsonb,weeks jsonb,linked jsonb,why text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.lock_bing(w,'run');
 IF NOT data.keep_bing(w,token,days,weeks,linked,why,NULL) THEN RETURN false; END IF;
 PERFORM app.changed(w);
 RETURN true;
END $$;
-- Reads this website through one sign-in from now on. Another address at Bing starts anew.
CREATE OR REPLACE FUNCTION data.link_bing(w uuid,login uuid,place text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE earlier uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.lock_bing(w,NULL);
 IF NOT EXISTS(SELECT FROM data.bing_logins(w) l WHERE l.id=login) THEN RAISE insufficient_privilege; END IF;
 SELECT b.account INTO earlier FROM data.bing_site b WHERE b.workspace_id=w;
 DELETE FROM data.bing_site b WHERE b.workspace_id=w AND b.address<>place;
 -- The person who connects reads at once. The timer steps in when that did not happen.
 INSERT INTO data.bing_site AS b(workspace_id,account,address,linked_at,due_at) VALUES(w,login,place,at_ms,at_ms+300000)
 ON CONFLICT(workspace_id) DO UPDATE SET account=excluded.account,linked_at=excluded.linked_at,due_at=excluded.due_at,
   attempts=0,failure=NULL,lease=NULL,attempted_at=NULL;
 -- The sign-in works again, so the other websites that read with it go on as well.
 UPDATE data.bing_site b SET failure=NULL,attempts=0,due_at=at_ms+300000 WHERE b.workspace_id IN (
  SELECT x.workspace_id FROM data.bing_site x WHERE x.account=login AND x.failure='access' FOR UPDATE SKIP LOCKED);
 IF earlier IS DISTINCT FROM login THEN PERFORM data.drop_bing_login(earlier); END IF;
 PERFORM app.changed(w);
END $$;

-- The next website whose figures are a day old. Three at a time for the whole installation.
CREATE FUNCTION data.take_bing() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); b data.bing_site; login record; token uuid:=gen_random_uuid();
BEGIN
 PERFORM data.index_only('cf_app');
 PERFORM pg_advisory_xact_lock(hashtext('cf.bing'));
 IF (SELECT count(*) FROM data.bing_site x WHERE x.lease IS NOT NULL AND x.attempted_at>at_ms-120000)>=3 THEN RETURN NULL; END IF;
 FOR b IN SELECT x.* FROM data.bing_site x WHERE x.due_at<=at_ms AND x.account IS NOT NULL
    AND (x.lease IS NULL OR x.attempted_at<=at_ms-120000)
   ORDER BY x.due_at LIMIT 50 FOR UPDATE SKIP LOCKED LOOP
  SELECT * INTO login FROM data.bing_background(b.workspace_id);
  IF NOT FOUND THEN
   -- Archived, on the move or without the module. Looks again later, so it is in nobody's way.
   UPDATE data.bing_site SET due_at=at_ms+3600000,lease=NULL,attempts=0 WHERE workspace_id=b.workspace_id;
   CONTINUE;
  END IF;
  IF b.attempts>=3 THEN
   -- A process that was lost with the last attempt.
   UPDATE data.bing_site SET lease=token WHERE workspace_id=b.workspace_id;
   PERFORM data.keep_bing(b.workspace_id,token,NULL,NULL,NULL,'unavailable',NULL);
   PERFORM data.index_touch(b.workspace_id);
   CONTINUE;
  END IF;
  UPDATE data.bing_site SET lease=token,attempted_at=at_ms,attempts=b.attempts+1 WHERE workspace_id=b.workspace_id;
  RETURN (SELECT jsonb_build_object('site',s.id,'org',s.organization_id,'domain',s.domain,'account',login.id,'sealed',login.sealed,
    'address',b.address,'lease',token) FROM app.workspace s WHERE s.id=b.workspace_id);
 END LOOP;
 RETURN NULL;
END $$;
-- Asked again before every request to Bing.
CREATE FUNCTION data.continue_bing(w uuid,token uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.index_only('cf_app');
 RETURN EXISTS(SELECT FROM data.bing_site b JOIN data.bing_background(w) l ON l.id=b.account WHERE b.workspace_id=w AND b.lease=token);
END $$;
CREATE FUNCTION data.finish_bing(w uuid,token uuid,days jsonb,weeks jsonb,linked jsonb,why text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE tried integer; again bigint;
BEGIN
 PERFORM data.index_only('cf_app');
 SELECT b.attempts INTO tried FROM data.bing_site b WHERE b.workspace_id=w AND b.lease=token FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT FROM data.bing_background(w)) THEN
  UPDATE data.bing_site SET lease=NULL WHERE workspace_id=w;
  RETURN false;
 END IF;
 again:=data.fetch_pause(why,tried);
 PERFORM data.keep_bing(w,token,days,weeks,linked,why,again);
 IF again IS NULL THEN PERFORM data.index_touch(w); END IF;
 RETURN true;
END $$;

-- Chrome users ------------------------------------------------------------------------
-- What became of one host in the newest week that was asked for.
CREATE TABLE data.chrome_speed_turn(
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 host text NOT NULL CHECK (length(host) BETWEEN 3 AND 253),
 week integer NOT NULL CHECK (week>0),
 attempts smallint NOT NULL CONSTRAINT chrome_speed_turn_attempts CHECK (attempts BETWEEN 0 AND 3),
 -- NULL: done until the next week.
 next_at bigint CHECK (next_at>0),
 lease uuid,
 PRIMARY KEY(workspace_id,host)
);
ALTER TABLE data.chrome_speed_turn ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.chrome_speed_turn FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.chrome_speed_turn TO cf_migrate USING (true) WITH CHECK (true);
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+1,'data.chrome_speed_turn','erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,'';
-- For the notice to the operator.
CREATE INDEX chrome_speed_setup ON data.chrome_speed(checked_at) WHERE reason='setup';

-- The source publishes on Mondays around 04:00 UTC without promising the hour, so a week begins on
-- Tuesday at that time. One answer covers 40 weeks: a week that was missed closes by itself.
CREATE FUNCTION data.chrome_week(at_ms bigint) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT ((at_ms-446400000)/604800000)::integer $$;
-- The own website and confirmed competitors, these only with their module. Never single pages, and
-- nothing where nobody ever asked for these values.
CREATE FUNCTION data.chrome_speed_followed(w uuid) RETURNS TABLE(host text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT h.host FROM data.chrome_speed_hosts(w) h
 WHERE EXISTS(SELECT FROM data.chrome_speed s WHERE s.workspace_id=w)
   AND data.runs_alone(w,CASE WHEN NOT h.own THEN 'competition' END) $$;
CREATE OR REPLACE FUNCTION data.clear_chrome_speed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM data.chrome_speed WHERE workspace_id=OLD.id;
 DELETE FROM data.chrome_speed_turn WHERE workspace_id=OLD.id;
 RETURN NULL;
END $$;
-- Stores answers for people and for the timer. A failed request keeps what is there.
CREATE FUNCTION data.keep_chrome_speed(w uuid,target text,page text,rows jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; saved uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.chrome_speed'),hashtext(w::text));
 FOR r IN SELECT * FROM jsonb_to_recordset(rows) AS x(device text,origin text,reason text,weeks jsonb) LOOP
  INSERT INTO data.chrome_speed AS s(workspace_id,host,path,device,origin,checked_at,reason)
  VALUES(w,target,page,r.device,r.origin,at_ms,r.reason)
  ON CONFLICT ON CONSTRAINT chrome_speed_once DO UPDATE SET origin=coalesce(excluded.origin,s.origin),checked_at=at_ms,reason=excluded.reason
  RETURNING s.id INTO saved;
  INSERT INTO data.chrome_speed_week AS k(speed,first_day,last_day,metrics)
  SELECT saved,v."from",v."to",v.metrics FROM jsonb_to_recordset(r.weeks) AS v("from" date,"to" date,metrics jsonb)
  ON CONFLICT(speed,last_day) DO UPDATE SET first_day=excluded.first_day,metrics=excluded.metrics
  WHERE (k.first_day,k.metrics) IS DISTINCT FROM (excluded.first_day,excluded.metrics);
  -- Three years of a whole website, one year of a page.
  DELETE FROM data.chrome_speed_week k WHERE k.speed=saved
    AND k.last_day<(to_timestamp(at_ms/1000) AT TIME ZONE 'UTC')::date-CASE WHEN page IS NULL THEN 1100 ELSE 380 END;
 END LOOP;
 -- A host nobody follows any more leaves with its weeks.
 DELETE FROM data.chrome_speed s WHERE s.workspace_id=w AND NOT EXISTS(SELECT FROM data.chrome_speed_hosts(w) h WHERE h.host=s.host);
 DELETE FROM data.chrome_speed_turn t WHERE t.workspace_id=w AND NOT EXISTS(SELECT FROM data.chrome_speed_hosts(w) h WHERE h.host=t.host);
END $$;
-- rows: [{device, origin, reason, weeks: [{from, to, metrics}]}].
CREATE OR REPLACE FUNCTION data.store_chrome_speed(w uuid,target text,page text,rows jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.may_run(w) IS NOT TRUE OR jsonb_array_length(rows) NOT BETWEEN 1 AND 3
   OR NOT EXISTS(SELECT FROM data.chrome_speed_hosts(w) h WHERE h.host=target) THEN RAISE insufficient_privilege; END IF;
 PERFORM data.keep_chrome_speed(w,target,page,rows);
 PERFORM app.changed(w);
END $$;

-- The next host without the values of this week. Half of every minute stays free for people.
CREATE FUNCTION data.take_chrome_speed(asks integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); this_minute bigint:=at_ms/60000;
 this_week integer:=data.chrome_week(at_ms); since bigint:=this_week::bigint*604800000+446400000; d record; token uuid:=gen_random_uuid(); known text;
BEGIN
 PERFORM data.index_only('cf_app');
 IF (asks BETWEEN 1 AND 6) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.chrome_speed'));
 IF coalesce((SELECT u.used FROM data.chrome_speed_use u WHERE u.minute=this_minute),0)+asks>60 THEN RETURN NULL; END IF;
 LOOP
  SELECT a.id AS site,f.host,CASE WHEN t.week=this_week THEN t.attempts ELSE 0 END AS tried INTO d
  FROM (SELECT DISTINCT s.workspace_id AS id FROM data.chrome_speed s) a CROSS JOIN LATERAL data.chrome_speed_followed(a.id) f
  LEFT JOIN data.chrome_speed_turn t ON t.workspace_id=a.id AND t.host=f.host
  WHERE (t.week IS DISTINCT FROM this_week OR t.next_at<=at_ms)
   -- Somebody fetched them this week already.
   AND (SELECT count(*) FROM data.chrome_speed s WHERE s.workspace_id=a.id AND s.host=f.host AND s.path IS NULL
     AND s.checked_at>=since AND coalesce(s.reason,'empty')='empty')<3
  ORDER BY t.week NULLS FIRST,t.next_at NULLS FIRST,a.id,f.host LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF d.tried>=3 THEN
   -- A process that was lost with the last attempt.
   PERFORM data.keep_chrome_speed(d.site,d.host,NULL,(SELECT jsonb_agg(jsonb_build_object('device',v.device,'reason','unavailable','weeks','[]'::jsonb))
     FROM unnest(ARRAY['all','phone','desktop']) v(device)));
   UPDATE data.chrome_speed_turn t SET lease=NULL,attempts=0,next_at=at_ms+86400000 WHERE t.workspace_id=d.site AND t.host=d.host;
   PERFORM data.index_touch(d.site);
   CONTINUE;
  END IF;
  INSERT INTO data.chrome_speed_turn AS t(workspace_id,host,week,attempts,next_at,lease)
  VALUES(d.site,d.host,this_week,d.tried+1,at_ms+120000,token)
  ON CONFLICT(workspace_id,host) DO UPDATE SET week=excluded.week,attempts=excluded.attempts,next_at=excluded.next_at,lease=excluded.lease;
  DELETE FROM data.chrome_speed_use u WHERE u.minute<this_minute-60;
  INSERT INTO data.chrome_speed_use AS u VALUES(this_minute,asks) ON CONFLICT(minute) DO UPDATE SET used=u.used+asks;
  SELECT s.origin INTO known FROM data.chrome_speed s WHERE s.workspace_id=d.site AND s.host=d.host AND s.origin IS NOT NULL
  ORDER BY s.path NULLS FIRST LIMIT 1;
  RETURN jsonb_build_object('site',d.site,'host',d.host,'origin',known,'lease',token);
 END LOOP;
END $$;
-- Asked again before every request to the source.
CREATE FUNCTION data.continue_chrome_speed(w uuid,target text,token uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.index_only('cf_app');
 RETURN EXISTS(SELECT FROM data.chrome_speed_turn t JOIN data.chrome_speed_followed(w) f ON f.host=t.host
  WHERE t.workspace_id=w AND t.host=target AND t.lease=token);
END $$;
CREATE FUNCTION data.finish_chrome_speed(w uuid,target text,token uuid,rows jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); tried integer; again bigint; answered jsonb;
BEGIN
 PERFORM data.index_only('cf_app');
 IF (jsonb_array_length(rows) BETWEEN 1 AND 3) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.chrome_speed'),hashtext(w::text));
 SELECT t.attempts INTO tried FROM data.chrome_speed_turn t WHERE t.workspace_id=w AND t.host=target AND t.lease=token FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT FROM data.chrome_speed_followed(w) f WHERE f.host=target) THEN
  UPDATE data.chrome_speed_turn t SET lease=NULL WHERE t.workspace_id=w AND t.host=target;
  RETURN false;
 END IF;
 -- What failed for now is asked again and leaves no reason until the last attempt.
 SELECT min(data.fetch_pause(r.value->>'reason',tried)),
   jsonb_agg(r.value) FILTER (WHERE data.fetch_pause(r.value->>'reason',tried) IS NULL)
 INTO again,answered FROM jsonb_array_elements(rows) r;
 IF answered IS NOT NULL THEN
  PERFORM data.keep_chrome_speed(w,target,NULL,answered);
  PERFORM data.index_touch(w);
 END IF;
 UPDATE data.chrome_speed_turn t SET lease=NULL,attempts=CASE WHEN again IS NULL THEN 0 ELSE t.attempts END,
   next_at=at_ms+coalesce(again,CASE WHEN EXISTS(SELECT FROM jsonb_array_elements(answered) r WHERE r.value->>'reason'<>'empty') THEN 86400000 END)
 WHERE t.workspace_id=w AND t.host=target;
 RETURN true;
END $$;

-- Services whose access of the installation was refused today. Only the operator can mend that.
CREATE FUNCTION jobs.webmaster_notices() RETURNS TABLE(service text,day text,operator text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); since bigint:=at_ms-at_ms%86400000;
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY SELECT v.name,to_char(to_timestamp(since/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD'),
   (SELECT u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id)
 FROM (VALUES ('chrome',EXISTS(SELECT FROM data.chrome_speed s WHERE s.reason='setup' AND s.checked_at>=since)),
   ('bing',EXISTS(SELECT FROM data.bing_site b WHERE b.failure='setup' AND b.attempted_at>=since))) v(name,refused) WHERE v.refused;
END $$;

-- IndexNow ----------------------------------------------------------------------------
-- Which pages of changes that are live nobody reported since. changes: [{id, at, paths}]. NULL:
-- whoever asks may not report them. Nothing here sends anything.
CREATE FUNCTION data.unreported_changes(w uuid,changes jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.site_open(w,false) AND CASE WHEN app.channel()='app'
    THEN EXISTS(SELECT FROM app.sites(w) s WHERE s.site=w AND s.writable) ELSE app.grant_allows(w,'audit','run') END
 THEN jsonb_build_object('proven',EXISTS(SELECT FROM data.index_ping p WHERE p.workspace_id=w AND p.host IS NOT NULL),
  'changes',coalesce((SELECT jsonb_agg(jsonb_build_object('id',o.id,'paths',o.paths)) FROM (
   SELECT c.id,jsonb_agg(p.path ORDER BY p.n) AS paths FROM jsonb_to_recordset(changes) AS c(id uuid,at bigint,paths jsonb)
   CROSS JOIN LATERAL jsonb_array_elements_text(c.paths) WITH ORDINALITY p(path,n)
   WHERE NOT EXISTS(SELECT FROM data.index_ping_address a JOIN data.index_ping_batch b ON b.id=a.batch
     WHERE a.workspace_id=w AND a.path=p.path AND b.state<>'failed' AND b.sent_at>=c.at)
   GROUP BY c.id) o),'[]'::jsonb)) END $$;

REVOKE ALL ON FUNCTION data.runs_alone(uuid,text),data.fetch_pause(text,integer),data.bing_background(uuid),
 data.keep_bing(uuid,uuid,jsonb,jsonb,jsonb,text,bigint),data.take_bing(),data.continue_bing(uuid,uuid),
 data.finish_bing(uuid,uuid,jsonb,jsonb,jsonb,text),data.chrome_week(bigint),data.chrome_speed_followed(uuid),
 data.keep_chrome_speed(uuid,text,text,jsonb),data.take_chrome_speed(integer),data.continue_chrome_speed(uuid,text,uuid),
 data.finish_chrome_speed(uuid,text,uuid,jsonb),jobs.webmaster_notices(),data.unreported_changes(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.take_bing(),data.continue_bing(uuid,uuid),data.finish_bing(uuid,uuid,jsonb,jsonb,jsonb,text),
 data.take_chrome_speed(integer),data.continue_chrome_speed(uuid,text,uuid),data.finish_chrome_speed(uuid,text,uuid,jsonb),
 data.unreported_changes(uuid,jsonb) TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.webmaster_notices() TO cf_worker;
