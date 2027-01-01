-- Outbox reservations and the print job commit with the link. No person session is
-- kept. The job ID is independent of the caller's delivery ID and of export IDs.
ALTER TABLE app.report_send ADD COLUMN pdf boolean NOT NULL DEFAULT false,
 ADD COLUMN pdf_channel text NOT NULL DEFAULT 'app', ADD COLUMN pdf_hidden text[];
ALTER TABLE app.report_plan ADD COLUMN pdf boolean NOT NULL DEFAULT false,
 ADD COLUMN pdf_channel text NOT NULL DEFAULT 'app', ADD COLUMN pdf_grant uuid, ADD COLUMN pdf_hidden text[];
ALTER TABLE app.report_delivery ADD COLUMN pdf boolean NOT NULL DEFAULT false;
ALTER TABLE app.report_delivery_recipient ADD COLUMN pdf_failure text,
 ADD CONSTRAINT report_pdf_failure CHECK(pdf_failure IN ('print_failed','too_large','not_shared')) NOT VALID;
-- @online
ALTER TABLE app.report_delivery_recipient VALIDATE CONSTRAINT report_pdf_failure;
ALTER TABLE app.report_print ADD FOREIGN KEY(delivery) REFERENCES app.report_delivery(id) ON DELETE CASCADE;
ALTER TABLE app.report_print FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.report_print TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.report_print FROM PUBLIC,cf_app,cf_worker,cf_auth;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'app.report_print','cascade',NULL,NULL,NULL,'{}'::jsonb,'app.report_delivery'
 FROM app.erasure_rule;
ALTER TABLE app.mail_outbox ADD COLUMN report_id uuid REFERENCES app.report_delivery(id) ON DELETE CASCADE,
 ADD COLUMN report_claimed boolean NOT NULL DEFAULT false;
-- @online
CREATE INDEX mail_report ON app.mail_outbox(report_id) WHERE report_id IS NOT NULL;

-- Capture restrictions with the authenticated reader, never its credentials.
CREATE FUNCTION data.report_print_hidden(w uuid,doc uuid) RETURNS text[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.report_withheld(w,d.body->'period') FROM data.document d
 WHERE d.workspace_id=w AND d.id=doc AND d.kind='report'
$$;
REVOKE ALL ON FUNCTION data.report_print_hidden(uuid,uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Keep the existing admission functions and their refusal records.
CREATE FUNCTION app.plan_report_send(w uuid,doc uuid,send uuid,list jsonb,note_text text,lifetime text,
 address text,due bigint,attach boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result text;
BEGIN
 result:=app.plan_report_send(w,doc,send,list,note_text,lifetime,address,due);
 IF attach AND result='ok' AND due IS NOT NULL THEN
  UPDATE app.report_send s SET pdf=true,pdf_channel=app.channel(),pdf_hidden=data.report_print_hidden(w,doc)
   WHERE s.id=send AND s.workspace_id=w AND s.document_id=doc AND s.organization_id=app.config('org')::uuid
   AND s.created_by=app.config('actor') AND s.state='planned';
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 RETURN result;
END $$;
CREATE FUNCTION app.save_report_plan(w uuid,doc uuid,expected int,list jsonb,note_text text,address text,
 attach boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result text;
BEGIN
 result:=app.save_report_plan(w,doc,expected,list,note_text,address);
 IF result='ok' AND attach IS NOT NULL THEN
  UPDATE app.report_plan p SET pdf=attach,pdf_channel=app.channel(),
    pdf_hidden=CASE WHEN attach THEN data.report_print_hidden(w,doc) END,
    pdf_grant=CASE WHEN attach THEN app.connection_id() END
   WHERE p.workspace_id=w AND p.document_id=doc AND p.organization_id=app.config('org')::uuid
     AND p.updated_by=app.config('actor') AND p.version=expected+1;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 RETURN result;
END $$;

CREATE FUNCTION app.queue_report_print(w uuid,message uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r app.report_delivery; via text; connection uuid; hidden text[]; task uuid:=gen_random_uuid(); n int;
BEGIN
 IF NOT app.ready() OR w IS NULL THEN RAISE insufficient_privilege; END IF;
 IF session_user='cf_app' THEN
  IF app.module_site('reports',true) IS DISTINCT FROM w OR app.report_manager(w) IS NOT TRUE
  THEN RAISE insufficient_privilege; END IF;
  SELECT d.* INTO r FROM app.report_delivery d WHERE d.id=message AND d.workspace_id=w
    AND d.organization_id=app.config('org')::uuid AND d.created_by=app.config('actor')
    AND d.xmin=pg_current_xact_id()::xid AND NOT d.pdf FOR UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  via:=app.channel();
  connection:=app.connection_id();
  hidden:=data.report_print_hidden(w,r.document_id);
 ELSIF session_user='cf_worker' THEN
  SELECT d.* INTO r FROM app.report_delivery d JOIN app.report_send s ON s.id=d.id
    AND s.workspace_id=d.workspace_id AND s.organization_id=d.organization_id AND s.document_id=d.document_id
   WHERE d.id=message AND d.workspace_id=w AND NOT d.pdf AND s.state='sent' AND s.pdf
     AND s.epoch=app.config('epoch')::uuid FOR UPDATE OF d;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  SELECT s.pdf_channel,s.grant_id,s.pdf_hidden INTO STRICT via,connection,hidden FROM app.report_send s
   WHERE s.id=r.id AND s.workspace_id=w AND s.organization_id=r.organization_id AND s.document_id=r.document_id;
 ELSE RAISE insufficient_privilege; END IF;
 IF via NOT IN ('app','api','mcp') OR (via<>'app' AND connection IS NULL) THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.report_print(delivery,job,grant_id,channel,hidden,at)
 VALUES(r.id,task,connection,via,hidden,app.slug_now());
 UPDATE app.report_delivery SET pdf=true WHERE id=r.id AND workspace_id=w AND organization_id=r.organization_id;
 UPDATE app.mail_outbox m SET report_id=r.id FROM app.report_delivery_recipient p
  WHERE p.delivery_id=r.id AND p.mail_id=m.id AND p.address=m.recipient AND m.report_id IS NULL
   AND lower(m.idempotency)='report:'||r.id::text||':'||lower(p.address)
   AND m.state='pending' AND m.attempts=0 AND m.purpose='message' AND m.invoice_id IS NULL;
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n=0 OR n<>(SELECT count(*) FROM app.report_delivery_recipient p WHERE p.delivery_id=r.id)
 THEN RAISE insufficient_privilege; END IF;
 RETURN task;
END $$;

-- Share the compact projection with app.report_file. Only the request path can
-- temporarily switch a connection to read. A worker supplies the recorded channel.
CREATE FUNCTION data.report_restrictions(w uuid,period jsonb,via text,reader uuid DEFAULT NULL) RETURNS text[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(SELECT g.name FROM (VALUES ('rankings','rankShare',NULL),('rivals','rivals',NULL),('links','links','own'),
   ('boughtLinks','links','bought'),('unknownLinks','links',NULL),('visibility','ai',NULL),('local','local',NULL)) g(name,chapter,links)
  WHERE app.report_channel(w,jsonb_build_object('period',period,'sections',
    jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('chapter',g.chapter,'links',g.links)))),via,reader) IS NOT TRUE)
$$;
CREATE OR REPLACE FUNCTION data.report_withheld(w uuid,period jsonb) RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE own text:=app.config('credential'); shut text[];
BEGIN
 IF app.sharing_channel()='app' THEN RETURN '{}'; END IF;
 PERFORM set_config('cf.credential',(own::jsonb||'{"right":"read"}'::jsonb)::text,true);
 shut:=data.report_restrictions(w,period,app.sharing_channel());
 PERFORM set_config('cf.credential',own,true);
 RETURN shut;
END $$;

DO $projection$
DECLARE source text:=pg_get_functiondef('data.report_shown(uuid,jsonb,boolean)'::regprocedure); change record;
BEGIN
 FOR change IN SELECT * FROM (VALUES
   ('data.report_shown(w uuid, body jsonb, compact boolean)','data.report_visible(hidden text[], body jsonb, compact boolean)'),
   ($a$data.report_withheld(w,body->'period')$a$,'hidden')
 ) v(marker,replacement) LOOP
  IF cardinality(string_to_array(source,change.marker))<>2 THEN RAISE EXCEPTION 'Unexpected report projection'; END IF;
  source:=replace(source,change.marker,change.replacement);
 END LOOP;
 EXECUTE source;
END $projection$;
CREATE OR REPLACE FUNCTION data.report_shown(w uuid,body jsonb,compact boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.report_visible(data.report_withheld(w,body->'period'),body,compact)
$$;
REVOKE ALL ON FUNCTION data.report_restrictions(uuid,jsonb,text,uuid),data.report_visible(text[],jsonb,boolean)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Reuse the supplier checks with the recorded reader for this delivery only.
CREATE FUNCTION app.report_print_reader(w uuid,via text,reader uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id FROM app.access_grant g
 JOIN app.grant_site gs ON gs.grant_id=g.id AND gs.workspace_id=w
 JOIN app.workspace s ON s.id=w AND s.organization_id=g.organization_id AND s.customer_id=g.customer_id
 WHERE session_user='cf_worker' AND g.id=reader AND g.kind=via AND app.live_grant(g) AND app.grant_owner(g)
  AND app.report_schedule_authority(g.user_id,w) IS NOT NULL
  AND EXISTS(SELECT FROM app.grant_opening o WHERE o.area='reports' AND o.need='read' AND o.feature='reports')
  AND EXISTS(SELECT FROM app.grant_right gr WHERE gr.grant_id=g.id AND gr.area='reports' AND gr.need='write')
  AND EXISTS(SELECT FROM app.grant_right gr WHERE gr.grant_id=g.id AND gr.area='reports' AND gr.need='read')
  AND EXISTS(SELECT FROM app.report_print t JOIN app.report_delivery d ON d.id=t.delivery
    WHERE t.grant_id=g.id AND t.channel=via AND d.workspace_id=w AND d.organization_id=g.organization_id AND d.pdf)
$$;
REVOKE ALL ON FUNCTION app.report_print_reader(uuid,text,uuid) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- A live link and a live delivery are both required, even for the link-only fallback.
-- NULL stops delivery. JSON false allows only the link. No document body leaves SQL.
CREATE FUNCTION app.report_print_view(message uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN l.content=jsonb_build_object('domain',w.domain)||app.report_projection(d.title,d.body)
    AND app.report_channel(w.id,d.body,'export',w.customer_id) IS TRUE
    AND (t.channel='app' OR data.report_visible(t.hidden||
      data.report_restrictions(w.id,d.body->'period',t.channel,t.grant_id),d.body,true)=d.body)
   THEN l.content ELSE 'false'::jsonb END
 FROM app.report_print t JOIN app.report_delivery r ON r.id=t.delivery
 JOIN app.workspace w ON w.id=r.workspace_id AND w.organization_id=r.organization_id
 JOIN app.public_report_link l ON l.id=r.link_id AND l.workspace_id=w.id
   AND l.organization_id=w.organization_id AND l.document_id=r.document_id
 JOIN data.document d ON d.workspace_id=w.id AND d.id=r.document_id AND d.kind='report'
 JOIN app.installation i ON i.enabled AND i.epoch=l.epoch AND i.epoch=app.config('epoch')::uuid
 LEFT JOIN app.report_send s ON s.id=r.id AND s.workspace_id=w.id AND s.organization_id=w.organization_id
   AND s.document_id=d.id AND s.state='sent' AND s.pdf
 WHERE t.delivery=message AND r.pdf AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at>app.slug_now())
  AND NOT app.in_trash(w.id,'reports.report',d.id::text) AND d.body->'draft' IS DISTINCT FROM 'true'::jsonb
  AND app.link_channel(l) IS TRUE
  AND app.report_schedule_authority(coalesce(s.created_by,r.created_by),w.id) IS NOT NULL
  AND CASE WHEN r.created_by<>'schedule' THEN EXISTS(
       SELECT FROM app.membership m WHERE m.organization_id=w.organization_id
       AND m.user_id=coalesce(s.created_by,r.created_by) AND m.active AND (m.role IN ('owner','admin') OR m.level='manage'))
    ELSE EXISTS(SELECT FROM app.report_edition e JOIN app.report_schedule a ON a.id=e.schedule_id
       WHERE e.delivery=r.id AND e.workspace_id=w.id AND e.document_id=d.id AND a.workspace_id=w.id
        AND a.organization_id=w.organization_id AND a.actor=s.created_by AND app.report_schedule_valid(a) IS TRUE) END
  AND ((t.channel='app' AND t.grant_id IS NULL)
    OR app.report_print_reader(w.id,t.channel,t.grant_id)=t.grant_id)
  AND EXISTS(SELECT FROM app.report_delivery_recipient p WHERE p.delivery_id=r.id
    AND app.report_recipient_allowed(w.id,w.organization_id,p.address))
$$;

CREATE FUNCTION app.report_print_source(task uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 UPDATE app.report_print t SET started=coalesce(t.started,app.slug_now())
  WHERE t.job=task AND t.ready IS NULL AND t.at>app.slug_now()-86400000
    AND (t.started IS NULL OR t.started>app.slug_now()-300000);
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN (SELECT coalesce(app.report_print_view(t.delivery),'false'::jsonb)
   FROM app.report_print t WHERE t.job=task AND t.ready IS NULL);
END $$;
CREATE FUNCTION app.report_print_page(task uuid,body bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 UPDATE app.report_print t SET page=body WHERE t.job=task AND t.ready IS NULL
  AND jsonb_typeof(app.report_print_view(t.delivery))='object';
 RETURN FOUND;
END $$;

-- Returning the outbox IDs and enqueueing them are one transaction. Replays return no IDs.
CREATE FUNCTION app.finish_report_print(task uuid,file bytea,why text) RETURNS SETOF uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE message uuid;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 IF (file IS NULL)<>(why IS NOT NULL) THEN RAISE invalid_parameter_value; END IF;
 UPDATE app.report_print t SET ready=app.slug_now(),page=NULL,content=file
  WHERE t.job=task AND t.ready IS NULL AND (file IS NULL OR t.page IS NOT NULL)
  RETURNING delivery INTO message;
 IF NOT FOUND THEN RETURN; END IF;
 IF app.report_print_view(message) IS NULL THEN
  UPDATE app.mail_outbox SET state='failed',finished_at=app.slug_now(),failure='unavailable',
   text_body='',html_body=NULL WHERE report_id=message AND state='pending';
  RETURN;
 END IF;
 UPDATE app.report_delivery_recipient SET pdf_failure=why WHERE delivery_id=message;
 RETURN QUERY SELECT m.id FROM app.mail_outbox m WHERE m.report_id=message AND m.state='pending';
END $$;

CREATE FUNCTION app.stale_report_print() RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT t.job FROM app.report_print t WHERE t.ready IS NULL
   AND (t.started<=app.slug_now()-300000 OR t.at<=app.slug_now()-86400000)
   ORDER BY t.at LIMIT 1 FOR UPDATE SKIP LOCKED);
END $$;

-- Keep one copy until the last recipient finishes, including definite SMTP retries.
CREATE FUNCTION app.clear_report_print() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM app.report_print t WHERE t.delivery=NEW.report_id AND NOT EXISTS(
  SELECT FROM app.mail_outbox m WHERE m.report_id=NEW.report_id AND m.state='pending');
 RETURN NULL;
END $$;
CREATE TRIGGER clear_report_print AFTER UPDATE OF state ON app.mail_outbox FOR EACH ROW
 WHEN (NEW.report_id IS NOT NULL AND NEW.state<>'pending') EXECUTE FUNCTION app.clear_report_print();

-- Check the actual envelope again for every attempt, chunk and link-only fallback.
CREATE FUNCTION app.report_mail_view(m app.mail_outbox) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.report_print_view(d.id) FROM app.report_delivery d
 JOIN app.report_delivery_recipient p ON p.delivery_id=d.id AND p.mail_id=m.id AND p.address=m.recipient
 WHERE d.id=m.report_id AND m.state='pending' AND app.report_recipient_allowed(d.workspace_id,d.organization_id,p.address)
$$;
CREATE FUNCTION app.report_mail_part(message uuid,attempt int,pos int) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() OR pos NOT BETWEEN 1 AND 7000000
 THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT encode(substring(t.content FROM pos FOR 233472),'base64')
  FROM app.mail_outbox m JOIN app.report_print t ON t.delivery=m.report_id
  JOIN app.report_delivery_recipient p ON p.delivery_id=t.delivery AND p.mail_id=m.id
  WHERE m.id=message AND m.attempts=attempt AND m.report_claimed AND p.pdf_failure IS NULL
   AND t.ready IS NOT NULL AND jsonb_typeof(app.report_mail_view(m))='object');
END $$;

-- Remember a definite size refusal before trying again, even if the next connection fails.
CREATE FUNCTION app.report_mail_link(message uuid,attempt int) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 UPDATE app.report_delivery_recipient p SET pdf_failure='too_large' FROM app.mail_outbox m
  WHERE m.id=message AND m.attempts=attempt AND m.report_claimed AND m.report_id=p.delivery_id
   AND p.mail_id=m.id AND p.pdf_failure IS NULL AND app.report_mail_view(m) IS NOT NULL;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION app.report_mail_view(app.mail_outbox),app.report_mail_part(uuid,int,int),
 app.report_mail_link(uuid,int) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.report_mail_part(uuid,int,int),app.report_mail_link(uuid,int) TO cf_worker;

-- A worker that died after handing a message to SMTP cannot prove non-delivery.
-- Only a definite failure can reopen its claim.
CREATE FUNCTION app.finish_report_mail(message uuid,attempt int,outcome text,large boolean,uncertain boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE delivery uuid; result text;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT m.report_id INTO delivery FROM app.mail_outbox m WHERE m.id=message AND m.report_claimed
   AND m.state='pending' AND m.attempts=attempt FOR UPDATE;
 IF delivery IS NULL THEN RETURN 'same'; END IF;
 IF uncertain THEN
  UPDATE app.mail_outbox SET state='failed',finished_at=app.slug_now(),failure='unavailable',
    text_body='',html_body=NULL WHERE id=message AND report_id=delivery;
  RETURN 'failed';
 END IF;
 IF large AND outcome='sent' THEN
  UPDATE app.report_delivery_recipient SET pdf_failure='too_large' WHERE delivery_id=delivery AND mail_id=message;
 END IF;
 result:=app.finish_mail(message,attempt,outcome);
 IF result='retry' THEN
  UPDATE app.mail_outbox SET report_claimed=false WHERE id=message AND report_id=delivery AND attempts=attempt;
 END IF;
 RETURN result;
END $$;

DO $changes$
DECLARE change record; source text; edit text[];
BEGIN
 FOR change IN SELECT v.signature,array_agg(ARRAY[v.marker,v.replacement]) AS edits FROM (VALUES
  ('billing.keyword_channel_permitted(uuid,uuid,text,uuid)', 'target:=app.market_recipient(w,channel);',
   $b$target:=CASE WHEN session_user='cf_worker' THEN app.report_print_reader(w,channel,recipient)
     ELSE app.market_recipient(w,channel) END;$b$),
  ('billing.market_permitted(uuid,uuid,text,uuid)', 'target:=app.market_recipient(w,channel);',
   $b$target:=CASE WHEN session_user='cf_worker' THEN app.report_print_reader(w,channel,recipient)
     ELSE app.market_recipient(w,channel) END;$b$),
  ('billing.visibility_permitted(uuid,uuid,text,uuid)', $a$IF NOT app.grant_opens(w,'visibility') AND NOT EXISTS$a$,
   $b$IF NOT (app.report_print_reader(w,channel,recipient) IS NOT NULL AND EXISTS(
     SELECT FROM app.grant_opening o WHERE o.area='reports' AND o.need='read' AND o.feature='visibility'))
     AND NOT app.grant_opens(w,'visibility') AND NOT EXISTS$b$),
  -- An older client can edit an active plan. A connection must still bind its own reader.
  ('app.save_report_plan(uuid,uuid,integer,jsonb,text,text)', 'SET recipients=list,note=note_text',
   $b$SET pdf_channel=CASE WHEN x.pdf AND app.channel()<>'app' THEN app.channel() ELSE x.pdf_channel END,
     pdf_grant=CASE WHEN x.pdf AND app.channel()<>'app' THEN app.connection_id() ELSE x.pdf_grant END,
     pdf_hidden=CASE WHEN x.pdf AND app.channel()<>'app' THEN data.report_print_hidden(w,doc) ELSE x.pdf_hidden END,
     recipients=list,note=note_text$b$),
  ('app.report_plan_view(uuid,uuid)', $a$'version',coalesce(p.version,0)$a$,
    $b$'pdf',coalesce(p.pdf,false),'version',coalesce(p.version,0)$b$),
  ('app.report_edition_plan(uuid)', $a$due_at,created_by,created_at,epoch)$a$,
    $b$due_at,created_by,created_at,epoch,pdf,pdf_channel,grant_id,pdf_hidden)$b$),
  ('app.report_edition_plan(uuid)', $a$at_ms,r.actor,at_ms,r.epoch$a$,
    $b$at_ms,r.actor,at_ms,r.epoch,p.pdf,p.pdf_channel,p.pdf_grant,p.pdf_hidden$b$),
  -- Only addresses still approved can receive a new link. Keep checking everyone who could have received it.
  ('app.claim_report_send(uuid)', 'app.report_addressee(x.workspace_id,x.issued_to,x.issued_revision,x.recipients)',
   'app.report_addressee(x.workspace_id,x.issued_to,x.issued_revision,CASE WHEN x.pdf THEN allowed ELSE x.recipients END)'),
  ('app.finish_report_send(uuid,text,text,bigint,jsonb)', 'app.report_addressee(s.id,x.issued_to,x.issued_revision,x.recipients)',
   $b$app.report_addressee(s.id,x.issued_to,x.issued_revision,CASE WHEN x.pdf THEN
     (SELECT jsonb_agg(v->>'address') FROM jsonb_array_elements(mails) v) ELSE x.recipients END)$b$),
  ('app.finish_report_send(uuid,text,text,bigint,jsonb)', 'app.report_addressee(x.workspace_id,x.issued_to,x.issued_revision,x.recipients)',
   $b$app.report_addressee(x.workspace_id,x.issued_to,x.issued_revision,CASE WHEN x.pdf THEN
     (SELECT jsonb_agg(v->>'address') FROM jsonb_array_elements(mails) v) ELSE x.recipients END)$b$),
  ('app.link_channel(app.public_report_link)', 'jsonb_agg(p.address)',
   $b$coalesce(jsonb_agg(p.address) FILTER (WHERE NOT EXISTS(SELECT FROM app.mail_outbox m
     WHERE m.id=p.mail_id AND m.report_id=d.id AND m.attempts=0
       AND NOT app.report_recipient_allowed(d.workspace_id,d.organization_id,p.address))),
     CASE WHEN count(p.address)>0 THEN '[]'::jsonb END)$b$),
  ('app.claim_report_send(uuid)', $a$'recipients',allowed,$a$, $b$'pdf',x.pdf,'recipients',allowed,$b$),
  ('app.report_deliveries(uuid,uuid)', $a$'linkId',r.link_id,$a$, $b$'linkId',r.link_id,'pdf',r.pdf,$b$),
  ('app.report_deliveries(uuid,uuid)', $a$'failure',s.failure,$a$, $b$'failure',s.failure,'pdf',s.pdf,$b$),
  ('app.report_deliveries(uuid,uuid)', $a$'address',p.address,$a$,
    $b$'address',p.address,'pdfFailure',p.pdf_failure,$b$),
  ('app.claim_mail(uuid)', $a$DECLARE m app.mail_outbox;$a$,
    $b$DECLARE projection jsonb; m app.mail_outbox;$b$),
  ('app.claim_mail(uuid)', $a$IF NOT FOUND OR m.state<>'pending' THEN RETURN NULL; END IF;$a$,
    $b$IF NOT FOUND OR m.state<>'pending' THEN RETURN NULL; END IF;
 IF m.report_id IS NOT NULL THEN
  IF EXISTS(SELECT FROM app.report_print t WHERE t.delivery=m.report_id AND t.ready IS NULL) THEN RETURN NULL; END IF;
  projection:=app.report_mail_view(m);
  IF m.report_claimed OR projection IS NULL THEN
   UPDATE app.mail_outbox SET state='failed',finished_at=at_ms,failure='unavailable',text_body='',html_body=NULL WHERE id=m.id;
   RETURN NULL;
  END IF;
  IF projection='false'::jsonb THEN
   UPDATE app.report_delivery_recipient SET pdf_failure='not_shared' WHERE delivery_id=m.report_id AND mail_id=m.id;
  END IF;
  UPDATE app.mail_outbox SET report_claimed=true WHERE id=m.id AND report_id=m.report_id;
 END IF;$b$),
  ('app.claim_mail(uuid)', $a$'attachment',(SELECT jsonb_build_object('name',i.number$a$,
    $b$'reportPdf',m.report_id IS NOT NULL,
   'attachment',CASE WHEN m.report_id IS NOT NULL THEN (
    SELECT jsonb_build_object('name','report.pdf','type','application/pdf','bytes',octet_length(t.content),
      'content',encode(substring(t.content FROM 1 FOR 233472),'base64'))
    FROM app.report_print t JOIN app.report_delivery_recipient p ON p.delivery_id=t.delivery AND p.mail_id=m.id
    WHERE t.delivery=m.report_id AND p.pdf_failure IS NULL AND t.ready IS NOT NULL AND t.content IS NOT NULL
      AND jsonb_typeof(projection)='object')
   ELSE (SELECT jsonb_build_object('name',i.number$b$),
  ('app.claim_mail(uuid)', $a$WHERE i.id=m.invoice_id),'senderName'$a$, $b$WHERE i.id=m.invoice_id) END,'senderName'$b$),
  ('app.expire_exports()', $a$DELETE FROM app.export_print t WHERE t.at<=at_ms-3600000;$a$,
    $b$UPDATE app.mail_outbox m SET state='failed',failure='unavailable',finished_at=at_ms,text_body='',html_body=NULL
    WHERE m.report_id IS NOT NULL AND m.state='pending' AND m.created_at<=at_ms-172800000;
 DELETE FROM app.report_print t WHERE t.at<=at_ms-172800000 OR NOT EXISTS(
    SELECT FROM app.mail_outbox m WHERE m.report_id=t.delivery AND m.state='pending');
 DELETE FROM app.export_print t WHERE t.at<=at_ms-3600000;$b$)
 ) v(signature,marker,replacement) GROUP BY v.signature LOOP
  source:=pg_get_functiondef(change.signature::regprocedure);
  FOREACH edit SLICE 1 IN ARRAY change.edits LOOP
   IF cardinality(string_to_array(source,edit[1]))<>2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',change.signature;
   END IF;
   source:=replace(source,edit[1],edit[2]);
  END LOOP;
  EXECUTE source;
 END LOOP;
END $changes$;

REVOKE ALL ON FUNCTION app.plan_report_send(uuid,uuid,uuid,jsonb,text,text,text,bigint,boolean),
 app.save_report_plan(uuid,uuid,int,jsonb,text,text,boolean),app.queue_report_print(uuid,uuid),
 app.report_print_view(uuid),app.report_print_source(uuid),app.report_print_page(uuid,bytea),
 app.finish_report_print(uuid,bytea,text),app.stale_report_print(),app.clear_report_print(),
 app.finish_report_mail(uuid,int,text,boolean,boolean) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.plan_report_send(uuid,uuid,uuid,jsonb,text,text,text,bigint,boolean),
 app.save_report_plan(uuid,uuid,int,jsonb,text,text,boolean) TO cf_app;
GRANT EXECUTE ON FUNCTION app.queue_report_print(uuid,uuid) TO cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.report_print_source(uuid),app.report_print_page(uuid,bytea),
 app.finish_report_print(uuid,bytea,text),app.stale_report_print(),app.finish_report_mail(uuid,int,text,boolean,boolean)
 TO cf_worker;
