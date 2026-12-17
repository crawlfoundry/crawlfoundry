-- Public report links (ADR 0010). A link freezes the customer projection of one report
-- of one workspace. The secret never reaches the database, only its SHA-256 digest. The
-- application role has no table privileges and works through the functions below.
CREATE TABLE app.public_report_link (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{12}$'),
  workspace_id uuid NOT NULL,
  document_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  secret_hash text NOT NULL CHECK (secret_hash ~ '^[0-9a-f]{64}$'),
  password_hash text CHECK (password_hash IS NULL OR length(password_hash) BETWEEN 40 AND 300),
  content jsonb NOT NULL CHECK (jsonb_typeof(content)='object' AND octet_length(content::text)<=1048576),
  created_by text NOT NULL,
  created_at bigint NOT NULL,
  expires_at bigint CHECK (expires_at IS NULL OR expires_at>created_at),
  revoked_at bigint,
  views integer NOT NULL DEFAULT 0 CHECK (views>=0),
  last_viewed_at bigint,
  epoch uuid NOT NULL,
  FOREIGN KEY (workspace_id,document_id) REFERENCES data.document(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX public_report_link_document ON app.public_report_link(workspace_id,document_id,created_at);
ALTER TABLE app.public_report_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.public_report_link FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.public_report_link TO cf_migrate USING (true) WITH CHECK (true);

-- A transfer of the workspace revokes every link of its source organization.
CREATE FUNCTION app.revoke_moved_report_links() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE app.public_report_link SET revoked_at=coalesce(revoked_at,app.slug_now())
  WHERE workspace_id=NEW.id AND organization_id<>NEW.organization_id;
 RETURN NEW;
END $$;
CREATE TRIGGER public_report_link_transfer AFTER UPDATE OF organization_id ON app.workspace
 FOR EACH ROW WHEN (OLD.organization_id IS DISTINCT FROM NEW.organization_id)
 EXECUTE FUNCTION app.revoke_moved_report_links();

CREATE FUNCTION app.report_link_view(l app.public_report_link) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',l.id,'createdAt',l.created_at,'expiresAt',l.expires_at,
   'revokedAt',l.revoked_at,'views',l.views,'lastViewedAt',l.last_viewed_at,
   'password',l.password_hash IS NOT NULL)
$$;

-- Managers with the reports module, exactly like a release to customers.
CREATE FUNCTION app.report_links(w uuid,doc uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF w IS NULL OR app.module_site('reports',false) IS DISTINCT FROM w
   OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
 THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=doc AND d.kind='report') THEN
   RETURN NULL;
 END IF;
 RETURN jsonb_build_object('items',coalesce((SELECT jsonb_agg(app.report_link_view(l) ORDER BY l.created_at DESC,l.id)
   FROM (SELECT * FROM app.public_report_link l WHERE l.workspace_id=w AND l.document_id=doc
     ORDER BY l.created_at DESC,l.id LIMIT 50) l),'[]'::jsonb));
END $$;

CREATE FUNCTION app.create_report_link(w uuid,doc uuid,link text,digest text,password text,expires bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE projected jsonb; host text; team uuid; now_ms bigint := app.slug_now(); created app.public_report_link;
BEGIN
 IF w IS NULL OR app.module_site('reports',true) IS DISTINCT FROM w
   OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
 THEN RAISE insufficient_privilege; END IF;
 PERFORM app.lock_module(w,'reports');
 SELECT app.report_projection(d.title,d.body),s.domain,s.organization_id INTO projected,host,team
   FROM data.document d JOIN app.workspace s ON s.id=d.workspace_id
   WHERE d.workspace_id=w AND d.id=doc AND d.kind='report';
 IF host IS NULL THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF projected IS NULL OR (expires IS NOT NULL AND expires<=now_ms)
 THEN RETURN jsonb_build_object('error','invalid_request'); END IF;
 IF (SELECT count(*) FROM app.public_report_link l WHERE l.workspace_id=w AND l.document_id=doc
     AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at>now_ms))>=20
 THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
 INSERT INTO app.public_report_link(id,workspace_id,document_id,organization_id,secret_hash,password_hash,
   content,created_by,created_at,expires_at,epoch)
 VALUES(link,w,doc,team,digest,password,projected||jsonb_build_object('domain',host),app.config('actor'),
   now_ms,expires,app.config('epoch')::uuid)
 RETURNING * INTO created;
 RETURN app.report_link_view(created);
END $$;

CREATE FUNCTION app.revoke_report_link(w uuid,link text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE changed app.public_report_link;
BEGIN
 IF w IS NULL OR app.module_site('reports',true) IS DISTINCT FROM w
   OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.public_report_link SET revoked_at=coalesce(revoked_at,app.slug_now())
   WHERE id=link AND workspace_id=w RETURNING * INTO changed;
 IF changed.id IS NULL THEN RETURN NULL; END IF;
 RETURN app.report_link_view(changed);
END $$;

-- Anonymous read. Returns the stored digest for a constant-time comparison in the
-- server, so unknown, revoked, expired and foreign links all look like a wrong secret.
-- The organization or installation switching reports off withdraws every link.
CREATE FUNCTION app.public_report_lookup(link text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('digest',l.secret_hash,'password',l.password_hash,'content',l.content)
 FROM app.public_report_link l
 JOIN app.workspace s ON s.id=l.workspace_id AND s.organization_id=l.organization_id
 JOIN app.organization o ON o.id=s.organization_id
 JOIN app.installation i ON i.enabled AND i.epoch=l.epoch
 WHERE session_user='cf_app' AND app.ready() AND l.id=link AND l.revoked_at IS NULL
   AND (l.expires_at IS NULL OR l.expires_at>app.slug_now())
   AND 'reports'=ANY(app.features()) AND NOT 'reports'=ANY(i.disabled_modules||o.disabled_modules)
$$;
-- Counts an opened report without storing who opened it.
CREATE FUNCTION app.public_report_viewed(link text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE app.public_report_link SET views=least(views,2147483646)+1,last_viewed_at=app.slug_now()
 WHERE id=link AND revoked_at IS NULL
$$;

REVOKE ALL ON FUNCTION app.revoke_moved_report_links(),app.report_link_view(app.public_report_link),
 app.report_links(uuid,uuid),app.create_report_link(uuid,uuid,text,text,text,bigint),
 app.revoke_report_link(uuid,text),app.public_report_lookup(text),app.public_report_viewed(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_links(uuid,uuid),app.create_report_link(uuid,uuid,text,text,text,bigint),
 app.revoke_report_link(uuid,text),app.public_report_lookup(text),app.public_report_viewed(text) TO cf_app;
