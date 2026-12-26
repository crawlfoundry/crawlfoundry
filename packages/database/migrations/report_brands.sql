-- Report branding without a detour. The default of an organization can be read and changed
-- directly, and a website can propose colors, type and logo from its own start page.
CREATE FUNCTION app.put_report_brand(team uuid,target uuid,expected integer,brand jsonb,sender text,reply text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE cur app.report_brand; who text; now_ms bigint:=app.slug_now();
BEGIN
 IF expected IS NULL OR expected<0 OR (brand IS NULL AND target IS NULL) THEN RETURN 'invalid_request'; END IF;
 SELECT p.actor INTO STRICT who FROM app.identity() p;
 PERFORM pg_advisory_xact_lock(hashtext('cf.report_brand'),hashtext(coalesce(target,team)::text));
 SELECT * INTO cur FROM app.report_brand b WHERE b.organization_id=team
   AND b.workspace_id IS NOT DISTINCT FROM target FOR UPDATE;
 IF coalesce(cur.version,0)<>expected THEN RETURN 'conflict'; END IF;
 IF brand IS NULL THEN
   DELETE FROM app.report_brand b WHERE b.organization_id=team AND b.workspace_id=target;
 ELSIF cur.organization_id IS NULL THEN
   INSERT INTO app.report_brand(organization_id,workspace_id,settings,sender_name,reply_to,updated_by,updated_at)
   VALUES(team,target,brand,sender,reply,who,now_ms);
 ELSE
   UPDATE app.report_brand b SET settings=brand,sender_name=sender,reply_to=reply,version=b.version+1,
     updated_by=who,updated_at=now_ms
   WHERE b.organization_id=team AND b.workspace_id IS NOT DISTINCT FROM target;
 END IF;
 RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION app.put_report_brand(uuid,uuid,integer,jsonb,text,text) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION app.save_report_brand(w uuid,scope text,expected integer,brand jsonb,sender text,reply text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF w IS NULL OR app.module_site('reports',true) IS DISTINCT FROM w
   OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
   OR scope NOT IN ('org','site') OR (scope='org' AND NOT app.report_brand_admin(w))
 THEN RAISE insufficient_privilege; END IF;
 PERFORM app.lock_module(w,'reports');
 RETURN app.put_report_brand((SELECT s.organization_id FROM app.workspace s WHERE s.id=w),
   CASE WHEN scope='site' THEN w END,expected,brand,sender,reply);
END $$;

-- Only owners and administrators of the organization, as in app.report_brand_admin().
CREATE FUNCTION app.report_brand_owner(team uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.report_template_access(team,true) AND EXISTS(SELECT FROM app.identity() p
   JOIN app.membership m ON m.user_id=p.actor AND m.organization_id=team
   WHERE p.granted_site IS NULL AND m.active AND m.role IN ('owner','admin'))
$$;
REVOKE ALL ON FUNCTION app.report_brand_owner(uuid) FROM PUBLIC,cf_app,cf_worker;
CREATE FUNCTION app.organization_brand(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.report_template_access(team,false) IS NOT TRUE AND app.report_brand_owner(team) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('organizationId',team,'canChange',app.report_brand_owner(team),'brand',
   (SELECT app.report_brand_row(b) FROM app.report_brand b WHERE b.organization_id=team AND b.workspace_id IS NULL));
END $$;
CREATE FUNCTION app.save_organization_brand(team uuid,expected integer,brand jsonb,sender text,reply text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.report_brand_owner(team) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN app.put_report_brand(team,NULL,expected,brand,sender,reply);
END $$;
REVOKE ALL ON FUNCTION app.organization_brand(uuid),app.save_organization_brand(uuid,integer,jsonb,text,text) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION app.organization_brand(uuid),app.save_organization_brand(uuid,integer,jsonb,text,text) TO cf_app;

-- A fourth reason to read a page (content_work.sql): the look of the own website.
ALTER TABLE jobs.company_page DROP CONSTRAINT company_page_bound,
 ADD CONSTRAINT company_page_bound CHECK (
   state IN ('queued','running','done','failed') AND session_hash ~ '^[0-9a-f]{64}$' AND expires_at>created_at
   AND purpose IN ('company','content','import','brand')
   AND (origin IS NULL OR (origin ~ '^https://[^/?#@]+$' AND length(origin)<=260))
   AND (path IS NULL OR (path ~ '^/' AND length(path)<=2048))
   AND (output IS NULL OR octet_length(output::text)<=CASE purpose WHEN 'company' THEN 131072 ELSE 1048576 END)
   AND (state='done')=(output IS NOT NULL) AND (state='queued')=(origin IS NOT NULL AND path IS NOT NULL)
 );
CREATE OR REPLACE FUNCTION jobs.page_module(purpose text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE purpose WHEN 'content' THEN 'content' WHEN 'company' THEN 'knowledge' WHEN 'import' THEN 'knowledge'
  WHEN 'brand' THEN 'reports' END
$$;
DO $$
DECLARE source text:=pg_get_functiondef('jobs.request_page(uuid,uuid,text,text,text)'::regprocedure);
 marker text:=$a$IF reason='content' AND NOT EXISTS$a$;
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected function jobs.request_page'; END IF;
 EXECUTE replace(source,marker,$b$IF reason IN ('content','brand') AND NOT EXISTS$b$);
END $$;
