-- A saved prompt may be renamed, edited or removed while its supplier
-- receipt is still missing. Keep only a workspace-bound comparison key on
-- the run. The brand is analysis metadata, not part of the purchased query.
CREATE FUNCTION data.visibility_query(w uuid,question text,mkt text,lang text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(w,
   lower(btrim(regexp_replace(question,'[[:space:]]+',' ','g'))),mkt,lang)::text,'UTF8')),'hex')
$$;

-- Only an unchanged prompt can identify a legacy request. An ambiguous
-- missing key keeps the same provider profile on hold until reconciliation.
UPDATE data.visibility_run r SET query_hash=data.visibility_query(r.workspace_id,
 d.body->>'text',d.body->>'market',d.body->>'language')
FROM data.document d WHERE d.workspace_id=r.workspace_id AND d.id=r.prompt AND d.kind='prompt'
 AND d.updated_at<=r.started_at AND r.provider<>'local' AND r.query_hash IS NULL
 AND (r.finished_at IS NULL OR r.failure='unresolved');

CREATE FUNCTION data.capture_visibility_query() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
   IF NEW.query_hash IS DISTINCT FROM OLD.query_hash THEN RAISE insufficient_privilege; END IF;
 ELSIF NEW.provider<>'local' AND NEW.finished_at IS NULL THEN
   SELECT data.visibility_query(NEW.workspace_id,d.body->>'text',d.body->>'market',d.body->>'language')
     INTO NEW.query_hash FROM data.document d
     WHERE d.workspace_id=NEW.workspace_id AND d.id=NEW.prompt AND d.kind='prompt';
   IF NEW.query_hash IS NULL THEN RAISE insufficient_privilege; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER capture_visibility_query BEFORE INSERT OR UPDATE OF query_hash ON data.visibility_run
 FOR EACH ROW EXECUTE FUNCTION data.capture_visibility_query();

CREATE INDEX visibility_run_pending_query ON data.visibility_run(workspace_id,provider,query_hash,profile)
 WHERE finished_at IS NULL OR failure='unresolved';
CREATE INDEX visibility_exploration_pending_query ON data.visibility_exploration(
 workspace_id,data.visibility_query(workspace_id,prompt_text,market,language))
 WHERE finished_at IS NULL OR state='unresolved';

-- Both admissions already lock the same workspace before checking again.
-- No age cutoff. Legacy operator profiles omitted the credential revision.
-- Match those open holds by provider, since their signatures cannot match
-- the newly bound offer. Explorer-to-Explorer keeps its provider overlap rule.
CREATE FUNCTION data.visibility_query_pending(w uuid,q text,source text,configured text,
 from_explorer boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (source<>'local' AND EXISTS(
   SELECT FROM data.visibility_run r WHERE r.workspace_id=w AND r.provider=source
     AND (r.query_hash=q OR r.query_hash IS NULL)
     AND (r.profile=configured OR (r.maximum_cents=0 AND EXISTS(
       SELECT FROM app.provider_usage u WHERE u.id=r.id AND u.visibility_binding IS NULL AND u.cost_cents IS NULL)))
     AND (r.finished_at IS NULL OR r.failure='unresolved')))
   OR EXISTS(SELECT FROM data.visibility_exploration e WHERE e.workspace_id=w
     AND data.visibility_query(e.workspace_id,e.prompt_text,e.market,e.language)=q
     AND (e.finished_at IS NULL OR e.state='unresolved')
     AND EXISTS(SELECT FROM jsonb_array_elements(e.providers) old
       WHERE old->>'provider'=source AND (from_explorer OR old->>'profile'=configured
         OR old->>'profile' IS NULL OR (old->>'maximumCents'='0' AND NOT old ? 'externalMaximumCents'))))
$$;

CREATE FUNCTION data.visibility_pending(w uuid,p uuid,source text,configured text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.visibility_pending(w,p,source) OR EXISTS(
   SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=p AND d.kind='prompt'
     AND data.visibility_query_pending(w,data.visibility_query(w,d.body->>'text',
       d.body->>'market',d.body->>'language'),source,configured))
$$;

CREATE OR REPLACE FUNCTION data.exploration_pending(w uuid,question text,mkt text,lang text,selection_json jsonb)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(
   SELECT FROM jsonb_array_elements(selection_json) proposed WHERE data.visibility_query_pending(
    w,data.visibility_query(w,question,mkt,lang),proposed->>'provider',proposed->>'profile',true))
$$;

-- The scheduler must skip a blocked prompt when selecting a candidate, as
-- well as rechecking under lock at the shared manual and scheduled admission.
DO $$
DECLARE f text:=pg_get_functiondef('data.take_visibility'::regproc);
 scheduled text:='data.visibility_pending(v.workspace_id,v.prompt,v.provider)';
 manual text:='data.visibility_pending(w,p,provider_name)';
BEGIN
 IF array_length(string_to_array(f,scheduled),1)<>2 OR array_length(string_to_array(f,manual),1)<>2
 THEN RAISE EXCEPTION 'unexpected visibility admission'; END IF;
 f:=replace(f,scheduled,'data.visibility_pending(v.workspace_id,v.prompt,v.provider,v.profile)');
 EXECUTE replace(f,manual,'data.visibility_pending(w,p,provider_name,configured)');
END $$;

REVOKE ALL ON FUNCTION data.visibility_query(uuid,text,text,text),data.capture_visibility_query(),
 data.visibility_query_pending(uuid,text,text,text,boolean),data.visibility_pending(uuid,uuid,text,text),
 data.exploration_pending(uuid,text,text,text,jsonb) FROM PUBLIC,cf_app,cf_worker;
