-- The free link check (docs/backlinks.md). The own crawler opens the linking pages of saved links
-- and says whether each link still stands. The web server only orders it. The worker reads the pages
-- through the protected fetch service, one page of a foreign website at a time.
CREATE TABLE data.link_check (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 epoch uuid NOT NULL,
 actor text NOT NULL,
 domain text NOT NULL,
 -- The day of the saved list the links come from.
 day text NOT NULL,
 state text NOT NULL DEFAULT 'running',
 created_at bigint NOT NULL,
 finished_at bigint,
 CONSTRAINT link_check_bound CHECK (state IN ('running','complete','stopped') AND day ~ '^\d{4}-\d{2}-\d{2}$'
   AND (state='running')=(finished_at IS NULL) AND created_at>0)
);
CREATE UNIQUE INDEX link_check_running ON data.link_check(workspace_id) WHERE state='running';
CREATE INDEX link_check_history ON data.link_check(workspace_id,created_at DESC,id);
CREATE TABLE data.link_check_row (
 check_id uuid NOT NULL REFERENCES data.link_check(id) ON DELETE CASCADE,
 place integer NOT NULL,
 host text NOT NULL,
 source text NOT NULL,
 target text NOT NULL,
 anchor text,
 follow boolean,
 state text NOT NULL DEFAULT 'waiting',
 -- Why nothing can be said about the link (linkCheckReasonFamily).
 reason text,
 changes text[] NOT NULL DEFAULT '{}',
 status integer,
 now_target text,
 now_anchor text,
 now_follow boolean,
 attempts integer NOT NULL DEFAULT 0,
 due_at bigint NOT NULL,
 checked_at bigint,
 CONSTRAINT link_check_row_pk PRIMARY KEY (check_id,place),
 CONSTRAINT link_check_row_bound CHECK (place BETWEEN 1 AND 500 AND length(host) BETWEEN 3 AND 253
   AND length(source)<=2100 AND length(target)<=2100 AND length(anchor)<=300 AND length(now_target)<=2100
   AND length(now_anchor)<=300 AND status BETWEEN 100 AND 599 AND attempts BETWEEN 0 AND 3
   AND state IN ('waiting','reading','present','changed','gone','unreachable')
   AND (state IN ('waiting','reading'))=(checked_at IS NULL)
   AND (state='unreachable')=(reason IS NOT NULL)
   AND reason IN ('denied','robots','unreachable','oversize','interrupted','unsupported','busy','dns','redirect','status','address')
   AND (state='changed')=(cardinality(changes)>0) AND changes <@ ARRAY['target','anchor','follow'])
);
CREATE INDEX link_check_row_due ON data.link_check_row(due_at) WHERE checked_at IS NULL;
CREATE INDEX link_check_row_host ON data.link_check_row(host,checked_at DESC);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['link_check','link_check_row'] LOOP
  EXECUTE format('ALTER TABLE data.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE data.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON data.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
 END LOOP;
END $$;
CREATE POLICY link_check_read ON data.link_check FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('backlinks',false)));
CREATE POLICY link_check_row_read ON data.link_check_row FOR SELECT TO cf_app
 USING (check_id IN (SELECT c.id FROM data.link_check c WHERE c.workspace_id=(SELECT app.module_site('backlinks',false))));
GRANT SELECT ON data.link_check,data.link_check_row TO cf_app;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,v.mode,v.site,NULL,NULL,'{}'::jsonb,v.note FROM (VALUES
 (1,'data.link_check_row','cascade',NULL,'with data.link_check'),
 (2,'data.link_check','erase','workspace_id=$1','')) v(n,relation,mode,site,note);

-- {"id":…} or {"error":code}. Nobody turns this into a crawler for foreign websites: one check at a
-- time, 1,000 links a day for a website, and the service takes links of saved lists only.
CREATE FUNCTION data.start_link_check(w uuid,target_domain text,list_day text,links jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cid uuid; at_ms bigint; n integer:=jsonb_array_length(links);
BEGIN
 PERFORM app.lock_module(w,'backlinks');
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF n NOT BETWEEN 1 AND 500 THEN RAISE check_violation; END IF;
 IF NOT app.site_crawl_online() THEN RETURN '{"error":"unavailable"}'; END IF;
 IF EXISTS(SELECT FROM data.link_check c WHERE c.workspace_id=w AND c.state='running') THEN RETURN '{"error":"conflict"}'; END IF;
 IF n+(SELECT count(*) FROM data.link_check c JOIN data.link_check_row r ON r.check_id=c.id
     WHERE c.workspace_id=w AND c.created_at>at_ms-86400000)>1000 THEN RETURN '{"error":"limit_reached"}'; END IF;
 INSERT INTO data.link_check(workspace_id,epoch,actor,domain,day,created_at)
 VALUES(w,app.config('epoch')::uuid,app.config('actor'),target_domain,list_day,at_ms) RETURNING id INTO cid;
 INSERT INTO data.link_check_row(check_id,place,host,source,target,anchor,follow,due_at)
 SELECT cid,l.place::int,l.row->>'host',l.row->>'from',l.row->>'to',l.row->>'anchor',(l.row->>'follow')::boolean,at_ms
 FROM jsonb_array_elements(links) WITH ORDINALITY l(row,place);
 -- The newest twenty stay.
 DELETE FROM data.link_check c WHERE c.workspace_id=w AND c.id IN (
   SELECT x.id FROM data.link_check x WHERE x.workspace_id=w ORDER BY x.created_at DESC,x.id OFFSET 20);
 RETURN jsonb_build_object('id',cid);
END $$;
CREATE FUNCTION data.stop_link_check(w uuid,cid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM app.lock_module(w,'backlinks');
 PERFORM data.end_link_check(cid,'stopped') FROM data.link_check c WHERE c.id=cid AND c.workspace_id=w AND c.state='running';
 RETURN FOUND;
END $$;

-- Rows nobody read any more say so, and never that a link is gone.
CREATE FUNCTION data.end_link_check(cid uuid,outcome text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 UPDATE data.link_check_row SET state='unreachable',reason='interrupted',checked_at=at_ms WHERE check_id=cid AND checked_at IS NULL;
 UPDATE data.link_check SET state=outcome,finished_at=at_ms WHERE id=cid AND state='running';
END $$;
-- The person who started it may still edit the website, and the module is open.
CREATE FUNCTION data.link_check_allowed(c data.link_check) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.state='running' AND EXISTS(SELECT FROM app.authority(c.actor,c.workspace_id) a
   JOIN app.organization o ON o.id=a.org CROSS JOIN app.installation i
   WHERE a.writable AND NOT app.closed_to(c.workspace_id,c.actor) AND i.epoch=c.epoch AND 'backlinks'=ANY(app.features())
     AND NOT 'backlinks'=ANY(i.disabled_modules||o.disabled_modules))
$$;
-- The next page to read. One page per host at a time and five seconds between two of them, across
-- all websites of the installation. A page the worker lost comes again, three times at most.
CREATE FUNCTION data.take_link_check(given bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c data.link_check; r data.link_check_row; at_ms bigint:=coalesce(given,floor(extract(epoch FROM clock_timestamp())*1000));
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.link_check'));
 FOR c IN SELECT * FROM data.link_check x WHERE x.state='running' ORDER BY x.created_at LOOP
   IF data.link_check_allowed(c) IS NOT TRUE OR c.created_at<at_ms-86400000 THEN PERFORM data.end_link_check(c.id,'stopped'); END IF;
 END LOOP;
 UPDATE data.link_check_row x SET state='unreachable',reason='interrupted',checked_at=at_ms
 WHERE x.checked_at IS NULL AND x.attempts=3 AND x.due_at<=at_ms;
 PERFORM data.end_link_check(x.id,'complete') FROM data.link_check x WHERE x.state='running'
   AND NOT EXISTS(SELECT FROM data.link_check_row y WHERE y.check_id=x.id AND y.checked_at IS NULL);
 SELECT x.* INTO r FROM data.link_check_row x JOIN data.link_check k ON k.id=x.check_id AND k.state='running'
 WHERE x.checked_at IS NULL AND x.due_at<=at_ms
   AND NOT EXISTS(SELECT FROM data.link_check_row y WHERE y.host=x.host AND (y.checked_at>at_ms-5000 OR (y.state='reading' AND y.due_at>at_ms)))
 ORDER BY x.attempts,k.created_at,x.place LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE data.link_check_row SET state='reading',attempts=attempts+1,due_at=at_ms+120000 WHERE check_id=r.check_id AND place=r.place;
 RETURN (SELECT jsonb_build_object('check',k.id,'place',r.place,'attempt',r.attempts+1,'workspaceId',k.workspace_id,
   'organizationId',s.organization_id,'from',r.source,'to',r.target,'anchor',r.anchor,'follow',r.follow)
  FROM data.link_check k JOIN app.workspace s ON s.id=k.workspace_id WHERE k.id=r.check_id);
END $$;
-- Asked before every request of the fetch service, robots.txt included.
CREATE FUNCTION data.continue_link_check(cid uuid,n integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_worker' AND app.ready() AND EXISTS(SELECT FROM data.link_check c
   JOIN data.link_check_row r ON r.check_id=c.id AND r.place=n AND r.state='reading' WHERE c.id=cid AND data.link_check_allowed(c))
$$;
-- A retry waits ten minutes. The last one keeps its reason.
CREATE FUNCTION data.finish_link_check(cid uuid,n integer,attempt integer,result jsonb,again boolean,given bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=coalesce(given,floor(extract(epoch FROM clock_timestamp())*1000));
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM data.link_check c WHERE c.id=cid AND c.state='running' FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF again AND attempt<3 THEN
   UPDATE data.link_check_row SET state='waiting',due_at=at_ms+600000
   WHERE check_id=cid AND place=n AND state='reading' AND attempts=attempt;
   RETURN FOUND;
 END IF;
 UPDATE data.link_check_row SET state=result->>'state',reason=result->>'reason',status=(result->>'status')::int,
   changes=ARRAY(SELECT jsonb_array_elements_text(result->'changes')),now_target=result->>'target',now_anchor=result->>'anchor',
   now_follow=(result->>'follow')::boolean,checked_at=at_ms
 WHERE check_id=cid AND place=n AND state='reading' AND attempts=attempt;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT FROM data.link_check_row r WHERE r.check_id=cid AND r.checked_at IS NULL)
   THEN PERFORM data.end_link_check(cid,'complete'); END IF;
 RETURN true;
END $$;

REVOKE ALL ON FUNCTION data.start_link_check(uuid,text,text,jsonb),data.stop_link_check(uuid,uuid),data.end_link_check(uuid,text),
 data.link_check_allowed(data.link_check),data.take_link_check(bigint),data.continue_link_check(uuid,integer),
 data.finish_link_check(uuid,integer,integer,jsonb,boolean,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.start_link_check(uuid,text,text,jsonb),data.stop_link_check(uuid,uuid) TO cf_app;
GRANT EXECUTE ON FUNCTION data.take_link_check(bigint),data.continue_link_check(uuid,integer),
 data.finish_link_check(uuid,integer,integer,jsonb,boolean,bigint) TO cf_worker;
