-- One answer belongs to a document version even when it is released again.
CREATE TABLE app.report_answer (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL CONSTRAINT report_answer_organization_id_organization_id_fk REFERENCES app.organization(id),
 workspace_id uuid NOT NULL CONSTRAINT report_answer_workspace_id_workspace_id_fk REFERENCES app.workspace(id),
 document_id uuid NOT NULL,
 revision integer NOT NULL,
 release_key text NOT NULL,
 user_id text NOT NULL CONSTRAINT report_answer_user_id_user_id_fk REFERENCES auth."user"(id) ON DELETE CASCADE,
 kind text NOT NULL,
 slot integer NOT NULL,
 question text,
 at bigint NOT NULL,
 seen uuid[] NOT NULL DEFAULT '{}'::uuid[],
 CONSTRAINT answered_document FOREIGN KEY(workspace_id,document_id)
   REFERENCES data.document(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT report_answer_slot UNIQUE(organization_id,workspace_id,document_id,revision,user_id,slot),
 CONSTRAINT report_answer_content CHECK(
   (kind='approve' AND slot=0 AND question IS NULL) OR
   (kind='question' AND slot BETWEEN 1 AND 3 AND question IS NOT NULL
     AND length(question) BETWEEN 1 AND 1000 AND question ~ '[^[:space:]]'))
);
CREATE INDEX report_answer_recent ON app.report_answer(workspace_id,at);
ALTER TABLE app.report_answer ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.report_answer FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.report_answer TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.report_answer FROM PUBLIC,cf_app,cf_worker,cf_auth;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'app.report_answer','erase','workspace_id=$1','organization_id=$1','user_id=$1','{}',''
 FROM app.erasure_rule;

-- Discard cached report lists when their source answers are erased. Keep the download receipt.
CREATE FUNCTION app.erase_answer_exports() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid;
BEGIN
 IF NOT EXISTS(SELECT FROM removed) THEN RETURN NULL; END IF;
 -- A list opened during erasure must start reading after the deletion commits.
 FOR team IN SELECT DISTINCT organization_id FROM removed ORDER BY organization_id LOOP
   PERFORM pg_advisory_xact_lock(hashtext('cf.report_lists'),hashtext(team::text));
 END LOOP;
 UPDATE app.export_file f SET expires_at=app.slug_now()
 WHERE f.kind='reports.list' AND f.expires_at>app.slug_now() AND EXISTS(
   SELECT FROM removed r WHERE r.organization_id=f.organization_id
     AND f.team_access->'sites' ? r.workspace_id::text);
 -- See parts committed while the update waited for a writer.
 DELETE FROM app.export_part p USING app.export_file f
 WHERE p.file_id=f.id AND f.kind='reports.list' AND f.expires_at<=app.slug_now() AND EXISTS(
   SELECT FROM removed r WHERE r.organization_id=f.organization_id
     AND f.team_access->'sites' ? r.workspace_id::text);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.erase_answer_exports() FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE TRIGGER erase_answer_exports AFTER DELETE ON app.report_answer
 REFERENCING OLD TABLE AS removed FOR EACH STATEMENT EXECUTE FUNCTION app.erase_answer_exports();

CREATE FUNCTION app.report_release_key(r app.report_release) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(r.epoch,r.workspace_id,r.document_id,r.revision,r.access_revision,r.at)::text,'UTF8')),'hex')
$$;

CREATE FUNCTION app.report_answer_state(r app.report_release,who text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('approved',coalesce(bool_or(slot=0),false),'questions',count(question))
 FROM app.report_answer a WHERE a.organization_id=r.organization_id AND a.workspace_id=r.workspace_id
   AND a.document_id=r.document_id AND a.revision=r.revision AND a.user_id=who
$$;

CREATE FUNCTION app.answer_report(team uuid,ref text,choice text,body text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; r app.report_release; position_no integer;
BEGIN
 SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL AND p.binding LIKE 'user:%';
 IF who IS NULL OR app.channel()<>'app' OR ref IS NULL THEN RAISE insufficient_privilege; END IF;
 IF choice IS NULL OR choice NOT IN ('approve','question') OR (choice='approve')<>(body IS NULL)
    OR length(body)>1000 OR body !~ '[^[:space:]]' THEN RETURN '{"error":"invalid_request"}'; END IF;
 IF app.customer_reports(team,1,ref) IS NULL THEN RETURN '{"error":"not_found"}'; END IF;

 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 -- Account closure locks the organization and person before ending sessions.
 PERFORM FROM app.organization WHERE id=team FOR SHARE;
 PERFORM FROM auth."user" WHERE id=who FOR KEY SHARE;
 PERFORM FROM auth.session WHERE id=app.config('credential')::jsonb->>'sessionId' AND "userId"=who FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.membership WHERE organization_id=team AND user_id=who FOR SHARE;
 -- Lock the site before the release, as withdrawal and document removal do.
 SELECT a.* INTO r FROM app.workspace w JOIN app.report_release a ON w.id=a.workspace_id
 WHERE a.organization_id=team AND w.organization_id=team AND app.report_release_key(a)=ref
 FOR NO KEY UPDATE OF w;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 PERFORM FROM app.report_release a WHERE a.workspace_id=r.workspace_id AND a.document_id=r.document_id
   AND a.organization_id=team AND app.report_release_key(a)=ref FOR SHARE;
 IF NOT FOUND OR app.closed_to(r.workspace_id,who) OR app.transfer_pending(r.workspace_id)
    OR app.customer_reports(team,1,ref) IS NULL THEN RETURN '{"error":"not_found"}'; END IF;
 IF NOT EXISTS(SELECT FROM auth.session WHERE id=app.config('credential')::jsonb->>'sessionId'
    AND "userId"=who AND "expiresAt">clock_timestamp()) THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM app.report_answer a WHERE a.organization_id=team AND a.workspace_id=r.workspace_id
    AND a.document_id=r.document_id AND a.revision=r.revision AND a.user_id=who
    AND a.kind=choice AND a.question IS NOT DISTINCT FROM body) THEN
   position_no:=CASE WHEN choice='approve' THEN 0 ELSE (app.report_answer_state(r,who)->>'questions')::integer+1 END;
   IF position_no>3 THEN RETURN '{"error":"limit_reached"}'; END IF;
   INSERT INTO app.report_answer(organization_id,workspace_id,document_id,revision,release_key,user_id,kind,slot,question,at)
   SELECT team,a.workspace_id,a.document_id,a.revision,ref,who,choice,position_no,body,app.slug_now()
   FROM app.report_release a WHERE a.organization_id=team AND a.workspace_id=r.workspace_id
     AND a.document_id=r.document_id AND app.report_release_key(a)=ref;
   IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
 END IF;
 RETURN app.report_answer_state(r,who);
END $$;

-- The report list export and the website reader share this projection. No question text for models.
CREATE FUNCTION app.report_answer_rows(team uuid,w uuid,doc uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('reportId',a.document_id,'version',a.revision,
   'person',u.name,'kind',a.kind,'at',a.at,'text',CASE WHEN app.channel() IN ('app','api') THEN a.question END)
   ORDER BY a.at DESC,a.id),'[]'::jsonb)
 FROM app.report_answer a JOIN auth."user" u ON u.id=a.user_id
 WHERE a.organization_id=team AND a.workspace_id=w AND a.document_id=doc
$$;

CREATE FUNCTION app.report_answers(w uuid,docs uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF w IS NULL OR app.module_site('reports',false) IS DISTINCT FROM w OR app.channel() NOT IN ('app','api','mcp')
    OR docs IS NULL OR cardinality(docs) NOT BETWEEN 1 AND 50 THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT coalesce(jsonb_agg(answer.item ORDER BY d.id,answer.ord),'[]'::jsonb)
   FROM app.workspace s JOIN data.document d ON d.workspace_id=s.id AND d.kind='report'
   CROSS JOIN LATERAL jsonb_array_elements(app.report_answer_rows(s.organization_id,s.id,d.id)) WITH ORDINALITY answer(item,ord)
   WHERE s.id=w AND s.organization_id=app.config('org')::uuid AND d.id=ANY(docs)
     AND NOT app.in_trash(w,'reports.report',d.id::text));
END $$;

-- The bell contains no free text from customers. Read marks belong to the current membership.
CREATE FUNCTION app.report_notices(who text,at_ms bigint)
RETURNS TABLE(id uuid,member_id uuid,at bigint,seen boolean,item jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.id,m.incarnation,a.at,m.incarnation=ANY(a.seen),
   jsonb_build_object('id',a.id,'workspaceId',s.site,'reportId',d.id,'kind',a.kind,'title',d.title,
     'at',a.at,'read',m.incarnation=ANY(a.seen))
 FROM app.sites() s JOIN app.workspace w ON w.id=s.site AND w.organization_id=s.org
 JOIN app.membership m ON m.organization_id=s.org AND m.user_id=who AND m.active
 JOIN app.report_answer a ON a.workspace_id=s.site AND a.organization_id=s.org
 JOIN data.document d ON d.workspace_id=s.site AND d.id=a.document_id AND d.kind='report'
 WHERE s.actor=who AND app.channel()='app' AND app.reports_open(s.org) AND NOT 'reports'=ANY(w.setup_hidden)
   AND a.at>at_ms-2592000000 AND NOT app.in_trash(s.site,'reports.report',d.id::text)
$$;

REVOKE ALL ON FUNCTION app.report_release_key(app.report_release),app.report_answer_state(app.report_release,text),
 app.answer_report(uuid,text,text,text),app.report_answer_rows(uuid,uuid,uuid),app.report_answers(uuid,uuid[]),
 app.report_notices(text,bigint) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.answer_report(uuid,text,text,text),app.report_answers(uuid,uuid[]) TO cf_app;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('app.export_open(uuid,uuid,text,text,text)','SELECT * INTO p FROM app.identity();',
    $b$SELECT * INTO p FROM app.identity();
 IF kind_name='reports.list' AND team IS NOT NULL THEN
   PERFORM FROM app.organization WHERE id=team FOR KEY SHARE;
   PERFORM pg_advisory_xact_lock_shared(hashtext('cf.report_lists'),hashtext(team::text));
 END IF;$b$),
   ('app.export_add(uuid,integer,bytea)','INSERT INTO app.export_part(file_id,n,content)',
    $b$IF (SELECT f.expires_at FROM app.export_file f JOIN app.identity() p ON p.binding=f.binding
     WHERE f.id=file AND f.kind='reports.list' AND f.rows IS NULL FOR SHARE OF f)<=app.slug_now()
   THEN RAISE insufficient_privilege; END IF;
 INSERT INTO app.export_part(file_id,n,content)$b$),
   ('app.export_close(uuid,integer)','x.rows IS NULL',
    $b$x.rows IS NULL AND (x.kind<>'reports.list' OR x.expires_at>app.slug_now())$b$),
   ('app.customer_reports(uuid,integer,text)',
    $a$encode(sha256(convert_to(jsonb_build_array(r.epoch,s.id,d.id,d.version,s.access_revision,r.at)::text,'UTF8')),'hex') AS ref$a$,
    $b$app.report_release_key(r) AS ref,CASE WHEN request_key IS NOT NULL THEN app.report_answer_state(r,who) END AS own$b$),
   ('app.customer_reports(uuid,integer,text)','SELECT ref,at,domain,title,body FROM authorized',
    'SELECT ref,at,domain,title,body,own FROM authorized'),
   ('app.customer_reports(uuid,integer,text)','SELECT ref,at,domain,app.report_projection',
    'SELECT ref,at,domain,own,app.report_projection'),
   ('app.customer_reports(uuid,integer,text)',$a$'domain',domain)||content$a$,
    $b$'domain',domain)||content||CASE WHEN own='{"approved":false,"questions":0}'::jsonb THEN '{}'::jsonb
      ELSE jsonb_build_object('answer',own) END$b$),
   ('app.report_directory(uuid,uuid,jsonb,bigint,uuid,integer)',$a$'schedule',e.schedule)$a$,
    $b$'schedule',e.schedule)||CASE WHEN wanted->>'answers'='true' AND app.channel() IN ('app','api','mcp')
     AND EXISTS(SELECT FROM app.workspace w WHERE w.id=e.site AND w.organization_id=team AND NOT 'reports'=ANY(w.setup_hidden))
     THEN jsonb_build_object('answers',app.report_answer_rows(team,e.site,e.id)) ELSE '{}'::jsonb END$b$),
   ('app.forget_person(text,text)','DELETE FROM app.saved_view WHERE user_id=person;',
    'DELETE FROM app.saved_view WHERE user_id=person;
 DELETE FROM app.report_answer WHERE user_id=person;
 UPDATE app.report_answer a SET seen=array_remove(a.seen,m.incarnation)
 FROM app.membership m WHERE m.user_id=person AND m.organization_id=a.organization_id
   AND m.incarnation=ANY(a.seen);'),
   ('app.access_request_notices()','||app.spending_notices(who,at_ms)',
    $b$||app.spending_notices(who,at_ms)||(WITH notices AS (SELECT * FROM app.report_notices(who,at_ms))
      SELECT jsonb_build_object('reports',coalesce((SELECT jsonb_agg(n.item ORDER BY n.seen,n.at DESC,n.id)
       FROM (SELECT * FROM notices ORDER BY seen,at DESC,id LIMIT 50) n),'[]'::jsonb),
       'reportsUnread',(SELECT count(*) FROM notices WHERE NOT seen)))$b$),
   ('app.read_access_request_notices(uuid[])','RETURN asked+decided;',
    $b$WITH marked AS (
     UPDATE app.report_answer a SET seen=array_append(a.seen,n.member_id)
     FROM app.report_notices(who,at_ms) n WHERE a.id=n.id AND a.id=ANY(ids) AND NOT n.member_id=ANY(a.seen)
     RETURNING a.id)
   SELECT asked+count(*) INTO asked FROM marked;
 RETURN asked+decided;$b$)
 ) changes(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.routine::regprocedure);
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.routine;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
