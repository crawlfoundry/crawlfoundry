-- Customer reports, second step (docs/reports.md).
-- 1. Report mails carry the sender name and reply-to address of the report branding.
-- 2. A scheduled report sends each new edition to its own recipients through a new
--    public link, the same way as a hand delivery.
-- 3. Members without the right to manage reports read an empty delivery state.

ALTER TABLE app.mail_outbox ADD COLUMN IF NOT EXISTS sender_name text;
ALTER TABLE app.mail_outbox ADD COLUMN IF NOT EXISTS reply_to text;
ALTER TABLE app.mail_outbox ADD CONSTRAINT mail_outbox_sender CHECK (
  (sender_name IS NULL OR (length(sender_name) BETWEEN 1 AND 120 AND sender_name !~ '[[:cntrl:]<>"]'))
  AND (reply_to IS NULL OR (length(reply_to) BETWEEN 3 AND 254 AND reply_to !~ '[[:cntrl:]<>"[:space:]]')));

CREATE FUNCTION app.enqueue_mail_from(idem text,address text,subject_line text,body text,html text,
 sender text,reply text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE queued jsonb;
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 queued:=app.put_mail('message',idem,address,subject_line,body,html);
 IF queued ? 'id' AND (queued->>'created')::boolean THEN
   UPDATE app.mail_outbox SET sender_name=sender,reply_to=reply WHERE id=(queued->>'id')::uuid;
 END IF;
 RETURN queued;
END $$;

CREATE OR REPLACE FUNCTION app.claim_mail(message uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.mail_outbox; s app.mail_setting; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO m FROM app.mail_outbox WHERE id=message FOR UPDATE;
 IF NOT FOUND OR m.state<>'pending' THEN RETURN NULL; END IF;
 SELECT * INTO s FROM app.mail_setting;
 IF s.singleton IS NULL OR m.attempts>=5 THEN
   UPDATE app.mail_outbox SET state='failed',finished_at=at_ms,text_body='',html_body=NULL,
     failure=CASE WHEN s.singleton IS NULL THEN 'setup' ELSE coalesce(m.failure,'unavailable') END
   WHERE id=message;
   RETURN NULL;
 END IF;
 UPDATE app.mail_outbox SET attempts=attempts+1 WHERE id=message;
 RETURN jsonb_build_object('id',m.id,'attempt',m.attempts+1,'to',m.recipient,'subject',m.subject,
   'text',m.text_body,'html',m.html_body,'senderName',m.sender_name,'replyTo',m.reply_to,
   'settings',jsonb_build_object('host',s.host,'port',s.port,
   'security',s.security,'username',s.username,'sealed',s.sealed,'sender',s.sender));
END $$;

-- Readers see no delivery state and no earlier recipients instead of an error.
CREATE OR REPLACE FUNCTION app.report_activity(w uuid,docs uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF w IS NULL OR app.module_site('reports',false) IS DISTINCT FROM w
   OR docs IS NULL OR cardinality(docs)>25
 THEN RAISE insufficient_privilege; END IF;
 IF app.preferences(w)->>'canManage' IS DISTINCT FROM 'true' THEN
   RETURN jsonb_build_object('workspaceId',w,'items','[]'::jsonb);
 END IF;
 RETURN jsonb_build_object('workspaceId',w,'items',coalesce((SELECT jsonb_agg(item) FROM (
   SELECT jsonb_build_object('id',d.id,
     'links',(SELECT count(*) FROM app.public_report_link l WHERE l.workspace_id=w AND l.document_id=d.id
        AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at>app.slug_now())),
     'firstViewedAt',(SELECT min(l.first_viewed_at) FROM app.public_report_link l
        WHERE l.workspace_id=w AND l.document_id=d.id),
     'sentAt',(SELECT max(r.created_at) FROM app.report_delivery r WHERE r.workspace_id=w AND r.document_id=d.id),
     'recipients',coalesce((SELECT jsonb_agg(jsonb_build_object('address',x.address,
        'state',coalesce(m.state,'sent')) ORDER BY x.ord_no)
        FROM (SELECT r.id FROM app.report_delivery r WHERE r.workspace_id=w AND r.document_id=d.id
          ORDER BY r.created_at DESC,r.id LIMIT 1) last
        JOIN app.report_delivery_recipient x ON x.delivery_id=last.id
        LEFT JOIN app.mail_outbox m ON m.id=x.mail_id),'[]'::jsonb)) AS item
   FROM data.document d WHERE d.workspace_id=w AND d.kind='report' AND d.id=ANY(docs)) listed),'[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION app.report_recipient_suggestions(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF w IS NULL OR app.module_site('reports',false) IS DISTINCT FROM w THEN RAISE insufficient_privilege; END IF;
 IF app.preferences(w)->>'canManage' IS DISTINCT FROM 'true' THEN RETURN '[]'::jsonb; END IF;
 RETURN coalesce((SELECT jsonb_agg(address ORDER BY at DESC) FROM (
   SELECT x.address,max(r.created_at) AS at FROM app.report_delivery r
   JOIN app.report_delivery_recipient x ON x.delivery_id=r.id
   WHERE r.workspace_id=w GROUP BY x.address ORDER BY at DESC LIMIT 20) recent),'[]'::jsonb);
END $$;

-- Recipients of the editions of one scheduled report. The origin is the address of this
-- installation when the plan was saved, so the worker can write the link into the mail.
CREATE TABLE app.report_plan (
  workspace_id uuid NOT NULL,
  document_id uuid NOT NULL,
  organization_id uuid NOT NULL REFERENCES app.organization(id),
  recipients jsonb NOT NULL CHECK (jsonb_typeof(recipients)='array' AND jsonb_array_length(recipients)<=5),
  note text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 2000),
  origin text NOT NULL CHECK (origin ~ '^https?://[A-Za-z0-9.:-]+$'),
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  updated_by text NOT NULL,
  updated_at bigint NOT NULL,
  PRIMARY KEY (workspace_id,document_id),
  FOREIGN KEY (workspace_id,document_id) REFERENCES data.document(workspace_id,id) ON DELETE CASCADE
);
ALTER TABLE app.report_plan ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.report_plan FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.report_plan TO cf_migrate USING (true) WITH CHECK (true);

CREATE FUNCTION app.report_plan_view(w uuid,doc uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p app.report_plan; manage boolean;
BEGIN
 IF w IS NULL OR app.module_site('reports',false) IS DISTINCT FROM w THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=doc AND d.kind='report') THEN
   RETURN NULL; END IF;
 manage:=app.preferences(w)->>'canManage'='true';
 IF manage THEN SELECT * INTO p FROM app.report_plan x WHERE x.workspace_id=w AND x.document_id=doc; END IF;
 RETURN jsonb_build_object('workspaceId',w,'documentId',doc,'canManage',manage,
   'recipients',coalesce(p.recipients,'[]'::jsonb),'note',p.note,'version',coalesce(p.version,0));
END $$;

CREATE FUNCTION app.save_report_plan(w uuid,doc uuid,expected int,list jsonb,note_text text,address text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; cur app.report_plan; now_ms bigint:=app.slug_now();
BEGIN
 IF w IS NULL OR app.module_site('reports',true) IS DISTINCT FROM w
   OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
 THEN RAISE insufficient_privilege; END IF;
 PERFORM app.lock_module(w,'reports');
 SELECT s.organization_id INTO team FROM data.document d JOIN app.workspace s ON s.id=d.workspace_id
   WHERE d.workspace_id=w AND d.id=doc AND d.kind='report';
 IF team IS NULL THEN RETURN 'not_found'; END IF;
 IF jsonb_typeof(list)<>'array' OR jsonb_array_length(list)>5
   OR EXISTS(SELECT FROM jsonb_array_elements(list) x(v) WHERE jsonb_typeof(v)<>'string'
     OR length(v#>>'{}') NOT BETWEEN 3 AND 254 OR v#>>'{}' !~ '^[^[:space:][:cntrl:]<>"@]+@[^[:space:][:cntrl:]<>"@]+$')
 THEN RETURN 'invalid_request'; END IF;
 SELECT * INTO cur FROM app.report_plan x WHERE x.workspace_id=w AND x.document_id=doc FOR UPDATE;
 IF coalesce(cur.version,0)<>expected THEN RETURN 'conflict'; END IF;
 IF cur.workspace_id IS NULL THEN
   INSERT INTO app.report_plan(workspace_id,document_id,organization_id,recipients,note,origin,updated_by,updated_at)
   VALUES(w,doc,team,list,note_text,address,app.config('actor'),now_ms);
 ELSE
   UPDATE app.report_plan x SET recipients=list,note=note_text,origin=address,version=x.version+1,
     organization_id=team,updated_by=app.config('actor'),updated_at=now_ms
   WHERE x.workspace_id=w AND x.document_id=doc;
 END IF;
 RETURN 'ok';
END $$;

-- What the worker needs to send a finished edition: its recipients, the effective
-- branding and the origin. Null when nothing is to be sent or it was sent already.
CREATE FUNCTION app.report_edition_plan(message uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e app.report_edition; r app.report_schedule; p app.report_plan; d data.document; b app.report_brand;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO e FROM app.report_edition WHERE delivery=message;
 IF NOT FOUND OR e.state<>'ready' OR EXISTS(SELECT FROM app.report_delivery x WHERE x.id=message) THEN
   RETURN NULL; END IF;
 SELECT * INTO STRICT r FROM app.report_schedule WHERE id=e.schedule_id;
 SELECT * INTO p FROM app.report_plan x WHERE x.workspace_id=r.workspace_id AND x.document_id=r.document_id
   AND x.organization_id=r.organization_id;
 IF p.workspace_id IS NULL OR jsonb_array_length(p.recipients)=0 THEN RETURN NULL; END IF;
 SELECT * INTO STRICT d FROM data.document x WHERE x.workspace_id=e.workspace_id AND x.id=e.document_id;
 SELECT * INTO b FROM app.report_brand x WHERE x.organization_id=r.organization_id
   AND (x.workspace_id=r.workspace_id OR x.workspace_id IS NULL)
   ORDER BY x.workspace_id IS NULL LIMIT 1;
 RETURN jsonb_build_object('workspaceId',r.workspace_id,'documentId',d.id,'recipients',p.recipients,
   'note',p.note,'origin',p.origin,'title',d.title,'language',coalesce(d.body->>'language','de'),
   'agency',b.settings->>'agency','senderName',b.sender_name,'replyTo',b.reply_to);
END $$;

-- Theme, depth and the current branding of the template, frozen into each edition.
CREATE FUNCTION app.report_edition_style(message uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e app.report_edition; r app.report_schedule; d data.document; b app.report_brand;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO e FROM app.report_edition WHERE delivery=message;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO STRICT r FROM app.report_schedule WHERE id=e.schedule_id;
 SELECT * INTO d FROM data.document x WHERE x.workspace_id=r.workspace_id AND x.id=r.document_id;
 SELECT * INTO b FROM app.report_brand x WHERE x.organization_id=r.organization_id
   AND (x.workspace_id=r.workspace_id OR x.workspace_id IS NULL)
   ORDER BY x.workspace_id IS NULL LIMIT 1;
 RETURN jsonb_build_object('theme',d.body->'theme','depth',d.body->'depth','brand',b.settings);
END $$;

-- The link and the delivery record of an edition. The messages were queued in the same
-- transaction. The edition id doubles as the delivery id, so a retry adds nothing.
CREATE FUNCTION app.deliver_report_edition(message uuid,link text,digest text,expires bigint,mails jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e app.report_edition; r app.report_schedule; p app.report_plan; projected jsonb; host text;
 now_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO e FROM app.report_edition WHERE delivery=message FOR UPDATE;
 IF NOT FOUND OR e.state<>'ready' OR EXISTS(SELECT FROM app.report_delivery x WHERE x.id=message) THEN
   RETURN 'same'; END IF;
 SELECT * INTO STRICT r FROM app.report_schedule WHERE id=e.schedule_id;
 SELECT * INTO p FROM app.report_plan x WHERE x.workspace_id=r.workspace_id AND x.document_id=r.document_id
   AND x.organization_id=r.organization_id;
 IF p.workspace_id IS NULL OR jsonb_typeof(mails)<>'array'
   OR jsonb_array_length(mails) NOT BETWEEN 1 AND 5 THEN RETURN 'same'; END IF;
 SELECT app.report_projection(d.title,d.body),s.domain INTO projected,host
   FROM data.document d JOIN app.workspace s ON s.id=d.workspace_id AND s.organization_id=r.organization_id
   WHERE d.workspace_id=e.workspace_id AND d.id=e.document_id AND d.kind='report';
 IF projected IS NULL OR expires<=now_ms THEN RETURN 'invalid_request'; END IF;
 INSERT INTO app.public_report_link(id,workspace_id,document_id,organization_id,secret_hash,password_hash,
   content,created_by,created_at,expires_at,epoch)
 VALUES(link,e.workspace_id,e.document_id,r.organization_id,digest,NULL,
   projected||jsonb_build_object('domain',host),'schedule',now_ms,expires,r.epoch);
 INSERT INTO app.report_delivery(id,workspace_id,document_id,organization_id,link_id,note,created_by,created_at)
 VALUES(message,e.workspace_id,e.document_id,r.organization_id,link,p.note,'schedule',now_ms);
 INSERT INTO app.report_delivery_recipient(delivery_id,ord_no,address,mail_id)
 SELECT message,o::smallint,x->>'address',nullif(x->>'mail','')::uuid
 FROM jsonb_array_elements(mails) WITH ORDINALITY AS t(x,o);
 RETURN 'ok';
END $$;

REVOKE ALL ON FUNCTION app.enqueue_mail_from(text,text,text,text,text,text,text),
 app.report_plan_view(uuid,uuid),app.save_report_plan(uuid,uuid,int,jsonb,text,text),
 app.report_edition_plan(uuid),app.report_edition_style(uuid),
 app.deliver_report_edition(uuid,text,text,bigint,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.enqueue_mail_from(text,text,text,text,text,text,text) TO cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.report_plan_view(uuid,uuid),app.save_report_plan(uuid,uuid,int,jsonb,text,text)
 TO cf_app;
GRANT EXECUTE ON FUNCTION app.report_edition_plan(uuid),app.report_edition_style(uuid),
 app.deliver_report_edition(uuid,text,text,bigint,jsonb) TO cf_worker;
