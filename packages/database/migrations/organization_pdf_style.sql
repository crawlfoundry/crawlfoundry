-- The style of customer PDFs belongs to the organization: 1 work list,
-- 2 presentation, 3 report. Every member reads it with the organization,
-- owners and administrators change it.
ALTER TABLE app.organization ADD COLUMN pdf_style smallint NOT NULL DEFAULT 2
 CONSTRAINT organization_pdf_style CHECK (pdf_style IN (1,2,3));

-- Unchanged otherwise.
CREATE OR REPLACE FUNCTION app.org_card(m app.membership,o app.organization) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('organizationId',o.id,'name',o.name,'accessRevision',app.org_stamp(m),'revision',o.revision,
   'role',m.role,'scope',m.scope,'level',m.level,'billing',m.role IN ('owner','admin') OR m.billing,
   'solo',NOT EXISTS(SELECT FROM app.membership other WHERE other.organization_id=o.id AND other.user_id<>m.user_id AND other.active),
   'pdfStyle',o.pdf_style)
$$;

CREATE FUNCTION app.set_pdf_style(team uuid,expected text,version integer,style integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; prior smallint;
BEGIN
 IF style IS NULL OR style NOT IN (1,2,3) THEN RAISE insufficient_privilege; END IF;
 m:=app.lock_org(team,expected,version);
 IF m.user_id IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF m.role NOT IN ('owner','admin') THEN RAISE insufficient_privilege; END IF;
 SELECT pdf_style INTO prior FROM app.organization WHERE id=team;
 IF prior<>style THEN
   UPDATE app.organization SET pdf_style=style WHERE id=team;
   PERFORM app.org_event(team,'pdfStyle',m.user_id,team::text,NULL,prior::text,style::text);
 END IF;
 RETURN jsonb_build_object('organizationId',team);
END $$;
REVOKE ALL ON FUNCTION app.set_pdf_style(uuid,text,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_pdf_style(uuid,text,integer,integer) TO cf_app;
