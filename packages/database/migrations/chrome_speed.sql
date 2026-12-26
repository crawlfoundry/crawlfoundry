-- Loading times of real Chrome users (Chrome UX Report, docs/public/site-audit.md) for the own
-- website, its pages and confirmed competitors. Weeks that were read stay for years, so the
-- course grows past the period the source keeps. Lab values of an audit live elsewhere.
CREATE TABLE data.chrome_speed(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 host text NOT NULL CHECK (length(host) BETWEEN 3 AND 253 AND host=lower(host)),
 -- One page, or NULL for the whole website.
 path text CHECK (path ~ '^/' AND octet_length(path)<=1000),
 device text NOT NULL CHECK (device IN ('all','phone','desktop')),
 -- The address under which Chrome knows the website, with or without www.
 origin text CHECK (origin ~ '^https://[a-z0-9.-]+$'),
 checked_at bigint NOT NULL CHECK (checked_at>0),
 -- NULL: answered with values. empty: too few visits with Chrome. The others name a failed
 -- request and leave the weeks alone (sourceFailureFamily).
 reason text,
 CONSTRAINT chrome_speed_once UNIQUE NULLS NOT DISTINCT (workspace_id,host,path,device),
 CONSTRAINT chrome_speed_reason CHECK (reason IN ('access','unavailable','invalid','quota','mismatch','setup','empty'))
);
-- One row per week: {"lcp":[p75, share of good visits, share of poor visits]}, shares in per mille.
CREATE TABLE data.chrome_speed_week(
 speed uuid NOT NULL REFERENCES data.chrome_speed(id) ON DELETE CASCADE,
 first_day date NOT NULL,
 last_day date NOT NULL,
 metrics jsonb NOT NULL CHECK (jsonb_typeof(metrics)='object' AND octet_length(metrics::text)<=600),
 PRIMARY KEY(speed,last_day),
 CONSTRAINT chrome_speed_span CHECK (last_day>=first_day)
);
-- Requests per minute. The source allows 150 for the key of the whole installation.
CREATE TABLE data.chrome_speed_use(
 minute bigint PRIMARY KEY,
 used integer NOT NULL CHECK (used BETWEEN 1 AND 120)
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['chrome_speed','chrome_speed_week','chrome_speed_use'] LOOP
  EXECUTE format('ALTER TABLE data.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE data.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON data.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
 END LOOP;
END $$;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,v.mode,v.site,NULL,NULL,'{}'::jsonb,v.note FROM (VALUES
 (1,'data.chrome_speed_week','cascade',NULL,'with data.chrome_speed'),
 (2,'data.chrome_speed','erase','workspace_id=$1',''),
 (3,'data.chrome_speed_use','shared',NULL,'requests of the installation, gone after an hour')) v(n,relation,mode,site,note);
CREATE FUNCTION data.clear_chrome_speed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN DELETE FROM data.chrome_speed WHERE workspace_id=OLD.id; RETURN NULL; END $$;
CREATE TRIGGER clear_chrome_speed AFTER UPDATE OF organization_id,customer_id,domain ON app.workspace
 FOR EACH ROW WHEN ((OLD.organization_id,OLD.customer_id,OLD.domain)
   IS DISTINCT FROM (NEW.organization_id,NEW.customer_id,NEW.domain))
 EXECUTE FUNCTION data.clear_chrome_speed();

-- A connection reaches this in the area of the audit: reading, and the request to the source.
INSERT INTO app.grant_opening(area,need,feature) VALUES ('audit','read',''),('audit','run','') ON CONFLICT DO NOTHING;
-- Whoever may start free work on this website. A connection needs the right to run.
CREATE FUNCTION data.may_run(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.site_open(w,true) AND (app.channel()='app'
   OR (app.config('credential')::jsonb->>'right'='run' AND app.person_or_grant(w))),false) $$;
-- The same people and connections as data.may_run, asked while reading.
CREATE FUNCTION data.could_run(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.site_open(w,false) AND app.person_or_grant(w) AND EXISTS(SELECT FROM app.sites(w) s WHERE s.site=w AND s.writable)
   AND (app.channel()='app' OR app.config('credential')::jsonb->>'right'='run'),false) $$;

-- The own website and the competitors a person confirmed, nothing else.
CREATE FUNCTION data.chrome_speed_hosts(w uuid) RETURNS TABLE(host text,own boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.domain,true FROM app.workspace a WHERE a.id=w
 UNION ALL SELECT c.host,false FROM data.competitor c WHERE c.workspace_id=w AND c.state='confirmed' $$;
-- NULL as host: the whole website of everybody. Weeks run from the newest one back.
CREATE FUNCTION data.read_chrome_speed(w uuid,target text,page text,size integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.permits(w,false) AND app.person_or_grant(w) THEN (
  SELECT jsonb_agg(jsonb_build_object('host',h.host,'own',h.own,'readings',coalesce((
    SELECT jsonb_agg(jsonb_build_object('device',s.device,'origin',s.origin,'checkedAt',s.checked_at,'reason',s.reason,'weeks',coalesce((
      SELECT jsonb_agg(jsonb_build_object('from',k.first_day,'to',k.last_day,'metrics',k.metrics) ORDER BY k.last_day DESC)
      FROM (SELECT * FROM data.chrome_speed_week x WHERE x.speed=s.id ORDER BY x.last_day DESC LIMIT least(size,160)) k),'[]'::jsonb)))
    FROM data.chrome_speed s WHERE s.workspace_id=w AND s.host=h.host AND s.path IS NOT DISTINCT FROM page),'[]'::jsonb)) ORDER BY h.own DESC,h.host)
  FROM data.chrome_speed_hosts(w) h WHERE target IS NULL OR h.host=target) END $$;

-- Admits one address before anything is sent. NULL: not an address of this website. Without
-- requests it only checks the right.
CREATE FUNCTION data.open_chrome_speed(w uuid,target text,page text,asks integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); this_minute bigint:=at_ms/60000; busy integer; known text;
BEGIN
 IF data.may_run(w) IS NOT TRUE OR asks NOT BETWEEN 0 AND 6 THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM data.chrome_speed_hosts(w) h WHERE h.host=target) THEN RETURN NULL; END IF;
 IF asks=0 THEN RETURN '{"status":"fresh"}'; END IF;
 -- The source publishes once a week, so an answer of the last day is as good as a new one.
 IF (SELECT count(*)=3 FROM data.chrome_speed s WHERE s.workspace_id=w AND s.host=target AND s.path IS NOT DISTINCT FROM page
     AND s.checked_at>at_ms-86400000 AND coalesce(s.reason,'empty')='empty') THEN RETURN '{"status":"fresh"}'; END IF;
 IF (SELECT count(DISTINCT (s.host,s.path)) FROM data.chrome_speed s WHERE s.workspace_id=w AND (s.host,s.path) IS DISTINCT FROM (target,page))>=500
 THEN RETURN '{"status":"limit_reached"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.chrome_speed'));
 DELETE FROM data.chrome_speed_use u WHERE u.minute<this_minute-60;
 SELECT coalesce(sum(u.used),0) INTO busy FROM data.chrome_speed_use u WHERE u.minute=this_minute;
 IF busy+asks>120 THEN RETURN '{"status":"busy"}'; END IF;
 INSERT INTO data.chrome_speed_use AS u VALUES(this_minute,asks) ON CONFLICT(minute) DO UPDATE SET used=u.used+asks;
 SELECT s.origin INTO known FROM data.chrome_speed s WHERE s.workspace_id=w AND s.host=target AND s.origin IS NOT NULL
 ORDER BY s.path NULLS FIRST LIMIT 1;
 RETURN jsonb_build_object('status','open','origin',known);
END $$;
-- rows: [{device, origin, reason, weeks: [{from, to, metrics}]}]. A failed request keeps what is there.
CREATE FUNCTION data.store_chrome_speed(w uuid,target text,page text,rows jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; saved uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF data.may_run(w) IS NOT TRUE OR jsonb_array_length(rows) NOT BETWEEN 1 AND 3
   OR NOT EXISTS(SELECT FROM data.chrome_speed_hosts(w) h WHERE h.host=target) THEN RAISE insufficient_privilege; END IF;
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
 PERFORM app.changed(w);
END $$;
REVOKE ALL ON FUNCTION data.clear_chrome_speed(),data.may_run(uuid),data.could_run(uuid),data.chrome_speed_hosts(uuid),
 data.read_chrome_speed(uuid,text,text,integer),data.open_chrome_speed(uuid,text,text,integer),
 data.store_chrome_speed(uuid,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.could_run(uuid),data.read_chrome_speed(uuid,text,text,integer),data.open_chrome_speed(uuid,text,text,integer),
 data.store_chrome_speed(uuid,text,text,jsonb) TO cf_app;
