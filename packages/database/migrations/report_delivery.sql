-- Report branding and delivery (docs/reports.md).
--
-- Branding: one default per organization and an optional override per website. An
-- override is always a complete set (settings NOT NULL) or absent, so the origin of a
-- value is never mixed. The server validates the set (contrast rule) before saving.
CREATE TABLE app.report_brand (
  organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
  workspace_id uuid REFERENCES app.workspace(id) ON DELETE CASCADE,
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings)='object' AND octet_length(settings::text)<=300000),
  sender_name text CHECK (sender_name IS NULL OR length(sender_name) BETWEEN 1 AND 120),
  reply_to text CHECK (reply_to IS NULL OR length(reply_to) BETWEEN 3 AND 254),
  version int NOT NULL DEFAULT 1 CHECK (version>0),
  updated_by text NOT NULL,
  updated_at bigint NOT NULL
);
CREATE UNIQUE INDEX report_brand_org ON app.report_brand(organization_id) WHERE workspace_id IS NULL;
CREATE UNIQUE INDEX report_brand_site ON app.report_brand(workspace_id) WHERE workspace_id IS NOT NULL;
ALTER TABLE app.report_brand ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.report_brand FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.report_brand TO cf_migrate USING (true) WITH CHECK (true);

CREATE FUNCTION app.report_brand_row(b app.report_brand) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN b.organization_id IS NULL THEN NULL ELSE jsonb_build_object('version',b.version,
   'brand',b.settings,'senderName',b.sender_name,'replyTo',b.reply_to,'updatedAt',b.updated_at) END
$$;

-- Organization owners and admins change the default. Website managers change the override.
CREATE FUNCTION app.report_brand_admin(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.workspace s JOIN app.identity() p ON p.granted_site IS NULL
   JOIN app.membership m ON m.user_id=p.actor AND m.organization_id=s.organization_id
   WHERE s.id=w AND m.active AND m.role IN ('owner','admin'))
$$;

CREATE FUNCTION app.report_brand_view(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; org app.report_brand; site app.report_brand;
BEGIN
 IF w IS NULL OR app.module_site('reports',false) IS DISTINCT FROM w THEN RAISE insufficient_privilege; END IF;
 SELECT s.organization_id INTO team FROM app.workspace s WHERE s.id=w;
 SELECT * INTO org FROM app.report_brand b WHERE b.organization_id=team AND b.workspace_id IS NULL;
 SELECT * INTO site FROM app.report_brand b WHERE b.organization_id=team AND b.workspace_id=w;
 RETURN jsonb_build_object('workspaceId',w,
   'canManageSite',app.preferences(w)->>'canManage'='true',
   'canManageOrg',app.report_brand_admin(w),
   'organization',app.report_brand_row(org),'site',app.report_brand_row(site));
END $$;

-- scope 'org' or 'site'. A null brand removes the override (site) and is invalid for 'org'.
CREATE FUNCTION app.save_report_brand(w uuid,scope text,expected int,brand jsonb,sender text,reply text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; target uuid; cur app.report_brand; now_ms bigint:=app.slug_now();
BEGIN
 IF w IS NULL OR app.module_site('reports',true) IS DISTINCT FROM w
   OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
   OR scope NOT IN ('org','site') OR (scope='org' AND NOT app.report_brand_admin(w))
 THEN RAISE insufficient_privilege; END IF;
 IF expected IS NULL OR expected<0 OR (brand IS NULL AND scope='org') THEN RETURN 'invalid_request'; END IF;
 PERFORM app.lock_module(w,'reports');
 SELECT s.organization_id INTO team FROM app.workspace s WHERE s.id=w;
 target:=CASE WHEN scope='site' THEN w END;
 SELECT * INTO cur FROM app.report_brand b WHERE b.organization_id=team
   AND b.workspace_id IS NOT DISTINCT FROM target FOR UPDATE;
 IF coalesce(cur.version,0)<>expected THEN RETURN 'conflict'; END IF;
 IF brand IS NULL THEN
   DELETE FROM app.report_brand b WHERE b.organization_id=team AND b.workspace_id=w;
 ELSIF cur.organization_id IS NULL THEN
   INSERT INTO app.report_brand(organization_id,workspace_id,settings,sender_name,reply_to,updated_by,updated_at)
   VALUES(team,target,brand,sender,reply,app.config('actor'),now_ms);
 ELSE
   UPDATE app.report_brand b SET settings=brand,sender_name=sender,reply_to=reply,version=b.version+1,
     updated_by=app.config('actor'),updated_at=now_ms
   WHERE b.organization_id=team AND b.workspace_id IS NOT DISTINCT FROM target;
 END IF;
 RETURN 'ok';
END $$;

-- Delivery: a report sent by e-mail to up to five external addresses through one public
-- link. Each recipient row points to its outbox message for the delivery state.
CREATE TABLE app.report_delivery (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  document_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  link_id text NOT NULL REFERENCES app.public_report_link(id) ON DELETE CASCADE,
  note text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 2000),
  created_by text NOT NULL,
  created_at bigint NOT NULL,
  FOREIGN KEY (workspace_id,document_id) REFERENCES data.document(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX report_delivery_document ON app.report_delivery(workspace_id,document_id,created_at);
CREATE TABLE app.report_delivery_recipient (
  delivery_id uuid NOT NULL REFERENCES app.report_delivery(id) ON DELETE CASCADE,
  ord_no smallint NOT NULL CHECK (ord_no BETWEEN 1 AND 5),
  address text NOT NULL CHECK (length(address) BETWEEN 3 AND 254),
  mail_id uuid,
  PRIMARY KEY (delivery_id,ord_no),
  UNIQUE (delivery_id,address)
);
ALTER TABLE app.report_delivery ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.report_delivery FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.report_delivery TO cf_migrate USING (true) WITH CHECK (true);
ALTER TABLE app.report_delivery_recipient ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.report_delivery_recipient FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.report_delivery_recipient TO cf_migrate USING (true) WITH CHECK (true);

-- Called in the same transaction that created the link and queued the messages.
CREATE FUNCTION app.record_report_delivery(w uuid,doc uuid,delivery uuid,link text,note_text text,
 recipients jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid;
BEGIN
 IF w IS NULL OR app.module_site('reports',true) IS DISTINCT FROM w
   OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
 THEN RAISE insufficient_privilege; END IF;
 IF jsonb_typeof(recipients)<>'array' OR jsonb_array_length(recipients) NOT BETWEEN 1 AND 5 THEN
   RETURN 'invalid_request'; END IF;
 SELECT l.organization_id INTO team FROM app.public_report_link l JOIN app.workspace s
   ON s.id=l.workspace_id AND s.organization_id=l.organization_id
   WHERE l.id=link AND l.workspace_id=w AND l.document_id=doc AND l.revoked_at IS NULL;
 IF team IS NULL THEN RETURN 'not_found'; END IF;
 INSERT INTO app.report_delivery(id,workspace_id,document_id,organization_id,link_id,note,created_by,created_at)
 VALUES(delivery,w,doc,team,link,note_text,app.config('actor'),app.slug_now());
 INSERT INTO app.report_delivery_recipient(delivery_id,ord_no,address,mail_id)
 SELECT delivery,o::smallint,r->>'address',nullif(r->>'mail','')::uuid
 FROM jsonb_array_elements(recipients) WITH ORDINALITY AS x(r,o);
 RETURN 'ok';
END $$;

-- Delivery state per report for the list: latest delivery, its recipients and their
-- outbox state, plus the link openings. Only reports of the bound workspace.
CREATE FUNCTION app.report_activity(w uuid,docs uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF w IS NULL OR app.module_site('reports',false) IS DISTINCT FROM w
   OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
   OR docs IS NULL OR cardinality(docs)>25
 THEN RAISE insufficient_privilege; END IF;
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

-- Earlier recipients of this website, newest first, as suggestions.
CREATE FUNCTION app.report_recipient_suggestions(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF w IS NULL OR app.module_site('reports',false) IS DISTINCT FROM w
   OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
 THEN RAISE insufficient_privilege; END IF;
 RETURN coalesce((SELECT jsonb_agg(address ORDER BY at DESC) FROM (
   SELECT x.address,max(r.created_at) AS at FROM app.report_delivery r
   JOIN app.report_delivery_recipient x ON x.delivery_id=r.id
   WHERE r.workspace_id=w GROUP BY x.address ORDER BY at DESC LIMIT 20) recent),'[]'::jsonb);
END $$;

REVOKE ALL ON FUNCTION app.report_brand_row(app.report_brand),app.report_brand_admin(uuid),
 app.report_brand_view(uuid),app.save_report_brand(uuid,text,int,jsonb,text,text),
 app.record_report_delivery(uuid,uuid,uuid,text,text,jsonb),app.report_activity(uuid,uuid[]),
 app.report_recipient_suggestions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_brand_view(uuid),app.save_report_brand(uuid,text,int,jsonb,text,text),
 app.record_report_delivery(uuid,uuid,uuid,text,text,jsonb),app.report_activity(uuid,uuid[]),
 app.report_recipient_suggestions(uuid) TO cf_app;
