-- Reporting changed addresses of the own website to search engines (IndexNow, docs/public/index-now.md).
-- The key is a proof of access to the web server and no secret: it stands in a file of the website.
CREATE TABLE data.index_ping(
 workspace_id uuid PRIMARY KEY REFERENCES app.workspace(id) ON DELETE CASCADE,
 key text NOT NULL CONSTRAINT index_ping_key CHECK (key ~ '^[0-9a-f]{32}$'),
 -- The host that served the key file, with or without www. NULL: not proven.
 host text CHECK (host=lower(host) AND length(host) BETWEEN 3 AND 257),
 checked_at bigint CHECK (checked_at>0),
 reason text,
 CONSTRAINT index_ping_reason CHECK (reason IN ('missing','different','unreachable','refused','busy','unavailable','invalid')),
 CONSTRAINT index_ping_bound CHECK ((checked_at IS NULL)=(host IS NULL AND reason IS NULL) AND (host IS NULL OR reason IS NULL))
);
-- One request to the search engines, kept as the proof of what was reported.
CREATE TABLE data.index_ping_batch(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 host text NOT NULL,
 addresses integer NOT NULL CHECK (addresses BETWEEN 1 AND 10000),
 sent_at bigint NOT NULL CHECK (sent_at>0),
 state text NOT NULL DEFAULT 'sent' CHECK (state IN ('sent','accepted','failed')),
 reason text,
 CONSTRAINT index_ping_batch_reason CHECK (reason IN ('missing','different','unreachable','refused','busy','unavailable','invalid')),
 CONSTRAINT index_ping_batch_bound CHECK ((state='failed')=(reason IS NOT NULL))
);
CREATE INDEX index_ping_batch_day ON data.index_ping_batch(workspace_id,sent_at DESC);
-- The latest report of every address.
CREATE TABLE data.index_ping_address(
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 path text NOT NULL CHECK (path ~ '^/' AND octet_length(path)<=1000),
 batch uuid NOT NULL REFERENCES data.index_ping_batch(id) ON DELETE CASCADE,
 PRIMARY KEY(workspace_id,path)
);
CREATE INDEX index_ping_address_batch ON data.index_ping_address(batch,path);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['index_ping','index_ping_batch','index_ping_address'] LOOP
  EXECUTE format('ALTER TABLE data.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE data.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON data.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
 END LOOP;
END $$;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,'erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,'' FROM (VALUES
 (1,'data.index_ping_address'),(2,'data.index_ping_batch'),(3,'data.index_ping')) v(n,relation);
-- Another domain or another customer starts with a new key and without the old reports.
CREATE FUNCTION data.clear_index_ping() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM data.index_ping_batch WHERE workspace_id=OLD.id;
 DELETE FROM data.index_ping WHERE workspace_id=OLD.id;
 RETURN NULL;
END $$;
CREATE TRIGGER clear_index_ping AFTER UPDATE OF organization_id,customer_id,domain ON app.workspace
 FOR EACH ROW WHEN ((OLD.organization_id,OLD.customer_id,OLD.domain)
   IS DISTINCT FROM (NEW.organization_id,NEW.customer_id,NEW.domain))
 EXECUTE FUNCTION data.clear_index_ping();

-- Addresses that went out in the last day. A failed request does not count.
CREATE FUNCTION data.index_ping_used(w uuid,at_ms bigint) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(b.addresses),0)::integer FROM data.index_ping_batch b
 WHERE b.workspace_id=w AND b.sent_at>at_ms-86400000 AND b.state<>'failed' $$;
-- The key is shown to whoever may report. NULL: this website is not visible.
CREATE FUNCTION data.index_ping_state(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.permits(w,false) AND app.person_or_grant(w) THEN jsonb_build_object(
  'mayRun',data.could_run(w),'key',CASE WHEN data.could_run(w) THEN p.key END,
  'host',p.host,'checkedAt',p.checked_at,'reason',p.reason,'used',data.index_ping_used(w,n.at_ms),'limit',10000,
  'last',(SELECT jsonb_build_object('sentAt',b.sent_at,'addresses',b.addresses,'state',b.state,'reason',b.reason)
   FROM data.index_ping_batch b WHERE b.workspace_id=w ORDER BY b.sent_at DESC,b.id LIMIT 1)) END
 FROM (SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS at_ms) n
 LEFT JOIN data.index_ping p ON p.workspace_id=w $$;
-- The key of the website, made once.
CREATE FUNCTION data.index_ping_key(w uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE found_key text;
BEGIN
 IF data.may_run(w) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 INSERT INTO data.index_ping(workspace_id,key) VALUES(w,replace(gen_random_uuid()::text,'-','')) ON CONFLICT DO NOTHING;
 IF FOUND THEN PERFORM app.changed(w); END IF;
 SELECT p.key INTO found_key FROM data.index_ping p WHERE p.workspace_id=w;
 RETURN found_key;
END $$;
-- What the key file said. Only the two names of the website can prove it.
CREATE FUNCTION data.check_index_ping(w uuid,file_key text,at_host text,why text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE own text;
BEGIN
 SELECT regexp_replace(lower(a.domain),'^www\.','') INTO own FROM app.workspace a WHERE a.id=w;
 IF data.may_run(w) IS NOT TRUE OR (at_host IS NULL)=(why IS NULL)
   OR regexp_replace(coalesce(at_host,own),'^www\.','') IS DISTINCT FROM own THEN RAISE insufficient_privilege; END IF;
 UPDATE data.index_ping p SET host=at_host,reason=why,checked_at=floor(extract(epoch FROM clock_timestamp())*1000)
 WHERE p.workspace_id=w AND p.key=file_key;
 PERFORM app.changed(w);
END $$;
-- Admits a report before anything is sent. The same address waits ten minutes, as the protocol asks.
CREATE FUNCTION data.open_index_ping(w uuid,paths text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); p record; fresh text[]; asked integer; used integer; opened uuid; pause bigint;
BEGIN
 IF data.may_run(w) IS NOT TRUE OR cardinality(paths) NOT BETWEEN 1 AND 10000 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO p FROM data.index_ping x WHERE x.workspace_id=w FOR UPDATE;
 IF p.host IS NULL THEN RETURN '{"status":"unproven"}'; END IF;
 SELECT max(b.sent_at)+600000-at_ms INTO pause FROM data.index_ping_batch b
 WHERE b.workspace_id=w AND b.reason='busy' AND b.sent_at>at_ms-600000;
 IF pause>0 THEN RETURN jsonb_build_object('status','wait','seconds',ceil(pause/1000.0)); END IF;
 SELECT count(DISTINCT u.path),array_agg(DISTINCT u.path) FILTER (WHERE NOT EXISTS(
   SELECT FROM data.index_ping_address a JOIN data.index_ping_batch b ON b.id=a.batch
   WHERE a.workspace_id=w AND a.path=u.path AND b.sent_at>at_ms-600000 AND b.state<>'failed'))
 INTO asked,fresh FROM unnest(paths) u(path);
 IF fresh IS NULL THEN RETURN jsonb_build_object('status','known','skipped',asked); END IF;
 used:=data.index_ping_used(w,at_ms);
 IF used+cardinality(fresh)>10000 THEN RETURN jsonb_build_object('status','limit_reached','left',greatest(0,10000-used)); END IF;
 INSERT INTO data.index_ping_batch(workspace_id,host,addresses,sent_at) VALUES(w,p.host,cardinality(fresh),at_ms) RETURNING id INTO opened;
 INSERT INTO data.index_ping_address AS a(workspace_id,path,batch) SELECT w,u.path,opened FROM unnest(fresh) u(path)
 ON CONFLICT(workspace_id,path) DO UPDATE SET batch=excluded.batch;
 -- A year of proofs.
 DELETE FROM data.index_ping_batch b WHERE b.workspace_id=w AND b.sent_at<at_ms-34560000000;
 RETURN jsonb_build_object('status','open','id',opened,'key',p.key,'host',p.host,'paths',to_jsonb(fresh),'skipped',asked-cardinality(fresh));
END $$;
-- The answer to one request. A refused key has to be proven again.
CREATE FUNCTION data.close_index_ping(w uuid,opened uuid,why text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.may_run(w) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 UPDATE data.index_ping_batch b SET state=CASE WHEN why IS NULL THEN 'accepted' ELSE 'failed' END,reason=why
 WHERE b.id=opened AND b.workspace_id=w AND b.state='sent';
 IF NOT FOUND THEN RETURN; END IF;
 IF why='refused' THEN
  UPDATE data.index_ping p SET host=NULL,reason=why,checked_at=floor(extract(epoch FROM clock_timestamp())*1000) WHERE p.workspace_id=w;
 END IF;
 PERFORM app.changed(w);
END $$;
-- Addresses with their latest report, newest first. `after` is the last row of the page before.
CREATE FUNCTION data.index_ping_addresses(w uuid,search text,after_at bigint,after_path text,size integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN app.permits(w,false) AND app.person_or_grant(w) THEN jsonb_build_object(
  'total',(SELECT count(*) FROM data.index_ping_address a WHERE a.workspace_id=w AND (search IS NULL OR strpos(lower((a.path) COLLATE pg_catalog.pg_unicode_fast),lower((search) COLLATE pg_catalog.pg_unicode_fast))>0)),
  'items',coalesce((SELECT jsonb_agg(jsonb_build_object('host',r.host,'path',r.path,'sentAt',r.sent_at,'state',r.state,'reason',r.reason)
    ORDER BY r.sent_at DESC,r.path) FROM (
   SELECT b.host,a.path,b.sent_at,b.state,b.reason FROM data.index_ping_address a JOIN data.index_ping_batch b ON b.id=a.batch
   WHERE a.workspace_id=w AND (search IS NULL OR strpos(lower((a.path) COLLATE pg_catalog.pg_unicode_fast),lower((search) COLLATE pg_catalog.pg_unicode_fast))>0)
     AND (after_at IS NULL OR b.sent_at<after_at OR (b.sent_at=after_at AND a.path>after_path))
   ORDER BY b.sent_at DESC,a.path LIMIT least(size,501)) r),'[]'::jsonb)) END $$;
REVOKE ALL ON FUNCTION data.clear_index_ping(),data.index_ping_used(uuid,bigint),data.index_ping_state(uuid),data.index_ping_key(uuid),
 data.check_index_ping(uuid,text,text,text),data.open_index_ping(uuid,text[]),data.close_index_ping(uuid,uuid,text),
 data.index_ping_addresses(uuid,text,bigint,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.index_ping_state(uuid),data.index_ping_key(uuid),data.check_index_ping(uuid,text,text,text),
 data.open_index_ping(uuid,text[]),data.close_index_ping(uuid,uuid,text),data.index_ping_addresses(uuid,text,bigint,text,integer) TO cf_app;
