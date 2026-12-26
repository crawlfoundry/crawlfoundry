-- Known recipients of report mails and mails for later (docs/reports.md).

-- 1. An address a person enters in the application may receive reports of this website. An
-- address a connection names waits until a person allows it once. The rows belong to the
-- organization that decided, so a website that moves away starts without them.
CREATE TABLE app.report_recipient(
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 key text NOT NULL,
 address text NOT NULL CHECK(length(address) BETWEEN 3 AND 254 AND address ~ '^[^[:space:][:cntrl:]<>"@]+@[^[:space:][:cntrl:]<>"@]+$'),
 state text NOT NULL CHECK(state IN ('waiting','allowed','denied')),
 added_by text NOT NULL,
 -- The connection that named the address.
 grant_id uuid,
 added_at bigint NOT NULL,
 decided_by text, decided_at bigint,
 CHECK(key=lower(address)),
 CHECK((state='waiting')=(decided_at IS NULL)),
 PRIMARY KEY(workspace_id,organization_id,key)
);
-- 2. A mail for later. The worker checks the right, the report and the recipients again.
CREATE TABLE app.report_send(
 id uuid PRIMARY KEY,
 workspace_id uuid NOT NULL,
 document_id uuid NOT NULL,
 organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 recipients jsonb NOT NULL CHECK(jsonb_typeof(recipients)='array' AND jsonb_array_length(recipients) BETWEEN 1 AND 5),
 note text CHECK(note IS NULL OR length(note) BETWEEN 1 AND 2000),
 expiry text NOT NULL CHECK(expiry IN ('30d','90d','1y','never')),
 origin text NOT NULL CHECK(origin ~ '^https?://' AND length(origin)<=300),
 due_at bigint NOT NULL,
 state text NOT NULL DEFAULT 'planned' CHECK(state IN ('planned','sent','failed','cancelled')),
 failure text CONSTRAINT report_send_failure CHECK(failure IS NULL OR failure IN ('access','report','recipients','unavailable')),
 created_by text NOT NULL,
 created_at bigint NOT NULL,
 finished_at bigint,
 epoch uuid NOT NULL,
 -- Set when a program planned it. The mail leaves only while its connection still stands.
 grant_id uuid,
 CHECK((state='failed')=(failure IS NOT NULL)),
 CHECK((state='planned')=(finished_at IS NULL)),
 FOREIGN KEY(workspace_id,document_id) REFERENCES data.document(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX report_send_due ON app.report_send(due_at) WHERE state='planned';
CREATE INDEX report_send_document ON app.report_send(workspace_id,document_id,created_at);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['report_recipient','report_send'] LOOP
  EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON app.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
 END LOOP;
END $$;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,'erase','workspace_id=$1','organization_id=$1',NULL,'{}'::jsonb,''
FROM (VALUES (1,'app.report_recipient'),(2,'app.report_send')) v(n,relation);

-- Everyone who received a report before, or stands in a delivery plan, was entered by a person.
INSERT INTO app.report_recipient(workspace_id,organization_id,key,address,state,added_by,added_at,decided_by,decided_at)
SELECT DISTINCT ON (x.w,x.o,lower(x.address)) x.w,x.o,lower(x.address),x.address,'allowed',x.actor,x.at,x.actor,x.at FROM (
 SELECT r.workspace_id AS w,r.organization_id AS o,p.address,r.created_by AS actor,r.created_at AS at
 FROM app.report_delivery r JOIN app.report_delivery_recipient p ON p.delivery_id=r.id
 UNION ALL
 SELECT p.workspace_id,p.organization_id,v.address,p.updated_by,p.updated_at
 FROM app.report_plan p CROSS JOIN LATERAL jsonb_array_elements_text(p.recipients) v(address)
) x WHERE x.address ~ '^[^[:space:][:cntrl:]<>"@]+@[^[:space:][:cntrl:]<>"@]+$'
 AND EXISTS(SELECT FROM app.workspace w WHERE w.id=x.w) AND EXISTS(SELECT FROM app.organization o WHERE o.id=x.o)
ORDER BY x.w,x.o,lower(x.address),x.at;

CREATE FUNCTION app.report_recipient_allowed(w uuid,team uuid,addressee text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.report_recipient r WHERE r.workspace_id=w AND r.organization_id=team
  AND r.key=lower(addressee) AND r.state='allowed')
$$;
-- Takes the addresses of a mail or plan. A person in the application allows what they enter
-- themselves, except for addresses that already waited in the plan they are changing (`known`).
-- Answers the addresses no mail may go to yet, or NULL when too many are waiting.
CREATE FUNCTION app.take_report_recipients(w uuid,list jsonb,known jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; person boolean; grant_ref uuid; who text; at_ms bigint:=app.slug_now();
BEGIN
 IF w IS NULL OR app.module_site('reports',true) IS DISTINCT FROM w OR app.report_manager(w) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 SELECT s.organization_id INTO STRICT team FROM app.workspace s WHERE s.id=w;
 SELECT p.actor,p.granted_site IS NULL,CASE WHEN p.binding LIKE 'grant:%' THEN substr(p.binding,7)::uuid END
  INTO STRICT who,person,grant_ref FROM app.identity() p;
 INSERT INTO app.report_recipient AS r(workspace_id,organization_id,key,address,state,added_by,grant_id,added_at,decided_by,decided_at)
 SELECT w,team,lower(v.address),v.address,CASE WHEN person THEN 'allowed' ELSE 'waiting' END,who,grant_ref,at_ms,
  CASE WHEN person THEN who END,CASE WHEN person THEN at_ms END
 FROM jsonb_array_elements_text(list) v(address) ORDER BY lower(v.address)
 ON CONFLICT(workspace_id,organization_id,key) DO UPDATE SET state='allowed',decided_by=who,decided_at=at_ms
  WHERE person AND r.state<>'allowed'
   AND NOT EXISTS(SELECT FROM jsonb_array_elements_text(known) k(address) WHERE lower(k.address)=r.key);
 IF NOT person AND (SELECT count(*) FROM app.report_recipient r WHERE r.workspace_id=w AND r.state='waiting')>50
 THEN RETURN NULL; END IF;
 RETURN coalesce((SELECT jsonb_agg(v.address ORDER BY v.ord) FROM jsonb_array_elements_text(list) WITH ORDINALITY v(address,ord)
  WHERE NOT app.report_recipient_allowed(w,team,v.address)),'[]'::jsonb);
END $$;
CREATE FUNCTION app.report_recipient_list(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF w IS NULL OR app.module_site('reports',false) IS DISTINCT FROM w THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('workspaceId',w,'canDecide',app.report_manager(w)
   AND EXISTS(SELECT FROM app.identity() p CROSS JOIN app.sites(w) s WHERE p.granted_site IS NULL AND s.writable),
  'items',CASE WHEN app.report_manager(w) THEN coalesce((SELECT jsonb_agg(jsonb_build_object('address',x.address,'state',x.state,
    'at',x.added_at,'by',(SELECT u.name FROM auth."user" u JOIN app.membership m ON m.user_id=u.id
      AND m.organization_id=x.organization_id AND m.active WHERE u.id=x.added_by),
    'connection',(SELECT g.client FROM app.access_grant g WHERE g.id=x.grant_id),
    'lastSentAt',x.sent) ORDER BY x.state<>'waiting',coalesce(x.sent,x.added_at) DESC,x.key)
   FROM (SELECT r.*,(SELECT max(d.created_at) FROM app.report_delivery d JOIN app.report_delivery_recipient p ON p.delivery_id=d.id
      WHERE d.workspace_id=w AND lower(p.address)=r.key) AS sent
     FROM app.report_recipient r JOIN app.workspace s ON s.id=r.workspace_id AND s.organization_id=r.organization_id
     WHERE r.workspace_id=w ORDER BY r.state<>'waiting',r.added_at DESC,r.key LIMIT 500) x),'[]'::jsonb) ELSE '[]'::jsonb END);
END $$;
-- The waiting ones as open approvals: for those who manage reports and for whoever a connection
-- asked for. The address is the ID, as in the decision.
CREATE FUNCTION app.report_recipient_approvals(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE manager boolean;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,false) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF app.module_site('reports',false) IS DISTINCT FROM w THEN RETURN '[]'; END IF;
 manager:=app.report_manager(w) IS TRUE;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.address,'kind','recipient','workspaceId',w,'title',r.address,
   'person',u.name,'mine',r.added_by=app.config('actor'),
   'decides',manager AND EXISTS(SELECT FROM app.sites(w) s WHERE s.writable),'since',r.added_at))
  FROM app.report_recipient r JOIN app.workspace s ON s.id=r.workspace_id AND s.organization_id=r.organization_id
  LEFT JOIN app.membership m ON m.user_id=r.added_by AND m.organization_id=r.organization_id AND m.active
  LEFT JOIN auth."user" u ON u.id=m.user_id
  WHERE r.workspace_id=w AND r.state='waiting' AND (manager OR r.added_by=app.config('actor'))),'[]'::jsonb);
END $$;
-- Only a person decides. Removing an address also takes it out of the delivery plans.
CREATE FUNCTION app.decide_report_recipient(w uuid,addressee text,decision text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=app.slug_now(); team uuid;
BEGIN
 IF w IS NULL OR app.module_site('reports',true) IS DISTINCT FROM w OR app.report_manager(w) IS NOT TRUE
  OR NOT EXISTS(SELECT FROM app.identity() p WHERE p.granted_site IS NULL)
 THEN RAISE insufficient_privilege; END IF;
 IF decision IS NULL OR decision NOT IN ('allow','deny','remove') THEN RETURN 'invalid_request'; END IF;
 SELECT s.organization_id INTO STRICT team FROM app.workspace s WHERE s.id=w;
 IF decision='remove' THEN
  UPDATE app.report_plan p SET version=p.version+1,updated_at=at_ms,updated_by=app.config('actor'),
   recipients=(SELECT coalesce(jsonb_agg(v.address ORDER BY v.ord),'[]'::jsonb) FROM jsonb_array_elements_text(p.recipients)
    WITH ORDINALITY v(address,ord) WHERE lower(v.address)<>lower(addressee))
  WHERE p.workspace_id=w AND EXISTS(SELECT FROM jsonb_array_elements_text(p.recipients) v(address) WHERE lower(v.address)=lower(addressee));
  DELETE FROM app.report_recipient r WHERE r.workspace_id=w AND r.organization_id=team AND r.key=lower(addressee);
 ELSE
  UPDATE app.report_recipient r SET state=CASE decision WHEN 'allow' THEN 'allowed' ELSE 'denied' END,
   decided_by=app.config('actor'),decided_at=at_ms WHERE r.workspace_id=w AND r.organization_id=team AND r.key=lower(addressee);
 END IF;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 PERFORM app.changed(w);
 RETURN 'ok';
END $$;

CREATE OR REPLACE FUNCTION app.report_recipient_suggestions(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 RETURN coalesce((SELECT jsonb_agg(v.x->'address' ORDER BY v.ord) FROM (
  SELECT * FROM jsonb_array_elements(app.report_recipient_list(w)->'items') WITH ORDINALITY e(x,ord)
  WHERE e.x->>'state'='allowed' ORDER BY e.ord LIMIT 20) v),'[]'::jsonb);
END $$;

-- 3. Mails for later.
CREATE FUNCTION app.plan_report_send(w uuid,doc uuid,send uuid,list jsonb,note_text text,lifetime text,address text,due bigint)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; at_ms bigint:=app.slug_now();
BEGIN
 IF w IS NULL OR app.module_site('reports',true) IS DISTINCT FROM w OR app.report_manager(w) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 PERFORM app.lock_module(w,'reports');
 SELECT s.organization_id INTO team FROM data.document d JOIN app.workspace s ON s.id=d.workspace_id
  WHERE d.workspace_id=w AND d.id=doc AND d.kind='report' AND NOT app.in_trash(w,'reports.report',doc::text)
   AND app.report_projection(d.title,d.body) IS NOT NULL AND app.report_channel(w,d.body,'report',NULL);
 IF team IS NULL THEN RETURN 'not_found'; END IF;
 IF due IS NULL OR due<=at_ms OR due>at_ms+31622400000
  OR EXISTS(SELECT FROM jsonb_array_elements_text(list) v(address) WHERE NOT app.report_recipient_allowed(w,team,v.address))
 THEN RETURN 'invalid_request'; END IF;
 IF (SELECT count(*) FROM app.report_send x WHERE x.workspace_id=w AND x.document_id=doc AND x.state='planned')>=20
 THEN RETURN 'limit_reached'; END IF;
 INSERT INTO app.report_send(grant_id,id,workspace_id,document_id,organization_id,recipients,note,expiry,origin,due_at,created_by,created_at,epoch)
 VALUES(app.connection_id(),send,w,doc,team,list,note_text,lifetime,address,due,app.config('actor'),at_ms,app.config('epoch')::uuid);
 PERFORM app.changed(w);
 RETURN 'ok';
END $$;
CREATE FUNCTION app.cancel_report_send(w uuid,send uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cur app.report_send;
BEGIN
 IF w IS NULL OR app.module_site('reports',true) IS DISTINCT FROM w OR app.report_manager(w) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO cur FROM app.report_send x WHERE x.id=send AND x.workspace_id=w FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF cur.state='cancelled' THEN RETURN 'ok'; END IF;
 IF cur.state<>'planned' THEN RETURN 'conflict'; END IF;
 UPDATE app.report_send x SET state='cancelled',finished_at=app.slug_now() WHERE x.id=send;
 PERFORM app.changed(w);
 RETURN 'ok';
END $$;
-- Mails sent and mails to come of one report, newest first.
CREATE FUNCTION app.report_deliveries(w uuid,doc uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF w IS NULL OR app.module_site('reports',false) IS DISTINCT FROM w OR app.report_manager(w) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=doc AND d.kind='report'
  AND NOT app.in_trash(w,'reports.report',doc::text)) THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('workspaceId',w,'documentId',doc,'items',coalesce((SELECT jsonb_agg(x.item ORDER BY x.at DESC,x.id) FROM (
  SELECT * FROM (
   SELECT r.id,r.created_at AS at,jsonb_build_object('id',r.id,'state','sent','at',r.created_at,'note',r.note,'linkId',r.link_id,
     'failure',NULL,'recipients',(SELECT jsonb_agg(jsonb_build_object('address',p.address,'state',coalesce(m.state,'sent')) ORDER BY p.ord_no)
      FROM app.report_delivery_recipient p LEFT JOIN app.mail_outbox m ON m.id=p.mail_id WHERE p.delivery_id=r.id)) AS item
   FROM app.report_delivery r WHERE r.workspace_id=w AND r.document_id=doc
   UNION ALL
   SELECT s.id,s.due_at,jsonb_build_object('id',s.id,'state',s.state,'at',s.due_at,'note',s.note,'linkId',NULL,'failure',s.failure,
     'recipients',(SELECT jsonb_agg(jsonb_build_object('address',v.address,'state','pending') ORDER BY v.ord)
      FROM jsonb_array_elements_text(s.recipients) WITH ORDINALITY v(address,ord)))
   -- A mail that went out stands above with its link.
   FROM app.report_send s WHERE s.workspace_id=w AND s.document_id=doc AND s.state<>'sent') y
  ORDER BY y.at DESC,y.id LIMIT 100) x),'[]'::jsonb));
END $$;

-- The worker. One due mail per call, locked until its links and messages are stored. Without a
-- mail server it waits a day. Everything that no longer holds ends with a reason.
CREATE FUNCTION app.claim_report_send() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE x app.report_send; d data.document; b app.report_brand; why text; allowed jsonb; at_ms bigint:=app.slug_now();
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 LOOP
  why:=NULL;
  SELECT * INTO x FROM app.report_send s WHERE s.state='planned' AND s.due_at<=at_ms
   AND (EXISTS(SELECT FROM app.mail_setting) OR s.due_at<=at_ms-86400000)
   ORDER BY s.due_at,s.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT q.* INTO d FROM data.document q WHERE q.workspace_id=x.workspace_id AND q.id=x.document_id AND q.kind='report'
   AND NOT app.in_trash(q.workspace_id,'reports.report',q.id::text)
   AND app.report_projection(q.title,q.body) IS NOT NULL AND app.report_channel(q.workspace_id,q.body,'report',NULL);
  SELECT jsonb_agg(v.address ORDER BY v.ord) INTO allowed FROM jsonb_array_elements_text(x.recipients) WITH ORDINALITY v(address,ord)
   WHERE app.report_recipient_allowed(x.workspace_id,x.organization_id,v.address);
  IF x.epoch::text IS DISTINCT FROM app.config('epoch') OR app.report_schedule_authority(x.created_by,x.workspace_id) IS NULL
   OR (x.grant_id IS NOT NULL AND NOT EXISTS(SELECT FROM app.access_grant g
     JOIN app.grant_site t ON t.grant_id=g.id AND t.workspace_id=x.workspace_id
     JOIN app.grant_right r ON r.grant_id=g.id AND r.area='reports' AND r.need='write'
     WHERE g.id=x.grant_id AND app.live_grant(g) AND app.grant_owner(g)))
   OR NOT EXISTS(SELECT FROM app.workspace s JOIN app.membership m ON m.organization_id=s.organization_id AND m.user_id=x.created_by AND m.active
     WHERE s.id=x.workspace_id AND s.organization_id=x.organization_id AND (m.role IN ('owner','admin') OR m.level='manage')) THEN why:='access';
  ELSIF d.id IS NULL THEN why:='report';
  ELSIF allowed IS NULL THEN why:='recipients';
  ELSIF NOT EXISTS(SELECT FROM app.mail_setting) THEN why:='unavailable'; END IF;
  EXIT WHEN why IS NULL;
  UPDATE app.report_send s SET state='failed',failure=why,finished_at=at_ms WHERE s.id=x.id;
  UPDATE app.workspace SET revision=revision+1 WHERE id=x.workspace_id;
 END LOOP;
 SELECT * INTO b FROM app.report_brand q WHERE q.organization_id=x.organization_id
  AND (q.workspace_id=x.workspace_id OR q.workspace_id IS NULL) ORDER BY q.workspace_id IS NULL LIMIT 1;
 RETURN jsonb_build_object('id',x.id,'expiry',x.expiry,'plan',jsonb_build_object('workspaceId',x.workspace_id,'documentId',d.id,
  'recipients',allowed,'note',x.note,'origin',x.origin,'title',d.title,'language',coalesce(d.body->>'language','de'),
  'agency',b.settings->>'agency','senderName',b.sender_name,'replyTo',b.reply_to));
END $$;
CREATE FUNCTION app.finish_report_send(send uuid,link text,digest text,expires bigint,mails jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE x app.report_send; projected jsonb; host text; at_ms bigint:=app.slug_now();
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO x FROM app.report_send s WHERE s.id=send FOR UPDATE;
 IF NOT FOUND OR x.state<>'planned' THEN RETURN 'same'; END IF;
 IF jsonb_typeof(mails)<>'array' OR jsonb_array_length(mails) NOT BETWEEN 1 AND 5 THEN RETURN 'invalid_request'; END IF;
 SELECT app.report_projection(d.title,d.body),s.domain INTO projected,host
 FROM data.document d JOIN app.workspace s ON s.id=d.workspace_id AND s.organization_id=x.organization_id
 WHERE d.workspace_id=x.workspace_id AND d.id=x.document_id AND d.kind='report'
  AND NOT app.in_trash(d.workspace_id,'reports.report',d.id::text) AND app.report_channel(s.id,d.body,'report',NULL);
 IF projected IS NULL OR expires<=at_ms THEN RETURN 'invalid_request'; END IF;
 INSERT INTO app.public_report_link(id,workspace_id,document_id,organization_id,secret_hash,password_hash,content,created_by,created_at,expires_at,epoch)
 VALUES(link,x.workspace_id,x.document_id,x.organization_id,digest,NULL,projected||jsonb_build_object('domain',host),x.created_by,at_ms,expires,x.epoch);
 INSERT INTO app.report_delivery(id,workspace_id,document_id,organization_id,link_id,note,created_by,created_at)
 VALUES(x.id,x.workspace_id,x.document_id,x.organization_id,link,x.note,x.created_by,at_ms);
 INSERT INTO app.report_delivery_recipient(delivery_id,ord_no,address,mail_id)
 SELECT x.id,o::smallint,m->>'address',nullif(m->>'mail','')::uuid FROM jsonb_array_elements(mails) WITH ORDINALITY AS t(m,o);
 UPDATE app.report_send s SET state='sent',finished_at=at_ms WHERE s.id=x.id;
 UPDATE app.workspace SET revision=revision+1 WHERE id=x.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN 'ok';
END $$;

-- 4. Editions go only to allowed recipients, and a hand delivery is refused for anyone else.
DO $guard$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('app.report_edition_plan(uuid)','IF p.workspace_id IS NULL OR jsonb_array_length(p.recipients)=0 THEN RETURN NULL; END IF;',
   $q$SELECT jsonb_agg(v.address ORDER BY v.ord) INTO p.recipients FROM jsonb_array_elements_text(p.recipients) WITH ORDINALITY v(address,ord)
  WHERE app.report_recipient_allowed(r.workspace_id,r.organization_id,v.address);
 IF p.workspace_id IS NULL OR p.recipients IS NULL THEN RETURN NULL; END IF;$q$),
  ('app.record_report_delivery(uuid,uuid,uuid,text,text,jsonb)','IF team IS NULL THEN RETURN ''not_found''; END IF;',
   $q$IF team IS NULL THEN RETURN 'not_found'; END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(recipients) v(x) WHERE NOT app.report_recipient_allowed(w,team,v.x->>'address'))
 THEN RETURN 'invalid_request'; END IF;$q$),
  ('app.report_plan_view(uuid,uuid)',$q$'note',p.note,$q$,
   $q$'note',p.note,'waiting',coalesce((SELECT jsonb_agg(v.address ORDER BY v.ord)
     FROM jsonb_array_elements_text(p.recipients) WITH ORDINALITY v(address,ord)
     WHERE NOT app.report_recipient_allowed(w,p.organization_id,v.address)),'[]'::jsonb),$q$)
 ) changes(signature,prior,replacement) LOOP
  definition:=pg_get_functiondef(r.signature::regprocedure);
  IF (length(definition)-length(replace(definition,r.prior,'')))/length(r.prior)<>1 THEN
   RAISE EXCEPTION 'Unexpected report delivery %',r.signature; END IF;
  EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $guard$;

REVOKE ALL ON FUNCTION app.report_recipient_allowed(uuid,uuid,text),app.take_report_recipients(uuid,jsonb,jsonb),
 app.report_recipient_list(uuid),app.report_recipient_approvals(uuid),app.decide_report_recipient(uuid,text,text),
 app.plan_report_send(uuid,uuid,uuid,jsonb,text,text,text,bigint),app.cancel_report_send(uuid,uuid),
 app.report_deliveries(uuid,uuid),app.claim_report_send(),app.finish_report_send(uuid,text,text,bigint,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.take_report_recipients(uuid,jsonb,jsonb),app.report_recipient_list(uuid),
 app.report_recipient_approvals(uuid),app.decide_report_recipient(uuid,text,text),app.plan_report_send(uuid,uuid,uuid,jsonb,text,text,text,bigint),
 app.cancel_report_send(uuid,uuid),app.report_deliveries(uuid,uuid) TO cf_app;
GRANT EXECUTE ON FUNCTION app.claim_report_send(),app.finish_report_send(uuid,text,text,bigint,jsonb) TO cf_worker;
