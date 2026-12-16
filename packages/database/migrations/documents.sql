-- Each kind has a single server-side capability. Neither a client-supplied
-- organization nor a grant for another module can select the document.
CREATE OR REPLACE FUNCTION app.features() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT ARRAY['keywords','monitoring','googleSearch','competition','backlinks','visibility','knowledge','reports','content'] $$;

CREATE FUNCTION data.document_module(label text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE label WHEN 'traffic' THEN 'monitoring' WHEN 'search' THEN 'googleSearch'
 WHEN 'competitor' THEN 'competition' WHEN 'links' THEN 'backlinks'
 WHEN 'prompt' THEN 'visibility' WHEN 'answer' THEN 'visibility'
 WHEN 'profile' THEN 'knowledge' WHEN 'note' THEN 'knowledge'
 WHEN 'report' THEN 'reports' WHEN 'review' THEN 'content' END
$$;

ALTER TABLE data.document FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.document TO cf_migrate USING (true) WITH CHECK(true);
CREATE POLICY read_document ON data.document FOR SELECT TO cf_app
 USING(workspace_id=app.module_site(data.document_module(kind),false));
GRANT EXECUTE ON FUNCTION data.document_module(text) TO cf_app;
GRANT SELECT(workspace_id,id,kind,title,body,created_at,updated_at,version) ON data.document TO cf_app;

CREATE FUNCTION data.save_document(w uuid,doc uuid,label text,heading text,value jsonb,expected integer,identity_hash text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE feature text:=data.document_module(label); old record; at_ms bigint; site_domain text; today text;
BEGIN
 PERFORM app.lock_module(w,feature);
 IF feature IS NULL OR value->>'kind' IS DISTINCT FROM label OR identity_hash IS NULL OR doc IS NULL OR heading IS NULL
    OR (label IN ('traffic','search','profile') AND app.preferences(w)->>'canManage' IS DISTINCT FROM 'true')
 THEN RAISE insufficient_privilege; END IF;
 SELECT domain INTO STRICT site_domain FROM app.workspace WHERE id=w;
 at_ms=floor(extract(epoch FROM clock_timestamp())*1000);
 today=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD');
 IF value#>>'{period,to}'>today OR (CASE label
   WHEN 'traffic' THEN value->>'domain'=site_domain
   WHEN 'search' THEN value->>'property'='sc-domain:'||site_domain
     OR (value->>'property' ~ '^https?://' AND split_part(value->>'property','/',3)=site_domain)
   WHEN 'competitor' THEN value->>'domain'<>site_domain
   WHEN 'review' THEN value->>'url' ~ '^https?://' AND split_part(value->>'url','/',3)=site_domain
   WHEN 'links' THEN value->>'domain'=site_domain AND value->>'date'<=today AND NOT EXISTS (
     SELECT FROM jsonb_array_elements(value->'links') AS item(r) WHERE
        (r->>'to' ~ '^https?://' AND (split_part(r->>'to','/',3)=site_domain
           OR right(split_part(r->>'to','/',3),length(site_domain)+1)='.'||site_domain)) IS DISTINCT FROM true
        OR r->>'lost'>value->>'date' OR r->>'first'>value->>'date')
   WHEN 'answer' THEN (value->>'observedAt')::bigint BETWEEN 1 AND at_ms
   WHEN 'report' THEN NOT EXISTS (SELECT FROM jsonb_array_elements(value->'sections') AS item(r) WHERE r->>'date'>today)
   ELSE true END) IS DISTINCT FROM true THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM app.erasure WHERE digest=encode(sha256(convert_to('document:'||w::text||':'||doc::text,'UTF8')),'hex'))
 THEN RETURN 'conflict'; END IF;
 IF label='answer' AND NOT EXISTS(SELECT FROM data.document WHERE workspace_id=w AND id=(value->>'prompt')::uuid AND kind='prompt')
 THEN RETURN 'not_found'; END IF;
 SELECT kind,fingerprint,body,title,version INTO old FROM data.document WHERE workspace_id=w AND id=doc FOR UPDATE;
 IF FOUND THEN
   IF old.kind<>label THEN RETURN 'conflict'; END IF;
   IF old.fingerprint=identity_hash AND old.body=value AND old.title=heading THEN RETURN 'same'; END IF;
   IF old.version IS DISTINCT FROM expected OR label IN ('traffic','search','links','answer') THEN RETURN 'conflict'; END IF;
   IF label='prompt' AND (old.body-'tracked')<>(value-'tracked')
       AND EXISTS(SELECT FROM data.document WHERE workspace_id=w AND kind='answer' AND body->>'prompt'=doc::text)
   THEN RETURN 'conflict'; END IF;
   UPDATE data.document SET body=value,title=heading,updated_at=at_ms,version=version+1,fingerprint=identity_hash
    WHERE workspace_id=w AND id=doc;
 ELSE
   IF expected IS NOT NULL THEN RETURN 'not_found'; END IF;
   IF label='profile' AND EXISTS(SELECT FROM data.document WHERE workspace_id=w AND kind='profile') THEN RETURN 'conflict'; END IF;
   INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
   VALUES(w,doc,label,heading,value,at_ms,at_ms,identity_hash);
 END IF;
 PERFORM app.changed(w);
 RETURN 'saved';
END $$;

CREATE FUNCTION data.erase_document(w uuid,doc uuid,label text,expected integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE feature text:=data.document_module(label); receipt text:=encode(sha256(convert_to('document:'||w::text||':'||doc::text,'UTF8')),'hex');
 proof text:=encode(sha256(convert_to('erase:'||receipt||':'||label||':'||expected::text,'UTF8')),'hex');
BEGIN
 PERFORM app.lock_module(w,feature);
 IF app.preferences(w)->>'canManage' IS DISTINCT FROM 'true' THEN RAISE insufficient_privilege; END IF;
 IF EXISTS(SELECT FROM app.erasure WHERE digest=receipt) THEN
   IF NOT EXISTS(SELECT FROM app.erasure WHERE digest=proof) THEN RETURN 'conflict'; END IF;
   RETURN receipt;
 END IF;
 IF NOT EXISTS(SELECT FROM data.document WHERE workspace_id=w AND id=doc AND kind=label) THEN RETURN 'not_found'; END IF;
 IF label='prompt' AND EXISTS(SELECT FROM data.document WHERE workspace_id=w AND kind='answer' AND body->>'prompt'=doc::text)
 THEN RETURN 'conflict'; END IF;
 DELETE FROM data.document WHERE workspace_id=w AND id=doc AND kind=label AND version=expected;
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 INSERT INTO app.erasure(digest,erased_at)
 SELECT v,floor(extract(epoch FROM clock_timestamp())*1000) FROM unnest(ARRAY[receipt,proof]) v;
 PERFORM app.changed(w);
 RETURN receipt;
END $$;
GRANT EXECUTE ON FUNCTION data.save_document(uuid,uuid,text,text,jsonb,integer,text),
 data.erase_document(uuid,uuid,text,integer) TO cf_app;

CREATE TRIGGER bound_domain BEFORE UPDATE OF domain ON app.workspace
 FOR EACH ROW EXECUTE FUNCTION app.protect_history();
CREATE OR REPLACE FUNCTION app.protect_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.organization_id<>OLD.organization_id OR ((NEW.customer_id<>OLD.customer_id OR NEW.domain<>OLD.domain) AND (
   EXISTS(SELECT FROM data.audit WHERE workspace_id=OLD.id)
   OR EXISTS(SELECT FROM data.keyword WHERE workspace_id=OLD.id)
   OR EXISTS(SELECT FROM data.document WHERE workspace_id=OLD.id)
 )) THEN RAISE EXCEPTION 'Workspace history cannot be reassigned' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
