-- Reports in the trash, report templates and the list of all reports of an organization
-- (docs/reports.md).

-- Who may hand reports out, delete them and decide about recipients.
CREATE FUNCTION app.report_manager(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.preferences(w)->>'canManage'='true',false)
$$;

-- 1. Deleting a report puts it into the trash. Its links, its customer access and its schedule
-- stop at once. Restoring brings back everything except the schedule, which stays paused.
CREATE FUNCTION app.trash_find_report(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.title FROM data.document d WHERE d.workspace_id=w AND d.id::text=item AND d.kind='report' AND app.report_manager(w)
$$;
CREATE FUNCTION app.trash_park_report(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=app.slug_now();
BEGIN
 UPDATE jobs.automation_schedule a SET state='paused',consent=a.consent+1,updated_at=at_ms
 WHERE a.workspace_id=w AND a.tool_kind='reports' AND a.scope->>'reportId'=item AND a.state='active';
 UPDATE app.report_edition e SET state='skipped',finished_at=at_ms FROM app.report_schedule r
 WHERE r.workspace_id=w AND r.document_id::text=item AND e.schedule_id=r.id AND e.state='pending';
 UPDATE app.report_schedule r SET version=r.version+1 WHERE r.workspace_id=w AND r.document_id::text=item;
 RETURN NULL;
END $$;
CREATE FUNCTION app.trash_erase_report(w uuid,item text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM jobs.automation_schedule a WHERE a.workspace_id=w AND a.tool_kind='reports' AND a.scope->>'reportId'=item;
 DELETE FROM data.document d WHERE d.workspace_id=w AND d.id::text=item AND d.kind='report';
 IF NOT FOUND THEN RETURN; END IF;
 -- The same receipt as data.erase_document, so a late copy of the report cannot come back.
 INSERT INTO app.erasure(digest,erased_at)
  VALUES(encode(sha256(convert_to('document:'||w::text||':'||item,'UTF8')),'hex'),app.slug_now()) ON CONFLICT DO NOTHING;
 UPDATE app.workspace SET revision=revision+1 WHERE id=w;
 PERFORM pg_notify('cf_changes','');
END $$;
INSERT INTO app.trash_kind(kind,level,feature,find,erase,park) VALUES
 ('reports.report','site','reports','app.trash_find_report','app.trash_erase_report','app.trash_park_report');

-- Every query of the application leaves reports in the trash out.
CREATE POLICY report_trash ON data.document AS RESTRICTIVE FOR SELECT TO cf_app
 USING (kind<>'report' OR NOT app.in_trash(workspace_id,'reports.report',id::text));
DO $guard$
DECLARE r record; definition text;
 hidden constant text:=$q$d.kind='report' AND NOT app.in_trash(d.workspace_id,'reports.report',d.id::text)$q$;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('app.change_report_schedule(uuid,uuid,integer,text,text,integer)',$q$d.kind='report'$q$,hidden),
  ('app.create_report_link(uuid,uuid,text,text,text,bigint)',$q$d.kind='report'$q$,hidden),
  ('app.customer_reports(uuid,integer,text)',$q$d.kind='report'$q$,hidden),
  ('app.deliver_report_edition(uuid,text,text,bigint,jsonb)',$q$d.kind='report'$q$,hidden),
  ('app.report_activity(uuid,uuid[])',$q$d.kind='report'$q$,hidden),
  ('app.report_links(uuid,uuid)',$q$d.kind='report'$q$,hidden),
  ('app.report_plan_view(uuid,uuid)',$q$d.kind='report'$q$,hidden),
  ('app.save_report_plan(uuid,uuid,integer,jsonb,text,text)',$q$d.kind='report'$q$,hidden),
  ('app.report_schedule_view(uuid,uuid)',$q$d.kind='report'$q$,hidden),
  ('app.report_state(uuid,uuid)',$q$d.kind='report'$q$,hidden),
  ('data.report_listing(uuid,uuid[])',$q$d.kind='report'$q$,hidden),
  ('jobs.admit_automation_report(jobs.automation_schedule,uuid,bigint,bigint)',$q$d.kind='report'$q$,hidden),
  ('app.public_report_lookup(text)','AND l.revoked_at IS NULL',
   $q$AND l.revoked_at IS NULL AND NOT app.in_trash(l.workspace_id,'reports.report',l.document_id::text)$q$),
  ('app.report_schedule_valid(app.report_schedule)','SELECT CASE WHEN r.automation_schedule_id IS NULL THEN',
   $q$SELECT NOT app.in_trash(r.workspace_id,'reports.report',r.document_id::text) AND CASE WHEN r.automation_schedule_id IS NULL THEN$q$),
  ('data.save_document(uuid,uuid,text,text,jsonb,integer,text)','IF EXISTS(SELECT FROM app.erasure WHERE digest=',
   $q$IF (label='report' AND app.in_trash(w,'reports.report',doc::text)) OR EXISTS(SELECT FROM app.erasure WHERE digest=$q$)
 ) changes(signature,prior,replacement) LOOP
  definition:=pg_get_functiondef(r.signature::regprocedure);
  IF (length(definition)-length(replace(definition,r.prior,'')))/length(r.prior)<>1 THEN
   RAISE EXCEPTION 'Unexpected report reader %',r.signature; END IF;
  EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $guard$;

-- 2. Templates of an organization: chapters, order, look and words that come back in every report.
CREATE TABLE app.report_template(
 id uuid PRIMARY KEY,
 organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
 content jsonb NOT NULL CHECK(jsonb_typeof(content)='object' AND octet_length(content::text)<=300000),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 updated_by text NOT NULL,
 -- The connection that wrote it. Every connection reads templates, only this one changes it.
 grant_id uuid REFERENCES app.access_grant(id) ON DELETE SET NULL,
 created_at bigint NOT NULL,
 updated_at bigint NOT NULL
);
CREATE INDEX report_template_grant ON app.report_template(grant_id) WHERE grant_id IS NOT NULL;
CREATE UNIQUE INDEX report_template_name ON app.report_template(organization_id,lower(name));
ALTER TABLE app.report_template ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.report_template FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.report_template TO cf_migrate USING (true) WITH CHECK (true);
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'app.report_template','erase',NULL,'organization_id=$1',NULL,'{}'::jsonb,'' FROM app.erasure_rule;

CREATE FUNCTION app.reports_open(team uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'reports'=ANY(app.features()) AND EXISTS(SELECT FROM app.organization o CROSS JOIN app.installation i
  WHERE o.id=team AND i.enabled AND NOT 'reports'=ANY(i.disabled_modules||o.disabled_modules))
$$;
-- Everyone who reads a website of the organization may use its templates. Owners, administrators
-- and managers of all websites change them.
CREATE FUNCTION app.report_template_access(team uuid,writing boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.reports_open(team) AND CASE WHEN writing THEN app.organization_closure(team) IS NULL AND EXISTS(
   SELECT FROM app.identity() p JOIN app.membership m ON m.user_id=p.actor AND m.active
   WHERE p.granted_site IS NULL AND m.organization_id=team AND (m.role IN ('owner','admin') OR (m.level='manage' AND m.scope='all')))
  ELSE EXISTS(SELECT FROM app.sites() s WHERE s.org=team) END
$$;
-- Templates serve all clients of the organization, a connection only one. What it wrote is its own
-- until a person changes it, deletes it or brings it back.
CREATE FUNCTION app.report_template_mine(t app.report_template) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.channel()='app' OR coalesce(t.grant_id=(SELECT substr(i.binding,7)::uuid FROM app.identity() i WHERE i.binding LIKE 'grant:%'),false)
$$;
CREATE FUNCTION app.report_templates(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.report_template_access(team,false) IS NOT TRUE AND app.report_template_access(team,true) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('organizationId',team,'canChange',app.report_template_access(team,true),'items',coalesce((
  SELECT jsonb_agg(t.content||jsonb_build_object('id',t.id,'name',t.name,'version',t.version,'updatedAt',t.updated_at,'mine',app.report_template_mine(t),
    'updatedBy',(SELECT u.name FROM auth."user" u JOIN app.membership m ON m.user_id=u.id
      AND m.organization_id=team AND m.active WHERE u.id=t.updated_by)) ORDER BY lower(t.name),t.id)
  FROM app.report_template t WHERE t.organization_id=team
   AND NOT t.id::text=ANY(app.trashed(team,'reports.template'))),'[]'::jsonb));
END $$;
CREATE FUNCTION app.save_report_template(team uuid,template uuid,expected integer,label text,value jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cur app.report_template; who text; at_ms bigint:=app.slug_now();
BEGIN
 IF app.report_template_access(team,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT p.actor INTO STRICT who FROM app.identity() p;
 PERFORM pg_advisory_xact_lock(hashtext('cf.report_template'),hashtext(team::text));
 SELECT * INTO cur FROM app.report_template t WHERE t.id=template FOR UPDATE;
 -- A template of another organization looks like none.
 IF cur.organization_id<>team OR app.in_trash(team,'reports.template',template::text) THEN RETURN 'not_found'; END IF;
 IF cur.id IS NULL AND expected IS NOT NULL THEN RETURN 'not_found'; END IF;
 IF cur.id IS NOT NULL AND app.report_template_mine(cur) IS NOT TRUE THEN RETURN 'forbidden'; END IF;
 IF cur.name=label AND cur.content=value THEN RETURN 'ok'; END IF;
 IF cur.version IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 -- A template in the trash keeps its name until it is gone.
 IF EXISTS(SELECT FROM app.report_template t WHERE t.organization_id=team AND lower(t.name)=lower(label) AND t.id<>template)
 THEN RETURN 'duplicate'; END IF;
 IF cur.id IS NULL THEN
  IF (SELECT count(*) FROM app.report_template t WHERE t.organization_id=team)>=500 THEN RETURN 'limit_reached'; END IF;
  INSERT INTO app.report_template(id,organization_id,name,content,updated_by,grant_id,created_at,updated_at)
  SELECT template,team,label,value,who,CASE WHEN p.binding LIKE 'grant:%' THEN substr(p.binding,7)::uuid END,at_ms,at_ms FROM app.identity() p;
 ELSE
  UPDATE app.report_template t SET name=label,content=value,version=t.version+1,updated_by=who,updated_at=at_ms,
   grant_id=CASE WHEN app.channel()<>'app' THEN t.grant_id END WHERE t.id=template;
 END IF;
 RETURN 'ok';
END $$;
CREATE FUNCTION app.trash_find_report_template(team uuid,item text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE t app.report_template;
BEGIN
 SELECT * INTO t FROM app.report_template x WHERE x.organization_id=team AND x.id::text=item;
 IF t.id IS NOT NULL AND app.report_template_mine(t) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN t.name;
END $$;
CREATE FUNCTION app.trash_release_report_template(team uuid,item text) RETURNS text
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE app.report_template t SET grant_id=NULL WHERE t.organization_id=team AND t.id::text=item
  AND t.grant_id IS NOT NULL AND app.channel()='app' RETURNING NULL::text
$$;
CREATE FUNCTION app.trash_erase_report_template(team uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM app.report_template t WHERE t.organization_id=team AND t.id::text=item
$$;
INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore) VALUES
 ('reports.template','organization','reports','app.trash_find_report_template','app.trash_erase_report_template',
  'app.trash_release_report_template','app.trash_release_report_template');

-- 3. All reports and their schedules on the websites this person or connection may read.
CREATE FUNCTION app.report_directory(team uuid,website uuid,wanted jsonb,before_at bigint,before_id uuid,size integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF size NOT BETWEEN 1 AND 501 THEN RAISE insufficient_privilege; END IF;
 IF app.reports_open(team) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN (WITH entries AS (
  SELECT d.id,d.version,d.title,d.body,d.created_at,d.updated_at,s.site,s.domain,a.schedule
  FROM app.sites(website) s JOIN data.document d ON d.workspace_id=s.site AND d.kind='report'
  CROSS JOIN LATERAL (SELECT CASE WHEN x.id IS NOT NULL THEN jsonb_build_object('id',x.id,'cadence',coalesce(c.cadence,'weekly'),
     'day',coalesce(c.day,1),'state',x.state,'nextAt',CASE WHEN x.state='active' AND x.next_run_at>0 THEN x.next_run_at END) END AS schedule
    FROM jobs.report_automation(s.site,d.id) x LEFT JOIN LATERAL jobs.automation_report_cadence(x.rhythm) c ON true) a
  WHERE s.org=team AND NOT app.in_trash(s.site,'reports.report',d.id::text)
   AND (wanted->>'draft' IS NULL OR coalesce(d.body->'draft'='true'::jsonb,false)=(wanted->>'draft')::boolean)
   AND (wanted->>'scheduled' IS NULL OR (a.schedule IS NOT NULL)=(wanted->>'scheduled')::boolean)
   AND (wanted->>'text' IS NULL OR strpos(lower((d.title) COLLATE pg_catalog.pg_unicode_fast),lower((wanted->>'text') COLLATE pg_catalog.pg_unicode_fast))>0)
   AND (before_at IS NULL OR (d.updated_at,d.id)<(before_at,before_id))
  ORDER BY d.updated_at DESC,d.id DESC LIMIT size)
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',e.id,'workspaceId',e.site,'domain',e.domain,'title',e.title,'version',e.version,
   'draft',coalesce(e.body->'draft'='true'::jsonb,false),'theme',coalesce(e.body->>'theme','seo'),
   'layout',coalesce(e.body->>'layout','letter'),'language',coalesce(e.body->>'language','de'),'period',e.body->'period',
   'createdAt',e.created_at,'updatedAt',e.updated_at,'schedule',e.schedule) ORDER BY e.updated_at DESC,e.id DESC),'[]'::jsonb)
 FROM entries e);
END $$;

REVOKE ALL ON FUNCTION app.report_manager(uuid),app.trash_find_report(uuid,text),app.trash_park_report(uuid,text),
 app.trash_erase_report(uuid,text),app.reports_open(uuid),app.report_template_access(uuid,boolean),app.report_templates(uuid),
 app.report_template_mine(app.report_template),app.trash_release_report_template(uuid,text),
 app.save_report_template(uuid,uuid,integer,text,jsonb),app.trash_find_report_template(uuid,text),app.trash_erase_report_template(uuid,text),
 app.report_directory(uuid,uuid,jsonb,bigint,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_templates(uuid),app.save_report_template(uuid,uuid,integer,text,jsonb),
 app.report_directory(uuid,uuid,jsonb,bigint,uuid,integer) TO cf_app;
