-- Local side only. A Connect link and a share for the organization authorize
-- tracking. A provider selection, a paid product or a positive budget do not.
ALTER TABLE data.connected_tracking FORCE ROW LEVEL SECURITY;
ALTER TABLE data.connected_tracking_close FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.connected_tracking TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY maintenance ON data.connected_tracking_close TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON data.connected_tracking,data.connected_tracking_close FROM PUBLIC,cf_app,cf_worker,cf_auth;

INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT (SELECT max(position) FROM app.erasure_rule)+n,relation,mode,NULL,NULL,NULL,'{}'::jsonb,note FROM (VALUES
 (1,'data.connected_tracking','cascade','with data.measurement_source or billing.connect_grant'),
 (2,'data.connected_tracking_close','shared','installation, IDs only until the relay acknowledges closure')
) AS rules(n,relation,mode,note);

CREATE FUNCTION data.tracking_link(team uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id FROM billing.connect_grant g
 JOIN billing.connect_local l ON l.grant_id=g.id
 JOIN billing.connect_share h ON h.grant_id=g.id AND h.organization_id=team
 JOIN app.organization o ON o.id=h.organization_id
 JOIN app.installation i ON i.epoch=g.epoch AND i.epoch=g.peer_epoch
 WHERE app.service_mode() IN ('selfhost','connect-local') AND g.side='local'
   AND data.tracking_grant_live(g) AND l.left_at IS NULL AND l.status->>'state' IN ('active','paused')
   AND i.enabled AND NOT 'monitoring'=ANY(i.disabled_modules||o.disabled_modules)
   AND EXISTS(SELECT FROM billing.connect_credential c JOIN billing.connect_secret k USING(key_hash)
     WHERE c.grant_id=g.id)
$$;

-- A settings read is side-effect free. The manager must still have permission
-- to start the module. An API key or public visit never authorizes setup.
CREATE FUNCTION data.tracking_grant(w uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.tracking_link(s.organization_id) FROM app.workspace s
 WHERE s.id=w AND w=app.module_site('monitoring',false) AND app.channel()='app'
   AND EXISTS(SELECT FROM app.sites(w) a WHERE a.site=w AND a.writable)
   AND app.config('credential')::jsonb->>'kind'='session'
   AND s.organization_id=app.config('org')::uuid AND app.preferences(w)->>'canManage'='true'
   AND app.closure_state(w) IS NULL AND NOT app.transfer_pending(w)
$$;

-- The workspace is locked first, as in collect_visit. Keep the link and
-- organization's share stable through the commit of setup or of one batch.
CREATE FUNCTION data.lock_tracking_link(team uuid,gid uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM FROM billing.connect_grant WHERE id=gid AND side='local' AND term=2 FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM FROM billing.connect_local WHERE grant_id=gid FOR SHARE;
 PERFORM FROM billing.connect_share WHERE grant_id=gid AND organization_id=team FOR SHARE;
 RETURN coalesce(data.tracking_link(team)=gid,false);
END $$;

CREATE FUNCTION data.attach_tracking(w uuid,sid uuid,request_hash text,gid uuid,offer jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE site app.workspace; saved uuid;
BEGIN
 PERFORM data.lock_source(w,'monitoring');
 IF gid IS NULL OR data.tracking_grant(w) IS DISTINCT FROM gid THEN RETURN NULL; END IF;
 SELECT * INTO STRICT site FROM app.workspace WHERE id=w;
 IF site.domain IS DISTINCT FROM offer->>'domain' OR NOT data.lock_tracking_link(site.organization_id,gid)
   OR EXISTS(SELECT FROM data.connected_tracking_close WHERE source=sid) THEN RETURN NULL; END IF;
 -- attach_source can also return an existing source for a repeated fingerprint.
 -- Never change its destination unless this transaction created it.
 IF EXISTS(SELECT FROM data.measurement_source WHERE workspace_id=w AND feature='monitoring') THEN
   RETURN (SELECT s.id FROM data.measurement_source s JOIN data.connected_tracking b ON b.source=s.id
     WHERE s.workspace_id=w AND s.feature='monitoring' AND s.organization_id=site.organization_id
       AND s.customer_id=site.customer_id AND s.epoch=app.config('epoch')::uuid AND s.epoch=b.epoch
       AND s.provider='tracking' AND s.target='connect' AND s.fingerprint=request_hash AND b.grant_id=gid
       AND (b.domain,b.origin,b.location)=(site.domain,offer->>'origin',offer->>'location'));
 END IF;
 saved:=data.attach_source(w,'monitoring',sid,'tracking',sid::text,site.domain,NULL,request_hash);
 IF saved IS NULL THEN RETURN NULL; END IF;
 IF saved<>sid THEN RAISE insufficient_privilege; END IF;
 -- Local collection requires target=id. There is no committed instant during
 -- which this source accepts an event at both collectors.
 UPDATE data.measurement_source SET target='connect' WHERE id=saved AND workspace_id=w;
 INSERT INTO data.connected_tracking(source,grant_id,epoch,domain,origin,location)
 VALUES(saved,gid,app.config('epoch')::uuid,site.domain,offer->>'origin',offer->>'location');
 RETURN saved;
END $$;

CREATE FUNCTION data.tracking_state(sid uuid,w uuid,host text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('link',b.grant_id,'after',b.revision,
   'offer',jsonb_build_object('domain',b.domain,'origin',b.origin,'location',b.location),
   'script',CASE WHEN b.website_id IS NOT NULL THEN jsonb_build_object('websiteId',b.website_id,'proof',b.proof) END)
 FROM data.connected_tracking b JOIN data.measurement_source s ON s.id=b.source AND s.epoch=b.epoch
 JOIN app.workspace a ON a.id=s.workspace_id AND a.customer_id=s.customer_id AND a.organization_id=s.organization_id
 WHERE b.source=sid AND b.epoch=app.config('epoch')::uuid AND s.provider='tracking' AND s.target='connect'
   AND s.feature='monitoring' AND a.id=w AND a.domain=host AND b.domain=a.domain
   AND b.grant_id=data.tracking_link(a.organization_id) AND NOT b.paused AND b.pause_due IS NULL
   AND app.closure_state(w) IS NULL AND NOT app.transfer_pending(w)
$$;

CREATE FUNCTION data.tracking_installed(w uuid,sid uuid,host text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.tracking_state(sid,w,host)-'link'-'after' WHERE data.tracking_grant(w) IS NOT NULL
$$;

-- A program may refresh or schedule an installed counter, but never start
-- one or receive the public ID, proof or storage location through this check.
CREATE FUNCTION data.tracking_available(w uuid,sid uuid,host text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE WHEN app.channel()='app' THEN data.tracking_installed(w,sid,host) IS NOT NULL
   ELSE app.channel() IN ('api','mcp') AND app.config('credential')::jsonb->>'area'='visitors'
     AND data.right_among('run','write') AND w=app.module_site('monitoring',false) AND app.may_manage(w)
     AND data.tracking_state(sid,w,host)#>>'{script,websiteId}' IS NOT NULL
 END,false)
$$;
REVOKE ALL ON FUNCTION data.tracking_available(uuid,uuid,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.tracking_available(uuid,uuid,text) TO cf_app;

CREATE FUNCTION data.tracking_system() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(session_user IN ('cf_app','cf_worker') AND app.ready() AND app.config('credential') IS NULL
   AND app.service_mode() IN ('selfhost','connect-local'),false)
$$;

CREATE FUNCTION data.tracking_route(sid uuid,w uuid,host text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.tracking_state(sid,w,host) WHERE data.tracking_system()
$$;

CREATE FUNCTION data.lock_tracking(sid uuid,w uuid,host text,gid uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid;
BEGIN
 IF NOT data.tracking_system() OR gid IS NULL THEN RETURN false; END IF;
 SELECT organization_id INTO team FROM app.workspace WHERE id=w AND domain=host FOR UPDATE;
 IF NOT FOUND OR NOT data.lock_tracking_link(team,gid) THEN RETURN false; END IF;
 PERFORM FROM data.measurement_source WHERE id=sid AND workspace_id=w FOR UPDATE;
 PERFORM FROM data.connected_tracking WHERE source=sid AND grant_id=gid FOR UPDATE;
 RETURN FOUND AND data.tracking_state(sid,w,host) IS NOT NULL;
END $$;

CREATE FUNCTION data.install_tracking(sid uuid,w uuid,host text,gid uuid,website uuid,signature text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF website IS NULL OR signature IS NULL OR signature !~ '^[0-9a-f]{64}$'
    OR NOT data.lock_tracking(sid,w,host,gid) THEN RETURN false; END IF;
 UPDATE data.connected_tracking SET website_id=website,proof=signature
 WHERE source=sid AND (website_id IS NULL OR (website_id,proof)=(website,signature));
 RETURN FOUND;
END $$;

-- The cursor advances with the complete reply or not at all. Daily totals from
-- the relay replace the previous values, never increment them on replay.
CREATE FUNCTION data.sync_tracking(sid uuid,w uuid,host text,gid uuid,batch jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior bigint; following bigint; received bigint; first_visit boolean; continuing boolean;
 today integer:=billing.now_ms()/86400000; items jsonb:=batch->'rows';
BEGIN
 IF NOT data.lock_tracking(sid,w,host,gid) THEN RETURN false; END IF;
 IF (jsonb_typeof(items)='array' AND jsonb_array_length(items)<=500
   AND jsonb_typeof(batch->'after')='number' AND jsonb_typeof(batch->'next')='number'
   AND jsonb_typeof(batch->'more')='boolean' AND jsonb_typeof(batch->'receivedAt') IN ('number','null'))
   IS NOT TRUE THEN RETURN false; END IF;
 prior:=(batch->>'after')::bigint; following:=(batch->>'next')::bigint; received:=(batch->>'receivedAt')::bigint;
 SELECT resume_at IS NOT NULL INTO continuing FROM data.connected_tracking
 WHERE source=sid AND website_id IS NOT NULL AND revision=prior;
 IF NOT FOUND OR following<prior OR (following=prior AND (items<>'[]' OR (batch->>'more')::boolean))
   OR received<=0 OR following>9007199254740991
 THEN RETURN false; END IF;

 IF (SELECT count(DISTINCT (e.day,e.path,e.event,e.target)) FROM jsonb_to_recordset(items)
    AS e(day integer,path text,event text,target text,count integer)
    WHERE e.day BETWEEN today-31 AND today AND e.path~'^/[^?#]*$' AND octet_length(e.path)<=500
      AND octet_length(e.target)<=500 AND e.count>0 AND e.event IN ('view','25','50','75','100','click','rage','dead','cell')
 )<>jsonb_array_length(items) THEN RETURN false; END IF;
 INSERT INTO data.page_behavior(source,day,path,event,target,count)
 SELECT sid,e.day,e.path,e.event,e.target,e.count FROM jsonb_to_recordset(items)
   AS e(day integer,path text,event text,target text,count integer)
 ON CONFLICT(source,day,path,event,target) DO UPDATE SET count=excluded.count;
 DELETE FROM data.page_behavior WHERE source=sid AND day<today-31;
 IF received IS NOT NULL THEN
   SELECT received_at IS NULL INTO first_visit FROM data.measurement_source WHERE id=sid;
   UPDATE data.measurement_source SET received_at=received WHERE id=sid AND (received_at IS NULL OR received_at<received);
 END IF;
 UPDATE data.connected_tracking SET revision=following,
   resume_at=CASE WHEN (batch->>'more')::boolean THEN billing.now_ms() END WHERE source=sid;
 -- One notification per transition, never one for every page of a long import.
 IF first_visit OR continuing IS DISTINCT FROM (batch->>'more')::boolean THEN
   UPDATE app.workspace SET revision=revision+1 WHERE id=w;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN true;
EXCEPTION WHEN data_exception THEN RETURN false;
END $$;

-- A report can receive more than a single interactive page budget. Committing
-- a cursor and scheduling its successor is one write. After interruption the
-- installation retries one due website without reading other traffic.
CREATE FUNCTION data.tracking_resume() RETURNS TABLE(source uuid,site uuid,domain text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH due AS (
   SELECT b.source,s.workspace_id,b.domain FROM data.connected_tracking b
    JOIN data.measurement_source s ON s.id=b.source
    WHERE data.tracking_system() AND b.resume_at<=billing.now_ms()
      AND data.tracking_state(b.source,s.workspace_id,b.domain) IS NOT NULL
    ORDER BY b.resume_at,b.source LIMIT 1 FOR UPDATE OF b SKIP LOCKED
 )
 UPDATE data.connected_tracking b SET resume_at=billing.now_ms()+60000 FROM due
 WHERE due.source=b.source RETURNING b.source,due.workspace_id,due.domain
$$;

-- Cascades, manual disconnect and erasure all reach this same outbox. If only
-- the grant ended, the owner can still inspect historical measurements.
CREATE FUNCTION data.queue_tracking_close() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid;
BEGIN
 INSERT INTO data.connected_tracking_close(source,grant_id,epoch) VALUES(OLD.source,OLD.grant_id,OLD.epoch)
   ON CONFLICT DO NOTHING;
 UPDATE data.measurement_source SET failure='access',lease=NULL WHERE id=OLD.source AND target='connect'
  RETURNING workspace_id INTO w;
 IF FOUND THEN
   -- These reads have independent leases. Keep completed reports, but never
   -- accept a late reply or schedule another run under the old approval.
   UPDATE data.daily_report SET version=gen_random_uuid(),ready=false,delivery=NULL,queued_at=NULL,
     finished_at=CASE WHEN lease IS NOT NULL THEN billing.now_ms() ELSE finished_at END,
     failure=CASE WHEN lease IS NOT NULL THEN 'access' ELSE failure END,lease=NULL
    WHERE source=OLD.source AND actor IS NOT NULL;
   UPDATE data.dashboard_period SET lease=NULL,failure='access' WHERE source=OLD.source AND lease IS NOT NULL;
   DELETE FROM data.vital_page WHERE source=OLD.source AND lease IS NOT NULL;
   UPDATE app.workspace SET revision=revision+1 WHERE id=w;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER queue_tracking_close AFTER DELETE ON data.connected_tracking
 FOR EACH ROW EXECUTE FUNCTION data.queue_tracking_close();

CREATE FUNCTION data.end_tracking_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_TABLE_NAME='connect_share' THEN
   DELETE FROM data.connected_tracking b USING data.measurement_source s
    WHERE b.source=s.id AND b.grant_id=OLD.grant_id AND s.organization_id=OLD.organization_id;
 ELSIF TG_TABLE_NAME='connect_local' THEN
   IF NEW.left_at IS NOT NULL THEN
     -- Only a signed leave acknowledges all pending closes for this grant.
     DELETE FROM data.connected_tracking_close WHERE grant_id=OLD.grant_id;
   ELSE
     DELETE FROM data.connected_tracking WHERE grant_id=OLD.grant_id;
   END IF;
 ELSE
   DELETE FROM data.connected_tracking WHERE grant_id=OLD.id;
   IF NEW.revoked_at IS NOT NULL AND NEW.ended='payer' THEN
     DELETE FROM data.connected_tracking_close WHERE grant_id=OLD.id;
   END IF;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER end_tracking_link AFTER UPDATE OF revoked_at,epoch,peer_epoch ON billing.connect_grant
 FOR EACH ROW WHEN (OLD.side='local' AND (NEW.revoked_at IS NOT NULL OR OLD.epoch<>NEW.epoch
   OR OLD.peer_epoch IS DISTINCT FROM NEW.peer_epoch)) EXECUTE FUNCTION data.end_tracking_link();
CREATE TRIGGER end_tracking_share AFTER DELETE ON billing.connect_share
 FOR EACH ROW EXECUTE FUNCTION data.end_tracking_link();
-- connect_local_begun resets status on a new approval even when the payer,
-- grant and both epochs stay the same. A routine key rotation keeps status.
CREATE TRIGGER end_tracking_approval AFTER UPDATE OF status ON billing.connect_local
 FOR EACH ROW WHEN (NEW.status IS NULL) EXECUTE FUNCTION data.end_tracking_link();
CREATE TRIGGER acknowledge_tracking_leave AFTER UPDATE OF left_at ON billing.connect_local
 FOR EACH ROW WHEN (OLD.left_at IS NULL AND NEW.left_at IS NOT NULL) EXECUTE FUNCTION data.end_tracking_link();

-- A signed approval reuses the installation ID only after proving the old
-- link. For another payer, connect_pair_decide then retires that link first.
-- An independent pairing or a pending offline leave proves no such closure.
DO $change$
DECLARE body text:=pg_get_functiondef('billing.connect_local_store(jsonb,text)'::regprocedure);
 marker constant text:=$old$DELETE FROM billing.connect_secret s USING billing.connect_credential c WHERE c.key_hash=s.key_hash AND c.key_hash<>link->>'keyHash'$old$;
BEGIN
 IF cardinality(string_to_array(body,marker))<>2 THEN RAISE EXCEPTION 'Unexpected connect_local_store definition'; END IF;
 EXECUTE replace(body,marker,$new$DELETE FROM data.connected_tracking_close q USING billing.connect_grant prior
  WHERE q.grant_id=prior.id AND prior.id<>gid AND prior.side='local' AND prior.term=2
    AND prior.ended='replaced' AND prior.revoked_at=at_ms AND prior.installation=(link->>'installation')::uuid
    AND q.epoch=prior.epoch AND prior.epoch=app.config('epoch')::uuid;
 $new$||marker||$new$
  AND (c.grant_id=gid OR NOT EXISTS(SELECT FROM data.connected_tracking_close q WHERE q.grant_id=c.grant_id))$new$);
END $change$;

-- A customer's measurements may never follow the workspace to another customer.
-- The same fingerprint also remains erased on restoring an older backup.
CREATE FUNCTION data.end_transferred_tracking() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 WITH removed AS (
   DELETE FROM data.measurement_source WHERE workspace_id=OLD.id AND feature='monitoring'
     AND provider='tracking' AND target='connect' RETURNING fingerprint
 )
 INSERT INTO app.erasure(digest,erased_at) SELECT fingerprint,billing.now_ms() FROM removed ON CONFLICT DO NOTHING;
 RETURN NULL;
END $$;
CREATE TRIGGER end_transferred_tracking AFTER UPDATE OF domain,customer_id,organization_id ON app.workspace
 FOR EACH ROW WHEN ((OLD.domain,OLD.customer_id,OLD.organization_id) IS DISTINCT FROM (NEW.domain,NEW.customer_id,NEW.organization_id))
 EXECUTE FUNCTION data.end_transferred_tracking();

-- Turning off a module, archiving a site and moving it to the trash are
-- reversible. Pause collection, retaining the remote ID and history. Recheck
-- all scopes on undo: a second restriction may still apply. Permanent erasure
-- instead cascades to queue_tracking_close. A new decision supersedes any
-- pending one, even if its acknowledgement arrives late.
CREATE FUNCTION data.update_tracking_pause() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE scope_kind text; scope_target text;
BEGIN
 IF TG_TABLE_NAME='closure' THEN
   scope_kind:=coalesce(NEW.kind,OLD.kind);
   scope_target:=coalesce(NEW.target,OLD.target);
   IF scope_kind NOT IN ('site','customer','organization') THEN RETURN NULL; END IF;
 ELSIF TG_TABLE_NAME='organization' THEN
   scope_kind:='organization'; scope_target:=NEW.id::text;
 END IF;
 WITH affected AS (
   SELECT b.source,('monitoring'=ANY(i.disabled_modules||o.disabled_modules)
     OR app.closure_state(w.id) IS NOT NULL) AS stopped
   FROM data.connected_tracking b JOIN data.measurement_source s ON s.id=b.source
    JOIN app.workspace w ON w.id=s.workspace_id JOIN app.organization o ON o.id=w.organization_id
    JOIN app.installation i ON i.epoch=b.epoch
   WHERE scope_kind IS NULL OR (scope_kind,scope_target) IN
     (('site',w.id::text),('customer',w.customer_id::text),('organization',o.id::text))
 )
 UPDATE data.connected_tracking b SET paused=a.stopped,pause_version=b.pause_version+1,pause_due=0
 FROM affected a WHERE b.source=a.source AND b.paused<>a.stopped;
 RETURN NULL;
END $$;
CREATE TRIGGER pause_tracking AFTER UPDATE OF disabled_modules ON app.organization
 FOR EACH ROW WHEN (('monitoring'=ANY(NEW.disabled_modules)) IS DISTINCT FROM ('monitoring'=ANY(OLD.disabled_modules)))
 EXECUTE FUNCTION data.update_tracking_pause();
CREATE TRIGGER pause_tracking AFTER UPDATE OF disabled_modules ON app.installation
 FOR EACH ROW WHEN (('monitoring'=ANY(NEW.disabled_modules)) IS DISTINCT FROM ('monitoring'=ANY(OLD.disabled_modules)))
 EXECUTE FUNCTION data.update_tracking_pause();
CREATE TRIGGER pause_tracking AFTER INSERT OR UPDATE OF state OR DELETE ON app.closure
 FOR EACH ROW EXECUTE FUNCTION data.update_tracking_pause();

CREATE FUNCTION data.tracking_pauses() RETURNS TABLE(link uuid,source uuid,domain text,version bigint,paused boolean)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH due AS (
   SELECT b.source FROM data.connected_tracking b WHERE data.tracking_system()
     AND b.epoch=app.config('epoch')::uuid AND b.pause_due<=billing.now_ms()
   ORDER BY b.pause_due,b.source LIMIT 4 FOR UPDATE SKIP LOCKED
 )
 UPDATE data.connected_tracking b SET pause_due=billing.now_ms()+60000 FROM due
 WHERE due.source=b.source RETURNING b.grant_id,b.source,b.domain,b.pause_version,b.paused
$$;
CREATE FUNCTION data.tracking_applied(gid uuid,sid uuid,version bigint) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE data.connected_tracking SET pause_due=NULL
 WHERE data.tracking_system() AND epoch=app.config('epoch')::uuid AND grant_id=gid AND source=sid AND pause_version=version
$$;
REVOKE ALL ON FUNCTION data.update_tracking_pause(),data.tracking_pauses(),data.tracking_applied(uuid,uuid,bigint)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.tracking_pauses(),data.tracking_applied(uuid,uuid,bigint) TO cf_app,cf_worker;

-- The same reversible stop applies to the installation's own counter.
DO $change$
DECLARE body text:=pg_get_functiondef('data.accepts_visit(uuid,text)'::regprocedure);
 marker constant text:='AND w.domain=host';
BEGIN
 IF cardinality(string_to_array(body,marker))<>2 THEN RAISE EXCEPTION 'Unexpected accepts_visit definition'; END IF;
 EXECUTE replace(body,marker,marker||' AND app.closure_state(w.id) IS NULL');
END $change$;

-- A grant is needed to import new observations, not to read the website's
-- existing history. Keep the module, epoch, organization and customer filters
-- of behavior_overview.sql. Local collection still requires target=id.
DO $change$
DECLARE source text:=pg_get_functiondef('data.behavior_stats(uuid,uuid,text)'::regprocedure);
 prior constant text:='src.target=src.id::text';
 summary constant text:=$old$SELECT jsonb_build_object('pages',$old$;
BEGIN
 IF cardinality(string_to_array(source,prior))<>2 OR cardinality(string_to_array(source,summary))<>2
 THEN RAISE EXCEPTION 'Unexpected behavior_stats definition'; END IF;
 source:=replace(source,prior,$new$(src.target=src.id::text OR
     (src.target='connect' AND src.label=a.domain AND src.organization_id=a.organization_id))$new$);
 EXECUTE replace(source,summary,$new$SELECT CASE WHEN EXISTS(
   SELECT FROM data.connected_tracking b WHERE b.source=source_id AND b.resume_at IS NOT NULL
 ) THEN '{"syncing":true}'::jsonb ELSE '{}'::jsonb END || CASE WHEN page IS NULL AND EXISTS(
   SELECT FROM data.page_behavior b JOIN permitted s ON s.id=b.source
    JOIN data.measurement_source m ON m.id=s.id AND m.target='connect'
    WHERE b.day BETWEEN s.today-29 AND s.today GROUP BY b.day HAVING count(*)>=50000
 ) THEN '{"dailyLimit":true}'::jsonb ELSE '{}'::jsonb END || jsonb_build_object('pages',$new$);
END $change$;

CREATE FUNCTION data.tracking_outbox(only_id uuid DEFAULT NULL) RETURNS TABLE(link uuid,source uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT q.grant_id,q.source FROM data.connected_tracking_close q
 WHERE data.tracking_system() AND q.epoch=app.config('epoch')::uuid
   AND CASE WHEN only_id IS NULL THEN q.retry_at<=billing.now_ms() ELSE q.source=only_id END
 ORDER BY q.retry_at,q.source LIMIT 4
$$;
CREATE FUNCTION data.tracking_retry(gid uuid,sid uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE data.connected_tracking_close SET retry_at=billing.now_ms()+60000
 WHERE data.tracking_system() AND epoch=app.config('epoch')::uuid AND grant_id=gid AND source=sid
$$;
CREATE FUNCTION data.tracking_closed(gid uuid,sid uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.connected_tracking_close WHERE data.tracking_system() AND epoch=app.config('epoch')::uuid
   AND grant_id=gid AND source=sid
$$;

REVOKE ALL ON FUNCTION data.tracking_link(uuid),data.tracking_grant(uuid),data.lock_tracking_link(uuid,uuid),
 data.attach_tracking(uuid,uuid,text,uuid,jsonb),data.tracking_state(uuid,uuid,text),data.tracking_installed(uuid,uuid,text),
 data.tracking_system(),data.tracking_route(uuid,uuid,text),data.lock_tracking(uuid,uuid,text,uuid),
 data.install_tracking(uuid,uuid,text,uuid,uuid,text),data.sync_tracking(uuid,uuid,text,uuid,jsonb),
 data.queue_tracking_close(),data.end_tracking_link(),data.end_transferred_tracking(),
 data.tracking_resume(),data.tracking_outbox(uuid),data.tracking_retry(uuid,uuid),data.tracking_closed(uuid,uuid)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.tracking_resume() TO cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.tracking_grant(uuid),data.attach_tracking(uuid,uuid,text,uuid,jsonb),
 data.tracking_installed(uuid,uuid,text) TO cf_app;
GRANT EXECUTE ON FUNCTION data.tracking_route(uuid,uuid,text),data.install_tracking(uuid,uuid,text,uuid,uuid,text),
 data.sync_tracking(uuid,uuid,text,uuid,jsonb),data.tracking_outbox(uuid),data.tracking_retry(uuid,uuid),
 data.tracking_closed(uuid,uuid) TO cf_app,cf_worker;

-- A missing collector must not consume today's slot. Check the same binding
-- when choosing a source and again after locking it.
DO $change$
DECLARE body text:=pg_get_functiondef('data.take_daily(jsonb)'::regprocedure);
 row_name text; marker text;
BEGIN
 FOREACH row_name IN ARRAY ARRAY['m','s'] LOOP
   marker:='available ? '||row_name||'.provider';
   IF cardinality(string_to_array(body,marker))<>2 THEN RAISE EXCEPTION 'Unexpected take_daily definition'; END IF;
   body:=replace(body,marker,format($new$(CASE WHEN %1$I.provider='tracking' AND %1$I.target='connect' THEN
     available ? 'connect' AND data.tracking_state(%1$I.id,%1$I.workspace_id,%1$I.label)#>>'{script,websiteId}' IS NOT NULL
     ELSE available ? %1$I.provider END)$new$,row_name));
 END LOOP;
 EXECUTE body;
END $change$;
