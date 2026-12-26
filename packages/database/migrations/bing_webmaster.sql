-- Figures of the own website at Bing (docs/public/bing.md). The sign-in uses the accounts of
-- google_access.sql as a third purpose. The figures stay apart from everything Google measured.
ALTER TABLE app.google_account DROP CONSTRAINT google_account_bound;
ALTER TABLE app.google_account ADD CONSTRAINT google_account_bound CHECK (
 provider IN ('gsc','ga4','bing') AND length(label) BETWEEN 1 AND 100 AND length(sealed) BETWEEN 48 AND 32768);
ALTER TABLE app.google_request DROP CONSTRAINT google_request_bound;
ALTER TABLE app.google_request ADD CONSTRAINT google_request_bound CHECK (
 provider IN ('gsc','ga4','bing') AND length(label) BETWEEN 1 AND 100 AND digest ~ '^[0-9a-f]{64}$'
 AND session_hash ~ '^[0-9a-f]{64}$' AND access_stamp ~ '^[0-9a-f]{64}$');
CREATE OR REPLACE FUNCTION app.google_module(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE kind WHEN 'gsc' THEN 'googleSearch' WHEN 'ga4' THEN 'monitoring' WHEN 'bing' THEN 'googleSearch' END $$;

CREATE TABLE data.bing_site(
 workspace_id uuid PRIMARY KEY REFERENCES app.workspace(id) ON DELETE CASCADE,
 -- NULL: whoever signed in left or lost the management right. The figures stay.
 account uuid REFERENCES app.google_account(id) ON DELETE SET NULL,
 -- The website as Bing spells it, for example https://www.example.com/.
 address text NOT NULL CHECK (address ~ '^https?://' AND length(address)<=300),
 linked_at bigint NOT NULL CHECK (linked_at>0),
 attempted_at bigint CHECK (attempted_at>0),
 fetched_at bigint CHECK (fetched_at>0),
 failure text CONSTRAINT bing_site_failure CHECK (failure IN ('access','unavailable','invalid','quota','mismatch','setup','empty')),
 lease uuid,
 -- The newest list only: [{path, links, from: [{url, anchor}]}].
 links jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(links)='array' AND octet_length(links::text)<=4194304)
);
CREATE INDEX bing_site_account ON data.bing_site(account);
CREATE TABLE data.bing_day(
 workspace_id uuid NOT NULL REFERENCES data.bing_site(workspace_id) ON DELETE CASCADE,
 day date NOT NULL,
 clicks integer CHECK (clicks>=0), impressions integer CHECK (impressions>=0),
 indexed bigint CHECK (indexed>=0), links bigint CHECK (links>=0),
 crawled integer CHECK (crawled>=0), errors integer CHECK (errors>=0), blocked integer CHECK (blocked>=0),
 PRIMARY KEY(workspace_id,day)
);
-- One search query or page in one week, as Bing counts it.
CREATE TABLE data.bing_row(
 workspace_id uuid NOT NULL REFERENCES data.bing_site(workspace_id) ON DELETE CASCADE,
 kind text NOT NULL CHECK (kind IN ('query','page')),
 week date NOT NULL,
 name text NOT NULL CHECK (octet_length(name) BETWEEN 1 AND 2000),
 clicks integer NOT NULL CHECK (clicks>=0), impressions integer NOT NULL CHECK (impressions>=0),
 position real CHECK (position>=0),
 PRIMARY KEY(workspace_id,kind,week,name)
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['bing_site','bing_day','bing_row'] LOOP
  EXECUTE format('ALTER TABLE data.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE data.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON data.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
 END LOOP;
END $$;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,'erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,'' FROM (VALUES
 (1,'data.bing_row'),(2,'data.bing_day'),(3,'data.bing_site')) v(n,relation);
INSERT INTO app.grant_opening(area,need,feature)
SELECT 'search_console',n.need,'googleSearch' FROM (VALUES ('read'),('run'),('delete')) n(need) ON CONFLICT DO NOTHING;

-- A sign-in that no website uses any more is not kept.
CREATE FUNCTION data.drop_bing_login(login uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM app.google_account a WHERE a.id=login AND a.provider='bing' AND NOT EXISTS(SELECT FROM data.bing_site b WHERE b.account=a.id);
 IF NOT FOUND THEN RETURN; END IF;
 INSERT INTO app.erasure(digest,erased_at) VALUES(encode(sha256(convert_to('google:'||login::text,'UTF8')),'hex'),
  floor(extract(epoch FROM clock_timestamp())*1000)) ON CONFLICT DO NOTHING;
END $$;
-- Another domain, customer or organization starts without the connection and its figures.
CREATE FUNCTION data.clear_bing() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE login uuid;
BEGIN
 DELETE FROM data.bing_site WHERE workspace_id=OLD.id RETURNING account INTO login;
 PERFORM data.drop_bing_login(login);
 RETURN NULL;
END $$;
CREATE TRIGGER clear_bing AFTER UPDATE OF organization_id,customer_id,domain ON app.workspace
 FOR EACH ROW WHEN ((OLD.organization_id,OLD.customer_id,OLD.domain)
   IS DISTINCT FROM (NEW.organization_id,NEW.customer_id,NEW.domain))
 EXECUTE FUNCTION data.clear_bing();

-- What people typed into Bing. Other areas open the module too, so the right of this one decides.
CREATE FUNCTION data.may_read_bing(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.module_site('googleSearch',false)=w
   AND (app.channel()='app' OR app.grant_allows(w,'search_console','read')),false) $$;
-- People need the management right. A connection needs the named right, NULL: only people.
CREATE FUNCTION data.lock_bing(w uuid,need text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_module(w,'googleSearch');
 IF app.channel()='app' THEN PERFORM app.lock_management(w,false);
 ELSIF (app.config('credential')::jsonb->>'area'='search_console' AND app.config('credential')::jsonb->>'right'=need
   AND app.grant_allows(w,'search_console',need)) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
END $$;
-- The sign-ins this person may use here: their own and those shared with other managers.
CREATE FUNCTION data.bing_logins(w uuid) RETURNS TABLE(id uuid,sealed text,own boolean,shared boolean,created_at bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.id,a.sealed,a.user_id=me.user_id,a.shared,a.created_at FROM app.workspace s
 JOIN app.membership me ON me.organization_id=s.organization_id AND me.user_id=app.config('actor') AND me.active
   AND (me.role IN ('owner','admin') OR me.level='manage')
 JOIN app.google_account a ON a.organization_id=s.organization_id AND a.provider='bing' AND a.epoch=app.config('epoch')::uuid
   AND (a.user_id=me.user_id OR a.shared)
 JOIN app.membership o ON o.organization_id=a.organization_id AND o.user_id=a.user_id AND o.active AND o.incarnation=a.incarnation
   AND (o.role IN ('owner','admin') OR o.level='manage')
 WHERE s.id=w $$;

-- The connection of this website. NULL: this website or its module is not visible.
CREATE FUNCTION data.bing_state(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN data.may_read_bing(w) THEN jsonb_build_object('connection',(
  SELECT jsonb_build_object('address',b.address,'signedIn',b.account IS NOT NULL,
   'usable',EXISTS(SELECT FROM data.bing_logins(w) l WHERE l.id=b.account),
   'fetchedAt',b.fetched_at,'failure',b.failure,'from',d.first,'to',d.last,
   'loading',b.lease IS NOT NULL AND b.attempted_at>extract(epoch FROM clock_timestamp())*1000-120000)
  FROM data.bing_site b CROSS JOIN LATERAL(SELECT min(x.day) AS first,max(x.day) AS last FROM data.bing_day x
    WHERE x.workspace_id=w AND x.clicks IS NOT NULL) d WHERE b.workspace_id=w)) END $$;
-- The sign-ins to try when a website is connected: its own one, then the newest.
CREATE FUNCTION data.usable_bing(w uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.lock_bing(w,NULL);
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'sealed',l.sealed,'own',l.own,'current',l.current)
   ORDER BY l.current DESC,l.created_at DESC,l.id),'[]'::jsonb)
  FROM (SELECT x.*,EXISTS(SELECT FROM data.bing_site b WHERE b.workspace_id=w AND b.account=x.id) AS current
   FROM data.bing_logins(w) x ORDER BY current DESC,x.created_at DESC,x.id LIMIT 10) l);
END $$;
-- Reads this website through one sign-in from now on. Another address at Bing starts anew.
CREATE FUNCTION data.link_bing(w uuid,login uuid,place text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE earlier uuid;
BEGIN
 PERFORM data.lock_bing(w,NULL);
 IF NOT EXISTS(SELECT FROM data.bing_logins(w) l WHERE l.id=login) THEN RAISE insufficient_privilege; END IF;
 SELECT b.account INTO earlier FROM data.bing_site b WHERE b.workspace_id=w;
 DELETE FROM data.bing_site b WHERE b.workspace_id=w AND b.address<>place;
 INSERT INTO data.bing_site AS b(workspace_id,account,address,linked_at)
 VALUES(w,login,place,floor(extract(epoch FROM clock_timestamp())*1000))
 ON CONFLICT(workspace_id) DO UPDATE SET account=excluded.account,linked_at=excluded.linked_at,failure=NULL,lease=NULL,attempted_at=NULL;
 IF earlier IS DISTINCT FROM login THEN PERFORM data.drop_bing_login(earlier); END IF;
 PERFORM app.changed(w);
END $$;
-- Opens one fetch. Bing publishes days and weeks, so once a minute is plenty.
CREATE FUNCTION data.open_bing(w uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); b data.bing_site; login record; token uuid:=gen_random_uuid(); pause bigint;
BEGIN
 PERFORM data.lock_bing(w,'run');
 SELECT * INTO b FROM data.bing_site x WHERE x.workspace_id=w FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"status":"not_connected"}'; END IF;
 pause:=b.attempted_at+CASE WHEN b.lease IS NULL THEN 60000 ELSE 120000 END-at_ms;
 IF pause>0 THEN RETURN jsonb_build_object('status','wait','seconds',ceil(pause/1000.0)); END IF;
 SELECT * INTO login FROM data.bing_logins(w) l WHERE l.id=b.account;
 IF NOT FOUND THEN RETURN '{"status":"no_login"}'; END IF;
 UPDATE data.bing_site SET lease=token,attempted_at=at_ms WHERE workspace_id=w;
 RETURN jsonb_build_object('status','open','lease',token,'account',login.id,'sealed',login.sealed,'address',b.address);
END $$;
-- Asked again before every request to Bing.
CREATE FUNCTION data.bing_held(w uuid,token uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.module_site('googleSearch',false)=w AND EXISTS(SELECT FROM data.bing_site b
   JOIN data.bing_logins(w) l ON l.id=b.account WHERE b.workspace_id=w AND b.lease=token),false) $$;
-- Keeps 16 months, like the reports of Search Console.
CREATE FUNCTION data.close_bing(w uuid,token uuid,days jsonb,weeks jsonb,linked jsonb,why text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.lock_bing(w,'run');
 UPDATE data.bing_site b SET lease=NULL,failure=why,links=coalesce(linked,b.links),
   fetched_at=CASE WHEN why IS NULL THEN at_ms ELSE b.fetched_at END WHERE b.workspace_id=w AND b.lease=token;
 IF NOT FOUND THEN RETURN false; END IF;
 IF why IS NULL THEN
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
 END IF;
 PERFORM app.changed(w);
 RETURN true;
END $$;
-- The figures go with the connection, the sign-in with the last website that used it.
CREATE FUNCTION data.leave_bing(w uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE login uuid;
BEGIN
 PERFORM data.lock_bing(w,'delete');
 DELETE FROM data.bing_site WHERE workspace_id=w RETURNING account INTO login;
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM data.drop_bing_login(login);
 PERFORM app.changed(w);
END $$;

CREATE FUNCTION data.bing_days(w uuid,first date,last date) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN data.may_read_bing(w) THEN coalesce((SELECT jsonb_agg(jsonb_build_object('day',d.day,'clicks',d.clicks,
   'impressions',d.impressions,'indexed',d.indexed,'links',d.links,'crawled',d.crawled,'errors',d.errors,'blocked',d.blocked) ORDER BY d.day)
  FROM data.bing_day d WHERE d.workspace_id=w AND d.day BETWEEN first AND last),'[]'::jsonb) END $$;
-- Queries or pages over the newest weeks next to the same number of weeks before.
CREATE FUNCTION data.bing_rows(w uuid,what text,weeks integer,search text,skip integer,size integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH held AS (SELECT r.week FROM data.bing_row r WHERE data.may_read_bing(w) AND r.workspace_id=w AND r.kind=what GROUP BY r.week),
 span AS (SELECT max(h.week) AS last,min(h.week) AS oldest,max(h.week)-weeks*7 AS edge FROM held h),
 summed AS (SELECT r.name,coalesce(sum(r.clicks) FILTER (WHERE r.week>s.edge),0) AS clicks,
   coalesce(sum(r.impressions) FILTER (WHERE r.week>s.edge),0) AS impressions,
   sum(r.position::float8*r.impressions) FILTER (WHERE r.week>s.edge AND r.position IS NOT NULL)
    /nullif(sum(r.impressions) FILTER (WHERE r.week>s.edge AND r.position IS NOT NULL),0) AS position,
   coalesce(sum(r.clicks) FILTER (WHERE r.week<=s.edge),0) AS clicks_before,
   coalesce(sum(r.impressions) FILTER (WHERE r.week<=s.edge),0) AS impressions_before
  FROM data.bing_row r CROSS JOIN span s WHERE r.workspace_id=w AND r.kind=what AND r.week>s.last-weeks*14
   AND (search IS NULL OR strpos(lower((r.name) COLLATE pg_catalog.pg_unicode_fast),lower((search) COLLATE pg_catalog.pg_unicode_fast))>0) GROUP BY r.name),
 shown AS (SELECT * FROM summed WHERE clicks>0 OR impressions>0)
 SELECT CASE WHEN data.may_read_bing(w) THEN jsonb_build_object('total',(SELECT count(*) FROM shown),
  'from',(SELECT min(h.week) FROM held h CROSS JOIN span s WHERE h.week>s.edge),'to',(SELECT s.last+6 FROM span s),
  -- Only a span Bing covered in full can be compared.
  'compared',coalesce((SELECT s.oldest<=s.last-weeks*14+7 FROM span s),false),
  'items',coalesce((SELECT jsonb_agg(jsonb_build_object('name',i.name,'clicks',i.clicks,'impressions',i.impressions,
    'position',round(i.position::numeric,1),'clicksBefore',i.clicks_before,'impressionsBefore',i.impressions_before)
    ORDER BY i.clicks DESC,i.impressions DESC,i.name)
   FROM (SELECT * FROM shown ORDER BY clicks DESC,impressions DESC,name OFFSET skip LIMIT least(size,501)) i),'[]'::jsonb)) END $$;
CREATE FUNCTION data.bing_links(w uuid,search text,skip integer,size integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH linked AS (SELECT v.value AS page,v.ordinality AS place FROM data.bing_site b
   CROSS JOIN LATERAL jsonb_array_elements(b.links) WITH ORDINALITY v
   WHERE data.may_read_bing(w) AND b.workspace_id=w AND (search IS NULL OR strpos(lower((v.value->>'path') COLLATE pg_catalog.pg_unicode_fast),lower((search) COLLATE pg_catalog.pg_unicode_fast))>0))
 SELECT CASE WHEN data.may_read_bing(w) THEN jsonb_build_object('total',(SELECT count(*) FROM linked),
  'items',coalesce((SELECT jsonb_agg(i.page ORDER BY i.place)
   FROM (SELECT * FROM linked ORDER BY place OFFSET skip LIMIT least(size,501)) i),'[]'::jsonb)) END $$;
REVOKE ALL ON FUNCTION data.drop_bing_login(uuid),data.clear_bing(),data.may_read_bing(uuid),data.lock_bing(uuid,text),data.bing_logins(uuid),
 data.bing_state(uuid),data.usable_bing(uuid),data.link_bing(uuid,uuid,text),data.open_bing(uuid),data.bing_held(uuid,uuid),
 data.close_bing(uuid,uuid,jsonb,jsonb,jsonb,text),data.leave_bing(uuid),data.bing_days(uuid,date,date),
 data.bing_rows(uuid,text,integer,text,integer,integer),data.bing_links(uuid,text,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.bing_state(uuid),data.usable_bing(uuid),data.link_bing(uuid,uuid,text),data.open_bing(uuid),data.bing_held(uuid,uuid),
 data.close_bing(uuid,uuid,jsonb,jsonb,jsonb,text),data.leave_bing(uuid),data.bing_days(uuid,date,date),
 data.bing_rows(uuid,text,integer,text,integer,integer),data.bing_links(uuid,text,integer,integer) TO cf_app;
