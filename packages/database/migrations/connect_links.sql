-- A Connect link has no end date. It ends by disconnecting, revocation or the
-- end of the payer's agreement. Its identity is independent of its keys, so a
-- renewed key keeps every purchase, receipt and limit. Term 1 rows are the
-- former 24-hour pairings and keep their old rules until they are adopted.
ALTER TABLE billing.connect_grant ALTER COLUMN expires_at DROP NOT NULL;
ALTER TABLE billing.connect_grant ALTER COLUMN daily_limit DROP NOT NULL;
-- In an installation the link serves everyone. It belongs to no organization,
-- so deleting one never disconnects the others.
ALTER TABLE billing.connect_grant ALTER COLUMN organization_id DROP NOT NULL;
ALTER TABLE billing.connect_grant
 ADD COLUMN term integer NOT NULL DEFAULT 1,
 ADD COLUMN monthly_limit integer,
 ADD COLUMN label text,
 ADD COLUMN origin text,
 ADD COLUMN peer_epoch uuid,
 ADD COLUMN held text,
 ADD COLUMN held_at bigint,
 ADD COLUMN ended text,
 ADD COLUMN seen_at bigint,
 ADD CONSTRAINT connect_term CHECK ((CASE term
  WHEN 1 THEN expires_at IS NOT NULL AND daily_limit IS NOT NULL AND organization_id IS NOT NULL
    AND num_nonnulls(monthly_limit,label,origin,peer_epoch,held,held_at,ended,seen_at)=0
  WHEN 2 THEN expires_at IS NULL AND price_version>1 AND monthly_limit>0 AND (side='local')=(organization_id IS NULL)
    AND (daily_limit IS NULL OR daily_limit<=monthly_limit)
    AND length(label) BETWEEN 1 AND 120 AND origin~'^https?://[^/?#@[:space:]]{1,253}$' AND peer_epoch IS NOT NULL
    AND (held IS NULL)=(held_at IS NULL) AND (held IS NULL OR held IN ('copied','paused'))
    AND (revoked_at IS NULL)=(ended IS NULL) AND (ended IS NULL OR ended IN ('payer','installation','agreement','replaced'))
  ELSE false END) IS TRUE);
CREATE UNIQUE INDEX connect_link_once ON billing.connect_grant(side,installation) WHERE term=2 AND revoked_at IS NULL;

-- One row for each key of a link. Only the newest one is current. Its
-- predecessor answers for ten minutes after the first use of the successor.
CREATE TABLE billing.connect_credential (
 key_hash text PRIMARY KEY CHECK (key_hash~'^[0-9a-f]{64}$'),
 grant_id uuid NOT NULL REFERENCES billing.connect_grant(id),
 generation integer NOT NULL CHECK (generation>0),
 public_key text NOT NULL CHECK (length(public_key) BETWEEN 40 AND 200),
 created_at bigint NOT NULL CHECK (created_at>0),
 used_at bigint,
 retires_at bigint,
 UNIQUE(grant_id,generation)
);
-- Only an installation holds private keys, sealed with the installation key.
CREATE TABLE billing.connect_secret (
 key_hash text PRIMARY KEY REFERENCES billing.connect_credential(key_hash) ON DELETE CASCADE,
 sealed text NOT NULL CHECK (length(sealed) BETWEEN 40 AND 2000)
);
-- An owner approves one new installation in advance. The code is part of the
-- install command, works once and for one hour. Only its hash is stored.
CREATE TABLE billing.connect_ticket (
 code_hash text PRIMARY KEY CHECK (code_hash~'^[0-9a-f]{64}$'),
 organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 approver text NOT NULL,
 incarnation uuid NOT NULL,
 monthly_limit integer NOT NULL CHECK (monthly_limit>0),
 created_at bigint NOT NULL,
 expires_at bigint NOT NULL,
 used_at bigint
);
ALTER TABLE billing.connect_ticket ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.connect_ticket FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.connect_ticket TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.connect_ticket FROM PUBLIC,cf_app,cf_worker;
-- A request of an installation that waits for the payer's decision.
CREATE TABLE billing.connect_pairing (
 id uuid PRIMARY KEY,
 installation uuid NOT NULL,
 peer_epoch uuid NOT NULL,
 key_hash text NOT NULL CHECK (key_hash~'^[0-9a-f]{64}$'),
 public_key text NOT NULL CHECK (length(public_key) BETWEEN 40 AND 200),
 challenge text NOT NULL CHECK (challenge~'^[0-9a-f]{64}$'),
 origin text NOT NULL CHECK (origin~'^https?://[^/?#@[:space:]]{1,253}$'),
 renews uuid REFERENCES billing.connect_grant(id),
 created_at bigint NOT NULL CHECK (created_at>0),
 expires_at bigint NOT NULL CHECK (expires_at>created_at),
 decided_at bigint,
 decided_by text,
 grant_id uuid REFERENCES billing.connect_grant(id),
 CHECK ((decided_at IS NULL)=(decided_by IS NULL) AND (grant_id IS NULL OR decided_at IS NOT NULL))
);
CREATE INDEX connect_pairing_open ON billing.connect_pairing(installation,created_at);

-- The local side of every purchase, for all kinds of data and for agents.
-- It carries the local limit, the purchase list and the right to keep data.
CREATE TABLE billing.connect_share (
 grant_id uuid NOT NULL REFERENCES billing.connect_grant(id),
 organization_id uuid NOT NULL REFERENCES app.organization(id),
 monthly_limit integer NOT NULL CHECK (monthly_limit>=0),
 revision integer NOT NULL CHECK (revision>0),
 changed_by text NOT NULL,
 changed_at bigint NOT NULL,
 PRIMARY KEY(grant_id,organization_id)
);
CREATE TABLE billing.connect_order (
 id uuid PRIMARY KEY,
 grant_id uuid NOT NULL REFERENCES billing.connect_grant(id),
 organization_id uuid NOT NULL REFERENCES app.organization(id),
 source text NOT NULL CHECK (source IN ('keyword','market','discovery','visibility','area','agent')),
 product text NOT NULL CHECK (product~'^[a-zA-Z][a-zA-Z0-9._-]{1,63}$'),
 maximum integer NOT NULL CHECK (maximum>0),
 charged integer CHECK (charged BETWEEN 0 AND maximum),
 state text NOT NULL CHECK (state IN ('open','complete','failed','unresolved')),
 accepted_at bigint NOT NULL,
 settled_at bigint,
 sale_id uuid UNIQUE,
 CHECK ((state='open')=(settled_at IS NULL) AND (settled_at IS NULL)=(charged IS NULL))
);
CREATE INDEX connect_order_month ON billing.connect_order(organization_id,accepted_at);

-- What the supplier allows with purchased data, signed by Crawl Foundry.
-- Rows are append-only. For a purchase the latest version that was already
-- in effect counts. A grant with effect 0 covers all earlier purchases. A
-- withdrawal takes effect later and never touches what was bought before.
CREATE TABLE billing.connect_right (
 grant_id uuid NOT NULL REFERENCES billing.connect_grant(id),
 product text NOT NULL CHECK (product~'^[a-zA-Z][a-zA-Z0-9._-]{1,63}$'),
 version integer NOT NULL CHECK (version>0),
 effective_from bigint NOT NULL CHECK (effective_from>=0),
 keep boolean NOT NULL,
 export boolean NOT NULL,
 signature text NOT NULL CHECK (length(signature) BETWEEN 40 AND 200),
 received_at bigint NOT NULL,
 PRIMARY KEY(grant_id,product,version)
);
DO $$
DECLARE name text;
BEGIN
 FOREACH name IN ARRAY ARRAY['connect_credential','connect_secret','connect_pairing','connect_share','connect_order','connect_right'] LOOP
  EXECUTE format('ALTER TABLE billing.%I ENABLE ROW LEVEL SECURITY',name);
  EXECUTE format('ALTER TABLE billing.%I FORCE ROW LEVEL SECURITY',name);
  EXECUTE format('CREATE POLICY maintenance ON billing.%I TO cf_migrate USING (true) WITH CHECK (true)',name);
  EXECUTE format('REVOKE ALL ON billing.%I FROM PUBLIC,cf_app,cf_worker',name);
 END LOOP;
END $$;
CREATE TRIGGER immutable_connect_right BEFORE UPDATE OR DELETE ON billing.connect_right
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();

-- A link does not bind the service mode. Every self-host can buy through
-- Connect and every cloud can sell. Former pairings keep the strict rule.
DO $change$
DECLARE target constant regprocedure:='billing.guard_connect_side()'; source text:=pg_get_functiondef(target);
 prior constant text:=$old$'connect-'||NEW.side IS DISTINCT FROM app.service_mode()$old$;
BEGIN
 IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
 EXECUTE replace(source,prior,$new$(CASE WHEN NEW.term=2 AND NEW.side='local' THEN app.service_mode() IN ('selfhost','connect-local')
      WHEN NEW.term=2 THEN app.service_mode() IN ('cloud','connect-cloud')
      ELSE app.service_mode()='connect-'||NEW.side END) IS NOT TRUE$new$);
END $change$;

-- In the cloud the link belongs to the paying organization, not to the person
-- who approved it. It survives a change of staff as long as there is an owner.
-- An installation only needs an operator.
CREATE FUNCTION billing.connect_link_live(g billing.connect_grant) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(g.term=2 AND g.redeemed_at IS NOT NULL AND g.revoked_at IS NULL AND g.held IS NULL
   AND g.epoch=app.config('epoch')::uuid AND app.ready() AND CASE g.side
     WHEN 'cloud' THEN EXISTS(SELECT FROM app.membership m WHERE m.organization_id=g.organization_id AND m.active AND m.role='owner')
     ELSE EXISTS(SELECT FROM app.installation WHERE operator_id IS NOT NULL) END,false)
$$;
ALTER FUNCTION billing.connect_valid(billing.connect_grant) RENAME TO connect_pair_valid;
CREATE FUNCTION billing.connect_valid(g billing.connect_grant) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN g.term=2 THEN billing.connect_link_live(g) ELSE billing.connect_pair_valid(g) END
$$;

CREATE FUNCTION billing.now_ms() RETURNS bigint LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
 SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint
$$;
CREATE FUNCTION billing.month_start(at_ms bigint) RETURNS bigint LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (extract(epoch FROM date_trunc('month',to_timestamp(at_ms/1000.0) AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')*1000)::bigint
$$;

-- ---- Cloud: pairing ----------------------------------------------------
-- The server has verified the signature of the installation. Nobody is
-- signed in yet, so the request alone grants nothing.
CREATE FUNCTION billing.connect_link_begin(p billing.connect_pairing,m app.membership,monthly integer,daily integer,
 name text,at_ms bigint) RETURNS uuid
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,key_hash,price_version,
   daily_limit,issued_at,term,monthly_limit,label,origin,peer_epoch)
 VALUES(gen_random_uuid(),'cloud',m.organization_id,m.user_id,m.incarnation,app.config('epoch')::uuid,p.installation,p.key_hash,2,
   daily,at_ms,2,monthly,name,p.origin,p.peer_epoch) RETURNING id
$$;
CREATE FUNCTION billing.connect_pair_grant(p billing.connect_pairing,gid uuid,who text,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO billing.connect_credential(key_hash,grant_id,generation,public_key,created_at)
  VALUES(p.key_hash,gid,coalesce((SELECT max(generation) FROM billing.connect_credential WHERE grant_id=gid),0)+1,p.public_key,at_ms);
 UPDATE billing.connect_pairing SET decided_at=at_ms,decided_by=who,grant_id=gid WHERE id=p.id;
END $$;
CREATE FUNCTION billing.connect_ticket_create(team uuid,stamp text,revision integer,code text,monthly integer) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; at_ms bigint;
BEGIN
 m:=app.lock_org(team,stamp,revision);
 IF m.user_id IS NULL THEN RETURN NULL; END IF;
 IF m.role<>'owner' OR app.service_mode() NOT IN ('cloud','connect-cloud') THEN RAISE insufficient_privilege; END IF;
 at_ms:=billing.now_ms();
 DELETE FROM billing.connect_ticket WHERE organization_id=team AND (expires_at<at_ms OR used_at IS NOT NULL);
 IF (SELECT count(*) FROM billing.connect_ticket WHERE organization_id=team)>=20 THEN RETURN NULL; END IF;
 INSERT INTO billing.connect_ticket VALUES(code,team,m.user_id,m.incarnation,monthly,at_ms,at_ms+3600000);
 RETURN at_ms+3600000;
END $$;
CREATE FUNCTION billing.connect_pair_open(p jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms(); prior uuid; t billing.connect_ticket; m app.membership; pair billing.connect_pairing;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.service_mode() IS NULL OR app.service_mode() NOT IN ('cloud','connect-cloud')
 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.connect.pairing'),hashtext(p->>'installation'));
 IF (SELECT count(*) FROM billing.connect_pairing WHERE installation=(p->>'installation')::uuid AND created_at>at_ms-3600000)>=10
 THEN RETURN 'busy'; END IF;
 -- An installation that proves a key of its link renews it instead of
 -- opening a second one. Purchases, receipts and limits stay attached.
 SELECT g.id INTO prior FROM billing.connect_grant g LEFT JOIN billing.connect_credential c ON c.grant_id=g.id
  WHERE g.id=(p->>'renews')::uuid AND g.side='cloud' AND g.price_version>1 AND g.epoch=app.config('epoch')::uuid
    AND g.installation=(p->>'installation')::uuid AND (g.term=1 AND g.key_hash=p->>'proof' OR c.key_hash=p->>'proof') LIMIT 1;
 IF p->>'renews' IS NOT NULL AND prior IS NULL THEN RETURN 'unknown'; END IF;
 INSERT INTO billing.connect_pairing(id,installation,peer_epoch,key_hash,public_key,challenge,origin,renews,created_at,expires_at)
 VALUES((p->>'id')::uuid,(p->>'installation')::uuid,(p->>'epoch')::uuid,p->>'keyHash',p->>'publicKey',p->>'challenge',
   p->>'origin',prior,at_ms,at_ms+900000) RETURNING * INTO pair;
 IF p->>'ticket' IS NOT NULL THEN
  UPDATE billing.connect_ticket SET used_at=at_ms WHERE code_hash=p->>'ticket' AND used_at IS NULL AND expires_at>at_ms RETURNING * INTO t;
  SELECT * INTO m FROM app.membership WHERE organization_id=t.organization_id AND user_id=t.approver AND incarnation=t.incarnation
   AND active AND role='owner';
  -- A worn code leaves an ordinary request that the payer confirms in the browser.
  IF m.user_id IS NOT NULL AND prior IS NULL
    AND NOT EXISTS(SELECT FROM billing.connect_grant WHERE side='cloud' AND installation=pair.installation AND term=2 AND revoked_at IS NULL) THEN
   PERFORM billing.connect_pair_grant(pair,billing.connect_link_begin(pair,m,t.monthly_limit,NULL,
     left(regexp_replace(pair.origin,'^https?://',''),120),at_ms),m.user_id,at_ms);
  END IF;
 END IF;
 RETURN 'open';
END $$;

CREATE FUNCTION billing.connect_pair_view(pid uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',p.id,'origin',p.origin,'createdAt',p.created_at,'expiresAt',p.expires_at,
   'state',CASE WHEN p.grant_id IS NOT NULL THEN 'approved' WHEN p.decided_at IS NOT NULL THEN 'denied'
     WHEN p.expires_at<=extract(epoch FROM statement_timestamp())*1000 THEN 'expired' ELSE 'open' END,
   -- The former payer is shown only to its own members.
   'renews',(SELECT g.organization_id FROM billing.connect_grant g JOIN app.membership m ON m.organization_id=g.organization_id
      AND m.user_id=a.actor AND m.active WHERE g.id=p.renews))
 FROM app.identity() a JOIN billing.connect_pairing p ON p.id=pid WHERE a.granted_site IS NULL
$$;

CREATE FUNCTION billing.connect_pair_decide(team uuid,stamp text,revision integer,pid uuid,approve boolean,
 monthly integer,daily integer,name text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; p billing.connect_pairing; g billing.connect_grant; at_ms bigint; gid uuid;
BEGIN
 m:=app.lock_org(team,stamp,revision);
 IF m.user_id IS NULL THEN RETURN 'conflict'; END IF;
 IF m.role<>'owner' OR app.service_mode() NOT IN ('cloud','connect-cloud') THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO p FROM billing.connect_pairing WHERE id=pid FOR UPDATE;
 at_ms:=billing.now_ms();
 IF NOT FOUND OR p.expires_at<=at_ms THEN RETURN 'expired'; END IF;
 IF p.decided_at IS NOT NULL THEN
  RETURN CASE WHEN p.decided_by=m.user_id AND (p.grant_id IS NOT NULL)=approve THEN 'same' ELSE 'decided' END;
 END IF;
 IF approve IS NOT TRUE THEN
  UPDATE billing.connect_pairing SET decided_at=at_ms,decided_by=m.user_id WHERE id=pid;
  RETURN 'denied';
 END IF;
 IF (monthly>0 AND (daily IS NULL OR daily BETWEEN 1 AND monthly) AND length(name) BETWEEN 1 AND 120) IS NOT TRUE
 THEN RETURN 'invalid'; END IF;
 IF p.renews IS NOT NULL THEN SELECT * INTO g FROM billing.connect_grant WHERE id=p.renews FOR UPDATE; END IF;
 IF g.id IS NOT NULL AND g.organization_id=team THEN
  -- Same payer: the link and its history continue under the same identity,
  -- also after a disconnection. What was hidden then becomes visible again.
  gid:=g.id;
  UPDATE billing.connect_grant SET term=2,expires_at=NULL,revoked_at=NULL,ended=NULL,held=NULL,held_at=NULL,approver=m.user_id,
    incarnation=m.incarnation,monthly_limit=monthly,daily_limit=daily,label=name,origin=p.origin,peer_epoch=p.peer_epoch
   WHERE id=gid;
  UPDATE billing.connect_credential SET retires_at=least(coalesce(retires_at,at_ms),at_ms) WHERE grant_id=gid;
 ELSE
  -- Another payer or a first request: a new link. The proven former one ends.
  UPDATE billing.connect_grant SET revoked_at=at_ms,ended='replaced',held=NULL,held_at=NULL
   WHERE side='cloud' AND installation=p.installation AND term=2 AND revoked_at IS NULL AND id=p.renews;
  IF EXISTS(SELECT FROM billing.connect_grant WHERE side='cloud' AND installation=p.installation AND term=2 AND revoked_at IS NULL)
  THEN RETURN 'linked'; END IF;
  gid:=billing.connect_link_begin(p,m,monthly,daily,name,at_ms);
 END IF;
 PERFORM billing.connect_pair_grant(p,gid,m.user_id,at_ms);
 RETURN 'approved';
END $$;

-- The installation collects the decision with the secret it kept at the
-- start and with its key. A lost reply can be collected again.
CREATE FUNCTION billing.connect_pair_collect(pid uuid,verifier_hash text,key text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p billing.connect_pairing; g billing.connect_grant; at_ms bigint:=billing.now_ms();
BEGIN
 SELECT * INTO p FROM billing.connect_pairing WHERE id=pid AND challenge=verifier_hash AND key_hash=key FOR UPDATE;
 IF session_user<>'cf_app' OR NOT FOUND OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF p.grant_id IS NULL THEN
  RETURN jsonb_build_object('state',CASE WHEN p.decided_at IS NOT NULL THEN 'denied' WHEN p.expires_at<=at_ms THEN 'expired' ELSE 'open' END);
 END IF;
 UPDATE billing.connect_grant SET redeemed_at=coalesce(redeemed_at,at_ms),seen_at=at_ms WHERE id=p.grant_id AND revoked_at IS NULL RETURNING * INTO g;
 IF NOT FOUND THEN RETURN '{"state":"ended"}'; END IF;
 RETURN jsonb_build_object('state','approved','id',g.id,'monthlyLimit',g.monthly_limit,'dailyLimit',g.daily_limit,'label',g.label,
   'payer',(SELECT name FROM app.organization WHERE id=g.organization_id));
END $$;

-- ---- Cloud: keys --------------------------------------------------------
-- Returns the public key only for a key that may still sign. Whoever calls
-- has not proven anything yet.
CREATE FUNCTION billing.connect_signer(gid uuid,installation_id uuid,key text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.public_key FROM billing.connect_credential c JOIN billing.connect_grant g ON g.id=c.grant_id
 WHERE session_user='cf_app' AND app.ready() AND g.id=gid AND g.side='cloud' AND g.term=2 AND g.installation=installation_id
   AND g.epoch=app.config('epoch')::uuid AND c.key_hash=key
   AND (c.retires_at IS NULL OR c.retires_at>extract(epoch FROM statement_timestamp())*1000)
$$;

-- After the signature is verified. The first use of a new key retires its
-- predecessor. A restored installation reports a new epoch and may only buy
-- after its operator confirmed that no other copy is running.
CREATE FUNCTION billing.connect_link_seen(gid uuid,key text,epoch_now uuid,confirmed boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; c billing.connect_credential; at_ms bigint;
BEGIN
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid AND side='cloud' AND term=2 FOR UPDATE;
 SELECT * INTO c FROM billing.connect_credential WHERE grant_id=gid AND key_hash=key;
 at_ms:=billing.now_ms();
 IF session_user<>'cf_app' OR g.id IS NULL OR c.key_hash IS NULL OR c.retires_at<=at_ms THEN RAISE insufficient_privilege; END IF;
 IF g.revoked_at IS NOT NULL THEN RETURN 'ended'; END IF;
 UPDATE billing.connect_credential SET used_at=at_ms WHERE key_hash=key;
 UPDATE billing.connect_credential SET retires_at=at_ms+600000 WHERE grant_id=gid AND generation<c.generation AND retires_at IS NULL;
 IF g.peer_epoch IS DISTINCT FROM epoch_now AND confirmed IS NOT TRUE THEN RETURN 'restored'; END IF;
 UPDATE billing.connect_grant SET seen_at=at_ms,peer_epoch=epoch_now WHERE id=gid;
 RETURN CASE WHEN g.held IS NOT NULL THEN g.held WHEN billing.connect_link_live(g) THEN 'active' ELSE 'ended' END;
END $$;

-- The installation renews its key in the background. A repeat of the same renewal is
-- harmless. Two different successors of one key prove a second copy or a
-- stolen key. The link then stops buying until the payer decides.
CREATE FUNCTION billing.connect_link_rotate(gid uuid,old_key text,new_key text,new_public text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; old billing.connect_credential; next billing.connect_credential; at_ms bigint;
BEGIN
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid AND side='cloud' AND term=2 FOR UPDATE;
 SELECT * INTO old FROM billing.connect_credential WHERE grant_id=gid AND key_hash=old_key;
 at_ms:=billing.now_ms();
 IF session_user<>'cf_app' OR g.id IS NULL OR g.redeemed_at IS NULL OR old.key_hash IS NULL OR new_key=old_key THEN RAISE insufficient_privilege; END IF;
 IF g.revoked_at IS NOT NULL THEN RETURN 'ended'; END IF;
 SELECT * INTO next FROM billing.connect_credential WHERE grant_id=gid AND generation=old.generation+1;
 IF next.key_hash=new_key THEN RETURN 'renewed'; END IF;
 IF next.key_hash IS NOT NULL THEN
  -- An older key proves nothing about the present. Only a direct conflict stops the link.
  IF EXISTS(SELECT FROM billing.connect_credential WHERE grant_id=gid AND generation>old.generation+1) THEN RAISE insufficient_privilege; END IF;
  UPDATE billing.connect_grant SET held='copied',held_at=coalesce(held_at,at_ms) WHERE id=gid;
  RETURN 'copied';
 END IF;
 IF g.held IS NOT NULL THEN RETURN g.held; END IF;
 INSERT INTO billing.connect_credential(key_hash,grant_id,generation,public_key,created_at)
  VALUES(new_key,gid,old.generation+1,new_public,at_ms);
 RETURN 'renewed';
END $$;

-- ---- Cloud: limits and management ---------------------------------------
-- Purchases of this link in the current month and day. An open purchase
-- counts with its confirmed maximum.
CREATE FUNCTION billing.connect_link_room(g billing.connect_grant,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT least(g.monthly_limit-coalesce(sum(coalesce(s.charged,s.maximum)),0),
   g.daily_limit-coalesce(sum(coalesce(s.charged,s.maximum)) FILTER(WHERE s.sent_at/86400000=at_ms/86400000),0))::bigint
 FROM billing.connect_sale s WHERE s.grant_id=g.id AND s.sent_at>=billing.month_start(at_ms)
$$;
-- NULL keeps the present value. Zero removes the optional daily limit.
CREATE FUNCTION billing.connect_link_change(team uuid,stamp text,revision integer,gid uuid,action text,
 monthly integer DEFAULT NULL,daily integer DEFAULT NULL,name text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; g billing.connect_grant; at_ms bigint;
BEGIN
 m:=app.lock_org(team,stamp,revision);
 IF m.user_id IS NULL THEN RETURN 'conflict'; END IF;
 IF m.role<>'owner' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid AND organization_id=team AND side='cloud' AND term=2 FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 at_ms:=billing.now_ms();
 IF g.revoked_at IS NOT NULL THEN RETURN CASE action WHEN 'end' THEN 'same' ELSE 'ended' END; END IF;
 CASE action
  WHEN 'limits' THEN
   monthly:=coalesce(monthly,g.monthly_limit); daily:=nullif(coalesce(daily,g.daily_limit),0); name:=coalesce(name,g.label);
   IF (monthly>0 AND (daily IS NULL OR daily BETWEEN 1 AND monthly) AND length(name) BETWEEN 1 AND 120) IS NOT TRUE THEN RETURN 'invalid'; END IF;
   UPDATE billing.connect_grant SET monthly_limit=monthly,daily_limit=daily,label=name WHERE id=gid;
  WHEN 'pause' THEN UPDATE billing.connect_grant SET held='paused',held_at=at_ms WHERE id=gid AND held IS NULL;
  WHEN 'resume' THEN
   -- A copied link never resumes here. One installation has to connect again.
   IF g.held='copied' THEN RETURN 'copied'; END IF;
   UPDATE billing.connect_grant SET held=NULL,held_at=NULL WHERE id=gid;
  WHEN 'end' THEN UPDATE billing.connect_grant SET revoked_at=at_ms,ended='payer',held=NULL,held_at=NULL WHERE id=gid;
  ELSE RETURN 'invalid';
 END CASE;
 RETURN 'changed';
END $$;
-- The installation disconnects itself, proven by its key.
CREATE FUNCTION billing.connect_link_leave(gid uuid,key text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR NOT EXISTS(SELECT FROM billing.connect_credential c WHERE c.grant_id=gid AND c.key_hash=key
    AND (c.retires_at IS NULL OR c.retires_at>billing.now_ms())) THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.connect_grant SET revoked_at=billing.now_ms(),ended='installation',held=NULL,held_at=NULL
  WHERE id=gid AND side='cloud' AND term=2 AND revoked_at IS NULL;
 RETURN CASE WHEN FOUND THEN 'changed' ELSE 'same' END;
END $$;
CREATE FUNCTION billing.connect_links(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',g.id,'label',g.label,'origin',g.origin,'state',
    CASE WHEN g.held IS NOT NULL THEN g.held WHEN g.redeemed_at IS NULL THEN 'pending' ELSE 'active' END,
    'monthlyLimit',g.monthly_limit,'dailyLimit',g.daily_limit,'seenAt',g.seen_at,'since',g.issued_at,
    'monthCents',(SELECT coalesce(sum(coalesce(s.charged,s.maximum)),0) FROM billing.connect_sale s
       WHERE s.grant_id=g.id AND s.sent_at>=billing.month_start(floor(extract(epoch FROM statement_timestamp())*1000)::bigint)))
    ORDER BY g.issued_at,g.id),'[]')
 FROM billing.connect_grant g WHERE g.organization_id=team AND g.side='cloud' AND g.term=2 AND g.revoked_at IS NULL
   AND app.org_info(team)->>'role'='owner'
$$;

-- Where the top-up page leads back to. The address comes from the link the
-- owner confirmed, never from the request. NULL for a foreign or ended link.
CREATE FUNCTION billing.connect_origin(team uuid,gid uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.origin FROM billing.connect_grant g WHERE g.id=gid AND g.organization_id=team AND g.side='cloud' AND g.term=2
   AND g.redeemed_at IS NOT NULL AND g.revoked_at IS NULL AND g.epoch=app.config('epoch')::uuid
   AND app.org_info(team)->>'role' IS NOT NULL
$$;

-- ---- Installation --------------------------------------------------------
-- Only the operator connects, disconnects and shares the budget.
CREATE FUNCTION billing.connect_local_store(link jsonb,sealed_key text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); m app.membership; at_ms bigint:=billing.now_ms(); gid uuid:=(link->>'id')::uuid;
BEGIN
 SELECT * INTO m FROM app.membership WHERE user_id=who AND active AND role='owner' ORDER BY organization_id LIMIT 1;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 UPDATE billing.connect_grant SET revoked_at=at_ms,ended='replaced' WHERE side='local' AND term=2 AND revoked_at IS NULL AND id<>gid;
 INSERT INTO billing.connect_grant AS g(id,side,organization_id,approver,incarnation,epoch,installation,key_hash,price_version,
   daily_limit,issued_at,redeemed_at,term,monthly_limit,label,origin,peer_epoch)
 VALUES(gid,'local',NULL,who,m.incarnation,app.config('epoch')::uuid,(link->>'installation')::uuid,link->>'keyHash',2,
   (link->>'dailyLimit')::integer,at_ms,at_ms,2,(link->>'monthlyLimit')::integer,link->>'payer',link->>'origin',app.config('epoch')::uuid)
 ON CONFLICT(id) DO UPDATE SET term=2,organization_id=NULL,expires_at=NULL,revoked_at=NULL,ended=NULL,held=NULL,held_at=NULL,peer_epoch=excluded.peer_epoch,
   monthly_limit=excluded.monthly_limit,daily_limit=excluded.daily_limit,label=excluded.label,origin=excluded.origin WHERE g.side='local';
 INSERT INTO billing.connect_credential(key_hash,grant_id,generation,public_key,created_at)
  VALUES(link->>'keyHash',gid,coalesce((SELECT max(generation) FROM billing.connect_credential WHERE grant_id=gid),0)+1,link->>'publicKey',at_ms);
 INSERT INTO billing.connect_secret(key_hash,sealed) VALUES(link->>'keyHash',sealed_key);
 -- A former link keeps its key until its last purchase is booked.
 DELETE FROM billing.connect_secret s USING billing.connect_credential c WHERE c.key_hash=s.key_hash AND c.key_hash<>link->>'keyHash'
  AND (c.grant_id=gid OR NOT EXISTS(SELECT FROM billing.connect_order o WHERE o.grant_id=c.grant_id AND o.state='open'));
 -- The organization of the operator may buy at once. Others follow by choice.
 INSERT INTO billing.connect_share(grant_id,organization_id,monthly_limit,revision,changed_by,changed_at)
  VALUES(gid,m.organization_id,(link->>'monthlyLimit')::integer,1,who,at_ms) ON CONFLICT DO NOTHING;
END $$;
CREATE FUNCTION billing.connect_share_set(gid uuid,team uuid,cents integer,expected integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); g billing.connect_grant; old billing.connect_share; at_ms bigint:=billing.now_ms();
BEGIN
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid AND side='local' AND term=2 AND revoked_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN 'ended'; END IF;
 IF (cents BETWEEN 0 AND g.monthly_limit AND EXISTS(SELECT FROM app.organization WHERE id=team)) IS NOT TRUE THEN RETURN 'invalid'; END IF;
 SELECT * INTO old FROM billing.connect_share WHERE grant_id=gid AND organization_id=team;
 IF coalesce(old.revision,0) IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 INSERT INTO billing.connect_share AS s(grant_id,organization_id,monthly_limit,revision,changed_by,changed_at)
  VALUES(gid,team,cents,1,who,at_ms) ON CONFLICT(grant_id,organization_id) DO UPDATE SET monthly_limit=excluded.monthly_limit,
   revision=s.revision+1,changed_by=excluded.changed_by,changed_at=excluded.changed_at;
 RETURN 'changed';
END $$;

-- Called inside the admission of each kind of order, in the same transaction.
CREATE FUNCTION billing.connect_order_open(oid uuid,team uuid,kind text,wanted text,cents integer,at_ms bigint) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE g billing.connect_grant; o billing.connect_order; cap integer; used bigint; total bigint;
BEGIN
 SELECT * INTO o FROM billing.connect_order WHERE id=oid;
 IF FOUND THEN
  IF (o.organization_id,o.source,o.product,o.maximum) IS DISTINCT FROM (team,kind,wanted,cents) THEN RAISE unique_violation; END IF;
  RETURN 'ok';
 END IF;
 SELECT * INTO g FROM billing.connect_grant WHERE side='local' AND term=2 AND revoked_at IS NULL FOR UPDATE;
 IF NOT FOUND OR billing.connect_link_live(g) IS NOT TRUE THEN RETURN 'link'; END IF;
 SELECT monthly_limit INTO cap FROM billing.connect_share WHERE grant_id=g.id AND organization_id=team;
 SELECT coalesce(sum(coalesce(charged,maximum)) FILTER(WHERE organization_id=team),0),coalesce(sum(coalesce(charged,maximum)),0)
  INTO used,total FROM billing.connect_order WHERE accepted_at>=billing.month_start(at_ms);
 IF (cents>0 AND used+cents<=cap AND total+cents<=g.monthly_limit) IS NOT TRUE THEN RETURN 'limit'; END IF;
 INSERT INTO billing.connect_order(id,grant_id,organization_id,source,product,maximum,state,accepted_at)
  VALUES(oid,g.id,team,kind,wanted,cents,'open',at_ms);
 RETURN 'ok';
END $$;
CREATE FUNCTION billing.connect_order_close(oid uuid,sale uuid,cents integer,outcome text,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE o billing.connect_order;
BEGIN
 SELECT * INTO STRICT o FROM billing.connect_order WHERE id=oid FOR UPDATE;
 IF o.state<>'open' THEN
  IF (o.sale_id,o.charged,o.state) IS DISTINCT FROM (sale,cents,outcome) THEN RAISE unique_violation; END IF;
  RETURN false;
 END IF;
 UPDATE billing.connect_order SET state=outcome,charged=cents,settled_at=at_ms,sale_id=sale WHERE id=oid;
 RETURN true;
END $$;

-- May this purchase be shown or exported now? While connected both are
-- allowed as far as the supplier's right says. Afterwards only with "keep".
CREATE FUNCTION billing.connect_kept(oid uuid,wanted text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((g.revoked_at IS NULL OR r.keep) AND (wanted='show' OR (wanted='export' AND r.export)),false)
 FROM billing.connect_order o JOIN billing.connect_grant g ON g.id=o.grant_id LEFT JOIN LATERAL (
   SELECT x.keep,x.export FROM billing.connect_right x WHERE x.grant_id=o.grant_id AND x.product=o.product
    AND x.effective_from<=o.accepted_at ORDER BY x.version DESC LIMIT 1) r ON true
 WHERE o.id=oid
$$;

-- ---- Source of each area -------------------------------------------------
-- An explicit choice of the operator for the whole installation. An outage or
-- an empty balance never changes it. Agents already have their own switch.
CREATE TABLE app.supply_setting (
 area text PRIMARY KEY CHECK (area IN ('data','answers')),
 source text NOT NULL CHECK (source IN ('connect','own_key')),
 revision integer NOT NULL CHECK (revision>0),
 changed_by text NOT NULL,
 changed_at bigint NOT NULL
);
ALTER TABLE app.supply_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.supply_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.supply_setting TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.supply_setting FROM PUBLIC,cf_app,cf_worker;
CREATE FUNCTION app.supply_source(wanted text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE app.service_mode() WHEN 'cloud' THEN 'cloud' WHEN 'connect-local' THEN 'connect'
   WHEN 'selfhost' THEN coalesce((SELECT source FROM app.supply_setting WHERE area=wanted),'own_key') END
$$;
CREATE FUNCTION app.set_supply_source(wanted text,choice text,expected integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); old app.supply_setting;
BEGIN
 IF (wanted IN ('data','answers') AND choice IN ('connect','own_key')) IS NOT TRUE THEN RETURN 'invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.supply_source'));
 SELECT * INTO old FROM app.supply_setting WHERE area=wanted;
 IF coalesce(old.revision,0) IS DISTINCT FROM expected OR app.service_mode() IS DISTINCT FROM 'selfhost' OR (choice='connect'
   AND NOT EXISTS(SELECT FROM billing.connect_grant g WHERE g.side='local' AND billing.connect_link_live(g))) THEN RETURN 'conflict'; END IF;
 IF app.supply_source(wanted)=choice AND old.area IS NOT NULL THEN RETURN 'same'; END IF;
 INSERT INTO app.supply_setting AS s VALUES(wanted,choice,1,who,billing.now_ms())
  ON CONFLICT(area) DO UPDATE SET source=excluded.source,revision=s.revision+1,changed_by=excluded.changed_by,changed_at=excluded.changed_at;
 RETURN 'changed';
END $$;

-- ---- Housekeeping --------------------------------------------------------
-- Undecided requests go after 30 days, retired keys after 90 days. Links,
-- purchases and rights are records of the account and stay.
CREATE FUNCTION billing.connect_links_sweep() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms();
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 DELETE FROM billing.connect_pairing WHERE id IN (SELECT id FROM billing.connect_pairing WHERE created_at<at_ms-2592000000 LIMIT 500);
 DELETE FROM billing.connect_ticket WHERE expires_at<at_ms;
 DELETE FROM billing.connect_credential WHERE key_hash IN (SELECT key_hash FROM billing.connect_credential
   WHERE retires_at<at_ms-7776000000 LIMIT 500);
END $$;

REVOKE ALL ON FUNCTION billing.connect_link_live(billing.connect_grant),billing.connect_valid(billing.connect_grant),
 billing.connect_pair_valid(billing.connect_grant),billing.connect_link_begin(billing.connect_pairing,app.membership,integer,integer,text,bigint),
 billing.connect_pair_grant(billing.connect_pairing,uuid,text,bigint),billing.connect_ticket_create(uuid,text,integer,text,integer),billing.now_ms(),billing.month_start(bigint),billing.connect_pair_open(jsonb),
 billing.connect_pair_view(uuid),billing.connect_pair_decide(uuid,text,integer,uuid,boolean,integer,integer,text),
 billing.connect_pair_collect(uuid,text,text),billing.connect_signer(uuid,uuid,text),billing.connect_link_seen(uuid,text,uuid,boolean),
 billing.connect_link_rotate(uuid,text,text,text),billing.connect_link_room(billing.connect_grant,bigint),
 billing.connect_link_change(uuid,text,integer,uuid,text,integer,integer,text),billing.connect_link_leave(uuid,text),billing.connect_links(uuid),billing.connect_origin(uuid,uuid),
 billing.connect_local_store(jsonb,text),billing.connect_share_set(uuid,uuid,integer,integer),
 billing.connect_order_open(uuid,uuid,text,text,integer,bigint),billing.connect_order_close(uuid,uuid,integer,text,bigint),
 billing.connect_kept(uuid,text),app.supply_source(text),app.set_supply_source(text,text,integer),billing.connect_links_sweep()
 FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_ticket_create(uuid,text,integer,text,integer),billing.connect_pair_open(jsonb),billing.connect_pair_view(uuid),
 billing.connect_pair_decide(uuid,text,integer,uuid,boolean,integer,integer,text),billing.connect_pair_collect(uuid,text,text),
 billing.connect_signer(uuid,uuid,text),billing.connect_link_seen(uuid,text,uuid,boolean),billing.connect_link_rotate(uuid,text,text,text),
 billing.connect_link_change(uuid,text,integer,uuid,text,integer,integer,text),billing.connect_link_leave(uuid,text),billing.connect_links(uuid),billing.connect_origin(uuid,uuid),
 billing.connect_local_store(jsonb,text),billing.connect_share_set(uuid,uuid,integer,integer),
 app.set_supply_source(text,text,integer) TO cf_app;
GRANT EXECUTE ON FUNCTION app.supply_source(text) TO cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.connect_links_sweep() TO cf_worker;
