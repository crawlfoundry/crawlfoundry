-- Some pages of the own website beside as many of every confirmed competitor
-- (docs/public/site-audit.md). Like the comparison with the first ten results (serp_benchmarks.sql)
-- the web server only orders it. The worker reads the pages through the protected fetch service and
-- keeps counts and broken rules of the audit, never the text of a page.
CREATE TABLE data.site_comparison(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 epoch uuid NOT NULL,
 actor text NOT NULL,
 -- The connection that asked for it. Its right counts until the last page is read.
 grant_id uuid,
 state text NOT NULL DEFAULT 'running',
 created_at bigint NOT NULL,
 finished_at bigint,
 CONSTRAINT site_comparison_bound CHECK (state IN ('running','complete','stopped')
   AND (state='running')=(finished_at IS NULL) AND created_at>0)
);
CREATE INDEX site_comparison_recent ON data.site_comparison(workspace_id,created_at DESC,id);
-- One at a time for a website.
CREATE UNIQUE INDEX site_comparison_running ON data.site_comparison(workspace_id) WHERE state='running';
CREATE TABLE data.site_comparison_page(
 comparison_id uuid NOT NULL REFERENCES data.site_comparison(id) ON DELETE CASCADE,
 place smallint NOT NULL,
 -- As the website or the competitor is called, whichever of its two names the address carries.
 host text NOT NULL,
 url text NOT NULL,
 -- home: the start page. known: from stored data of the website. link: found on the start page.
 source text NOT NULL,
 state text NOT NULL DEFAULT 'waiting',
 -- Why a page could not be read (linkCheckReasonFamily).
 reason text,
 status integer,
 facts jsonb,
 attempts integer NOT NULL DEFAULT 0,
 due_at bigint NOT NULL,
 checked_at bigint,
 CONSTRAINT site_comparison_page_pk PRIMARY KEY(comparison_id,place),
 CONSTRAINT site_comparison_page_once UNIQUE(comparison_id,url),
 CONSTRAINT site_comparison_page_bound CHECK (place BETWEEN 0 AND 109 AND length(host) BETWEEN 1 AND 253
   AND length(url) BETWEEN 9 AND 2100 AND source IN ('home','known','link') AND status BETWEEN 100 AND 599
   AND attempts BETWEEN 0 AND 3 AND state IN ('waiting','reading','read','unreachable')
   AND (state IN ('waiting','reading'))=(checked_at IS NULL) AND (state='unreachable')=(reason IS NOT NULL)
   AND (state='read')=(facts IS NOT NULL) AND octet_length(facts::text)<=4096
   AND reason IN ('denied','robots','unreachable','oversize','interrupted','unsupported','busy','dns','redirect','status','address','incomplete'))
);
CREATE INDEX site_comparison_page_due ON data.site_comparison_page(due_at) WHERE checked_at IS NULL;
CREATE INDEX site_comparison_page_host ON data.site_comparison_page(host,checked_at DESC);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['site_comparison','site_comparison_page'] LOOP
  EXECUTE format('ALTER TABLE data.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE data.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON data.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
 END LOOP;
END $$;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,v.mode,v.site,NULL,NULL,'{}'::jsonb,v.note FROM (VALUES
 (1,'data.site_comparison_page','cascade',NULL,'with data.site_comparison'),
 (2,'data.site_comparison','erase','workspace_id=$1','')) v(n,relation,mode,site,note);
-- Another domain is another website, and another customer has other competitors.
CREATE FUNCTION data.clear_site_comparison() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN DELETE FROM data.site_comparison WHERE workspace_id=OLD.id; RETURN NULL; END $$;
CREATE TRIGGER clear_site_comparison AFTER UPDATE OF organization_id,customer_id,domain ON app.workspace
 FOR EACH ROW WHEN ((OLD.organization_id,OLD.customer_id,OLD.domain)
   IS DISTINCT FROM (NEW.organization_id,NEW.customer_id,NEW.domain))
 EXECUTE FUNCTION data.clear_site_comparison();

-- Whether an address belongs to a website, with or without www.
CREATE FUNCTION data.on_host(name text,url text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(url ~ '^https://[^/?#@:]+/' AND length(url)<=2100
   AND regexp_replace(split_part(url,'/',3),'^www[.]','')=regexp_replace(name,'^www[.]',''),false) $$;
-- One page of a website at a time and five seconds between two of them, whoever reads it: this
-- comparison, the one with the first ten results or the link check. Both names are one website.
CREATE FUNCTION data.host_rests(name text,at_ms bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM data.site_comparison_page y WHERE y.host IN (b.bare,'www.'||b.bare)
     AND (y.checked_at>at_ms-5000 OR (y.state='reading' AND y.due_at>at_ms)))
   AND NOT EXISTS(SELECT FROM data.serp_benchmark_page y WHERE y.host IN (b.bare,'www.'||b.bare)
     AND (y.checked_at>at_ms-5000 OR (y.state='reading' AND y.due_at>at_ms)))
   AND NOT EXISTS(SELECT FROM data.link_check_row y WHERE y.host IN (b.bare,'www.'||b.bare)
     AND (y.checked_at>at_ms-5000 OR (y.state='reading' AND y.due_at>at_ms)))
 FROM (SELECT regexp_replace(name,'^www[.]','') AS bare) b $$;
-- What both comparisons read for a website since a moment. A running one counts with all pages it
-- may still find.
CREATE FUNCTION data.compared_pages(w uuid,since bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (SELECT count(*) FROM data.serp_benchmark b JOIN data.serp_benchmark_page p ON p.benchmark_id=b.id
     WHERE b.workspace_id=w AND b.created_at>since)
   +(SELECT coalesce(sum(CASE c.state WHEN 'running' THEN 10*n.hosts ELSE n.pages END),0)::bigint
     FROM data.site_comparison c CROSS JOIN LATERAL (SELECT count(*) AS pages,count(DISTINCT p.host) AS hosts
       FROM data.site_comparison_page p WHERE p.comparison_id=c.id) n
     WHERE c.workspace_id=w AND c.created_at>since) $$;

-- Pages nobody read any more say so.
CREATE FUNCTION data.end_site_comparison(cid uuid,outcome text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 UPDATE data.site_comparison_page SET state='unreachable',reason='interrupted',checked_at=at_ms WHERE comparison_id=cid AND checked_at IS NULL;
 UPDATE data.site_comparison SET state=outcome,finished_at=at_ms WHERE id=cid AND state='running';
END $$;
-- {"id":…,"known":…} or {"error":code}. Whoever may start a free crawl of the website may start it.
-- Nobody turns it into a crawler for foreign websites: it opens the start page and up to nine more
-- pages of the own website and of confirmed competitors, within the 1,000 pages a day a website may
-- compare. A foreign website takes part in 100 comparisons a day, as many as crawls of it may start.
CREATE FUNCTION data.start_site_comparison(w uuid,pages jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cid uuid; hosts integer; at_ms bigint; refusal text;
BEGIN
 IF data.may_run(w) IS NOT TRUE OR data.may_crawl(w) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM data.lock_site(w);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT c.id INTO cid FROM data.site_comparison c WHERE c.workspace_id=w AND c.state='running';
 IF FOUND THEN
   IF NOT app.in_trash(w,'audit.comparison',cid::text) THEN RETURN jsonb_build_object('id',cid,'known',true); END IF;
   PERFORM data.end_site_comparison(cid,'stopped');
 END IF;
 IF jsonb_typeof(pages) IS DISTINCT FROM 'array' OR jsonb_array_length(pages)>99 THEN RAISE check_violation; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(pages) p WHERE NOT EXISTS(SELECT FROM data.chrome_speed_hosts(w) h
     WHERE h.host=p.value->>'host' AND data.on_host(h.host,p.value->>'url'))) THEN RAISE insufficient_privilege; END IF;
 SELECT count(*) INTO hosts FROM data.chrome_speed_hosts(w);
 IF hosts<2 THEN RETURN '{"error":"no_competitor"}'; END IF;
 refusal:=app.site_crawl_refusal();
 IF refusal IS NOT NULL THEN RETURN jsonb_build_object('error',refusal); END IF;
 IF 10*hosts+data.compared_pages(w,at_ms-86400000)>1000 THEN RETURN '{"error":"limit_reached"}'; END IF;
 INSERT INTO data.site_comparison(workspace_id,epoch,actor,grant_id,created_at)
 VALUES(w,app.config('epoch')::uuid,app.config('actor'),app.connection_id(),at_ms) RETURNING id INTO cid;
 WITH host AS MATERIALIZED (SELECT h.host,h.own,h.own IS NOT TRUE AND (SELECT count(*) FROM data.site_comparison_page p
     JOIN data.site_comparison c ON c.id=p.comparison_id AND c.created_at>=at_ms/86400000*86400000
     WHERE p.host=h.host AND p.source='home')>=100 AS tired FROM data.chrome_speed_hosts(w) h
 ), chosen AS (SELECT h.host,h.own,p.value->>'url' AS url,row_number() OVER (PARTITION BY h.host ORDER BY p.ord) AS rank
   FROM jsonb_array_elements(pages) WITH ORDINALITY p(value,ord) JOIN host h ON h.host=p.value->>'host' AND NOT h.tired
 ), every AS (SELECT host,own,'https://'||host||'/' AS url,'home' AS source,0 AS rank,tired FROM host
   UNION ALL SELECT host,own,url,'known',rank,false FROM chosen WHERE rank<10)
 INSERT INTO data.site_comparison_page(comparison_id,place,host,url,source,due_at,state,reason,checked_at)
 SELECT cid,row_number() OVER (ORDER BY e.rank,e.own DESC,e.host)-1,e.host,e.url,e.source,at_ms,
   CASE WHEN e.tired THEN 'unreachable' ELSE 'waiting' END,CASE WHEN e.tired THEN 'busy' END,CASE WHEN e.tired THEN at_ms END
 FROM every e;
 RETURN jsonb_build_object('id',cid,'known',false);
END $$;

-- Whoever started it may still work on the website and the connection stands.
CREATE FUNCTION data.site_comparison_allowed(c data.site_comparison) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.state='running' AND EXISTS(SELECT FROM app.authority(c.actor,c.workspace_id) a CROSS JOIN app.installation i
   WHERE a.writable AND NOT app.closed_to(c.workspace_id,c.actor) AND i.epoch=c.epoch)
  AND NOT app.in_trash(c.workspace_id,'audit.comparison',c.id::text)
  AND (c.grant_id IS NULL OR EXISTS(SELECT FROM app.access_grant g
   JOIN app.grant_site t ON t.grant_id=g.id AND t.workspace_id=c.workspace_id
   JOIN app.grant_right r ON r.grant_id=g.id AND r.area='audit' AND r.need='run'
   WHERE g.id=c.grant_id AND g.user_id=c.actor AND g.epoch=c.epoch AND NOT g.revoked AND g.expires_at>clock_timestamp() AND app.grant_owner(g)))
$$;
-- The next page to read. A page the worker lost comes again, three times at most.
CREATE FUNCTION data.take_site_comparison(given bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c data.site_comparison; r data.site_comparison_page; at_ms bigint:=coalesce(given,floor(extract(epoch FROM clock_timestamp())*1000));
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.link_check'));
 FOR c IN SELECT * FROM data.site_comparison x WHERE x.state='running' ORDER BY x.created_at LOOP
   IF data.site_comparison_allowed(c) IS NOT TRUE OR c.created_at<at_ms-3600000 THEN PERFORM data.end_site_comparison(c.id,'stopped'); END IF;
 END LOOP;
 UPDATE data.site_comparison_page x SET state='unreachable',reason='interrupted',checked_at=at_ms
 WHERE x.checked_at IS NULL AND x.attempts=3 AND x.due_at<=at_ms;
 PERFORM data.end_site_comparison(x.id,'complete') FROM data.site_comparison x WHERE x.state='running'
   AND NOT EXISTS(SELECT FROM data.site_comparison_page y WHERE y.comparison_id=x.id AND y.checked_at IS NULL);
 SELECT x.* INTO r FROM data.site_comparison_page x JOIN data.site_comparison k ON k.id=x.comparison_id AND k.state='running'
 WHERE x.checked_at IS NULL AND x.due_at<=at_ms AND data.host_rests(x.host,at_ms)
 ORDER BY x.attempts,k.created_at,x.place LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE data.site_comparison_page SET state='reading',attempts=attempts+1,due_at=at_ms+120000 WHERE comparison_id=r.comparison_id AND place=r.place;
 RETURN (SELECT jsonb_build_object('comparison',k.id,'place',r.place,'attempt',r.attempts+1,'workspaceId',k.workspace_id,
   'organizationId',s.organization_id,'url',r.url,'home',r.source='home')
  FROM data.site_comparison k JOIN app.workspace s ON s.id=k.workspace_id WHERE k.id=r.comparison_id);
END $$;
-- Asked before every request of the fetch service, robots.txt included. A competitor somebody took
-- out meanwhile is not read any further.
CREATE FUNCTION data.continue_site_comparison(cid uuid,n integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_worker' AND app.ready() AND EXISTS(SELECT FROM data.site_comparison c
   JOIN data.site_comparison_page r ON r.comparison_id=c.id AND r.place=n AND r.state='reading'
   JOIN LATERAL data.chrome_speed_hosts(c.workspace_id) h ON h.host=r.host
   WHERE c.id=cid AND data.site_comparison_allowed(c))
$$;
-- The start page also brings links of its own website, which fill up to ten pages. A retry waits
-- half a minute, because somebody waits for the answer. The last one keeps its reason.
CREATE FUNCTION data.finish_site_comparison(cid uuid,n integer,attempt integer,result jsonb,again boolean,given bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.site_comparison_page; at_ms bigint:=coalesce(given,floor(extract(epoch FROM clock_timestamp())*1000));
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM data.site_comparison c WHERE c.id=cid AND c.state='running' FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF again AND attempt<3 THEN
   UPDATE data.site_comparison_page SET state='waiting',due_at=at_ms+30000
   WHERE comparison_id=cid AND place=n AND state='reading' AND attempts=attempt;
   RETURN FOUND;
 END IF;
 UPDATE data.site_comparison_page SET state=CASE WHEN result->>'reason' IS NULL THEN 'read' ELSE 'unreachable' END,
   reason=result->>'reason',status=(result->>'status')::int,facts=nullif(result->'facts','null'::jsonb),checked_at=at_ms
 WHERE comparison_id=cid AND place=n AND state='reading' AND attempts=attempt RETURNING * INTO r;
 IF NOT FOUND THEN RETURN false; END IF;
 IF r.source='home' AND r.state='read' AND jsonb_typeof(result->'links')='array' THEN
   INSERT INTO data.site_comparison_page(comparison_id,place,host,url,source,due_at)
   SELECT cid,(SELECT max(p.place) FROM data.site_comparison_page p WHERE p.comparison_id=cid)+row_number() OVER (ORDER BY l.ord),
     r.host,l.url,'link',at_ms
   FROM (SELECT x.url,min(x.ord) AS ord FROM jsonb_array_elements_text(result->'links') WITH ORDINALITY x(url,ord)
     WHERE data.on_host(r.host,x.url) AND NOT EXISTS(SELECT FROM data.site_comparison_page p WHERE p.comparison_id=cid AND p.host=r.host
       AND substr(p.url,9+length(split_part(p.url,'/',3)))=substr(x.url,9+length(split_part(x.url,'/',3))))
     GROUP BY x.url ORDER BY 2
     LIMIT greatest(0,10-(SELECT count(*) FROM data.site_comparison_page p WHERE p.comparison_id=cid AND p.host=r.host))) l;
 END IF;
 IF NOT EXISTS(SELECT FROM data.site_comparison_page p WHERE p.comparison_id=cid AND p.checked_at IS NULL)
   THEN PERFORM data.end_site_comparison(cid,'complete'); END IF;
 RETURN true;
END $$;
-- One comparison, or the newest one. It shows the website and who is a competitor today.
CREATE FUNCTION data.read_site_comparison(w uuid,wanted uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH known AS MATERIALIZED (SELECT c.id,c.state,c.created_at,c.finished_at FROM data.site_comparison c
   WHERE c.workspace_id=w AND c.id::text<>ALL((SELECT app.trashed(w,'audit.comparison'))::text[])
   ORDER BY c.created_at DESC,c.id)
 SELECT CASE WHEN app.permits(w,false) AND app.person_or_grant(w) THEN jsonb_build_object('mayRun',data.could_run(w),
   'ready',app.site_crawl_online(),
   'hosts',(SELECT coalesce(jsonb_agg(jsonb_build_object('host',h.host,'own',h.own) ORDER BY h.own DESC,h.host),'[]'::jsonb)
     FROM data.chrome_speed_hosts(w) h),
   'comparison',(SELECT jsonb_build_object('id',k.id,'state',k.state,'startedAt',k.created_at,'finishedAt',k.finished_at,
     'pages',(SELECT coalesce(jsonb_agg(jsonb_build_object('host',p.host,'url',p.url,'source',p.source,
         'state',CASE p.state WHEN 'reading' THEN 'waiting' ELSE p.state END,'reason',p.reason,'status',p.status,'facts',p.facts) ORDER BY p.place),'[]'::jsonb)
       FROM data.site_comparison_page p JOIN data.chrome_speed_hosts(w) h ON h.host=p.host WHERE p.comparison_id=k.id))
     FROM known k WHERE wanted IS NULL OR k.id=wanted ORDER BY k.created_at DESC,k.id LIMIT 1)) END $$;

-- The readers that were there first keep the same distance to a website.
DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('data.take_serp_benchmark(bigint)','
   AND NOT EXISTS(SELECT FROM data.serp_benchmark_page y WHERE y.host=x.host AND (y.checked_at>at_ms-5000 OR (y.state=''reading'' AND y.due_at>at_ms)))
   AND NOT EXISTS(SELECT FROM data.link_check_row y WHERE y.host=x.host AND (y.checked_at>at_ms-5000 OR (y.state=''reading'' AND y.due_at>at_ms)))',
   ' AND data.host_rests(x.host,at_ms)'),
  ('data.take_link_check(bigint)','
   AND NOT EXISTS(SELECT FROM data.link_check_row y WHERE y.host=x.host AND (y.checked_at>at_ms-5000 OR (y.state=''reading'' AND y.due_at>at_ms)))',
   ' AND data.host_rests(x.host,at_ms)'),
  -- Both comparisons share the pages of a day.
  ('data.start_serp_benchmark(uuid,uuid,uuid,bigint,text,integer,jsonb,boolean)','(SELECT count(*) FROM data.serp_benchmark b JOIN data.serp_benchmark_page p ON p.benchmark_id=b.id
     WHERE b.workspace_id=w AND b.created_at>at_ms-86400000)','data.compared_pages(w,at_ms-86400000)'),
  ('data.market_maintain()',' DELETE FROM data.serp_benchmark WHERE created_at<long_ago;',' DELETE FROM data.serp_benchmark WHERE created_at<long_ago;
 DELETE FROM data.site_comparison WHERE created_at<long_ago;')
  ) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;

CREATE FUNCTION data.trash_find_comparison(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.domain||', '||to_char(to_timestamp(c.created_at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD')
 FROM data.site_comparison c JOIN app.workspace s ON s.id=c.workspace_id
 WHERE c.workspace_id=w AND c.id=data.trash_uuid(item)
   AND (data.right_among('delete') OR (data.right_among('write') AND app.in_trash(w,'audit.comparison',item))) $$;
CREATE FUNCTION data.trash_erase_comparison(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.site_comparison WHERE workspace_id=w AND id=data.trash_uuid(item) $$;
INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore)
VALUES('audit.comparison','site',NULL,'data.trash_find_comparison','data.trash_erase_comparison',NULL,NULL);

REVOKE ALL ON FUNCTION data.clear_site_comparison(),data.on_host(text,text),data.host_rests(text,bigint),data.compared_pages(uuid,bigint),
 data.end_site_comparison(uuid,text),data.start_site_comparison(uuid,jsonb),data.site_comparison_allowed(data.site_comparison),
 data.take_site_comparison(bigint),data.continue_site_comparison(uuid,integer),
 data.finish_site_comparison(uuid,integer,integer,jsonb,boolean,bigint),data.read_site_comparison(uuid,uuid),
 data.trash_find_comparison(uuid,text),data.trash_erase_comparison(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.start_site_comparison(uuid,jsonb),data.read_site_comparison(uuid,uuid) TO cf_app;
GRANT EXECUTE ON FUNCTION data.take_site_comparison(bigint),data.continue_site_comparison(uuid,integer),
 data.finish_site_comparison(uuid,integer,integer,jsonb,boolean,bigint) TO cf_worker;
