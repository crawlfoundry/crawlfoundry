-- The own page against the first ten results of a stored result page (docs/adr/0020-agent-access.md).
-- The web server only orders it. The worker reads the pages through the protected fetch service, one
-- page of a host at a time, and keeps counts, headings and single words, never the text of a page.
CREATE TABLE data.serp_benchmark(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 epoch uuid NOT NULL,
 actor text NOT NULL,
 -- The connection that asked for it. Its right counts until the last page is read.
 grant_id uuid,
 -- The result page behind it: a looked-up one, or the measurement of a saved keyword.
 lookup_id uuid,
 keyword_id uuid,
 phrase text NOT NULL,
 market text NOT NULL,
 language text NOT NULL,
 device text NOT NULL,
 location text NOT NULL,
 measured_at bigint NOT NULL,
 -- Null: no own page ranks yet, so the results stand alone, for example before a page is written.
 own_url text,
 own_position smallint,
 state text NOT NULL DEFAULT 'running',
 created_at bigint NOT NULL,
 finished_at bigint,
 CONSTRAINT serp_benchmark_bound CHECK (num_nonnulls(lookup_id,keyword_id)=1 AND state IN ('running','complete','stopped')
   AND (state='running')=(finished_at IS NULL) AND created_at>0 AND length(own_url) BETWEEN 9 AND 2100
   AND own_position BETWEEN 1 AND 100 AND (own_position IS NULL OR own_url IS NOT NULL))
);
CREATE INDEX serp_benchmark_recent ON data.serp_benchmark(workspace_id,created_at DESC,id);
CREATE INDEX serp_benchmark_running ON data.serp_benchmark(created_at) WHERE state='running';
CREATE TABLE data.serp_benchmark_page(
 benchmark_id uuid NOT NULL REFERENCES data.serp_benchmark(id) ON DELETE CASCADE,
 -- 0 is the own page if there is one, the others keep the order of the results.
 place smallint NOT NULL,
 position smallint,
 host text NOT NULL,
 -- Null: only the host may be named, so nobody can open it.
 url text,
 state text NOT NULL DEFAULT 'waiting',
 -- Why a page could not be read (linkCheckReasonFamily).
 reason text,
 status integer,
 facts jsonb,
 attempts integer NOT NULL DEFAULT 0,
 due_at bigint NOT NULL,
 checked_at bigint,
 CONSTRAINT serp_benchmark_page_pk PRIMARY KEY(benchmark_id,place),
 CONSTRAINT serp_benchmark_page_bound CHECK (place BETWEEN 0 AND 10 AND position BETWEEN 1 AND 100
   AND length(host) BETWEEN 1 AND 253 AND length(url)<=2100 AND status BETWEEN 100 AND 599 AND attempts BETWEEN 0 AND 3
   AND state IN ('waiting','reading','read','unreachable')
   AND (state IN ('waiting','reading'))=(checked_at IS NULL) AND (state='unreachable')=(reason IS NOT NULL)
   AND (state='read')=(facts IS NOT NULL) AND octet_length(facts::text)<=262144
   AND reason IN ('denied','robots','unreachable','oversize','interrupted','unsupported','busy','dns','redirect','status','address','incomplete'))
);
CREATE INDEX serp_benchmark_page_due ON data.serp_benchmark_page(due_at) WHERE checked_at IS NULL;
CREATE INDEX serp_benchmark_page_host ON data.serp_benchmark_page(host,checked_at DESC);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['serp_benchmark','serp_benchmark_page'] LOOP
  EXECUTE format('ALTER TABLE data.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE data.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON data.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
 END LOOP;
END $$;
CREATE POLICY benchmark_read ON data.serp_benchmark FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
CREATE POLICY not_deleted ON data.serp_benchmark AS RESTRICTIVE FOR SELECT TO cf_app
 USING (NOT id::text=ANY((SELECT app.trashed(app.module_site('keywords',false),'research.benchmark'))::text[]));
-- It names pages of a purchased result page. A program sees it as long as it may see that page.
CREATE POLICY shared_benchmark ON data.serp_benchmark AS RESTRICTIVE FOR SELECT TO cf_app
 USING ((SELECT app.channel())='app'
   OR EXISTS(SELECT FROM data.serp_lookup l WHERE l.workspace_id=serp_benchmark.workspace_id AND l.id=serp_benchmark.lookup_id)
   OR EXISTS(SELECT FROM data.rank_point p WHERE p.workspace_id=serp_benchmark.workspace_id AND p.keyword_id=serp_benchmark.keyword_id
     AND p.day=(serp_benchmark.measured_at/86400000)::integer));
CREATE POLICY benchmark_page_read ON data.serp_benchmark_page FOR SELECT TO cf_app
 USING (EXISTS(SELECT FROM data.serp_benchmark b WHERE b.id=benchmark_id));
GRANT SELECT ON data.serp_benchmark,data.serp_benchmark_page TO cf_app;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,v.mode,v.site,NULL,NULL,'{}'::jsonb,v.note FROM (VALUES
 (1,'data.serp_benchmark_page','cascade',NULL,'with data.serp_benchmark'),
 (2,'data.serp_benchmark','erase','workspace_id=$1','')) v(n,relation,mode,site,note);

-- When the crawler was last ready stays known while it is away. 0: never.
CREATE OR REPLACE FUNCTION app.mark_site_crawl(is_ready boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); was_ready boolean;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT ready AND seen>at_ms-45000 INTO was_ready FROM app.service_check WHERE name='site_crawl' FOR UPDATE;
 INSERT INTO app.service_check(name,seen,ready) VALUES('site_crawl',CASE WHEN is_ready THEN at_ms ELSE 0 END,is_ready)
 ON CONFLICT(name) DO UPDATE SET seen=greatest(service_check.seen,EXCLUDED.seen),ready=EXCLUDED.ready;
 IF coalesce(was_ready,false)<>is_ready THEN
   UPDATE app.workspace SET revision=revision+1 WHERE offline AND origin IS NULL;
   PERFORM pg_notify('cf_changes','');
 END IF;
END $$;
-- Why a start is refused without a crawler, null with one. One that was ready within the last five
-- minutes restarts. Without one waiting does not help.
CREATE FUNCTION app.site_crawl_refusal() RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.site_crawl_online() THEN NULL WHEN EXISTS(SELECT FROM app.service_check c WHERE c.name='site_crawl'
   AND c.seen>extract(epoch FROM clock_timestamp())*1000-300000) THEN 'unavailable' ELSE 'not_configured' END
$$;
REVOKE ALL ON FUNCTION app.site_crawl_refusal() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.site_crawl_refusal() TO cf_app;

-- {"id":…,"known":…} or {"error":code}. Nobody turns this into a crawler for foreign websites: it opens
-- addresses of a stored result page only, five comparisons at a time and 1,000 pages a day for a website.
CREATE FUNCTION data.start_serp_benchmark(w uuid,lookup uuid,keyword uuid,seen bigint,own text,own_place integer,pages jsonb,again boolean)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE bid uuid; at_ms bigint; n integer:=jsonb_array_length(pages); source record; refusal text;
 own_host text:=regexp_replace(split_part(own,'/',3),'^www[.]','');
BEGIN
 PERFORM app.lock_module(w,'keywords');
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF n NOT BETWEEN 1 AND 10 OR num_nonnulls(lookup,keyword)<>1 OR (own IS NULL AND own_place IS NULL OR own ~ '^https://') IS NOT TRUE
 THEN RAISE check_violation; END IF;
 IF own IS NOT NULL AND NOT EXISTS(SELECT FROM app.workspace s CROSS JOIN LATERAL (VALUES(s.domain),(split_part(s.origin,'/',3))) d(name)
   CROSS JOIN LATERAL (SELECT nullif(regexp_replace(d.name,'^www[.]',''),'') AS bare) b
   WHERE s.id=w AND (own_host=b.bare OR right(own_host,length(b.bare)+1)='.'||b.bare))
 THEN RAISE insufficient_privilege; END IF;
 IF lookup IS NOT NULL THEN
   SELECT l.phrase,l.market,l.language,l.device,l.location,l.measured_at,
     ARRAY(SELECT r.value->>'url' FROM jsonb_array_elements(l.value->'results') r) AS urls INTO source
   FROM data.serp_lookup l WHERE l.workspace_id=w AND l.kind='page' AND l.id=lookup;
 ELSE
   SELECT k.phrase,k.market,k.language,k.device,k.location,p.observed_at AS measured_at,
     ARRAY(SELECT h.url FROM data.rank_hit h WHERE h.workspace_id=w AND h.keyword_id=k.id AND h.day=p.day AND h.profile=p.profile) AS urls INTO source
   FROM data.keyword k JOIN data.rank_point p ON p.workspace_id=k.workspace_id AND p.keyword_id=k.id AND p.observed_at=seen
   WHERE k.workspace_id=w AND k.id=keyword ORDER BY p.profile DESC LIMIT 1;
 END IF;
 IF NOT FOUND OR EXISTS(SELECT FROM jsonb_array_elements(pages) p WHERE p.value->>'url' IS NOT NULL AND NOT p.value->>'url'=ANY(source.urls))
 THEN RAISE insufficient_privilege; END IF;
 -- The same comparison of the last day is the same one, unless somebody wants it read again.
 SELECT b.id INTO bid FROM data.serp_benchmark b WHERE b.workspace_id=w AND b.lookup_id IS NOT DISTINCT FROM lookup
   AND b.keyword_id IS NOT DISTINCT FROM keyword AND b.measured_at=source.measured_at AND b.own_url IS NOT DISTINCT FROM own
   AND (b.state='running' OR (b.state='complete' AND NOT again AND b.created_at>at_ms-86400000))
   AND NOT app.in_trash(w,'research.benchmark',b.id::text)
 ORDER BY b.created_at DESC,b.id LIMIT 1;
 IF FOUND THEN RETURN jsonb_build_object('id',bid,'known',true); END IF;
 refusal:=app.site_crawl_refusal();
 IF refusal IS NOT NULL THEN RETURN jsonb_build_object('error',refusal); END IF;
 IF (SELECT count(*) FROM data.serp_benchmark b WHERE b.workspace_id=w AND b.state='running')>=5 THEN RETURN '{"error":"rate_limited"}'; END IF;
 IF n+1+(SELECT count(*) FROM data.serp_benchmark b JOIN data.serp_benchmark_page p ON p.benchmark_id=b.id
     WHERE b.workspace_id=w AND b.created_at>at_ms-86400000)>1000 THEN RETURN '{"error":"limit_reached"}'; END IF;
 INSERT INTO data.serp_benchmark(workspace_id,epoch,actor,grant_id,lookup_id,keyword_id,phrase,market,language,device,location,measured_at,
   own_url,own_position,created_at)
 VALUES(w,app.config('epoch')::uuid,app.config('actor'),app.connection_id(),lookup,keyword,source.phrase,source.market,source.language,
   source.device,source.location,source.measured_at,own,own_place,at_ms) RETURNING id INTO bid;
 INSERT INTO data.serp_benchmark_page(benchmark_id,place,position,host,url,due_at)
 SELECT bid,0,own_place,split_part(own,'/',3),own,at_ms WHERE own IS NOT NULL;
 INSERT INTO data.serp_benchmark_page(benchmark_id,place,position,host,url,due_at,state,reason,checked_at)
 SELECT bid,p.place,(p.value->>'position')::smallint,p.value->>'host',p.value->>'url',at_ms,
   CASE WHEN p.value->>'url' IS NULL THEN 'unreachable' ELSE 'waiting' END,CASE WHEN p.value->>'url' IS NULL THEN 'address' END,
   CASE WHEN p.value->>'url' IS NULL THEN at_ms END
 FROM jsonb_array_elements(pages) WITH ORDINALITY p(value,place);
 RETURN jsonb_build_object('id',bid,'known',false);
END $$;

-- Pages nobody read any more say so.
CREATE FUNCTION data.end_serp_benchmark(bid uuid,outcome text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 UPDATE data.serp_benchmark_page SET state='unreachable',reason='interrupted',checked_at=at_ms WHERE benchmark_id=bid AND checked_at IS NULL;
 UPDATE data.serp_benchmark SET state=outcome,finished_at=at_ms WHERE id=bid AND state='running';
END $$;
-- Whoever started it may still work on the website, the module is open and the connection stands.
CREATE FUNCTION data.serp_benchmark_allowed(b data.serp_benchmark) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT b.state='running' AND EXISTS(SELECT FROM app.authority(b.actor,b.workspace_id) a
   JOIN app.organization o ON o.id=a.org CROSS JOIN app.installation i
   WHERE a.writable AND NOT app.closed_to(b.workspace_id,b.actor) AND i.epoch=b.epoch AND 'keywords'=ANY(app.features())
     AND NOT 'keywords'=ANY(i.disabled_modules||o.disabled_modules))
  AND NOT app.in_trash(b.workspace_id,'research.benchmark',b.id::text)
  AND (b.grant_id IS NULL OR EXISTS(SELECT FROM app.access_grant g
   JOIN app.grant_site t ON t.grant_id=g.id AND t.workspace_id=b.workspace_id
   JOIN app.grant_right r ON r.grant_id=g.id AND r.area='research' AND r.need='run'
   WHERE g.id=b.grant_id AND g.user_id=b.actor AND g.epoch=b.epoch AND NOT g.revoked AND g.expires_at>clock_timestamp() AND app.grant_owner(g)))
$$;
-- The next page to read. One page per host at a time and five seconds between two of them, across all
-- websites and together with the link check. A page the worker lost comes again, three times at most.
CREATE FUNCTION data.take_serp_benchmark(given bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b data.serp_benchmark; r data.serp_benchmark_page; at_ms bigint:=coalesce(given,floor(extract(epoch FROM clock_timestamp())*1000));
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.link_check'));
 FOR b IN SELECT * FROM data.serp_benchmark x WHERE x.state='running' ORDER BY x.created_at LOOP
   IF data.serp_benchmark_allowed(b) IS NOT TRUE OR b.created_at<at_ms-3600000 THEN PERFORM data.end_serp_benchmark(b.id,'stopped'); END IF;
 END LOOP;
 UPDATE data.serp_benchmark_page x SET state='unreachable',reason='interrupted',checked_at=at_ms
 WHERE x.checked_at IS NULL AND x.attempts=3 AND x.due_at<=at_ms;
 PERFORM data.end_serp_benchmark(x.id,'complete') FROM data.serp_benchmark x WHERE x.state='running'
   AND NOT EXISTS(SELECT FROM data.serp_benchmark_page y WHERE y.benchmark_id=x.id AND y.checked_at IS NULL);
 SELECT x.* INTO r FROM data.serp_benchmark_page x JOIN data.serp_benchmark k ON k.id=x.benchmark_id AND k.state='running'
 WHERE x.checked_at IS NULL AND x.due_at<=at_ms
   AND NOT EXISTS(SELECT FROM data.serp_benchmark_page y WHERE y.host=x.host AND (y.checked_at>at_ms-5000 OR (y.state='reading' AND y.due_at>at_ms)))
   AND NOT EXISTS(SELECT FROM data.link_check_row y WHERE y.host=x.host AND (y.checked_at>at_ms-5000 OR (y.state='reading' AND y.due_at>at_ms)))
 ORDER BY x.attempts,k.created_at,x.place LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE data.serp_benchmark_page SET state='reading',attempts=attempts+1,due_at=at_ms+120000 WHERE benchmark_id=r.benchmark_id AND place=r.place;
 RETURN (SELECT jsonb_build_object('benchmark',k.id,'place',r.place,'attempt',r.attempts+1,'workspaceId',k.workspace_id,
   'organizationId',s.organization_id,'url',r.url)
  FROM data.serp_benchmark k JOIN app.workspace s ON s.id=k.workspace_id WHERE k.id=r.benchmark_id);
END $$;
-- Asked before every request of the fetch service, robots.txt included.
CREATE FUNCTION data.continue_serp_benchmark(bid uuid,n integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_worker' AND app.ready() AND EXISTS(SELECT FROM data.serp_benchmark b
   JOIN data.serp_benchmark_page r ON r.benchmark_id=b.id AND r.place=n AND r.state='reading' WHERE b.id=bid AND data.serp_benchmark_allowed(b))
$$;
-- A retry waits half a minute, because somebody waits for the answer. The last one keeps its reason.
CREATE FUNCTION data.finish_serp_benchmark(bid uuid,n integer,attempt integer,result jsonb,again boolean,given bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=coalesce(given,floor(extract(epoch FROM clock_timestamp())*1000));
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM data.serp_benchmark b WHERE b.id=bid AND b.state='running' FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF again AND attempt<3 THEN
   UPDATE data.serp_benchmark_page SET state='waiting',due_at=at_ms+30000
   WHERE benchmark_id=bid AND place=n AND state='reading' AND attempts=attempt;
   RETURN FOUND;
 END IF;
 UPDATE data.serp_benchmark_page SET state=CASE WHEN result->>'reason' IS NULL THEN 'read' ELSE 'unreachable' END,
   reason=result->>'reason',status=(result->>'status')::int,facts=nullif(result->'facts','null'::jsonb),checked_at=at_ms
 WHERE benchmark_id=bid AND place=n AND state='reading' AND attempts=attempt;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT FROM data.serp_benchmark_page r WHERE r.benchmark_id=bid AND r.checked_at IS NULL)
   THEN PERFORM data.end_serp_benchmark(bid,'complete'); END IF;
 RETURN true;
END $$;

CREATE FUNCTION data.trash_find_benchmark(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT b.phrase FROM data.serp_benchmark b
 WHERE b.workspace_id=w AND b.id=data.trash_uuid(item) AND data.trash_manages(w,app.in_trash(w,'research.benchmark',item))
$$;
CREATE FUNCTION data.trash_erase_benchmark(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.serp_benchmark WHERE workspace_id=w AND id=data.trash_uuid(item)
$$;
INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore)
VALUES('research.benchmark','site','keywords','data.trash_find_benchmark','data.trash_erase_benchmark',NULL,NULL);

REVOKE ALL ON FUNCTION data.start_serp_benchmark(uuid,uuid,uuid,bigint,text,integer,jsonb,boolean),data.end_serp_benchmark(uuid,text),
 data.serp_benchmark_allowed(data.serp_benchmark),data.take_serp_benchmark(bigint),data.continue_serp_benchmark(uuid,integer),
 data.finish_serp_benchmark(uuid,integer,integer,jsonb,boolean,bigint),
 data.trash_find_benchmark(uuid,text),data.trash_erase_benchmark(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.start_serp_benchmark(uuid,uuid,uuid,bigint,text,integer,jsonb,boolean) TO cf_app;
GRANT EXECUTE ON FUNCTION data.take_serp_benchmark(bigint),data.continue_serp_benchmark(uuid,integer),
 data.finish_serp_benchmark(uuid,integer,integer,jsonb,boolean,bigint) TO cf_worker;
