-- One source of one installation. A domain alone never identifies a website.
ALTER TABLE data.relay_tracking_site FORCE ROW LEVEL SECURITY;
ALTER TABLE data.relay_tracking_event FORCE ROW LEVEL SECURITY;
ALTER TABLE data.relay_tracking_purge FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.relay_tracking_site TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.relay_tracking_event TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.relay_tracking_purge TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON data.relay_tracking_site,data.relay_tracking_event,data.relay_tracking_purge FROM PUBLIC,cf_app,cf_worker,cf_auth;

INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'data.relay_tracking_event','cascade',NULL,NULL,NULL,'{}','with data.relay_tracking_site'
 FROM app.erasure_rule;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'data.relay_tracking_site','erase',NULL,
 't.grant_id IN (SELECT id FROM billing.connect_grant WHERE organization_id=$1)',NULL,'{}','Managed tracker of a Connect installation'
 FROM app.erasure_rule;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'data.relay_tracking_purge','shared',NULL,NULL,NULL,'{}','Only a website ID until the separate tracker confirms deletion'
 FROM app.erasure_rule;

-- A renewal can keep the grant, installation, payer and both epochs. Invalidate
-- the old source at approval, not at key rotation or expiry of the pairing row.
CREATE FUNCTION data.relay_tracking_expire() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE gid uuid;
BEGIN
 IF TG_TABLE_NAME='connect_pairing' THEN gid:=NEW.grant_id; ELSE gid:=NEW.id; END IF;
 UPDATE data.relay_tracking_site SET domain=NULL,active=false,received_at=NULL,revision=0
 WHERE grant_id=gid AND domain IS NOT NULL;
 RETURN NULL;
END $$;
CREATE TRIGGER expire_relay_approval AFTER UPDATE OF grant_id ON billing.connect_pairing
 FOR EACH ROW WHEN (NEW.grant_id IS NOT NULL AND NEW.grant_id IS DISTINCT FROM OLD.grant_id)
 EXECUTE FUNCTION data.relay_tracking_expire();
CREATE TRIGGER expire_relay_grant AFTER UPDATE ON billing.connect_grant
 FOR EACH ROW WHEN (OLD.side='cloud' AND OLD.term=2 AND
 (NEW.revoked_at,NEW.epoch,NEW.peer_epoch,NEW.installation,NEW.organization_id) IS DISTINCT FROM
 (OLD.revoked_at,OLD.epoch,OLD.peer_epoch,OLD.installation,OLD.organization_id))
 EXECUTE FUNCTION data.relay_tracking_expire();

-- A reserved site may still be opening in the separate tracker. Allow five
-- minutes for that request to finish, including when erasing the entire grant.
CREATE FUNCTION data.relay_tracking_forget() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 -- The old site is now unreachable. Never hold up revocation while removing
 -- a large history. The queue also identifies counters for bounded cleanup.
 INSERT INTO data.relay_tracking_purge(website_id,due_at) VALUES(OLD.website_id,billing.now_ms()+300000)
  ON CONFLICT(website_id) DO NOTHING;
 RETURN NULL;
END $$;
CREATE TRIGGER forget_relay_events AFTER UPDATE OF domain ON data.relay_tracking_site
 FOR EACH ROW WHEN (OLD.domain IS NOT NULL AND NEW.domain IS NULL)
 EXECUTE FUNCTION data.relay_tracking_forget();
CREATE TRIGGER forget_relay_site AFTER DELETE ON data.relay_tracking_site
 FOR EACH ROW WHEN (OLD.domain IS NOT NULL) EXECUTE FUNCTION data.relay_tracking_forget();

-- A spending pause applies to purchases only. Never change the actual grant
-- or ignore a copied key, an ended link or the installation epoch.
CREATE FUNCTION data.tracking_grant_live(g billing.connect_grant) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF g.held='paused' THEN g.held:=NULL; END IF;
 RETURN billing.connect_link_live(g);
END $$;

-- Public collection and signed reads share the same live grant check. The
-- caller of a signed operation must also prove the installation's exact key.
CREATE FUNCTION data.relay_tracking_live(g billing.connect_grant,instance_id uuid,peer uuid,proof text,
 control boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.config('credential') IS NULL AND app.service_mode()='cloud'
   AND g.side='cloud' AND g.peer_epoch=peer AND g.installation=instance_id AND data.tracking_grant_live(g)
   AND billing.connect_signer(g.id,instance_id,proof) IS NOT NULL
   AND NOT EXISTS(SELECT FROM app.closure WHERE kind='organization' AND target=g.organization_id::text)
   -- The installation can still close a site or record its own pause while
   -- the payer has monitoring turned off. Neither action enables collection.
   AND (control OR EXISTS(SELECT FROM app.organization o CROSS JOIN app.installation i
     WHERE o.id=g.organization_id AND i.epoch=g.epoch AND i.enabled
       AND NOT 'monitoring'=ANY(i.disabled_modules||o.disabled_modules)))
$$;

-- Grant first, site second. Recheck the signer AFTER waiting for a change
-- of keys, approval, epoch or payer. The lock lasts through the transaction.
CREATE FUNCTION data.relay_tracking_lock(gid uuid,instance_id uuid,proof text,peer uuid,
 control boolean DEFAULT false) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant;
BEGIN
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF data.relay_tracking_live(g,instance_id,peer,proof,control) IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN g.epoch;
END $$;

CREATE FUNCTION data.relay_tracking_binding(gid uuid,instance_id uuid,proof text,peer uuid,
 source_id uuid,host text,action text,website uuid,step bigint DEFAULT NULL,stopped boolean DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE current_epoch uuid; site data.relay_tracking_site;
BEGIN
 current_epoch:=data.relay_tracking_lock(gid,instance_id,proof,peer,action IN ('close','pause'));
 IF current_epoch IS NULL OR source_id IS NULL THEN RETURN NULL; END IF;
 IF action='close' THEN
  -- A delayed first open must not resurrect a source disconnected locally.
  INSERT INTO data.relay_tracking_site(grant_id,installation,epoch,peer_epoch,source)
   VALUES(gid,instance_id,current_epoch,peer,source_id)
   ON CONFLICT(grant_id,source) DO UPDATE SET active=false,domain=NULL,received_at=NULL,revision=0;
  RETURN 'true'::jsonb;
 END IF;
 IF host IS NULL OR length(host)>253 OR host ~ '[.](local|localhost|internal|onion)$'
    OR host !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
 THEN RETURN NULL; END IF;
 IF action='pause' AND (step IS NULL OR step NOT BETWEEN 1 AND 9007199254740991 OR stopped IS NULL)
 THEN RETURN NULL; END IF;
 IF action IN ('open','pause') THEN
  -- Remember even a pause that overtakes the first start. A closed source
  -- has a null domain forever and cannot match the update below.
  INSERT INTO data.relay_tracking_site(grant_id,installation,epoch,peer_epoch,source,domain)
   VALUES(gid,instance_id,current_epoch,peer,source_id,host) ON CONFLICT(grant_id,source) DO NOTHING;
  IF action='pause' THEN
   SELECT * INTO site FROM data.relay_tracking_site
    WHERE grant_id=gid AND source=source_id AND domain=host
      AND installation=instance_id AND epoch=current_epoch AND peer_epoch=peer FOR UPDATE;
   IF NOT FOUND OR step<site.pause_version THEN RETURN NULL; END IF;
   IF step=site.pause_version THEN RETURN to_jsonb(site.paused=stopped); END IF;
   UPDATE data.relay_tracking_site SET paused=stopped,pause_version=step WHERE website_id=site.website_id;
   RETURN 'true'::jsonb;
  END IF;
 ELSIF action='activate' THEN
  UPDATE data.relay_tracking_site SET active=true
   WHERE grant_id=gid AND source=source_id AND domain=host AND website_id=website AND NOT paused
     AND installation=instance_id AND epoch=current_epoch AND peer_epoch=peer;
  RETURN to_jsonb(FOUND);
 ELSIF action IS DISTINCT FROM 'lookup' THEN RETURN NULL;
 END IF;
 SELECT * INTO site FROM data.relay_tracking_site
  WHERE grant_id=gid AND source=source_id AND domain=host AND NOT paused
   AND installation=instance_id AND epoch=current_epoch AND peer_epoch=peer FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF action='lookup' THEN RETURN CASE WHEN site.active THEN to_jsonb(site.website_id) END; END IF;
 RETURN jsonb_build_object('websiteId',site.website_id,'active',site.active);
END $$;

CREATE FUNCTION data.relay_tracking_accepts(website uuid,host text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(
  SELECT FROM data.relay_tracking_site s JOIN billing.connect_grant g ON g.id=s.grant_id AND g.epoch=s.epoch
   JOIN billing.connect_credential c ON c.grant_id=g.id
  WHERE s.website_id=website AND s.domain=host AND s.active AND NOT s.paused
   AND data.relay_tracking_live(g,s.installation,s.peer_epoch,c.key_hash))
$$;

CREATE FUNCTION data.relay_tracking_collect(website uuid,host text,page text,events jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint; today integer; version_now bigint; room integer:=48; seen bigint; has_view boolean;
BEGIN
 IF page IS NULL OR octet_length(page)>500 OR page !~ '^/[^?#]*$' OR page LIKE '//%'
    OR jsonb_typeof(events) IS DISTINCT FROM 'array' OR octet_length(events::text)>8192 THEN RETURN false; END IF;
 IF jsonb_array_length(events) NOT BETWEEN 1 AND 48 OR EXISTS(
  SELECT FROM jsonb_array_elements(events) e
  WHERE (e->>'event' IN ('view','25','50','75','100','click','rage','dead','cell')
    AND jsonb_typeof(e->'target')='string' AND octet_length(e->>'target')<=500
    AND jsonb_typeof(e->'count')='number' AND e->>'count' ~ '^([1-9]|1[0-9]|2[0-5])$'
    AND CASE WHEN e->>'event' IN ('view','25','50','75','100') THEN e->>'target'='' AND e->>'count'='1'
             WHEN e->>'event'='click' THEN e->>'target'<>''
             ELSE e->>'target' ~ '^([0-9]|[1-3][0-9])$' END) IS NOT TRUE
 ) THEN RETURN false; END IF;
 PERFORM FROM billing.connect_grant g JOIN data.relay_tracking_site s ON s.grant_id=g.id
  WHERE s.website_id=website AND s.active AND NOT s.paused AND s.domain=host FOR SHARE OF g;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT received_at INTO seen FROM data.relay_tracking_site WHERE website_id=website FOR UPDATE;
 IF NOT FOUND OR NOT data.relay_tracking_accepts(website,host) THEN RETURN false; END IF;
 has_view:=events @> '[{"event":"view"}]';
 IF seen IS NULL AND NOT has_view THEN RETURN false; END IF;
 at_ms:=billing.now_ms();
 today:=(at_ms/86400000)::integer;
 UPDATE data.relay_tracking_site SET revision=revision+1,
   received_at=CASE WHEN has_view THEN greatest(received_at,at_ms) ELSE received_at END
  WHERE website_id=website RETURNING revision INTO version_now;
 IF EXISTS(SELECT FROM jsonb_to_recordset(events) e(event text,target text) WHERE NOT EXISTS(
  SELECT FROM data.relay_tracking_event b WHERE b.website_id=website AND b.day=today
   AND b.path=page AND b.event=e.event AND b.target=e.target
 )) THEN
  SELECT greatest(0,50000-count(*)) INTO room FROM data.relay_tracking_event WHERE website_id=website AND day=today;
 END IF;
 WITH batch AS (
  SELECT e.event,e.target,sum(e.count)::int AS count FROM jsonb_to_recordset(events) e(event text,target text,count integer)
  GROUP BY e.event,e.target
 ), existing AS (
  UPDATE data.relay_tracking_event b SET count=b.count+e.count,revision=version_now FROM batch e
   WHERE b.website_id=website AND b.day=today AND b.path=page AND b.event=e.event AND b.target=e.target
   RETURNING b.event,b.target
 )
 INSERT INTO data.relay_tracking_event(website_id,day,path,event,target,count,revision)
  SELECT website,today,page,e.event,e.target,e.count,version_now FROM batch e
   WHERE NOT EXISTS(SELECT FROM existing x WHERE x.event=e.event AND x.target=e.target)
   ORDER BY e.event,e.target LIMIT room;
 RETURN true;
END $$;

-- One row stores the current absolute count. A subsequent change moves the
-- row forward, so re-reading a cursor can never double a customer's counts.
CREATE FUNCTION data.relay_tracking_changes(gid uuid,instance_id uuid,proof text,peer uuid,
 source_id uuid,host text,cursor_after bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE current_epoch uuid; site data.relay_tracking_site; result jsonb; oldest integer;
BEGIN
 current_epoch:=data.relay_tracking_lock(gid,instance_id,proof,peer);
 IF current_epoch IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO site FROM data.relay_tracking_site
  WHERE grant_id=gid AND source=source_id AND domain=host AND active AND NOT paused
    AND installation=instance_id AND epoch=current_epoch AND peer_epoch=peer FOR SHARE;
 IF NOT FOUND OR cursor_after IS NULL OR cursor_after NOT BETWEEN 0 AND site.revision THEN RETURN NULL; END IF;
 oldest:=(billing.now_ms()/86400000)::integer-31;
 -- Up to 48 keys share a revision. Exclude the entire revision of row 501.
 WITH sample AS MATERIALIZED (
  SELECT day,path,event,target,count,revision FROM data.relay_tracking_event
   WHERE website_id=site.website_id AND revision>cursor_after AND day>=oldest
   ORDER BY revision LIMIT 501
 ), boundary AS (
  SELECT (SELECT revision FROM sample ORDER BY revision OFFSET 500 LIMIT 1) AS stop
 ), page AS (
  SELECT s.* FROM sample s,boundary b WHERE b.stop IS NULL OR s.revision<b.stop
 )
 SELECT jsonb_build_object('after',cursor_after,'receivedAt',site.received_at,
  'more',stop IS NOT NULL,'next',CASE WHEN stop IS NULL THEN site.revision ELSE (SELECT max(revision) FROM page) END,
  'rows',coalesce((SELECT jsonb_agg(to_jsonb(p)-'revision' ORDER BY revision,day,path,event,target) FROM page p),'[]'::jsonb))
 INTO result FROM boundary;
 RETURN result;
END $$;

-- The worker and the relay each remove a bounded batch, including silent sites.
CREATE FUNCTION data.sweep_relay_tracking_events(at_ms bigint) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.relay_tracking_event WHERE ctid=ANY(ARRAY(
   SELECT batch.ctid FROM data.relay_tracking_purge q
   CROSS JOIN LATERAL (
     SELECT e.ctid FROM data.relay_tracking_event e WHERE e.website_id=q.website_id
      LIMIT 20000 FOR UPDATE SKIP LOCKED
   ) batch
   WHERE NOT EXISTS(SELECT FROM data.relay_tracking_site s WHERE s.website_id=q.website_id AND s.domain IS NOT NULL)
   LIMIT 20000));
 DELETE FROM data.relay_tracking_event WHERE ctid=ANY(ARRAY(
   SELECT ctid FROM data.relay_tracking_event WHERE day<at_ms/86400000-31
   ORDER BY day LIMIT 20000 FOR UPDATE SKIP LOCKED))
$$;
DO $$
DECLARE body text:=pg_get_functiondef('billing.connect_links_sweep()'::regprocedure);
 mark constant text:='DELETE FROM billing.connect_ticket WHERE expires_at<at_ms;';
BEGIN
 IF cardinality(string_to_array(body,mark))<>2 THEN RAISE EXCEPTION 'Unexpected Connect sweep'; END IF;
 EXECUTE replace(body,mark,mark||' PERFORM data.sweep_relay_tracking_events(at_ms);');
END $$;

-- Only the Cloud relay's uncredentialed application connection can claim or
-- acknowledge deletions. The worker's maintenance pass never sees the IDs.
CREATE FUNCTION data.relay_tracking_maintenance() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.config('credential') IS NULL AND app.ready() AND app.service_mode()='cloud'
$$;
CREATE FUNCTION data.relay_tracking_purge_due() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms(); ids jsonb;
BEGIN
 IF data.relay_tracking_maintenance() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM data.sweep_relay_tracking_events(at_ms);
 WITH due AS (
   SELECT q.website_id FROM data.relay_tracking_purge q WHERE q.due_at<=at_ms
    AND NOT EXISTS(SELECT FROM data.relay_tracking_site s WHERE s.website_id=q.website_id AND s.domain IS NOT NULL)
    AND NOT EXISTS(SELECT FROM data.relay_tracking_event e WHERE e.website_id=q.website_id)
   ORDER BY q.due_at,q.website_id LIMIT 4 FOR UPDATE OF q SKIP LOCKED
 ), claimed AS (
   UPDATE data.relay_tracking_purge q SET due_at=at_ms+300000 FROM due
    WHERE q.website_id=due.website_id RETURNING q.website_id
 )
 SELECT coalesce(jsonb_agg(website_id ORDER BY website_id),'[]'::jsonb) INTO ids FROM claimed;
 RETURN ids;
END $$;
CREATE FUNCTION data.relay_tracking_purged(website uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF data.relay_tracking_maintenance() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 DELETE FROM data.relay_tracking_purge WHERE website_id=website
   AND NOT EXISTS(SELECT FROM data.relay_tracking_event WHERE website_id=website);
END $$;

REVOKE ALL ON FUNCTION data.relay_tracking_expire(),data.relay_tracking_forget(),
 data.sweep_relay_tracking_events(bigint),data.relay_tracking_maintenance(),
 data.relay_tracking_purge_due(),data.relay_tracking_purged(uuid),
 data.relay_tracking_live(billing.connect_grant,uuid,uuid,text,boolean),
 data.tracking_grant_live(billing.connect_grant),data.relay_tracking_lock(uuid,uuid,text,uuid,boolean),
 data.relay_tracking_binding(uuid,uuid,text,uuid,uuid,text,text,uuid,bigint,boolean),
 data.relay_tracking_accepts(uuid,text),data.relay_tracking_collect(uuid,text,text,jsonb),
 data.relay_tracking_changes(uuid,uuid,text,uuid,uuid,text,bigint) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION data.relay_tracking_binding(uuid,uuid,text,uuid,uuid,text,text,uuid,bigint,boolean),
 data.relay_tracking_purge_due(),data.relay_tracking_purged(uuid),
 data.relay_tracking_accepts(uuid,text),data.relay_tracking_collect(uuid,text,text,jsonb),
 data.relay_tracking_changes(uuid,uuid,text,uuid,uuid,text,bigint) TO cf_app;
